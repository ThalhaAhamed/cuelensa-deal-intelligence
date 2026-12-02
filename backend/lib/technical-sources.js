import { createHash } from "node:crypto";

export const sourceId = (doc) => doc.id || createHash("sha256")
  .update(JSON.stringify([doc.name, doc.added_at, doc.text])).digest("hex").slice(0, 24);

const ignored = new Set("about after before could does from have into just like need over should tell that their them then there these they this those want were what when where which while will with would your".split(" "));
// "Retain" is about the retention policy only when data is involved, not customers or staff.
const retainable = /\b(?:data|recordings?|transcripts?|logs?|files?|backups?|audio|video|messages?|records?|information)\b|\bhow long\b[^.?!]*\b(?:retain\w*\s+(?:it|them|that|those)|retained)\b/i;
// A spelling fix that is safe to show in a report.
export const correctTechnicalSpelling = text => text.replace(/\bweb[\s-]+(hooks?)\b/gi, (_, suffix) => `web${suffix.toLowerCase()}`);
// For matching only: these rewrites change grammar ("We retain recordings" becomes "We retention recording").
export const normalizeTechnicalTerms = text => correctTechnicalSpelling(text)
  .replace(/\bretain(?:s|ed|ing)?\b/gi, (word) => retainable.test(text) ? "retention" : word) // "how long do you retain recordings?"
  .replace(/\brecordings\b/gi, "recording"); // so it matches "recording" in a source
// Light stemming so spoken and written forms match, for example "retries" and "retried".
const stem = (word) => word.length > 4 && /(?:ies|ied)$/.test(word) ? `${word.slice(0, -3)}y`
  : word.length > 5 && word.endsWith("ing") ? word.slice(0, -3)
  : word.length > 4 && word.endsWith("ed") ? word.slice(0, -2)
  : word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
const terms = (text) => new Set((text.toLowerCase().match(/[a-z0-9_-]{3,}/g) || [])
  .filter((word) => !ignored.has(word)).map(stem));
const technical = /\b(api|saml|sso|oauth|soc\s*2|security|authentication|encrypted|encryption|webhooks?|integrat\w*|salesforce|hubspot|compliance|residency|retention|permissions|audit|deployment|latency|rate limits?|pricing|implementation|supported platforms?|offline)\b/i;
// Meeting transcripts can end a question with a period or leave off punctuation.
const question = /\?|(?:^|[.!?]\s+)(?:(?:also|so|and|just to clarify)[, ]+)*(?:can|could|would|do|does|is|are|will|how|what|where|which|when|who)\b|\b(can you|do you|does your|how does|whether)\b|\b(?:asking|wondering|checking|know|confirm)\s+if\b/i;
const leadFollowUp = /^(?:(?:and|also)[, ]+|(?:what|how) about\b)/i;
const followUp = /\b(it|that|those|they|the same)\b/i;
const facets = [
  { mention: /\b(payloads?|data formats?|event triggers?|event types?|schema|json|fields?)\b/i,
    evidence: /\b(payloads?|data formats?|event triggers?|event types?|schema|json|fields?)\b/i,
    probe: "Which event should trigger delivery, and what fields does your receiver need?" },
  { mention: /\b(retr(?:y|ies|ied|ying)|redeliver\w*|fail\w*|timeouts?)\b/i,
    evidence: /\b(retr(?:y|ies|ied|ying)|redeliver\w*|fail\w*|timeouts?)\b/i,
    probe: "What should happen if the receiver times out or rejects an update?" },
  { mention: /\b(latency|(?:two|2)[ -]second|delay)\b/i,
    evidence: /\b(latency|seconds?|delay)\b/i,
    probe: "What’s the latency target, and where should we measure it?" },
];

// The rep asking about the client's own setup, such as "Which identity provider do you use?"
const askingClient = /\b(?:do|did|are|have|will|would)\s+you\s+(?:use|using|have|run|currently|already|plan|need|want|like)\b|\byour\s+(?:team|company|current|existing|setup|stack|process|side|users|receiver|identity provider|idp)\b|\bwhich\b.*\b(?:you|your)\b/i;

// "Could you send me the setup guide?" asks for a follow-up, not a product answer.
const request = /\b(?:could|can|would|will)\s+you\s+(?:please\s+)?(?:send|share|email|forward|follow up)\b/i;

