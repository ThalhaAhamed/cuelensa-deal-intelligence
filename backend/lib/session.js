// Live meeting sessions: collect utterances from any source, run throttled analysis, push events to the UI.
import { analyzeCue, cueModel, generateReport, updateProfile } from "./ai.js";
import { getClient, listMeetings, saveMeeting, newId } from "./store.js";
import { botState, recoverTranscript, removeBot } from "./meetstream.js";
import { websiteRevision } from "./website-index.js";
import { latestClientQuestion } from "./technical-sources.js";
import { CueEngine } from "./cue/engine.js";
import { docsMcpSettings } from "./settings.js";
import { searchDocs } from "./docs-mcp.js";

const sessions = new Map(); // meetingId -> Session
const botIndex = new Map(); // meetstream bot_id -> meetingId

// A call can end here while MeetStream still has its bot in the meeting, still recording. Those bots are retried
// until MeetStream accepts the removal, and again at shutdown.
const unremoved = new Set();
const REMOVE_RETRY_MS = Number(process.env.MIA_BOT_REMOVE_RETRY_MS || 2000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function removeUntilConfirmed(id, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (await removeBot(id) || await botState(id) === "gone") return true;
    if (attempt < attempts) await sleep(REMOVE_RETRY_MS * attempt);
  }
  return false;
}
let retryTimer = null;
function keepRemoving() {
  if (retryTimer) return;
  retryTimer = setInterval(async () => {
    for (const id of [...unremoved]) if (await removeBot(id)) unremoved.delete(id);
    if (!unremoved.size) { clearInterval(retryTimer); retryTimer = null; }
  }, Math.max(REMOVE_RETRY_MS * 5, 1000));
  retryTimer.unref();
}

// Live transcribers send sentence fragments ("Yeah", "So on the project"). Fragments from the same speaker that
// arrive within STITCH_MS are joined into one utterance before analysis.
const STITCH_MS = Number(process.env.MIA_STITCH_MS || 1800);
const STITCH_MAX_WORDS = 40;
const QUESTION_HOLD_MS = 300;
const STITCH_SENTENCE_MS = Math.min(STITCH_MS, 700); // a long, finished sentence waits less
// After this long without any transcript following the first speech, MIA asks MeetStream whether the bot is still in
// the meeting. If it is, the call stays open with a warning; if not, MIA ends it and builds the report. 0 disables it.
const IDLE_END_MS = Number(process.env.MIA_IDLE_END_MS ?? 180000);

const FILLER = /^(uh+|um+|mm+|mhm+|hmm+|ah+|oh+|yeah|yes|yep|no|nope|ok(ay)?|right|sure|so|and|but|i|just|well|like|cool|great|good|thanks?( you)?|got it)$/i;
const words = (t) => t.split(/\s+/).filter(Boolean);
/** A line worth analysing: at least 4 words, or 2-3 words that are not just filler. */
export function isSubstantive(text) {
  const w = words(text.replace(/[.,!?…]/g, ""));
  if (w.length >= 4) return true;
  return w.length >= 2 && !w.every((x) => FILLER.test(x));
}

