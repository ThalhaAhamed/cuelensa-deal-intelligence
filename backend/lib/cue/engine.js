// The Live Cue engine for one call. Rules answer immediately; the model pass follows with a deadline and can only
// add what passes verification. The same gate handles both, so a subject appears once.
import { answerCue, detect } from "./detectors.js";
import { findTechnicalSource, latestClientQuestion } from "../technical-sources.js";
import { CONCERN_TOPIC, readLine } from "./facts.js";
import { CueGate } from "./gate.js";
import { buildKnowledge, docsQuery, knowledgeSignature, toSource } from "./knowledge.js";
import { CallState } from "./state.js";
import { findQuote, verifyCue } from "./verify.js";
import { clip, containment, similarity } from "./text.js";
import * as offline from "../heuristic.js";

const URGENT_TYPES = ["risk", "buying_signal", "competitor", "action"];
const setting = (name, fallback) => {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) && value >= 0 ? value : fallback;
};

export class CueEngine {
  constructor({ client, kb = null, meetings = [], model = null, searchDocs = null, emit = () => {}, newId, now = Date.now, config = {} }) {
    this.client = client;
    this.kb = kb;
    this.meetings = meetings;
    this.model = model; // { analyze(input, signal), timeoutMs, name } or null
    this.searchDocs = searchDocs;
    this.emit = emit;
    this.newId = newId;
    this.now = now;
    this.config = {
      timeoutMs: setting("MIA_CUE_TIMEOUT_MS", 0) || undefined,
      minGapMs: setting("MIA_CUE_MIN_GAP_MS", 2500),
      debounceMs: setting("MIA_CUE_DEBOUNCE_MS", 350),
      repWaitMs: setting("MIA_CUE_REP_WAIT_MS", 6000),
      tickMs: 1000,
      ...config,
    };
    this.gate = new CueGate({ now, newId: newId && (() => newId("sug")), config: this.config.gate });
    this.state = new CallState({ client, kb });
    this.docsCache = new Map();
    this.refresh({ client, kb, meetings });
    this.lines = [];
    this.pending = [];
    this.signals = [];
    this.clock = { lastGapTurn: 0, lastGapAt: now(), gapsShown: new Set(), historyObjection: false, historyCommitment: false };
    this.health = { failures: 0, backoffUntil: 0, detail: "", latencies: [], passes: 0, timeouts: 0, errors: 0 };
    this.sentiment = "neutral";
    this.dealTemperature = 50;
    this.enabled = true;
    this.revision = 0;
    this.running = null;
    this.timer = null;
    this.lastStart = -Infinity;
    this.docsFailures = 0;
    this.lastIntel = "";
    this.tickTimer = null;
  }

  /** Pick up documents approved, research indexed or follow-ups logged while the call is running. */
  refresh({ client, kb, meetings = this.meetings }) {
    this.client = client;
    this.kb = kb;
    this.meetings = meetings;
    const signature = knowledgeSignature(client, meetings);
    if (signature === this.signature) return;
    this.signature = signature;
    this.knowledge = buildKnowledge(client, meetings);
    this.docsCache.clear();
  }

  get hasModel() { return Boolean(this.model) && (this.model.available?.() ?? true); }
  get aiAllowed() { return this.hasModel && !this.client.local_only; }

  start() {
    if (!this.tickTimer) {
      this.tickTimer = setInterval(() => this.tick(), this.config.tickMs);
      this.tickTimer.unref?.();
    }
  }

