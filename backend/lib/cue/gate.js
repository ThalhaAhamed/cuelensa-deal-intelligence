// Decides what reaches the screen: one cue per subject, ranked, paced, expired when stale, and closed when handled.
import { containment, normalize, similarity } from "./text.js";

const TYPE_WEIGHT = { risk: 80, buying_signal: 75, competitor: 65, action: 62, opportunity: 55, requirement: 45, coaching: 50 };
const PRIORITY = { low: 0, medium: 1, high: 2 };
const ORIGIN_RANK = { rule: 1, history: 1, playbook: 3, document: 3, ai: 2 };
const GROUNDING_RANK = { verified: 3, client_record: 2, website: 2, playbook: 1, ai: 0 };
const TTL = { high: 240_000, medium: 150_000, low: 90_000 };

export const DEFAULTS = {
  minConfidence: 0.6,
  maxActive: 4,
  paceMs: 3_000, // gap between new cues that are not high priority
  holdMs: 10_000, // a held cue older than this is dropped, not shown late
  staleMs: 60_000, // evidence older than this no longer matters
  stickMs: 8_000, // the top cue stays put at least this long unless something clearly beats it
  reraiseMs: 45_000,
  dismissedMs: 180_000,
  previewMs: 20_000, // a question answered from interim text arrives again as it grows and as its final result
};

const ALIASES = { pricing: "price", budget: "price", cost: "price", compliance: "security", privacy: "security", timeline: "timing" };
export function normalizeTopic(topic, type, title) {
  const value = String(topic || "").toLowerCase().trim().replace(/\s+/g, "-");
  const match = value.match(/^(concern|buying|competitor|requirement|opportunity|pain|gap|coach|action|answer|clarify|verify|history|playbook|website|unaddressed):(.+)$/);
  if (!match) return `${type}:${value || String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`;
  const [, prefix, rest] = match;
  return `${prefix}:${prefix === "concern" ? ALIASES[rest] || rest : rest}`;
}

const score = (cue) => TYPE_WEIGHT[cue.type] + PRIORITY[cue.priority] * 25 + cue.confidence * 10 + (cue.grounding === "verified" ? 8 : 0);

export class CueGate {
  constructor({ now = Date.now, newId, config = {} } = {}) {
    this.now = now;
    this.newId = newId || (() => `sug_${Math.random().toString(16).slice(2, 12)}`);
    this.config = { ...DEFAULTS, ...config };
    this.cues = [];
    this.held = [];
    this.suppressed = {};
    this.lastNewAt = -Infinity;
    this.primaryId = null;
    this.primarySince = 0;
  }

  get suppressedCount() { return Object.values(this.suppressed).reduce((sum, count) => sum + count, 0); }
  active() { return this.cues.filter((cue) => cue.status === "new"); }
  busy() { return this.active().length >= 2; }
  drop(reason) {
    this.suppressed[reason] = (this.suppressed[reason] || 0) + 1;
    return { reason, events: [] };
  }

  /** An earlier cue about the same subject. */
  match(candidate, list) {
    // Technical cues answer one question each; they never absorb, or get absorbed by, other advice.
    const newest = [...list].reverse().filter((cue) => !cue.technical && !candidate.technical || cue.topic === candidate.topic);
    if (candidate.technical) return newest.find((cue) => cue.topic === candidate.topic);
    return newest.find((cue) => cue.topic === candidate.topic)
      || newest.find((cue) => cue.type === candidate.type && candidate.lineId !== null && cue.lineId === candidate.lineId
        && !candidate.topic.startsWith("competitor:") && !cue.topic.startsWith("competitor:")
        // Two model cues from one line can be two different needs; they merge only when they say much the same.
        && !(cue.origin === "ai" && candidate.origin === "ai"
          && similarity(`${cue.title} ${cue.action}`, `${candidate.title} ${candidate.action}`) < 0.5))
      // The same line and subject under another heading, such as an integration worry and an integration requirement.
      || newest.find((cue) => candidate.lineId !== null && cue.lineId === candidate.lineId
        && cue.topic.split(":")[1] === candidate.topic.split(":")[1] && !candidate.topic.startsWith("competitor:"))
      // The same line answered from the same excerpt, whatever it is called.
      || newest.find((cue) => candidate.lineId !== null && cue.lineId === candidate.lineId
        && !candidate.topic.startsWith("competitor:") && !cue.topic.startsWith("competitor:")
        && cue.sources.some((source) => candidate.sources.some((other) => other.quote === source.quote)))
      // The same heading again a few lines later.
      || newest.find((cue) => cue.type === candidate.type && candidate.lineId !== null && cue.lineId !== null
        && Math.abs(candidate.lineId - cue.lineId) <= 5 && normalize(cue.title) === normalize(candidate.title)
        && !(candidate.technical && cue.technical && candidate.sources.length && cue.sources.length)) // sourced answers share a heading; the source tells them apart
      // The same advice in other words.
      || newest.find((cue) => candidate.say && cue.say && (similarity(cue.say, candidate.say) >= 0.6
        || (cue.type === candidate.type && similarity(`${cue.title} ${cue.say}`, `${candidate.title} ${candidate.say}`) >= 0.5)));
  }

