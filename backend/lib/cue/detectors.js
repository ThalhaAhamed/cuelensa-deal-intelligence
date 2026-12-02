// Rule-based cues. They run on every line without a model, so help arrives immediately and keeps arriving when the
// model is slow or switched off. Wording here is limited to questions and process advice: no product claims.
import { createHash } from "node:crypto";
import { SLOTS } from "./facts.js";
import { findTechnicalSource, latestClientQuestion, normalizeTechnicalTerms } from "../technical-sources.js";
import { toSource } from "./knowledge.js";
import { clip, similarity, slug, wordCount } from "./text.js";
import { websiteCallCue, websiteDiscussionTopic } from "../website-context.js";

export const MONOLOGUE_WORDS = Number(process.env.MIA_CUE_MONOLOGUE_WORDS || 110);
const GAP_SPACING_TURNS = 4;
const GAP_SPACING_MS = 60_000;

const CONCERN = {
  price: ["Price concern", "Unresolved price concerns tend to stall a deal late.", "Acknowledge it, then learn what they are comparing against.",
    "That's fair to raise. What are you comparing it against, and what is the current problem costing you each month?"],
  timing: ["Timing pushback", "Without a reason to act now, this can quietly slip.", "Find the cost of waiting and any date that matters.",
    "Understood. What happens if this stays as it is for another two quarters, and who feels it most?"],
  security: ["Security concern", "Security review can block approval if it surfaces late.", "Capture the exact controls needed. Promise to verify, not to comply.",
    "Which specific controls or residency rules do you need, and who runs your security review?"],
  integration: ["Integration worry", "An unproven integration is a common reason to stop a pilot.", "Pin down systems and data before saying anything about support.",
    "Which systems and which fields would need to connect, and what must happen automatically?"],
  dissatisfaction: ["Dissatisfaction surfaced", "Frustration is a strong reason to change, if it is heard properly.", "Acknowledge it and get a concrete recent example.",
    "That sounds frustrating. Can you walk me through the last time it happened and what it affected?"],
  switching: ["Switching effort", "The effort of moving can outweigh the benefit in their mind.", "Learn what moving would involve for them.",
    "What would make a change feel risky: data migration, training, or timing around your current contract?"],
  authority: ["Others need to approve", "A deal stalls when an approver has not been heard.", "Map who decides and what they care about.",
    "Who else needs to weigh in, and what will matter most to them?"],
  hesitation: ["Hesitation", "Hesitation left unspoken usually becomes a silent no.", "Name it and ask what would build confidence.",
    "It sounds like something is giving you pause. What would you need to see to feel confident?"],
};

const BUYING = {
  budget_available: ["Budget is available", "Approved budget means this can move now.", "Learn how it is structured and when it must be committed.",
    "Good to know. How is that budget set up, and by when does it need to be committed?", "medium"],
  proposal: ["Ready for next steps", "They are signalling readiness to move forward.", "Agree the next step, owner and date now.",
    "Shall we agree the next step now? What would you need in a proposal, and who should receive it?", "high"],
  pilot: ["Open to a pilot", "A scoped pilot is a concrete path to a decision.", "Agree scope, success criteria and a start date.",
    "Let's define the pilot: which team would run it, and what result would make it a clear yes?", "high"],
  pricing: ["Asking about price", "Pricing questions show active evaluation.", "Quote only approved pricing. Confirm scope first.",
    "Happy to cover pricing. So I quote it accurately, how many people would use it and what is in the first phase?", "high"],
  urgency: ["Time pressure", "A real deadline shapes the whole plan.", "Confirm the date and plan backwards from it.",
    "What happens if it isn't in place by then, and what has to be decided first?", "high"],
  rollout: ["Planning the rollout", "Rollout questions mean they are picturing using it.", "Get their target date before describing timelines.",
    "What date are you working towards, and who would be involved in getting set up?", "medium"],
  demo: ["Wants to see it", "A focused demo now builds momentum.", "Agree which workflow to show and who should attend.",
    "Absolutely. Which workflow should the demo focus on, and who else should see it?", "medium"],
  positive: ["Positive reaction", "Momentum is highest right after interest is voiced.", "Anchor the value in their own words.",
    "What would that change for your team if it were in place next quarter?", "medium"],
};