  /** Take in one transcript line. With silent: true it only updates memory (cues off, or replay after a change). */
  observe(input, { silent = false } = {}) {
    const line = { ...input, received_at: input.received_at ?? this.now() };
    this.lines.push(line);
    this.gate.lastLineId = line.id;
    const facts = readLine(line, { competitors: this.knowledge.competitors });
    const changes = this.state.apply(line, facts);
    if (silent || !this.enabled) return;
    this.start();

    if (line.role === "rep") {
      this.publish(this.gate.resolveFromRep(line, { asked: facts.asked, responded: changes.respondedConcerns, nextStep: facts.nextStep }));
    } else if (line.role === "client") {
      this.publish(this.gate.resolveTopics((topic) => topic === "coach:monologue" || topic === "coach:talk-ratio", "client_spoke"));
      for (const slot of changes.newSlots) this.publish(this.gate.resolveTopics((topic) => topic === `gap:${slot}`, "answered"));
      for (const key of changes.resolvedConcerns) {
        this.publish(this.gate.resolveTopics((topic) => topic === `concern:${key}` || topic === `unaddressed:${key}`, "resolved"));
      }
    }

    if (line.substantive !== false || facts.accepts || facts.wrapUp) {
      this.clock.now = this.now();
      const recent = this.lines.slice(-6, -1);
      for (const candidate of detect({ line, recent, facts, changes, state: this.state, knowledge: this.knowledge, client: this.client, clock: this.clock })) {
        const result = this.submit(candidate, line.received_at);
        if (result.reason && result.reason !== "held") continue;
        if (candidate.topic.startsWith("unaddressed:")) {
          const concern = this.state.concerns.get(candidate.topic.slice("unaddressed:".length));
          if (concern) concern.remindedLine = concern.lineId;
        }
        if (candidate.topic === "history:objection") this.clock.historyObjection = true;
        if (candidate.topic === "history:commitment") this.clock.historyCommitment = true;
        if (candidate.gap) {
          Object.assign(this.clock, { lastGapTurn: this.state.clientTurns, lastGapAt: this.now() });
          this.clock.gapsShown.add(candidate.gap);
        }
      }
      if (line.role === "client") this.lookupDocs(line, facts);
      this.pending.push(line);
      this.schedule();
    }
    this.publishIntel();
  }

  /**
   * Raw-mode interim text: answer a technical question from an approved source while the client is still speaking.
   * Interim text never enters the transcript or call memory.
   */
  preview(input) {
    if (!this.enabled || this.disposed) return false;
    const line = { ...input, id: (this.lines.at(-1)?.id || 0) + 1 };
    const recent = this.lines.slice(-5);
    const asked = latestClientQuestion([line], recent, { interim: true });
    const answer = asked && findTechnicalSource(this.client, [line], recent, asked);
    if (!answer) return false;
    this.start();
    const result = this.submit(answerCue(line, answer, this.knowledge, { interim: true }), this.now());
    this.publishIntel();
    return !result.reason;
  }

  submit({ gap, exclusive, ...candidate }, evidenceAt) {
    const result = this.gate.submit(candidate, { evidenceAt });
    this.publish(result.events);
    return result;
  }

  publish(events) {
    for (const { type, cue } of events) this.emit(type, cue);
  }