  /** A reminder about an unanswered concern is the same subject as the concern itself. */
  related(candidate) {
    if (!candidate.topic.startsWith("unaddressed:")) return null;
    const topic = candidate.topic.replace("unaddressed:", "concern:");
    return [...this.cues].reverse().find((cue) => cue.topic === topic && cue.status === "new") || null;
  }

  submit(input, { evidenceAt } = {}) {
    const now = this.now();
    const candidate = { sources: [], lineId: null, ...input, topic: normalizeTopic(input.topic, input.type, input.title) };
    if (candidate.confidence < this.config.minConfidence) return this.drop("low_confidence");
    if (evidenceAt !== undefined && now - evidenceAt > this.config.staleMs) return this.drop("stale");
    if (candidate.technical) return this.submitTechnical(candidate, evidenceAt ?? now, now);

    const open = this.related(candidate);
    if (open) {
      if (open.priority === "high") return this.drop("duplicate");
      open.priority = "high";
      open.updated_at = now;
      return { cue: open, events: [{ type: "cue_update", cue: open }] };
    }

    const heldIndex = this.held.findIndex((item) => this.match(candidate, [item.candidate]));
    const existing = this.match(candidate, this.cues);
    if (existing) {
      if (existing.status === "new") return this.merge(existing, candidate, now);
      const since = now - existing.closed_at;
      const freshEvidence = candidate.lineId !== null && candidate.lineId > (existing.closedLineId ?? existing.lineId ?? 0);
      const reopen = freshEvidence && (
        // A reminder exists precisely because the first cue went unanswered.
        existing.status === "expired" ? candidate.topic.startsWith("unaddressed:") || since >= this.config.reraiseMs
          : existing.status === "dismissed" ? since >= this.config.dismissedMs && candidate.type === "risk" && candidate.priority === "high"
            : candidate.escalate && ["risk", "competitor", "buying_signal"].includes(candidate.type) && since >= this.config.reraiseMs);
      if (!reopen) return this.drop(existing.status === "dismissed" ? "dismissed" : "already_handled");
      candidate.repeat = true;
    }

    // Pacing protects a busy screen. While it is quiet, show the cue straight away.
    if (candidate.priority !== "high" && this.busy() && now - this.lastNewAt < this.config.paceMs) {
      const item = { candidate, evidenceAt: evidenceAt ?? now, heldAt: now };
      if (heldIndex >= 0) this.held[heldIndex] = item;
      else this.held.push(item);
      return { reason: "held", events: [] };
    }
    if (heldIndex >= 0) this.held.splice(heldIndex, 1);
    return this.admit(candidate, evidenceAt ?? now, now);
  }

