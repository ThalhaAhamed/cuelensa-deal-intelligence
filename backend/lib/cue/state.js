// Conversation memory for one call. Everything here is derived from transcript lines (and past meetings),
// so it can be rebuilt at any time, for example after the presenter is re-identified.
import { CONCERN_TOPIC, SLOTS } from "./facts.js";
import { clip, similarity, wordCount } from "./text.js";

export const STAGES = ["opening", "discovery", "solution", "evaluation", "negotiation", "closing"];
export const CONCERN_LABEL = { price: "price", timing: "timing", security: "security", integration: "integration",
  dissatisfaction: "dissatisfaction", switching: "switching effort", authority: "approval", hesitation: "hesitation" };
const TALK_WINDOW_WORDS = 400;
// The numbers in a statement, so a changed value ("five seconds" to "two") is told apart from a rewording.
const figures = (text) => (String(text).toLowerCase().match(/\d+(?:[.,]\d+)?|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|fifty|hundred)\b/g) || []).join(",");
const VERIFY_PROMISE =/\b(?:confirm|check|get back|follow up)\b/i;
// A product or system name: capitalised in the middle of a sentence, such as "NetSuite".
const names = (text) => (String(text).match(/(?<=[a-z0-9,;] )[A-Z][A-Za-z0-9]{2,}/g) || []).map((word) => word.toLowerCase());
const namesSame = (quote, reply) => {
  const said = ` ${String(reply).toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  return names(quote).some((word) => said.includes(` ${word} `));
};

export class CallState {
  constructor({ client = {}, kb = null } = {}) {
    this.stage = "opening";
    this.slots = Object.fromEntries(Object.keys(SLOTS).map((slot) => [slot, { status: "missing", quote: "", lineId: null }]));
    this.concerns = new Map();
    this.requirements = [];
    this.competitors = new Map();
    this.buying = [];
    this.promises = [];
    this.turns = []; // { role, words, lineId }
    this.clientTurns = 0;
    this.repTurns = 0;
    this.repStreakWords = 0;
    this.lastPain = null;
    this.wrapping = false;
    this.nextStepDiscussed = false;
    this.goals = (kb?.goals_for_call || []).slice(0, 5);
    const profile = client.profile || {};
    this.history = {
      objections: (profile.open_objections || []).slice(0, 6),
      commitments: (client.commitments || []).filter((item) => item.status === "open").slice(-6)
        .map(({ id, text, due, owner }) => ({ id, text, due, owner })),
    };
  }

  advance(stage) {
    if (STAGES.indexOf(stage) > STAGES.indexOf(this.stage)) this.stage = stage;
  }

  get repIdentified() { return this.repTurns > 0; }

  /** Share of recent words spoken by the presenter. */
  talk() {
    let rep = 0;
    let client = 0;
    for (let i = this.turns.length - 1; i >= 0 && rep + client < TALK_WINDOW_WORDS; i--) {
      if (this.turns[i].role === "rep") rep += this.turns[i].words;
      else if (this.turns[i].role === "client") client += this.turns[i].words;
    }
    return { rep, client, total: rep + client, repShare: rep + client ? rep / (rep + client) : 0 };
  }

  missingSlots() {
    return Object.entries(this.slots).filter(([, slot]) => slot.status !== "captured").map(([key]) => key);
  }

  openConcerns() {
    return [...this.concerns.values()].filter((item) => item.status !== "resolved");
  }

  capture(slot, quote, lineId) {
    const entry = this.slots[slot];
    if (!entry) return false;
    const fresh = entry.status !== "captured";
    this.slots[slot] = { status: "captured", quote: clip(quote, 180), lineId };
    return fresh;
  }

  raiseConcern(category, line) {
    const existing = this.concerns.get(category);
    if (existing) {
      existing.count++;
      // Raising it again after we responded means it is not settled.
      existing.reraised = existing.status !== "open";
      Object.assign(existing, { status: "open", quote: clip(line.text, 180), lineId: line.id, repTurnsSince: 0, clientTurnsSince: 0,
        respondedLine: undefined });
      return existing;
    }
    const fromHistory = this.history.objections.some((text) => CONCERN_TOPIC[category].test(text));
    const concern = { key: category, label: CONCERN_LABEL[category], status: "open", quote: clip(line.text, 180), lineId: line.id,
      count: 1, reraised: false, fromHistory, repTurnsSince: 0, clientTurnsSince: 0 };
    this.concerns.set(category, concern);
    return concern;
  }

  setConcern(key, status) {
    const concern = this.concerns.get(key);
    if (!concern || concern.status === status) return false;
    concern.status = status;
    return true;
  }

  /** Apply what one line revealed. Returns the changes the engine needs to act on. */
  apply(line, facts) {
    const changes = { newSlots: [], concerns: [], respondedConcerns: [], resolvedConcerns: [] };
    const words = wordCount(line.text);
    if (line.role === "rep" || line.role === "client") this.turns.push({ role: line.role, words, lineId: line.id });
    if (facts.wrapUp) this.wrapping = true;

    if (line.role === "rep") {
      this.repTurns++;
      this.repStreakWords = facts.isQuestion && words < 60 ? 0 : this.repStreakWords + words;
      for (const slot of facts.asked) if (this.slots[slot].status === "missing") this.slots[slot].status = "asked";
      for (const concern of this.concerns.values()) {
        if (concern.status !== "open") continue;
        concern.repTurnsSince++;
        // Responding means talking about the concern, naming what they named, or straight away probing it or
        // promising to verify it.
        const immediate = concern.repTurnsSince === 1 && concern.clientTurnsSince === 0;
        if (CONCERN_TOPIC[concern.key].test(line.text) || namesSame(concern.quote, line.text)
          || (immediate && ((facts.isQuestion && !facts.pitch) || VERIFY_PROMISE.test(facts.promise || "")))) {
          concern.status = "addressed";
          concern.respondedLine = line.id;
          changes.respondedConcerns.push(concern.key);
        }
      }
      // "Got it" is not moving the conversation on; count only turns that say something.
      if (this.lastPain && words >= 6) this.lastPain.repTurnsSince++;
      if (facts.promise) this.promises.push({ text: clip(facts.promise, 140), lineId: line.id });
      if (facts.pitch && words > 15) this.advance("solution");
      if (facts.nextStep) this.nextStepDiscussed = true;
      return changes;
    }

    if (line.role !== "client") return changes;
    this.clientTurns++;
    this.repStreakWords = 0;
    for (const concern of this.concerns.values()) concern.clientTurnsSince++;
    if (facts.accepts && !facts.concerns.length) {
      // Acceptance settles the concern we most recently responded to.
      // When the line names a topic ("That works for security"), settle that one; otherwise the latest response.
      const addressed = [...this.concerns.values()].filter((item) => item.status === "addressed")
        .sort((a, b) => (b.respondedLine ?? b.lineId) - (a.respondedLine ?? a.lineId));
      const settled = addressed.find((item) => CONCERN_TOPIC[item.key].test(line.text)) || addressed[0];
      if (settled) {
        settled.status = "resolved";
        changes.resolvedConcerns.push(settled.key);
      }
    }
    for (const [slot, quote] of Object.entries(facts.captured)) {
      if (this.capture(slot, line.text, line.id)) changes.newSlots.push(slot);
    }
    if (facts.pain) {
      this.lastPain = { quote: clip(line.text, 180), lineId: line.id, probed: false, repTurnsSince: 0 };
      if (this.capture("pain", line.text, line.id)) changes.newSlots.push("pain");
      this.advance("discovery");
    }
    for (const { category } of facts.concerns) changes.concerns.push(this.raiseConcern(category, line));
    if (facts.requirement) {
      const similar = this.requirements.find((item) => similarity(item.text, line.text) > 0.6);
      if (!similar) this.requirements.push({ text: clip(line.text, 180), lineId: line.id });
      else if (figures(similar.text) !== figures(line.text)) Object.assign(similar, { text: clip(line.text, 180), lineId: line.id }); // the client changed a value: keep the latest
      if (this.capture("requirements", line.text, line.id)) changes.newSlots.push("requirements");
    }
    for (const { name, mode } of facts.competitors) {
      const key = (name || "unnamed alternative").toLowerCase();
      this.competitors.set(key, { name: name || "another option", mode, quote: clip(line.text, 180), lineId: line.id });
    }
    for (const { kind } of facts.buying) this.buying.push({ kind, quote: clip(line.text, 180), lineId: line.id });

    if (Object.keys(facts.captured).length) this.advance("discovery");
    if (facts.competitors.length || facts.concerns.some((item) => item.category === "security") ||
      facts.buying.some((item) => ["pricing", "rollout", "pilot"].includes(item.kind))) this.advance("evaluation");
    if (this.concerns.has("price") && this.buying.some((item) => ["pricing", "proposal"].includes(item.kind))) this.advance("negotiation");
    if (facts.wrapUp || facts.buying.some((item) => item.kind === "proposal")) this.advance("closing");
    return changes;
  }

  /** The single most useful move right now, in words. */
  nextMove() {
    const open = this.openConcerns().find((item) => item.status === "open");
    if (open) return `Respond to the ${open.label} concern`;
    if (this.wrapping) return "Agree an owner and a date for the next step";
    const missing = this.missingSlots().filter((slot) => this.slots[slot].status === "missing");
    const interested = this.buying.some((item) => ["demo", "pilot", "proposal", "pricing", "rollout"].includes(item.kind));
    if (interested && missing.includes("decision_makers")) return "Confirm who decides before proposing anything";
    if (this.stage === "closing" || this.stage === "negotiation") {
      return this.openConcerns().length ? "Check the remaining concerns are settled" : "Agree an owner and a date for the next step";
    }
    if (missing.length && (this.stage === "opening" || this.stage === "discovery")) return `Learn their ${SLOTS[missing[0]]}`;
    if (interested && this.slots.requirements.status === "captured") {
      return this.buying.some((item) => item.kind === "pilot") ? "Scope the pilot and its success criteria" : "Offer a focused demo or pilot";
    }
    return missing.length ? `Learn their ${SLOTS[missing[0]]}` : "Summarize and propose a next step";
  }

  snapshot() {
    const talk = this.talk();
    return {
      stage: this.stage,
      next_move: this.nextMove(),
      discovery: Object.entries(this.slots).map(([key, slot]) => ({ key, label: SLOTS[key], status: slot.status, quote: slot.quote })),
      concerns: [...this.concerns.values()].map(({ key, label, status, quote, count, fromHistory }) => ({ key, label, status, quote, count, fromHistory })),
      requirements: this.requirements.slice(-10).map((item) => item.text),
      competitors: [...this.competitors.values()].map(({ name, mode, quote }) => ({ name, mode, quote })),
      buying_signals: [...new Set(this.buying.map((item) => item.kind))],
      promises: this.promises.slice(-6).map((item) => item.text),
      previous: this.history,
      talk: { rep_share: Math.round(talk.repShare * 100), words: talk.total },
      rep_identified: this.repIdentified,
    };
  }
}