const GAPS = {
  pain: ["Without a clear problem there is nothing to solve or justify.", "What is the biggest thing slowing your team down with this today?"],
  current_solution: ["Knowing today's setup shows what you must replace or fit around.", "How are you handling this today, and where does it fall short?"],
  requirements: ["Unstated requirements surface later as objections.", "What would a solution absolutely need to do for you?"],
  timeline: ["Without a date the deal has no momentum.", "When would you want this working, and what is driving that date?"],
  decision_makers: ["A missing approver is a late-stage surprise.", "Who else is involved in deciding, and how does approval work on your side?"],
  budget: ["Fit and scope depend on what they can spend.", "Have you set a budget or range for solving this?"],
  success_criteria: ["Agreed success measures make the decision easier.", "Six months from now, how would you know this worked?"],
};

/** The same question in other wrapping ("Sure. How do…") has the same key; a new question does not. */
export const questionKey = (text) => normalizeTechnicalTerms(text || "").replace(/^(?:(?:sure|so|okay|right|yes)[,.!\s]+)+/i, "")
  .toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
const digest = (value) => createHash("sha1").update(value).digest("hex").slice(0, 10);
const DEFAULT_PROBE = "Which part is most important for your workflow? I’ll verify the details.";

/** A verbatim approved sentence for a technical question. It is private until the presenter reveals it. */
export function answerCue(line, answer, knowledge, extra = {}) {
  const source = answer.sources[0];
  const key = questionKey(answer.question);
  // The source is part of the topic: the same question answered from another document is a new answer.
  return rule(line, { topic: `answer:${digest(`${key}|${source.quote}`)}`, questionKey: key, type: "action", kind: "solution",
    title: "Technical source available", what: answer.question, why: "A precise, sourced answer builds trust and avoids over-promising.",
    action: "Answer from the approved excerpt. Don't go beyond it.", say: "", text: source.quote, priority: "high", confidence: 0.9,
    origin: "document", grounding: "verified", technical: true, exclusive: true,
    sources: [{ ...source, evidence_id: knowledge.chunkFor(source)?.id, trust: "verified" }], ...extra });
}

/**
 * A technical question is answered from an approved source, or turned into a clarifying question. It owns the line:
 * nothing generated is shown beside it. A question credited to the rep only counts when a source answers it.
 */
export function technicalCue({ line, recent, knowledge, client }) {
  const asked = latestClientQuestion([line], recent);
  if (!asked) return null;
  const answer = findTechnicalSource(client, [line], recent, asked);
  if (answer) return answerCue(line, answer, knowledge);
  if (asked.fromRep) return null;
  const key = questionKey(asked.question);
  return rule(line, { topic: `clarify:${digest(key)}`, questionKey: key, type: "action", kind: "question", title: "Clarify before answering",
    what: asked.question, why: "No approved source answers this. A guess can become a broken promise.",
    action: "Clarify the need and commit to a verified answer.", say: asked.facet?.probe || DEFAULT_PROBE, priority: "high",
    confidence: 0.85, technical: true, exclusive: true });
}

const heard = (line) => `${line.speaker} said: “${clip(line.text, 110)}”`;
const rule = (line, fields) => ({ origin: "rule", grounding: "playbook", confidence: 0.7, sources: [],
  quote: line ? clip(line.text, 220) : "", lineId: line?.id ?? null, priority: "medium", ...fields });

const sourcesFor = (knowledge, query, options) => knowledge.search(query, { limit: 1, ...options }).map(toSource);
const groundingOf = (sources) => sources.some((item) => item.trust === "verified") ? "verified"
  : sources.some((item) => item.trust === "website") ? "website" : sources.length ? "client_record" : "playbook";

function competitorCue(line, competitor, knowledge) {
  if (!competitor.name) {
    return rule(line, { topic: "competitor:unnamed", type: "competitor", title: "Other options in play", what: heard(line),
      why: "You are being compared. Their criteria decide it.", action: "Learn who and what the criteria are.",
      say: "Who else are you looking at, and what will you use to compare us?", priority: "medium", confidence: 0.75 });
  }
  const evidence = knowledge.comparison(competitor.name);
  const using = competitor.mode === "using";
  return rule(line, { topic: `competitor:${competitor.name.toLowerCase()}`, type: "competitor",
    title: clip(using ? `Using ${competitor.name} today` : `${competitor.name} mentioned`, 60), what: heard(line),
    why: using ? "The incumbent is what you have to beat, including the effort to switch." : "A live alternative shapes how they judge you.",
    action: evidence.length ? "Check the approved excerpt before comparing. Ask what matters most first."
      : "No approved comparison on file. Don't claim differences; learn their criteria.",
    say: using ? `What works well with ${competitor.name} today, and what would you change?`
      : `What are you hoping ${competitor.name} does well, and where would you want something different?`,
    priority: "high", confidence: 0.8, sources: evidence.map(toSource), grounding: evidence.length ? "verified" : "playbook" });
}