class Session {
  constructor({ client, kb, repName, source, meetCode, meeting, lensEnabled = true }) {
    this.id = newId("mtg");
    this.client = client;
    this.kb = kb;
    this.repName = (repName || "").trim().toLowerCase();
    this.source = source;
    this.meetCode = meetCode;
    this.meetingAddress = meeting;
    this.repSpeaker = null; // exact speaker label, once the presenter picks it
    this.transcript = [];
    this.liveDeliveries = new Set();
    this.speakers = new Map();
    this.speakerLabels = new Set();
    this.listeners = new Set();
    this.status = "live";
    this.started_at = new Date().toISOString();
    this.sentiment = "neutral";
    this.deal_temperature = 50;
    this.lensEnabled = lensEnabled;
    this.lensCue = null;
    this.hold = null; // fragment being stitched
    this.meetingsHistory = null;
    this.heard = { final: 0, interim: 0, duplicate: 0, otherBot: 0 }; // webhook events, to explain a stalled transcript
    this.engine = new CueEngine({
      client, kb, newId,
      emit: (type, data) => {
        if (type === "intel") this.lensCue = data.primary_id;
        if (type === "suggestion") this.lensCue = data.id;
        if (type === "pulse") Object.assign(this, { sentiment: data.sentiment, deal_temperature: data.deal_temperature });
        this.emit(type, data);
      },
      // With no provider key the engine runs on rules alone.
      model: { analyze: analyzeCue, available: () => Boolean(cueModel()), get name() { return cueModel()?.name; },
        get timeoutMs() { return cueModel()?.timeoutMs; } },
      searchDocs: (query) => {
        const { url, tool } = docsMcpSettings();
        return url && tool ? searchDocs(query) : { excerpts: "" };
      },
    });
    this.engine.setEnabled(lensEnabled);
    this.queue = this.refresh(); // keeps lines in order while client data loads
  }

  get signals() { return this.engine.signals; }
  get suggestions() { return this.engine.gate.cues; }

  emit(type, data) {
    const msg = JSON.stringify({ type, data });
    for (const ws of this.listeners) if (ws.readyState === 1) ws.send(msg);
  }

  hello() {
    return { transcript: this.transcript, signals: this.signals, suggestions: this.suggestions, bot: this.botStatus || null,
      status: this.status, lensEnabled: this.lensEnabled, lensCue: this.lensCue, intel: this.engine.intel(), speakers: this.speakerList() };
  }

  speakerList() {
    const found = new Map();
    for (const line of this.transcript) if (line.role !== "agent") found.set(line.speaker, line.role);
    return [...found].map(([name, role]) => ({ name, role }));
  }

  /** Tell the call which speaker is the presenter, then re-read the conversation. */
  setRepSpeaker(label) {
    const wanted = label.trim().toLowerCase();
    if (!this.transcript.some((line) => line.speaker.toLowerCase() === wanted && line.role !== "agent")) return false;
    this.repSpeaker = wanted;
    if (this.hold) this.relabel(this.hold); // it can be committed before the queued update runs
    this.queue = this.queue.then(() => {
      // Update lines in place: the transcript keeps its identity for anything already holding it.
      for (const line of this.transcript) this.relabel(line);
      // Lines still queued behind this one are observed in turn, so replay only what the engine has already seen.
      const seen = this.engine.lines.at(-1)?.id ?? 0;
      this.engine.rebuild(this.transcript.filter((line) => line.id <= seen));
      this.emit("roles", { transcript: this.transcript, signals: this.signals, speakers: this.speakerList() });
    }).catch((error) => console.error("Could not update the presenter:", error.message));
    return true;
  }

  relabel(line) {
    if (line.role === "agent") return;
    const role = this.roleOf(this.speakers.get(line.speakerId)?.name ?? line.speaker, line.speaker);
    // Outside assistant calls, a line whose speaker was unclear stays unclear unless it is the presenter's.
    line.role = line.role === "unknown" && role === "client" && this.source !== "mia" ? "unknown" : role;
  }

  roleOf(speaker, label = speaker) {
    const s = (speaker || "").trim().toLowerCase();
    const agent = this.agentName?.trim().toLowerCase();
    if (agent && (s === agent || s === `${agent} (ai assistant)`)) return "agent";
    if (this.repSpeaker !== null) {
      if ((label || "").toLowerCase() === this.repSpeaker) return "rep";
    } else if (s && this.repName && (s.includes(this.repName) || this.repName.includes(s))) return "rep";
    if (this.source === "mia" && s !== this.client.name?.trim().toLowerCase()) return "unknown";
    return "client";
  }

