// Checks model output before the presenter sees it. A cue must be anchored to something actually said, and
// wording that states a price, a number, a capability, a customer result or a competitor fact needs evidence.
// These are pattern checks: they cut the risk of invented claims but cannot prove a sentence true.
import { toSource } from "./knowledge.js";
import { clip, containment, normalize, tokens } from "./text.js";

export const CUE_TYPES = ["opportunity", "risk", "buying_signal", "coaching", "requirement", "competitor", "action"];
export const SAFE_SAY = {
  risk: "That's a fair point. What would you need to see to feel comfortable?",
  opportunity: "Tell me more about how that affects your team today?",
  competitor: "What matters most to you as you compare your options?",
  buying_signal: "What would you need from us to take the next step?",
  coaching: "What's your reaction so far?",
  requirement: "Let me confirm the exact detail and come back to you. What would it need to do for you?",
  action: "Let me confirm the exact detail and come back to you. What matters most to you there?",
};
const SAFE_ACTION = "Ask what they need. Claim only what you can verify.";

const NUMBER_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety|hundred";
const FIGURES = new RegExp(`(?:[$€£₹]\\s?\\d[\\d,.]*(?:\\s?(?:k|m|bn|thousand|million)\\b)?|\\b\\d[\\d,.]*\\s?(?:%|percent\\b|x\\b|k\\b|dollars?\\b|usd\\b|eur\\b|euros?\\b|rupees?\\b|inr\\b|lakhs?\\b|crores?\\b|seats?\\b|users?\\b|days?\\b|weeks?\\b|months?\\b|years?\\b|hours?\\b)|\\b\\d+[- ](?:day|week|month|year|hour)\\b|\\b(?:${NUMBER_WORDS})[- ](?:percent|dollars?|days?|weeks?|months?|quarters?)\\b|\\bpayback\\b[^.?!]{0,30})`, "gi");
const digits = (value) => normalize(value).replace(/(\d)\s+(?=\d)/g, "$1").match(/\d+|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety|hundred)\b/g) || [];

const QUANTITY = new RegExp(`([$€£₹])?\\s?(\\d+|\\b(?:${NUMBER_WORDS})\\b)(?:\\s?(%|percent|dollars?|usd|eur|euros?|rupees?|inr|lakhs?|crores?|seats?|users?|days?|weeks?|months?|quarters?|years?|hours?|minutes?|seconds?|thousand|million|bn|k|m|x)(?!\\p{L}))?`, "giu");
const SAME_UNIT = { "%": "percent", "$": "usd", dollar: "usd", "€": "eur", euro: "eur", "£": "gbp", "₹": "inr", rupee: "inr",
  seat: "user", thousand: "k", million: "m" };
const unitName = (unit = "") => {
  const one = unit.toLowerCase().replace(/(?<=..)s$/, "");
  return SAME_UNIT[one] || one;
};
const quantities = (value) => [...normalize(value).replace(/(\d)\s+(?=\d)/g, "$1").matchAll(QUANTITY)]
  .map(([, currency, number, unit]) => ({ number, unit: [unitName(currency), unitName(unit)].filter(Boolean).join(" ") }));

/** First figure in `text` that appears nowhere in the allowed material, or appears there only with another unit. */
export function unsupportedFigure(text, allowed) {
  const known = new Set(digits(allowed));
  const stated = quantities(allowed);
  for (const match of String(text || "").matchAll(FIGURES)) {
    const figure = match[0];
    const values = digits(figure);
    if (!values.length || values.some((value) => !known.has(value))) return figure;
    // 30 months is not 30 days. A number the material states without any unit still counts.
    if (quantities(figure).some(({ number, unit }) => unit
      && !stated.some((item) => item.number === number && (!item.unit || item.unit === unit)))) return figure;
  }
  return null;
}