  submitTechnical(candidate, evidenceAt, now) {
    const quote = candidate.sources[0]?.quote;
    const previewed = [...this.cues].reverse().find((cue) => cue.interim && quote && cue.sources[0]?.quote === quote
      && now - cue.at < this.config.previewMs && candidate.questionKey?.includes(cue.questionKey));
    if (previewed) {
      if (candidate.interim) return this.drop("duplicate");
      // The finished sentence replaces the half-heard one without showing the answer twice.
      Object.assign(previewed, { interim: false, what: candidate.what, topic: candidate.topic, questionKey: candidate.questionKey,
        lineId: candidate.lineId, quote: candidate.quote, updated_at: now });
      return { reason: "duplicate", events: [{ type: "cue_update", cue: previewed }] };
    }
    const existing = this.match(candidate, this.cues);
    if (existing && (existing.status === "new" || (existing.status === "dismissed" && now - existing.closed_at < this.config.dismissedMs))) {
      return this.drop("duplicate");
    }
    return this.admit(candidate, evidenceAt, now);
  }

  merge(cue, candidate, now) {
    const better = ORIGIN_RANK[candidate.origin] > ORIGIN_RANK[cue.origin];
    const escalated = PRIORITY[candidate.priority] > PRIORITY[cue.priority] || (candidate.escalate && candidate.lineId > cue.lineId);
    const sources = [...new Map([...cue.sources, ...candidate.sources].map((item) => [item.quote, item])).values()].slice(0, 3);
    // A cue that only quotes an excerpt can still gain checked wording to say.
    const worded = !cue.say && candidate.say && !candidate.replaced?.includes("say");
    const gained = sources.length > cue.sources.length || worded;
    if (!better && !escalated && !gained) return this.drop("duplicate");
    if (worded) cue.say = candidate.say;
    // Wording the verifier had to replace is a generic fallback: never let it overwrite what is already there.
    const usable = (key) => candidate[key] && !(candidate.replaced?.includes(key) && cue[key]);
    if (better) {
      // An approved-excerpt cue has no scripted line; a model rewrite may add a checked one.
      for (const key of ["title", "what", "why", "action", "say"]) if (usable(key)) cue[key] = candidate[key];
      cue.origin = candidate.origin;
      cue.confidence = Math.max(cue.confidence, candidate.confidence);
    } else if (escalated) {
      for (const key of ["title", "what", "why", "action", "say"]) if (usable(key)) cue[key] = candidate[key];
    }
    if (!cue.technical) cue.text = cue.say || cue.action;
    if (escalated) {
      cue.priority = PRIORITY[candidate.priority] > PRIORITY[cue.priority] ? candidate.priority : "high";
      cue.quote = candidate.quote || cue.quote;
      cue.lineId = candidate.lineId ?? cue.lineId;
    }
    cue.sources = sources;
    const grounding = [cue.grounding, candidate.grounding].sort((a, b) => GROUNDING_RANK[b] - GROUNDING_RANK[a])[0];
    cue.grounding = sources.length ? grounding : candidate.origin === "ai" ? "ai" : cue.grounding;
    cue.updated_at = now;
    return { cue, events: [{ type: "cue_update", cue }] };
  }

  admit(candidate, evidenceAt, now) {
    const { escalate, ...fields } = candidate;
    const cue = { ...fields, id: this.newId(), kind: candidate.kind || candidate.type,
      text: candidate.text || candidate.say || candidate.action, status: "new", at: now, updated_at: now, latency_ms: Math.max(0, now - evidenceAt) };
    this.cues.push(cue);
    this.lastNewAt = now;
    const events = [];
    // A sourced answer stays until a new question replaces it. A clarifying prompt also gives way to other real advice.
    for (const older of this.active()) {
      if (older !== cue && older.technical && cue.lineId !== null && older.lineId < cue.lineId
        && (cue.technical || (!older.sources.length && cue.priority !== "low"))) {
        events.push(...this.close(older.id, "expired", "superseded").events);
      }
    }
    events.push({ type: "suggestion", cue });
    const active = this.active();
    if (active.length > this.config.maxActive) {
      const weakest = active.filter((item) => item !== cue).sort((a, b) => score(a) - score(b))[0];
      events.push(...this.close(weakest.id, "expired", "crowded_out").events);
    }
    return { cue, events };
  }

  close(id, status, by) {
    const cue = this.cues.find((item) => item.id === id);
    if (!cue || cue.status === status) return { cue, events: [] };
    cue.status = status;
    cue.closed_at = cue.updated_at = this.now();
    cue.closed_by = by;
    cue.closedLineId = this.lastLineId ?? cue.lineId;
    return { cue, events: [{ type: "cue_update", cue }] };
  }