  identifySpeaker(name, id) {
    name = name?.trim();
    if (id === undefined) return { label: name || "Speaker", name };
    const known = this.speakers.get(id);
    if (known && (known.name || !name)) return known;
    const base = name || "Speaker";
    let label = base;
    for (let suffix = 2; this.speakerLabels.has(label.toLowerCase()); suffix++) label = `${base} (${suffix})`;
    const identity = { label, name };
    this.speakerLabels.add(label.toLowerCase());
    this.speakers.set(id, identity);
    return identity;
  }

  makeUtterance({ speaker, speakerId, text, role, ts, recording_time }) {
    const identity = this.identifySpeaker(speaker, speakerId);
    return { speaker: identity.label, ...(speakerId !== undefined && { speakerId }),
      role: role || this.roleOf(identity.name, identity.label), text, ts, ...(recording_time !== undefined && { recording_time }) };
  }

  addUtterance({ text, ts = Date.now(), ...details }, deliveryKey) {
    text = (text || "").trim();
    if (!text || this.status === "ended" || this.transcriptClosed) return;
    if (deliveryKey && this.liveDeliveries.has(deliveryKey)) { this.heard.duplicate++; return; }
    if (deliveryKey) this.liveDeliveries.add(deliveryKey);
    this.heard.final++;
    this.stillHearing();
    this.recoveryController?.abort();
    const u = this.makeUtterance({ ...details, text, ts });
    u.received_at = Date.now(); // latency is measured from arrival; `ts` is the event time and can lag
    const h = this.hold;
    const sameSpeaker = h && (h.speakerId !== undefined || u.speakerId !== undefined
      ? h.speakerId === u.speakerId : h.speaker === u.speaker);
    if (sameSpeaker && Math.abs(u.ts - h.ts) <= STITCH_MS && words(h.text).length < STITCH_MAX_WORDS) {
      h.text = `${h.text.replace(/[.…]+$/, "")} ${u.text}`;
      h.ts = Math.min(h.ts, u.ts);
      h.speaker = u.speaker;
      h.role = u.role;
      h.received_at = u.received_at;
    } else {
      this.flushHold();
      this.hold = u;
    }
    clearTimeout(this.holdTimer);
    // A finished technical question shouldn't wait for more fragments: its sourced answer is needed now.
    const asking = this.hold.role === "client" && this.asksTechnical([this.hold], this.transcript.slice(-5));
    const finished = /[.?!]$/.test(this.hold.text) && words(this.hold.text).length >= 8;
    this.holdTimer = setTimeout(() => this.flushHold(), asking ? QUESTION_HOLD_MS : finished ? STITCH_SENTENCE_MS : STITCH_MS);
  }

  asksTechnical(lines, recent) {
    return this.lensEnabled && Boolean(latestClientQuestion(lines, recent));
  }

  flushHold() {
    clearTimeout(this.holdTimer);
    const h = this.hold;
    this.hold = null;
    if (h) this.commit(h);
  }

  /** Interim and final results both show the transcript is still arriving. */
  stillHearing() {
    this.lastSpeechAt = Date.now();
    if (!this.warnedQuiet) return;
    this.warnedQuiet = false;
    this.botStatus = { event: "mia.listening", label: "Bot listening" };
    this.emit("bot", this.botStatus);
  }

  /** For bot sessions: watch for a transcript that stops arriving (counted from the first utterance). */
  watchIdle() {
    if (!this.botId || !IDLE_END_MS || this.idleTimer) return;
    this.idleTimer = setInterval(() => {
      this.checkIdle().catch((e) => console.error("[mia] idle check failed:", e.message));
    }, Math.min(15000, IDLE_END_MS / 4));
  }