/** Cues prompted by one client line, strongest first. */
function clientCues({ line, recent, facts, changes, state, knowledge, client }) {
  const cues = [];
  const topic = (client.coaching_topics || []).find((item) => (item.phrases || [])
    .some((phrase) => line.text.toLowerCase().includes(phrase.toLowerCase())));
  if (topic) {
    cues.push(rule(line, { topic: `playbook:${slug(topic.title)}`, type: topic.type === "objection" || topic.type === "risk" ? "risk" : "requirement",
      title: clip(topic.title, 60), what: heard(line), why: clip(topic.summary, 150), action: "Ask the playbook question for this account.",
      say: clip(topic.question, 240), priority: "high", confidence: 0.95, origin: "playbook", exclusive: true }));
  }

  const technical = technicalCue({ line, recent, knowledge, client });
  if (technical) cues.push(technical);

  for (const concern of changes.concerns) {
    const [title, why, action, say] = CONCERN[concern.key];
    const earlier = concern.fromHistory ? " It also came up in an earlier meeting." : "";
    cues.push(rule(line, { topic: `concern:${concern.key}`, type: "risk", title: concern.reraised ? `${title} again` : title,
      what: heard(line) + earlier, why: concern.reraised ? "Your earlier response did not settle it." : why,
      action: concern.reraised ? "Don't repeat the last answer. Ask what is still missing." : action,
      say: concern.reraised ? `I don't think I fully addressed this. What is still missing for you on ${concern.label}?` : say,
      priority: ["price", "security", "dissatisfaction"].includes(concern.key) || concern.reraised ? "high" : "medium",
      confidence: 0.8, escalate: concern.count > 1 }));
  }

  for (const competitor of facts.competitors) cues.push(competitorCue(line, competitor, knowledge));

  const order = Object.keys(BUYING);
  const buying = [...facts.buying].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0];
  if (buying) {
    let [title, why, action, say, priority] = BUYING[buying.kind];
    if (["proposal", "pilot", "pricing"].includes(buying.kind) && state.slots.decision_makers.status !== "captured") {
      action = `${action} Decision-makers are still unknown.`;
    }
    // A pricing question next to a price complaint is the same moment: the concern cue covers it.
    if (!(buying.kind === "pricing" && changes.concerns.some((item) => item.key === "price"))) {
      const priceSheet = buying.kind === "pricing" ? sourcesFor(knowledge, `price pricing per month plan ${line.text}`, { trust: "verified" }) : [];
      cues.push(rule(line, { topic: `buying:${buying.kind}`, type: "buying_signal", title, what: heard(line), why, action, say, priority,
        confidence: 0.75, sources: priceSheet, grounding: priceSheet.length ? "verified" : "playbook" }));
    }
  }

  if (facts.requirement) {
    const sources = sourcesFor(knowledge, line.text, { trust: "verified" });
    cues.push(rule(line, { topic: `requirement:${slug(line.text)}`, type: "requirement", title: "Requirement stated", what: heard(line),
      why: "Requirements decide fit. A vague one comes back as an objection.",
      action: sources.length ? "Check the approved excerpt covers it, then confirm the detail." : "Capture it and offer to verify support.",
      say: "So I get this right: what does that need to do day to day, and is it essential for the first phase?",
      confidence: 0.65, sources, grounding: groundingOf(sources) }));
  } else if (facts.isQuestion && !technical && !facts.buying.length && !facts.concerns.length
    && /\b(?:api|sso|saml|integrat\w+|support|security|encrypt\w+|export|import|webhooks?|offline|mobile)\b/i.test(line.text)) {
    cues.push(rule(line, { topic: `verify:${slug(line.text)}`, technical: true, type: "action", title: "Confirm before answering", what: heard(line),
      why: "No approved source covers this. A guess can become a broken promise.", action: "Clarify the need and commit to a verified answer.",
      say: "Good question. I want to be accurate, so I'll confirm it. What exactly does it need to work with on your side?",
      priority: "high", confidence: 0.75 }));
  }

  if (facts.expansion) {
    const sources = sourcesFor(knowledge, line.text, { kinds: ["approved_doc", "offering", "product_docs"] });
    cues.push(rule(line, { topic: "opportunity:expansion", type: "opportunity", title: "Expansion opportunity", what: heard(line),
      why: "Growth plans can widen the scope and value of this deal.", action: "Explore what changes for them and who owns it.",
      say: "You mentioned that change. How will it affect what your team needs over the next year?", confidence: 0.7,
      sources, grounding: groundingOf(sources) }));
  }
  if (facts.wish) {
    cues.push(rule(line, { topic: `opportunity:${slug(line.text)}`, type: "opportunity", title: "Unmet wish", what: heard(line),
      why: "A stated wish is a need nobody has covered yet.", action: "Dig into the outcome behind it.",
      say: "Tell me more about that. What would it let your team do that it can't today?", confidence: 0.65 }));
  }
  if (facts.pain) {
    const sources = sourcesFor(knowledge, line.text, { kinds: ["approved_doc", "offering", "product_docs"] });
    cues.push(rule(line, { topic: `pain:${slug(line.text)}`, type: "opportunity", title: "Quantify the pain", what: heard(line),
      why: "A measured cost is what justifies the purchase.",
      action: sources.length ? "Quantify it, then connect it to the source shown." : "Quantify time, money and who is affected.",
      say: "How much time or money does that cost in a typical week, and who feels it most?", confidence: 0.7,
      sources, grounding: groundingOf(sources) }));
  }
  if (!cues.length && websiteDiscussionTopic(client, line.text)) {
    const web = websiteCallCue(client, [line]);
    if (web) {
      cues.push(rule(line, { topic: `website:${slug(web.title)}`, type: "opportunity", title: web.title, what: heard(line),
        why: "Their public site gives a concrete angle to explore.", action: "Ask, and treat the website as their claim, not ours.",
        say: web.text, confidence: 0.65, grounding: "website",
        sources: web.sources.map((source) => ({ ...source, trust: "website" })) }));
    }
  }
  return cues;
}