  /** Close cues the presenter has just acted on: they asked the question, or covered the subject. */
  resolveFromRep(line, { asked = [], responded = [], nextStep = false } = {}) {
    const events = [];
    const question = line.text.includes("?");
    for (const cue of this.active()) {
      const [prefix, subject] = cue.topic.split(":");
      let why = null;
      if (cue.say && containment(cue.say, line.text) >= 0.6) why = "said";
      else if (prefix === "gap" && asked.includes(subject)) why = "asked";
      else if ((prefix === "concern" || prefix === "unaddressed" || prefix === "history") && responded.includes(subject)) why = "responded";
      else if (cue.topic === "coach:monologue" && question) why = "asked";
      else if (cue.topic === "coach:talk-ratio" && question) why = "asked";
      else if (cue.topic === "coach:missed-discovery" && question) why = "asked";
      else if (prefix === "pain" && (asked.includes("pain") || /\bhow (?:much|often|long)\b[^?]*\?/i.test(line.text))) why = "asked";
      else if ((cue.topic === "buying:proposal" || cue.topic === "action:wrap-up") && nextStep) why = "covered";
      // A new line in reply to an excerpt counts when it uses that excerpt's wording.
      else if (prefix === "answer" && cue.sources.some((source) => containment(source.quote, line.text) >= 0.5)) why = "answered";
      if (why) events.push(...this.close(cue.id, "addressed", why).events);
    }
    this.held = this.held.filter(({ candidate }) => {
      const [prefix, subject] = candidate.topic.split(":");
      return !(prefix === "gap" && asked.includes(subject)) && !(prefix === "concern" && responded.includes(subject));
    });
    return events;
  }

  resolveTopics(match, by) {
    this.held = this.held.filter(({ candidate }) => !match(candidate.topic));
    return this.active().filter((cue) => match(cue.topic)).flatMap((cue) => this.close(cue.id, "addressed", by).events);
  }

  /** Release held cues and retire old ones. */
  tick() {
    const now = this.now();
    const events = [];
    for (const cue of this.active()) {
      const ttl = cue.topic.startsWith("coach:") ? 45_000 : TTL[cue.priority];
      if (now - cue.updated_at > ttl) events.push(...this.close(cue.id, "expired", "timeout").events);
    }
    this.held = this.held.filter((item) => {
      if (now - item.heldAt <= this.config.holdMs && now - item.evidenceAt <= this.config.staleMs) return true; // old evidence is not shown late
      this.drop("stale");
      return false;
    });
    if (this.held.length && (!this.busy() || now - this.lastNewAt >= this.config.paceMs)) {
      this.held.sort((a, b) => score(b.candidate) - score(a.candidate));
      const { candidate, evidenceAt } = this.held.shift();
      events.push(...this.admit(candidate, evidenceAt, now).events);
    }
    return events;
  }

  /** The one cue to act on now: the latest moment that matters, not the oldest strong one. */
  primary() {
    const now = this.now();
    const active = this.active();
    // Low-priority reminders only lead when nothing else is open.
    const worth = active.filter((cue) => cue.priority !== "low");
    let next = (worth.length ? worth : active).sort((a, b) => b.at - a.at || score(b) - score(a))[0] || null;
    const current = active.find((cue) => cue.id === this.primaryId);
    // Give the cue on screen time to be read: longer when the newcomer is less urgent. A new answer never waits,
    // because the client is waiting for it.
    if (current && next && next !== current && !next.technical && (current.priority !== "low" || next.priority === "low")) {
      const dwell = PRIORITY[current.priority] > PRIORITY[next.priority] ? this.config.stickMs * 2 : this.config.stickMs;
      if (PRIORITY[next.priority] <= PRIORITY[current.priority] && now - this.primarySince < dwell) next = current;
    }
    if ((next?.id || null) !== this.primaryId) {
      this.primaryId = next?.id || null;
      this.primarySince = now;
    }
    return next;
  }

  queue() {
    const top = this.primary();
    return [top, ...this.active().filter((cue) => cue !== top).sort((a, b) => score(b) - score(a))].filter(Boolean);
  }
}