  async checkIdle() {
    if (this.status !== "live") return clearInterval(this.idleTimer);
    const quietSince = this.lastSpeechAt;
    if (this.checkingIdle || !quietSince || Date.now() - quietSince < IDLE_END_MS) return;
    this.checkingIdle = true;
    const state = await botState(this.captureBotId).finally(() => { this.checkingIdle = false; });
    if (this.status !== "live" || this.lastSpeechAt !== quietSince) return;
    const span = IDLE_END_MS >= 60000 ? `${Math.round(IDLE_END_MS / 60000)} min` : `${Math.round(IDLE_END_MS / 1000)} s`;
    // Only MeetStream saying the bot has gone ends a call; a status check that fails proves nothing.
    if (state !== "gone") {
      if (this.warnedQuiet) return;
      this.warnedQuiet = true;
      console.warn(`[mia] no transcript for ${span}; bot ${state}; webhook events ${JSON.stringify(this.heard)}`);
      this.botStatus = { event: "mia.quiet", label: `No transcript for ${span}. The call is still open`,
        message: "If people are talking, transcription has stalled. End the call when you are done.", failed: true };
      this.emit("bot", this.botStatus);
      return;
    }
    clearInterval(this.idleTimer);
    this.emit("bot", { event: "mia.idle", label: `No transcript for ${span} and the bot has left - ending call`, message: "" });
    await this.end();
  }

  /** Remove the bots from the meeting, retrying. Anything MeetStream never confirmed is kept until it is. */
  async removeBots() {
    const ids = [this.botId, this.transcriptBotId].filter(Boolean);
    const confirmed = await Promise.all(ids.map((id) => removeUntilConfirmed(id)));
    const stuck = ids.filter((_, index) => !confirmed[index]);
    for (const id of stuck) unremoved.add(id);
    if (stuck.length) {
      keepRemoving();
      this.emit("bot", { event: "mia.bot_removal_unconfirmed", label: "Could not confirm the bot left the meeting. Remove it from the meeting if it is still there.", message: "" });
    }
    return !stuck.length;
  }

  get captureBotId() { return this.transcriptBotId || this.botId; }

  noteCaptureStatus(event) {
    if (event.botId !== this.captureBotId) return;
    if (["audio.processed", "bot.done"].includes(event.event)) this.audioFinalized = true;
    if (["audio.skipped", "audio.failed", "bot.recording_permission_denied", "bot.denied", "bot.notallowed"].includes(event.event)) {
      this.noCapturedAudio = event.label;
      this.recoveryController?.abort();
    }
  }

  discard() {
    this.status = "ended";
    clearInterval(this.idleTimer);
    clearTimeout(this.holdTimer);
    this.engine.dispose();
    this.release();
  }

  release() {
    for (const id of [this.botId, this.transcriptBotId]) if (id) botIndex.delete(id);
    setTimeout(() => sessions.delete(this.id), 10 * 60 * 1000).unref();
  }

  commit({ received_at, ...u }) {
    this.lastSpeechAt = Date.now();
    u = { id: this.transcript.length + 1, ...u, substantive: isSubstantive(u.text) };
    this.transcript.push(u);
    this.emit("utterance", u);
    if (!this.announced?.has(u.speaker)) {
      (this.announced ||= new Set()).add(u.speaker);
      this.emit("speakers", this.speakerList());
    }
    // Lines recovered after the call, or heard with Client Lens off, update memory without raising cues.
    const live = this.lensEnabled && this.status === "live";
    this.queue = this.queue.then(async () => {
      if (live) await this.refresh();
      if (this.status === "ended") return;
      // Read the stored line: the presenter may have been identified since it arrived.
      this.engine.observe({ ...this.transcript[u.id - 1], received_at }, { silent: !live });
    }).catch((error) => console.error("Live Client Lens failed on a transcript line:", error.message));
  }

  setLens(enabled) {
    if (this.lensEnabled === enabled) return;
    this.lensEnabled = enabled;
    this.lensCue = null;
    this.engine.setEnabled(enabled);
    this.emit("lens", enabled);
    if (enabled) this.emit("intel", this.engine.intel());
  }