/** `interim` is raw-mode text still being spoken: the question sentence itself must name the topic. */
export function latestClientQuestion(utterances, recent = [], { interim = false } = {}) {
  const asks = line => question.test(line.text) || (leadFollowUp.test(line.text) && facets.some(item => item.mention.test(line.text)));
  const index = utterances.findLastIndex(line => line.role === "client" && asks(line));
  if (index < 0) return repQuestion(utterances, interim);
  const line = utterances[index];
  const sentences = line.text.split(/(?<=[.!?])\s+/);
  const at = sentences.findLastIndex(part => question.test(part));
  const spoken = normalizeTechnicalTerms(at < 0 ? line.text : sentences[at]);
  if (request.test(spoken)) return null;
  // "We use webhooks a lot. Do they fire within two seconds?" names the topic just before the question.
  const topic = at > 0 && !interim ? normalizeTechnicalTerms(`${sentences[at - 1]} ${sentences[at]}`) : spoken;
  const facet = facets.find(item => item.mention.test(spoken));
  const anchor = [...recent, ...utterances.slice(0, index)].slice(-5)
    .findLast(turn => turn.role === "client" && technical.test(normalizeTechnicalTerms(turn.text)));
  const direct = technical.test(topic);
  // A follow-up refers back to an earlier question only when it opens the turn: in "We copy updates by hand.
  // How does your product help with that?", "that" is the sentence before. Interim text must name its facet.
  const contextual = Boolean(!direct && anchor && at <= 0 &&
    (facet || (!interim && (leadFollowUp.test(spoken) || followUp.test(spoken)))));
  if (!direct && !contextual) return null;
  // Rank excerpts against the question itself; the sentence before counts only when the question does not name its topic.
  return { question: line.text, focus: technical.test(spoken) ? spoken : topic, anchor: contextual ? anchor.text : "", facet };
}

// Live transcription can credit a client's question to the previous speaker when turns change quickly. A direct
// technical question credited to the rep still gets a sourced answer, unless the rep is asking about the client's setup.
function repQuestion(utterances, interim) {
  const line = utterances.findLast(turn => turn.role === "rep" && question.test(turn.text));
  if (!line) return null;
  const sentences = line.text.split(/(?<=[.!?])\s+/);
  const at = sentences.findLastIndex(part => question.test(part));
  const spoken = normalizeTechnicalTerms(sentences[at]);
  const topic = at > 0 && !interim ? normalizeTechnicalTerms(`${sentences[at - 1]} ${sentences[at]}`) : spoken;
  if (!technical.test(topic) || askingClient.test(spoken) || request.test(spoken)) return null;
  return { question: line.text, focus: technical.test(spoken) ? spoken : topic, anchor: "",
    facet: facets.find(item => item.mention.test(spoken)), fromRep: true };
}

export function findTechnicalSource(client, utterances, recent = [], target = latestClientQuestion(utterances, recent)) {
  const docs = (client.documents || []).filter((doc) => doc.approved_technical === true);
  if (!docs.length || !target) return null;
  const query = terms(normalizeTechnicalTerms(target.focus ?? target.question));
  const context = terms(normalizeTechnicalTerms(target.anchor));
  // A follow-up stays on the earlier subject: a shared everyday word such as "updates" is not enough.
  const subjects = target.anchor
    ? terms((normalizeTechnicalTerms(target.anchor).match(new RegExp(technical.source, "gi")) || []).join(" ")) : null;
  let best = null;
  let score = 1;
  for (const doc of docs) {
    for (const sentence of doc.text.split(/(?<=[.!?])\s+|\n+/)) {
      const quote = sentence.trim();
      if (quote.length < 16 || quote.length > 500) continue;
      const statement = normalizeTechnicalTerms(quote);
      if (!technical.test(statement) && !target.facet?.evidence.test(statement)) continue;
      if (target.facet && !target.facet.evidence.test(statement)) continue;
      const tokens = [...terms(statement)];
      if (subjects?.size && !tokens.some(word => subjects.has(word))) continue;
      const direct = tokens.filter(word => query.has(word)).length;
      const nearby = tokens.filter(word => context.has(word)).length;
      if (direct + nearby <= 1 || (target.anchor && !nearby)) continue;
      const overlap = 2 * direct + nearby;
      if (overlap <= score) continue;
      score = overlap;
      best = { id: sourceId(doc), name: doc.name, quote };
    }
  }
  return best ? { question: target.question, sources: [best] } : null;
}