  // ---------- model pass
  schedule() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.enabled || !this.pending.length) return;
    const wait = this.health.backoffUntil - this.now();
    if (!this.aiAllowed || wait > 0) {
      // Rules are the only source right now; keep the report's signals complete.
      this.offlineSignals(this.pending.splice(0));
      return;
    }
    if (this.running) return;
    // Client speech is urgent; the presenter's own lines can be batched.
    const urgent = this.pending.some((line) => line.role !== "rep" && line.substantive !== false) || this.pending.length >= 3;
    const delay = Math.max(urgent ? this.config.debounceMs : this.config.repWaitMs, this.lastStart + this.config.minGapMs - this.now());
    this.timer = setTimeout(() => this.run(), delay);
  }

  run() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.running || !this.pending.length || !this.aiAllowed) return this.running;
    const batch = this.pending.splice(0);
    this.inFlight = batch;
    this.lastStart = this.now();
    this.running = this.pass(batch).finally(() => {
      this.running = null;
      this.inFlight = null;
      this.emit("analyzing", false);
      this.publishIntel();
      if (this.pending.length && !this.disposed) this.schedule();
    });
    return this.running;
  }

  evidenceFor(batch) {
    const client = batch.filter((line) => line.role !== "rep");
    const query = (client.length ? client : batch).map((line) => line.text).join(" ");
    const found = [...this.knowledge.search(query, { limit: 4, trust: "verified" }), ...this.knowledge.search(query, { limit: 5 })];
    for (const cue of this.gate.active()) for (const source of cue.sources) {
      const chunk = this.knowledge.byId.get(source.evidence_id);
      if (chunk) found.push(chunk);
    }
    return [...new Map(found.map((chunk) => [chunk.id, chunk])).values()].slice(0, 8);
  }

  async pass(batch) {
    const revision = this.revision;
    const controller = new AbortController();
    this.controller = controller;
    const timeoutMs = this.config.timeoutMs || this.model.timeoutMs || 8000;
    const evidence = this.evidenceFor(batch);
    const started = this.now();
    let deadline;
    this.emit("analyzing", true);
    try {
      const request = this.model.analyze({
        client: this.client, kb: this.kb, state: this.state.snapshot(), evidence, transcript: this.lines, newLines: batch,
        openCues: this.gate.active(), closedCues: this.gate.cues.filter((cue) => cue.status !== "new").slice(-8),
      }, controller.signal);
      // The race holds even if a provider ignores the abort signal.
      const output = await Promise.race([request, new Promise((_, reject) => {
        deadline = setTimeout(() => {
          controller.abort();
          reject(Object.assign(new Error("deadline"), { timeout: true }));
        }, timeoutMs);
      })]);
      if (revision !== this.revision || this.disposed) return;
      if (!output) throw Object.assign(new Error("The model returned no usable output."), { invalid: true });
      const latency = this.now() - started;
      this.health.passes++;
      this.health.latencies = [...this.health.latencies.slice(-49), latency];
      Object.assign(this.health, { failures: 0, backoffUntil: 0, detail: "" });
      this.apply(output, batch, evidence);
    } catch (error) {
      if (revision !== this.revision || this.disposed) return;
      this.fail(error, timeoutMs);
      this.offlineSignals(batch);
    } finally {
      clearTimeout(deadline);
    }
  }

  fail(error, timeoutMs) {
    const status = Number(error.status) || 0;
    this.health.failures++;
    this.health.errors++;
    if (error.timeout || error.name === "AbortError" || error.name === "TimeoutError") {
      this.health.timeouts++;
      this.health.detail = `AI took longer than ${Math.round(timeoutMs / 100) / 10}s`;
    } else if (status === 429) this.health.detail = "AI provider is rate limiting";
    else if (status === 401 || status === 403) this.health.detail = "AI key was rejected";
    else if (error.invalid || error.name === "SyntaxError") this.health.detail = "AI returned an unreadable answer";
    else this.health.detail = "AI request failed";
    const pause = status === 429 ? 30_000 : status === 401 || status === 403 ? 300_000
      : this.health.failures >= 2 ? Math.min(120_000, 15_000 * 2 ** (this.health.failures - 2)) : 0;
    this.health.backoffUntil = pause ? this.now() + pause : 0;
    console.warn(`[cue] ${this.health.detail} (${clip(error.message, 160)})`);
  }

  apply(output, batch, evidence) {
    const fresh = new Set(batch.map((line) => line.id));
    for (const update of output.discovery_updates || []) {
      const line = findQuote(update.quote, this.lines, ["client"]);
      if (line && this.state.slots[update.slot]?.status !== "captured") {
        this.state.capture(update.slot, line.text, line.id);
        this.publish(this.gate.resolveTopics((topic) => topic === `gap:${update.slot}`, "answered"));
      }
    }
    for (const update of output.concern_updates || []) {
      const key = String(update.key).replace(/^concern:/, "");
      const concern = this.state.concerns.get(key);
      // The model only closes concerns. Re-opening belongs to call memory, when the client raises one again.
      // A newer client line may also have re-opened it while the model was thinking.
      if (!concern || update.status === "open" || concern.lineId > (batch.at(-1)?.id ?? 0)) continue;
      // Settled stays settled: a later pass cannot walk "resolved" back to "addressed".
      if (concern.status === "resolved") continue;
      // Only a real reply from the presenter can close it; changing the subject is not an answer.
      if (!this.answered(concern.key, concern.lineId)) continue;
      if (this.state.setConcern(key, update.status)) {
        this.publish(this.gate.resolveTopics((topic) => topic === `concern:${key}` || topic === `unaddressed:${key}`, update.status));
      }
    }
    for (const id of output.addressed_cue_ids || []) {
      const cue = this.gate.cues.find((item) => item.id === id);
      if (cue?.status !== "new") continue;
      // The model may only close a cue when what the presenter said since actually relates to it: stray or garbled
      // speech does not count. A concern needs an answer.
      const [prefix, subject] = cue.topic.split(":");
      const acted = ["concern", "unaddressed"].includes(prefix) ? this.answered(subject, cue.lineId)
        : this.lines.some((line) => line.id > cue.lineId && (cue.type === "coaching" || (line.role === "rep" && line.substantive !== false
          && [cue.say, cue.title].some((part) => part && containment(part, line.text) >= 0.3))));
      if (acted) this.publish(this.gate.close(id, "addressed", "conversation").events);
    }
    if (output.stage) this.state.advance(output.stage);

    for (const signal of output.signals || []) {
      const line = findQuote(signal.quote, batch, ["client"]);
      // The report matches signals to transcript lines, so quote the whole line.
      if (line) this.addSignal({ ...signal, speaker: line.speaker, quote: line.text });
    }
    this.sentiment = output.sentiment || this.sentiment;
    this.dealTemperature = Math.max(0, Math.min(100, output.deal_temperature ?? this.dealTemperature));
    this.emit("pulse", { sentiment: this.sentiment, deal_temperature: this.dealTemperature, engine: this.model.name });

    const background = [this.client.offering, this.client.deal].join(" ");
    const ranked = [...(output.cues || [])].slice(0, 4).sort((a, b) => Number(b.priority === "high") - Number(a.priority === "high"));
    let accepted = 0;
    let urgent = 0;
    for (const raw of ranked) {
      if (accepted === 2) break;
      const { cue, reason } = verifyCue(raw, { lines: this.lines, evidence, background, competitors: this.knowledge.competitors });
      if (!cue) { this.gate.drop(reason); continue; }
      // Models call everything urgent. "Act now" is for one pressing moment in what was just said.
      if (cue.priority === "high") {
        if (!urgent && fresh.has(cue.lineId) && URGENT_TYPES.includes(cue.type)) urgent++;
        else cue.priority = "medium";
      }
      const source = this.lines.find((line) => line.id === cue.lineId);
      // A technical question is answered from the approved source or clarified, never by generated wording.
      if (this.gate.cues.some((item) => item.technical && item.lineId === cue.lineId)) { this.gate.drop("answered_from_source"); continue; }
      // Advice about a line we have since moved well past is no longer useful.
      if (!fresh.has(cue.lineId) && this.lines.at(-1).id - cue.lineId > 8) { this.gate.drop("stale"); continue; }
      if (this.overtaken(cue)) { this.gate.drop("already_handled"); continue; }
      // The approved excerpt is already on screen: a rewording of it adds nothing.
      if (this.gate.active().some((item) => item.technical && item.sources[0] && containment(item.sources[0].quote, raw.say) >= 0.6)) {
        this.gate.drop("answered_from_source"); continue;
      }
      const result = this.submit(cue, source.received_at);
      if (!result.reason || result.reason === "held") accepted++;
    }
  }

  /** Has the presenter asked or spoken about this concern since the given line? */
  answered(key, since) {
    const concern = this.state.concerns.get(key);
    if (concern && concern.status !== "open" && concern.respondedLine > since) return true;
    const topic = CONCERN_TOPIC[key];
    // A question straight after the concern is already recorded by call memory. Later lines must be about it.
    return this.lines.some((line) => line.id > since && line.role === "rep" && line.substantive !== false
      && (!topic || topic.test(line.text)));
  }

  /** Did the presenter already say or ask this while the model was working? */
  overtaken(cue) {
    return Boolean(cue.say) && this.lines.some((line) => line.id > cue.lineId && line.role === "rep" && similarity(line.text, cue.say) >= 0.55);
  }

  addSignal(signal) {
    if (this.signals.some((item) => item.type === signal.type && similarity(item.quote, signal.quote) >= 0.8)) return;
    const saved = { ...signal, id: this.newId?.("sig") || `sig_${this.signals.length + 1}`, at: this.now() };
    this.signals.push(saved);
    this.emit("signal", saved);
  }

  offlineSignals(batch) {
    if (!batch.length) return;
    const { signals } = offline.analyzeLive({ newUtterances: batch, grounded: true,
      coachingTopics: this.client.coaching_topics || undefined });
    for (const signal of signals) this.addSignal(signal);
    const { sentiment, deal_temperature } = offline.sentimentFrom(this.signals);
    this.sentiment = sentiment;
    this.dealTemperature = deal_temperature;
    this.emit("pulse", { sentiment, deal_temperature, engine: "rules" });
  }

  // ---------- product docs (background; never delays a cue)
  lookupDocs(line, facts) {
    if (!this.searchDocs || this.client.local_only || this.docsFailures >= 3) return;
    if (!facts.isQuestion && !facts.requirement && !facts.concerns.length) return;
    if (this.gate.cues.some((cue) => cue.lineId === line.id && cue.topic.startsWith("answer:"))) return;
    const query = docsQuery(line.text);
    if (!query || this.docsCache.has(query)) return;
    const lookup = {};
    this.docsCache.set(query, lookup);
    const revision = this.revision;
    this.docsRequest = Promise.resolve(this.searchDocs(query)).then((result) => {
      if (result?.error) throw new Error(result.error);
      if (revision !== this.revision || this.disposed) return;
      const chunks = this.knowledge.addProductDoc(query, result?.excerpts || "").slice(0, 2);
      if (!chunks.length) return;
      this.docsFailures = 0;
      if (this.now() - line.received_at > this.gate.config.staleMs) return; // too old to matter, however it is added
      const target =[...this.gate.cues].reverse().find((cue) => cue.status === "new" && cue.lineId === line.id);
      const sources = chunks.map(toSource);
      if (target) {
        this.publish(this.gate.merge(target, { ...target, origin: "rule", escalate: false, sources, grounding: "verified" }, this.now()).events);
      } else {
        this.submit({ origin: "document", type: "action", topic: `answer:${chunks[0].id}`, technical: true, title: "Product docs found",
          what: `${line.speaker} said: “${clip(line.text, 110)}”`, why: "A sourced answer avoids over-promising.",
          action: "Check the excerpt fits the question before using it.", say: "", priority: "high", confidence: 0.75,
          grounding: "verified", sources, quote: clip(line.text, 220), lineId: line.id }, line.received_at);
      }
      this.publishIntel();
    }).catch((error) => {
      if (this.docsCache.get(query) !== lookup) return; // a refresh replaced this lookup: its failure is not ours
      this.docsFailures++;
      this.docsCache.delete(query);
      console.warn("[cue] product docs search failed:", clip(error.message, 160));
    });
  }

  // ---------- lifecycle
  tick() {
    if (!this.enabled || this.disposed) return;
    this.publish(this.gate.tick());
    this.publishIntel();
  }

  setStatus(id, status) {
    const { cue, events } = this.gate.close(id, status, "presenter");
    this.publish(events);
    if (cue) this.publishIntel();
    return cue || null;
  }

  status() {
    const latencies = [...this.health.latencies].sort((a, b) => a - b);
    const mode = !this.enabled ? "off" : this.client.local_only ? "local" : !this.hasModel ? "rules"
      : this.health.failures ? "degraded" : "ai";
    return { mode, detail: mode === "degraded" ? this.health.detail : "", model: this.aiAllowed ? this.model.name : null,
      median_ms: latencies.length ? latencies[Math.floor((latencies.length - 1) / 2)] : null, last_ms: this.health.latencies.at(-1) ?? null };
  }

  intel() {
    const queue = this.gate.queue();
    return { ...this.state.snapshot(), primary_id: queue[0]?.id || null, queue: queue.map((cue) => cue.id), ai: this.status() };
  }

  publishIntel() {
    if (!this.enabled || this.disposed) return;
    const intel = this.intel();
    const text = JSON.stringify(intel);
    if (text === this.lastIntel) return;
    this.lastIntel = text;
    this.emit("intel", intel);
  }

  /** Discard cues waiting to be shown. A discovery gap that was never shown may be raised again later. */
  dropHeld() {
    for (const { candidate } of this.gate.held) if (candidate.gap) this.clock.gapsShown.delete(candidate.gap);
    this.gate.held = [];
  }

  /** Switch cues off or on. Memory keeps updating while off; nothing is shown or sent. */
  setEnabled(enabled) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.revision++;
    this.controller?.abort();
    this.pending = [];
    this.dropHeld();
    this.lastIntel = "";
    this.health.failures = this.health.backoffUntil = 0;
    clearTimeout(this.timer);
    if (!enabled) {
      for (const cue of this.gate.active()) this.publish(this.gate.close(cue.id, "expired", "switched_off").events);
      this.stopTimers();
    } else {
      this.clock.lastGapAt = this.now();
      this.clock.lastGapTurn = this.state.clientTurns;
      this.start();
      this.publishIntel();
    }
  }

  /** Rebuild memory after speaker roles change. Cues built on the presenter's words are withdrawn. */
  rebuild(lines) {
    // Lines the model has not finished with are analysed again under their new roles.
    const waiting = new Set([...(this.inFlight || []), ...this.pending].map((line) => line.id));
    this.revision++;
    this.controller?.abort();
    clearTimeout(this.timer);
    this.pending = [];
    this.dropHeld();
    this.state = new CallState({ client: this.client, kb: this.kb });
    this.lines = [];
    const enabled = this.enabled;
    this.enabled = false;
    for (const line of lines) this.observe(line, { silent: true });
    this.enabled = enabled;
    const roles = new Map(lines.map((line) => [line.id, line.role]));
    for (const cue of this.gate.active()) {
      if (cue.type !== "coaching" && roles.get(cue.lineId) === "rep") this.publish(this.gate.close(cue.id, "expired", "speaker_changed").events);
    }
    this.signals = this.signals.filter((signal) => findQuote(signal.quote, lines, ["client", "unknown"]));
    this.lastIntel = "";
    this.publishIntel();
    if (!enabled) return;
    this.pending = this.lines.filter((line) => waiting.has(line.id));
    this.schedule(); // while the aborted pass is still closing, its own cleanup schedules these
  }

  /** Finish outstanding analysis before the report. Bounded by the model deadline. */
  async flush() {
    clearTimeout(this.timer);
    await this.running;
    clearTimeout(this.timer);
    if (this.enabled && this.pending.length) {
      if (this.aiAllowed && this.now() >= this.health.backoffUntil) await this.run();
      else this.offlineSignals(this.pending.splice(0));
    }
  }

  snapshot() {
    return { ...this.state.snapshot(), ai: this.status(), suppressed: { ...this.gate.suppressed },
      passes: this.health.passes, timeouts: this.health.timeouts, errors: this.health.errors };
  }

  stopTimers() {
    clearTimeout(this.timer);
    clearInterval(this.tickTimer);
    this.timer = this.tickTimer = null;
  }

  dispose() {
    this.disposed = true;
    this.revision++;
    this.controller?.abort();
    this.pending = [];
    this.stopTimers();
  }
}