  setCueStatus(id, status) {
    return this.engine.setStatus(id, status);
  }

  /** Local-only coaching applies from the moment it is saved: live cues, assistant tools and the report. */
  setLocalOnly(localOnly) {
    this.client = { ...this.client, local_only: localOnly };
    this.engine.client = { ...this.engine.client, local_only: localOnly };
  }

  /** Re-read the client so approvals, new research and follow-ups made during the call are used. */
  async refresh() {
    try {
      const fresh = await getClient(this.client.id);
      // Only ever tightens here: a slow read must not switch cloud coaching back on.
      if (fresh?.local_only) this.setLocalOnly(true);
      this.meetingsHistory ||= (await listMeetings(this.client.id)).filter((meeting) => meeting.id !== this.id);
      const { c, kb } = this.researchContext(fresh);
      this.engine.refresh({ client: { ...c, documents: fresh?.documents || [], commitments: fresh?.commitments || c.commitments },
        kb, meetings: this.meetingsHistory });
    } catch (error) {
      console.error("Live Client Lens could not refresh client context:", error.message);
    }
  }

  /**
   * Raw-mode interim text: answer a technical question from an approved source while the client is still speaking.
   * Interim text never enters the transcript; the final result is analysed as usual, and its repeat is dropped.
   */
  previewQuestion({ text, ts = Date.now(), ...details }) {
    text = (text || "").trim();
    if (!text || this.status !== "live" || this.transcriptClosed) return false;
    this.heard.interim++;
    this.stillHearing();
    if (!this.lensEnabled) return false;
    return this.engine.preview(this.makeUtterance({ ...details, text, ts }));
  }

  researchContext(fresh) {
    return {
      c: { ...this.client, website_knowledge: fresh?.website_knowledge },
      kb: websiteRevision(fresh) === websiteRevision(this.client) ? this.kb : fresh?.kb || null,
    };
  }

  end({ discardIfEmpty = false } = {}) {
    if (this.ending) return this.ending;
    if (this.status !== "live") return this.meeting;
    this.ending = this.finish(discardIfEmpty).catch(error => {
      this.ending = null;
      this.transcriptClosed = false;
      this.status = "live";
      this.engine.setEnabled(this.lensEnabled);
      this.emit("status", "live");
      // Counting from now keeps a lasting failure from retrying the report more than once per quiet window.
      clearInterval(this.idleTimer);
      Object.assign(this, { idleTimer: null, lastSpeechAt: Date.now(), warnedQuiet: false });
      this.watchIdle();
      throw error;
    });
    return this.ending;
  }

