import { createHash } from "node:crypto";

export const sourceId = (doc) => doc.id || createHash("sha256")
  .update(JSON.stringify([doc.name, doc.added_at, doc.text])).digest("hex").slice(0, 24);

const ignored = new Set("about after before could does from have into just like need over should tell that their them then there these they this those want were what when where which while will with would your".split(" "));
export const normalizeTechnicalTerms = text => text.replace(/\bweb[\s-]+(hooks?)\b/gi, (_, suffix) => `web${suffix.toLowerCase()}`);
const terms = (text) => new Set((text.toLowerCase().match(/[a-z0-9_-]{3,}/g) || [])
  .filter((word) => !ignored.has(word)).map(word => word === "webhooks" ? "webhook" : word));
const technical = /\b(api|saml|sso|oauth|soc\s*2|security|authentication|encrypted|encryption|webhooks?|integration|salesforce|hubspot|compliance|residency|retention|permissions|audit|deployment|latency|rate limits?|pricing|implementation|supported platforms?)\b/i;
// Meeting transcripts can end a question with a period or leave off punctuation.
const question = /\?|(?:^|[.!?]\s+)(?:(?:also|so|and|just to clarify)[, ]+)*(?:can|could|would|do|does|is|are|will|how|what|where|which|when|who)\b|\b(can you|do you|does your|how does|whether)\b/i;
const leadFollowUp = /^(?:(?:and|also)[, ]+|(?:what|how) about\b)/i;
const followUp = /\b(it|that|those|they|the same)\b/i;
const facets = [
  { mention: /\b(payloads?|data formats?|event triggers?|event types?|schema|json|fields?)\b/i,
    evidence: /\b(payloads?|data formats?|event triggers?|event types?|schema|json|fields?)\b/i,
    probe: "Which event should trigger delivery, and what fields does your receiver need?" },
  { mention: /\b(retr(?:y|ies)|redeliver\w*|fail\w*|timeouts?)\b/i,
    evidence: /\b(retr(?:y|ies)|redeliver\w*|fail\w*|timeouts?)\b/i,
    probe: "What should happen if the receiver times out or rejects an update?" },
  { mention: /\b(latency|(?:two|2)[ -]second|delay)\b/i,
    evidence: /\b(latency|seconds?|delay)\b/i,
    probe: "What’s the latency target, and where should we measure it?" },
];

export function latestClientQuestion(utterances, recent = []) {
  const index = utterances.findLastIndex(line => line.role === "client" &&
    (question.test(line.text) || (leadFollowUp.test(line.text) && facets.some(item => item.mention.test(line.text)))));
  if (index < 0) return null;
  const line = utterances[index];
  const clause = line.text.split(/(?<=[.!?])\s+/).findLast(part => question.test(part));
  const spoken = normalizeTechnicalTerms(clause || line.text);
  const facet = facets.find(item => item.mention.test(spoken));
  const anchor = [...recent, ...utterances.slice(0, index)].slice(-5)
    .findLast(turn => turn.role === "client" && technical.test(normalizeTechnicalTerms(turn.text)));
  const direct = technical.test(spoken);
  const contextual = Boolean(!direct && anchor && (facet || leadFollowUp.test(spoken) || followUp.test(spoken)));
  if (!direct && !contextual) return null;
  return { question: line.text, anchor: contextual ? anchor.text : "", facet };
}

export function findTechnicalSource(client, utterances, recent = [], target = latestClientQuestion(utterances, recent)) {
  const docs = (client.documents || []).filter((doc) => doc.approved_technical === true);
  if (!docs.length || !target) return null;
  const query = terms(normalizeTechnicalTerms(target.question));
  const context = terms(normalizeTechnicalTerms(target.anchor));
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