/** Coaching and gap cues that depend on the shape of the conversation rather than one phrase. */
function flowCues({ line, facts, state, clock }) {
  const cues = [];
  if (line.role === "rep") {
    if (state.repIdentified && state.clientTurns > 0 && state.repStreakWords >= MONOLOGUE_WORDS) {
      cues.push(rule(line, { topic: "coach:monologue", type: "coaching", title: "Pause and ask",
        what: `About ${Math.round(state.repStreakWords / 10) * 10} words without the client speaking.`,
        why: "Long explanations lose attention and hide objections.", action: "Stop here and hand it back with a question.",
        say: "Let me pause there. How does that compare with how you work today?", priority: "high", confidence: 0.9 }));
    }
    const talk = state.talk();
    if (state.clientTurns > 1 && talk.total >= 220 && talk.repShare > 0.7) {
      cues.push(rule(line, { topic: "coach:talk-ratio", type: "coaching", title: "You're doing most of the talking",
        what: `You have ${Math.round(talk.repShare * 100)}% of the last ${talk.total} words.`,
        why: "Discovery works when the client talks more than you.", action: "Ask an open question and let the silence work.",
        say: "I've covered a lot. What's your reaction so far?", confidence: 0.85 }));
    }
    const pain = state.lastPain;
    // The presenter moved on to describing the product straight after a pain, without asking about it.
    if (pain && !pain.probed) {
      if (facts.isQuestion) { if (facts.asked.includes("pain") || similarity(line.text, pain.quote) > 0.1) pain.probed = true; } // "Can you hear me?" is not a probe
      else if (facts.pitch && wordCount(line.text) >= 20 && pain.repTurnsSince === 1) {
        pain.probed = true;
        cues.push(rule(line, { topic: "coach:missed-discovery", type: "coaching", title: "Go back to their problem",
          what: `You moved on after: “${clip(pain.quote, 100)}”`, why: "Pitching before measuring the pain weakens the case.",
          action: "Return to it and quantify it.",
          say: "Before I go further, how often does the problem you described happen, and what does it cost you?",
          confidence: 0.75 }));
      }
    }
  }

  // An open concern that the conversation has walked past.
  for (const concern of state.openConcerns()) {
    // One reminder each time it is raised.
    if (concern.status !== "open" || concern.repTurnsSince < 3 || concern.remindedLine === concern.lineId) continue;
    const [, why, , say] = CONCERN[concern.key];
    cues.push(rule(null, { topic: `unaddressed:${concern.key}`, type: "risk", title: `Unanswered: ${concern.label}`,
      what: `Raised earlier and not yet answered: “${clip(concern.quote, 100)}”`, why,
      action: "Come back to it before moving on.", say, priority: "high", confidence: 0.8, lineId: line.id, quote: concern.quote }));
    break;
  }

  // History is worth raising once, early, after the conversation has started.
  if (state.clientTurns >= 2 && state.repTurns >= 1) {
    const objection = state.history.objections[0];
    if (objection && !clock.historyObjection) {
      cues.push(rule(null, { topic: "history:objection", type: "risk", title: "Open from last time",
        what: clip(`An earlier meeting left this open: ${objection}`, 150), why: "Unresolved objections resurface at decision time.",
        action: "Check where it stands.", say: clip(`Last time this was still open: ${objection}. Where does it stand now?`, 240),
        confidence: 0.8, origin: "history", grounding: "client_record", lineId: line.id,
        sources: [{ id: "history", name: "Past meetings: open objection", quote: objection, trust: "record" }] }));
    } else {
      const promise = state.history.commitments.find((item) => item.owner !== "client");
      if (promise && !clock.historyCommitment) {
        cues.push(rule(null, { topic: "history:commitment", type: "action", title: "Close the loop on a promise",
          what: clip(`Open follow-up from us: ${promise.text}`, 150), why: "Kept promises build trust; forgotten ones cost it.",
          action: "Report on it or give a new date.", say: clip(`I want to close the loop on this: ${promise.text}. Here is where it stands.`, 240),
          confidence: 0.8, origin: "history", grounding: "client_record", lineId: line.id,
          sources: [{ id: promise.id, name: "Open follow-up", quote: promise.text, trust: "record" }] }));
      }
    }
  }

  const missing = state.missingSlots().filter((slot) => state.slots[slot].status === "missing");
  const ready = state.clientTurns >= 4 && state.clientTurns - clock.lastGapTurn >= GAP_SPACING_TURNS && clock.now - clock.lastGapAt >= GAP_SPACING_MS;
  if (ready && missing.length && line.role === "client" && !state.wrapping) {
    const early = ["pain", "current_solution", "requirements", "timeline", "decision_makers", "budget", "success_criteria"];
    const late = ["decision_makers", "timeline", "budget", "success_criteria", "requirements", "current_solution", "pain"];
    const order = ["evaluation", "negotiation", "closing"].includes(state.stage) ? late : early;
    const slot = order.find((key) => missing.includes(key) && !clock.gapsShown.has(key));
    if (slot) {
      const [why, say] = GAPS[slot];
      cues.push(rule(null, { topic: `gap:${slot}`, type: "requirement", title: `Still unknown: ${SLOTS[slot]}`,
        what: `Nothing captured yet about their ${SLOTS[slot]}.`, why, action: "Ask at the next natural pause.", say,
        priority: "low", confidence: 0.7, lineId: line.id, gap: slot }));
    }
  }

  if (facts.wrapUp) {
    const open = state.openConcerns().map((item) => item.label);
    const unknown = state.missingSlots().slice(0, 3).map((slot) => SLOTS[slot]);
    cues.push(rule(line, { topic: "action:wrap-up", type: "action", title: "Before you wrap up",
      what: clip([open.length && `Open concerns: ${open.join(", ")}`, unknown.length && `Still unknown: ${unknown.join(", ")}`].filter(Boolean).join(". ") || "The call is ending.", 180),
      why: "A call without a dated next step usually stalls.", action: "Agree one next step, an owner and a date.",
      say: open.length ? `Before we finish, is ${open[0]} something we need to resolve first? Then let's agree the next step and date.`
        : "Before we finish, can we agree the next step, who owns it and a date?",
      priority: "high", confidence: 0.9 }));
  }
  return cues;
}

/** All rule cues for a line. At most the strongest line cue (plus a competitor) to keep the screen quiet. */
export function detect(context) {
  const { line, facts } = context;
  // Live transcription can credit a client's question to the presenter when turns change quickly.
  const misattributed = line.role === "rep" ? technicalCue(context) : null;
  const fromLine = line.role === "client" ? clientCues(context) : misattributed ? [misattributed] : [];
  const picked = [];
  if (fromLine.length) {
    picked.push(fromLine[0]);
    if (!fromLine[0].exclusive) {
      const second = fromLine.slice(1).find((cue) => cue.type !== fromLine[0].type && (cue.type === "competitor" || cue.type === "buying_signal"));
      if (second) picked.push(second);
    }
  }
  // A document answer or playbook question owns the moment; flow cues wait for the next line.
  if (picked[0]?.exclusive) return picked;
  return picked.concat(flowCues(context).filter((cue) => facts.wrapUp || !picked.length || cue.type === "coaching" || cue.topic.startsWith("unaddressed:")));
}