  async finish(discardIfEmpty) {
    this.flushHold();
    this.status = "ending";
    const endedAt = new Date().toISOString();
    this.emit("status", "ending");
    clearInterval(this.idleTimer);
    this.idleTimer = null;
    await this.removeBots();
    this.flushHold();
    if (!this.transcript.length && this.captureBotId && !this.noCapturedAudio) {
      this.botStatus = { event: "mia.recovering_transcript", label: "Waiting for MeetStream’s post-call transcript" };
      this.emit("bot", this.botStatus);
      this.recoveryController = new AbortController();
      const recovered = await (this.recovery ||= recoverTranscript(this.captureBotId, {
        signal: this.recoveryController.signal, audioFinalized: () => this.audioFinalized,
      }).catch(() => []));
      this.recoveryController = null;
      this.flushHold();
      if (!this.transcript.length && !this.noCapturedAudio && recovered.length) {
        this.transcriptSource = "meetstream_post_call";
        for (const line of recovered) this.commit(this.makeUtterance(line));
      }
    }
    this.transcriptClosed = true;
    console.log(`[mia] call ${this.id} ending: webhook events ${JSON.stringify(this.heard)}`);
    if (discardIfEmpty && !this.transcript.length) {
      const label = this.noCapturedAudio || "MeetStream did not return a transcript";
      this.botStatus = { ...this.botStatus, label };
      this.discard();
      this.emit("cancelled", this.botStatus);
      return null;
    }
    await this.queue;
    await this.engine.flush(); // bounded by the model deadline
    this.engine.stopTimers();
    const { c, kb } = this.researchContext(await getClient(this.client.id));
    const { report, engine, reportTranscript, reportSignals } = await generateReport({ c, kb, transcript: this.transcript, signals: this.signals });

    // Knowledge-base loop: fold this meeting into the client's long-term profile.
    this.meeting = await inTurn(this.client.id, async () => {
      const fresh = await getClient(this.client.id);
      const profile = fresh && this.transcript.length ? await updateProfile({ c: fresh, report }) : fresh?.profile ?? null;
      return saveMeeting({
        id: this.id, client_id: this.client.id, source: this.source, started_at: this.started_at,
        ended_at: endedAt, transcript: reportTranscript, signals: reportSignals,
        ...(this.transcriptSource && { transcript_source: this.transcriptSource }),
        suggestions: this.suggestions, suppressed_suggestions: this.engine.gate.suppressedCount, call_state: this.engine.snapshot(),
        kb, report, report_engine: engine, profile_after: profile,
      });
    });
    this.status = "ended";
    this.engine.dispose();
    this.emit("ended", this.meeting);
    clearInterval(this.idleTimer);
    this.release();
    return this.meeting;
  }
}

// One call at a time reads, updates and saves a client's profile, so two calls ending together both count.
const profileTurns = new Map();
async function inTurn(clientId, task) {
  const current = (profileTurns.get(clientId) || Promise.resolve()).catch(() => {}).then(task);
  profileTurns.set(clientId, current);
  try { return await current; }
  finally { if (profileTurns.get(clientId) === current) profileTurns.delete(clientId); }
}

export function startSession(opts) {
  const s = new Session(opts);
  sessions.set(s.id, s);
  return s;
}
export const getSession = (id) => sessions.get(id);
export function applyLocalOnly(clientId, localOnly) {
  for (const s of sessions.values()) if (s.client.id === clientId && s.status !== "ended") s.setLocalOnly(localOnly);
}
export const hasActiveCall = (address) => [...sessions.values()].some((s) => s.status === "live" && s.meetingAddress === address);
/** Best effort within a few seconds, for shutdown. */
export function removeAllBots(timeoutMs = 5000) {
  const removals = [...sessions.values()].filter((s) => s.status !== "ended").map((s) => s.removeBots());
  for (const id of unremoved) removals.push(removeBot(id)); // bots of calls that already ended here
  return Promise.race([Promise.allSettled(removals), new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())]);
}
export function forgetCompletedClientSessions(clientId) {
  for (const [id, session] of sessions) {
    if (session.client.id !== clientId || session.status !== "ended") continue;
    sessions.delete(id);
    for (const listener of session.listeners) listener.close(1000, "Client deleted");
    session.listeners.clear();
  }
}
export const describeSession = (s) => ({ id: s.id, client: s.client.company || s.client.name, clientId: s.client.id,
  source: s.source, status: s.status, started_at: s.started_at, lensEnabled: s.lensEnabled, meetCode: s.meetCode });
/** The workspace can resume pending calls and reports, while the overlay follows active conversations. */
export const liveSessions = ({ includePending = false } = {}) => [...sessions.values()]
  .filter((s) => includePending ? s.status !== "ended" : s.status === "live")
  .sort((a, b) => b.started_at.localeCompare(a.started_at))
  .map(describeSession);
export function bindBot(session, botId, kind = "listener") {
  if (!botId) throw new Error(`MeetStream did not return an ID for the ${kind} bot`);
  if (kind === "transcript") session.transcriptBotId = botId;
  else session.botId = botId;
  botIndex.set(botId, session.id);
  session.watchIdle();
}
export const sessionForBot = (botId) => sessions.get(botIndex.get(botId));