// A claim is a statement (not a question) in which we, our product or "other customers" do or are something.
const VERB = "(?:is|are|was|has|have|'s|'re|does|do|can|will|works?|worked|supports?|integrates?|connects?|syncs?|offers?|provides?|includes?|compl(?:y|ies)|guarantees?|encrypts?|handles?|delivers?|automates?|reduces?|saves?|cuts?|increases?|improves?|meets?|helps?|ensures?|gives?|lets?|allows?|sends?|shows?|tracks?|eliminates?|solves?|fits?|seen|see|built|build|design(?:ed)?|specializ\\w+|offset|achieve[sd]?|use[sd]?|runs?|process(?:es|ed)?|stores?|records?|joins?|captures?)";
const OUR_THING = "(?:app|platform|product|system|tool|software|dashboard|board|solution|service|feature|team|interface|onboarding|support|pricing|plan|integration)s?";
const CLAIMS = [
  new RegExp(`\\b(?:we|we've|we're)(?:\\s+[\\w'-]+){0,2}?\\s+${VERB}\\b`, "i"),
  new RegExp(`\\b(?:our|the)(?:\\s+[\\w-]+){0,2}?\\s+${OUR_THING}(?:\\s+[\\w'’-]+){0,1}?\\s+${VERB}\\b`, "i"),
  new RegExp(`\\bit(?:'s|\\s+(?:(?:also|fully|natively|automatically|already|can|will|does)\\s+)*(?:is|works?|supports?|integrates?|connects?|syncs?|includes?|offers?|handles?|saves?|reduces?|sends?|tracks?|joins?|captures?|records?|runs?|uses?|process(?:es)?|stores?|creates?|posts?|transcribes?|summari[sz]es?|generates?|delivers?))\\b`, "i"),
  /\b(?:many|most|some|other|our) (?:of our )?(?:customers|clients|teams|companies|fleets|users)\b/i,
  /\byou(?:'ll| will| get| can expect)\s+(?:be\s+)?(?:see|save|get|have|reduce|cut|gain|receive|up and running)\b/i,
  /^(?:yes|absolutely|definitely|of course)\b[,.]?\s+(?:we|it|our|that works|you can)\b/i,
];
// Offering to do something, or agreeing, is not a product fact.
const PROPOSALS = /\b(?:we|i)(?:'ll|'d| will| would| can| could| should| might)?(?: also| then| first)? (?:start|set (?:up|that up)|schedule|arrange|agree|walk|review|discuss|plan|send|share|follow|confirm|check|verify|come back|get back|take|book|put|prepare|look|explore|talk|cover|map|define|run through|love to|like to|need to|want to)\b|\b(?:we're|we are) (?:nearing|running|almost|coming)\b|\bit(?:'s| is) (?:totally |completely |really |very )?(?:fair|understandable|helpful|good to|great to|worth|clear|important to|a fair)\b|\b(?:we|you) (?:have|'ve got) (?:about |only )?(?:a few|\w+) minutes\b/i;
// Commercial terms and "the X integration" presume something exists, even inside an offer or advice.
const PRESUMED = /\b(?:flexible (?:options?|pricing|terms|plans?|payments?)|(?:volume|standard|tiered|custom) (?:pricing|tiers?|discounts?|scaling|packages?)|pricing tiers?|discounts?|free (?:trial|onboarding|setup|months?)|(?:the|our) [A-Z][\w-]+ (?:integration|connector)|our (?:[\w-]+ )?(?:capabilit(?:y|ies)|features?)|(?:reporting|analytics) features?)\b/;
function unsupportedTerm(text, evidence, said) {
  for (const sentence of split(text)) {
    const term = !sentence.trim().endsWith("?") && sentence.match(new RegExp(PRESUMED.source, "i"))?.[0];
    if (!term || (/integration|connector/i.test(term) && !/\b(?:[Tt]he|[Oo]ur) [A-Z]/.test(term))) continue;
    // Repeating a term the client used, or one an approved excerpt states, is fine.
    const words = term.replace(/^(?:the|our) /i, "").toLowerCase();
    if (said.toLowerCase().includes(words) && !/integration|connector/.test(words)) continue;
    if (evidence.some((chunk) => chunk.trust === "verified" && chunk.text.toLowerCase().includes(words))) continue;
    return term;
  }
  return null;
}
const HEDGE =/\b(?:i'?ll|i will|let me) (?:confirm|verify|check|find out|come back|get back)\b/i;

// Absolutes change what is being promised, so the source itself has to use them.
const ABSOLUTES = /\b(?:completely|fully|always|never|guaranteed?|automatically|seamlessly|natively|instantly|unlimited|every|any|100%)(?!\w)/gi;
// "Does not use SAML" shares its words with "uses SAML", so a claim must also agree on whether it is denied.
// shortcut: negating words only; an opposite such as "disabled" still needs the presenter's judgement.
const NEGATION = /\b(?:not|no|never|none|neither|nor|without|cannot|unable|unsupported|(?:do|does|did|is|are|was|were|wo|ca|should|would|could|has|have|had)n['’]?t)\b/i;
const supported = (sentence, evidence, threshold) => evidence.some((chunk) => {
  const source = `${chunk.name} ${chunk.text}`;
  return chunk.trust === "verified" && containment(sentence, source) >= threshold
    && NEGATION.test(sentence) === NEGATION.test(chunk.text)
    && (sentence.match(ABSOLUTES) || []).every((word) => source.toLowerCase().includes(word.toLowerCase()));
});
const split = (text) => String(text || "").split(/(?<=[.!?;])\s+|\s+[—–]\s+/).filter(Boolean);

export function unsupportedClaim(text, evidence) {
  for (const sentence of split(text)) {
    if (sentence.trim().endsWith("?")) continue;
    // Remove the harmless parts, then see whether an assertion is left.
    const rest = sentence.replace(new RegExp(PROPOSALS.source, "gi"), " ");
    if (!CLAIMS.some((pattern) => pattern.test(rest))) continue;
    if (HEDGE.test(sentence) && /\b(?:whether|if|exactly|that)\b/i.test(sentence)) continue;
    if (supported(sentence, evidence, 0.5)) continue;
    return sentence;
  }
  return null;
}

// Advice that tells the presenter to assert a selling point needs that point to be sourced.
const PERSUADE = /\b(?:emphasi[sz]e|highlight|stress|pitch|tout|reassure|assure|showcase|promote|position|point out|explain how|explain that|mention (?:that |how |our )|tell them (?:that |how |our )|share how|offer (?!to\b))\s*(.+)/i;
function unsupportedAdvice(action, evidence) {
  const match = String(action || "").match(PERSUADE);
  return match && !supported(match[1], evidence, 0.5) ? match[0] : null;
}

const COMPARISON = /\b(?:unlike|better than|cheaper than|faster than|only we|advantage (?:over|against))\b/i;
// "They can't see their drivers" is the client's problem. A shortfall is a comparison only when a rival is in view.
const SHORTFALL = /\b(?:doesn'?t (?:offer|support|have)|can'?t|lacks?|they (?:don'?t|can'?t|charge|lack))\b/i;
const RIVAL = /\b(?:competitors?|alternatives?|incumbent|other (?:vendors?|tools?|providers?|suppliers?|options?))\b/i;
function competitorClaim(text, names, evidence, aboutRival) {
  for (const sentence of split(text)) {
    if (sentence.trim().endsWith("?")) continue;
    const named = names.find((name) => ` ${normalize(sentence)} `.includes(` ${normalize(name)} `));
    const comparative = COMPARISON.test(sentence) || (SHORTFALL.test(sentence) && Boolean(named || aboutRival || RIVAL.test(sentence)));
    if (!comparative && !named) continue;
    // Naming a competitor in advice is fine; asserting something about them is not.
    if (!comparative && !/\b(?:is|are|has|have|does|do|offers?|supports?|charges?|costs?|lacks?)\b/i.test(sentence)) continue;
    if (supported(sentence, evidence, 0.6)) continue;
    return sentence;
  }
  return null;
}

/** The transcript line a quote came from, or null. Tolerates punctuation and case, not paraphrase. */
export function findQuote(quote, lines, roles) {
  const wanted = normalize(quote);
  if (wanted.split(" ").length < 3 && wanted.length < 12) {
    return [...lines].reverse().find((line) => (!roles || roles.includes(line.role)) && normalize(line.text) === wanted) || null;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if ((!roles || roles.includes(line.role)) && ` ${normalize(line.text)} `.includes(` ${wanted} `)) return line;
  }
  return null;
}

const groundingOf = (chunks) => chunks.some((chunk) => chunk.trust === "verified") ? "verified"
  : chunks.some((chunk) => chunk.trust === "website") ? "website" : chunks.length ? "client_record" : "ai";
const NOT_FOR_CLIENTS = /\b(?:not approved|internal only|do not (?:share|quote|say)|don'?t (?:share|quote|say)|confidential)\b/i;

/** Turn a model cue into a safe cue, or explain why it was rejected. */
export function verifyCue(raw, { lines, evidence = [], background = "", competitors = [] }) {
  if (!raw || !CUE_TYPES.includes(raw.type)) return { reason: "invalid" };
  // Coaching is about the presenter; every other cue must come from the client's words.
  const roles = raw.type === "coaching" || raw.type === "action" ? ["client", "rep", "unknown"] : ["client", "unknown"];
  const line = raw.quote && findQuote(raw.quote, lines, roles);
  if (!line) return { reason: "unverified_quote" };

  const cited = (raw.evidence_ids || []).map((id) => evidence.find((chunk) => chunk.id === id)).filter(Boolean).slice(0, 3);
  // Figures may come from what was said or from the excerpts this cue cites, never from the model alone.
  const allowed = [lines.slice(-60).map((item) => item.text).join(" "), ...cited.map((chunk) => chunk.text), background].join(" ");
  const said = lines.filter((item) => item.role === "client").map((item) => item.text).join(" ");
  const unsafe = (text) => unsupportedFigure(text, allowed) || unsupportedClaim(text, cited) || competitorClaim(text, competitors, cited, raw.type === "competitor")
    || unsupportedTerm(text, cited, said);
  const replaced = [];
  let say = clip(raw.say, 240);
  if (say && unsafe(say)) {
    // Prefer the approved sentence itself over a model paraphrase of it.
    const excerpt = cited.filter((chunk) => chunk.trust === "verified" && !NOT_FOR_CLIENTS.test(chunk.text))
      .map((chunk) => ({ chunk, fit: containment(chunk.text, say) })).sort((a, b) => b.fit - a.fit)[0];
    say = excerpt?.fit >= 0.5 ? excerpt.chunk.text : SAFE_SAY[raw.type];
    replaced.push("say");
  }
  const safe = (key, max, fallback, extra) => {
    const text = clip(raw[key], max);
    if (text && (unsafe(text) || extra?.(text))) {
      replaced.push(key);
      return fallback;
    }
    return text || fallback;
  };
  const action = safe("action", 150, SAFE_ACTION, (text) => unsupportedAdvice(text, cited));
  const why = safe("why", 160, "");
  const what = safe("what", 170, `${line.speaker} said: “${clip(line.text, 110)}”`);
  const title = safe("title", 60, "Check this point");

  // A "verified" label means the excerpt shown is real; it also has to be about this moment: two words in common
  // with what was said, or wording to say that rests on it.
  const moment = new Set(tokens(`${line.text} ${title}`));
  const shown = cited.filter((chunk) => chunk.trust !== "verified"
    || new Set(chunk.terms.filter((term) => moment.has(term))).size >= 2
    || (say && containment(say, `${chunk.name} ${chunk.text}`) >= 0.5));
  const grounding = groundingOf(shown);
  const confidence = Math.max(0, Math.min(1, Number(raw.confidence) || 0));
  return { cue: {
    origin: "ai", type: raw.type, topic: String(raw.topic || ""), title, what, why, action, say,
    priority: ["high", "medium", "low"].includes(raw.priority) ? raw.priority : "medium", confidence,
    grounding, sources: shown.map(toSource), quote: clip(line.text, 220), lineId: line.id,
    ...(replaced.length && { replaced }),
  } };
}
