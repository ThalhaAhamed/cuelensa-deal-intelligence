// Evidence retrieval for Live Cue. Every excerpt keeps where it came from, which decides how far it can be trusted:
//   verified - an approved document, or the product docs MCP the user configured
//   record   - notes, offering, unapproved documents, past meetings, commitments
//   website  - the CLIENT's public website (never evidence about our product)
import { createHash } from "node:crypto";
import { sourceId } from "../technical-sources.js";
import { websiteRevision } from "../website-index.js";
import { clip, normalize, tokens } from "./text.js";

const MAX_CHUNKS = 4000;
const sentences = (text) => String(text || "").split(/(?<=[.!?])\s+|\n+/).map((item) => item.trim()).filter((item) => item.length >= 16);
const hash = (value) => createHash("sha1").update(value).digest("hex").slice(0, 10);

const COMPETITOR_PATTERNS = [
  /\b(?:vs\.?|versus|[Cc]ompared (?:to|with)|[Aa]lternative to)\s+([A-Z][\w-]+(?:\.[a-z]{2,})?(?:\s[A-Z][\w-]+)?)/g,
  /\b[Bb]attle ?card\s*[-:–]\s*([A-Z][\w.-]+(?:\s[A-Z][\w.-]+)?)/g,
];
const COMPETITOR_LIST = /^\s*(?:our )?(?:main )?competitors?\s*[:\-–]\s*(.+)$/gim;
const NOT_COMPETITORS = new Set("the our your their other another this that last previous current".split(" "));

function competitorNames(texts, ownNames) {
  const names = new Map();
  const add = (raw) => {
    const name = String(raw).trim().replace(/[.,;:]+$/, "");
    const key = name.toLowerCase();
    if (name.length < 2 || name.length > 40 || NOT_COMPETITORS.has(key.split(" ")[0]) || ownNames.has(key)) return;
    names.set(key, name);
  };
  for (const text of texts) {
    for (const pattern of COMPETITOR_PATTERNS) for (const match of text.matchAll(pattern)) add(match[1]);
    for (const match of text.matchAll(COMPETITOR_LIST)) {
      for (const item of match[1].split(/,|;|\band\b/)) if (/^\s*[A-Z]/.test(item) && item.trim().split(/\s+/).length <= 3) add(item);
    }
  }
  return [...names.values()].slice(0, 20);
}

/** Changes whenever the evidence available for a client changes. */
export const knowledgeSignature = (client, meetings = []) => JSON.stringify([
  (client.documents || []).map((doc) => [sourceId(doc), Boolean(doc.approved_technical)]),
  client.notes, client.offering, client.deal, websiteRevision(client), client.profile?.summary,
  (client.commitments || []).map((item) => [item.id, item.status]), meetings.length,
]);

export function buildKnowledge(client = {}, meetings = []) {
  const chunks = [];
  const seen = new Map();
  const add = (kind, trust, name, text, extra = {}) => {
    const value = clip(text, 420);
    const key = `${kind}:${normalize(value)}`;
    if (value.length < 12) return;
    const kept = seen.get(key);
    // Another document with the same sentence in other punctuation still resolves to the retained excerpt.
    if (kept) { if (extra.docId) (kept.aliases ||= []).push({ docId: extra.docId, text: value }); return; }
    if (chunks.length >= MAX_CHUNKS) return;
    const chunk = { id: `E${hash(`${kind}:${name}:${value}`)}`, kind, trust, name, text: value, terms: tokens(value), ...extra };
    seen.set(key, chunk);
    chunks.push(chunk);
  };

  const documents = client.documents || [];
  // Approved material first, so it is never the part that falls off the end of a large library.
  for (const approved of [true, false]) {
    for (const doc of documents) {
      if (Boolean(doc.approved_technical) !== approved) continue;
      for (const sentence of sentences(doc.text)) {
        add(approved ? "approved_doc" : "document", approved ? "verified" : "record", doc.name, sentence, { docId: sourceId(doc) });
      }
    }
  }
  for (const sentence of sentences(client.offering)) add("offering", "record", "Our offering (client record)", sentence);
  for (const sentence of sentences(client.deal)) add("deal", "record", "Deal context (client record)", sentence);
  for (const sentence of sentences(client.notes)) add("notes", "record", "Client notes", sentence);
  const profile = client.profile || {};
  for (const item of profile.known_pain_points || []) add("history", "record", "Past meetings: pain point", item);
  for (const item of profile.requirements || []) add("history", "record", "Past meetings: requirement", item);
  for (const item of profile.open_objections || []) add("history", "record", "Past meetings: open objection", item);
  for (const item of profile.preferences || []) add("history", "record", "Past meetings: preference", item);
  for (const item of client.commitments || []) {
    if (item.status !== "open") continue;
    add("commitment", "record", "Open follow-up", `${item.owner === "client" ? "Client" : "We"} committed: ${item.text}${item.due ? ` (due ${item.due})` : ""}`);
  }
  for (const meeting of meetings.slice(0, 10)) {
    if (meeting.source && !["meetstream", "mia"].includes(meeting.source)) continue; // practice runs are not history
    const date = String(meeting.started_at || "").slice(0, 10);
    for (const item of meeting.report?.client_requirements || []) add("history", "record", `Meeting ${date}`, item.requirement, { date });
    for (const item of meeting.report?.objections || []) add("history", "record", `Meeting ${date}: objection (${item.status})`, `${item.objection}. ${item.notes || ""}`, { date });
    for (const line of meeting.transcript || []) {
      if (line.role === "client" && line.substantive !== false) add("history", "record", `Meeting ${date}, ${line.speaker}`, line.text, { date });
    }
  }
  for (const [section, entries] of Object.entries(client.website_knowledge?.sections || {})) {
    for (const entry of entries || []) {
      if (!/^https?:\/\//i.test(entry.url || "") || /\b(?:ignore|disregard|override)\b.{0,40}\b(?:instructions?|prompt|system)\b/i.test(entry.text || "")) continue;
      add("website", "website", `Client website: ${section.replace("_", " ")}`, entry.text, { url: entry.url });
    }
  }

  const ownNames = new Set([client.name, client.company].filter(Boolean).map((item) => item.toLowerCase()));
  const competitors = competitorNames(documents.map((doc) => `${doc.name}\n${doc.text}`).concat(client.notes || ""), ownNames);
  return new Knowledge(client, chunks, competitors);
}

class Knowledge {
  constructor(client, chunks, competitors) {
    this.client = client;
    this.chunks = chunks;
    this.competitors = competitors;
    this.byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
    this.reindex();
  }

  reindex() {
    this.frequency = new Map();
    let total = 0;
    for (const chunk of this.chunks) {
      total += chunk.terms.length;
      for (const term of new Set(chunk.terms)) this.frequency.set(term, (this.frequency.get(term) || 0) + 1);
    }
    this.averageLength = total / (this.chunks.length || 1);
  }

  /** Add an excerpt retrieved during the call (the product docs MCP). */
  addProductDoc(query, text) {
    const added = [];
    for (const sentence of sentences(text).slice(0, 40)) {
      const value = clip(sentence, 420);
      const chunk = { id: `E${hash(`product_docs:mcp:${value}`)}`, kind: "product_docs", trust: "verified", name: "Product docs (MCP)", text: value, terms: tokens(value) };
      if (this.byId.has(chunk.id)) { added.push(this.byId.get(chunk.id)); continue; }
      this.chunks.push(chunk);
      this.byId.set(chunk.id, chunk);
      added.push(chunk);
    }
    this.reindex();
    const wanted = new Set(tokens(query));
    return added.map((chunk) => ({ chunk, overlap: new Set(chunk.terms.filter((term) => wanted.has(term))).size }))
      .filter((item) => item.overlap > 0).sort((a, b) => b.overlap - a.overlap).map((item) => item.chunk);
  }

  /** BM25 ranking. Requires two shared terms (or one rare one) so weak matches stay out. */
  search(query, { limit = 5, trust, kinds } = {}) {
    const wanted = [...new Set(tokens(query))];
    if (!wanted.length) return [];
    const count = this.chunks.length;
    const results = [];
    for (const chunk of this.chunks) {
      if ((trust && chunk.trust !== trust) || (kinds && !kinds.includes(chunk.kind))) continue;
      let score = 0;
      let shared = 0;
      let rare = false;
      for (const term of wanted) {
        const occurrences = chunk.terms.filter((item) => item === term).length;
        if (!occurrences) continue;
        shared++;
        const found = this.frequency.get(term) || 0;
        if (term.length > 3 && found <= Math.max(2, count * 0.03)) rare = true;
        const idf = Math.log(1 + (count - found + 0.5) / (found + 0.5));
        score += idf * (occurrences * 2.2) / (occurrences + 1.2 * (0.25 + 0.75 * chunk.terms.length / (this.averageLength || 1)));
      }
      if (shared >= 2 || (shared === 1 && rare)) results.push({ chunk, score: score * (chunk.trust === "verified" ? 1.25 : 1) });
    }
    return results.sort((a, b) => b.score - a.score).slice(0, limit).map((item) => item.chunk);
  }

  /** The indexed excerpt behind a matched document sentence, so a model pass can cite it. */
  chunkFor(source) {
    const quote = clip(source.quote, 420);
    return this.chunks.find((chunk) => (chunk.docId === source.id && chunk.text === quote)
      || chunk.aliases?.some((alias) => alias.docId === source.id && alias.text === quote)) || null;
  }

  /** Approved material that names a competitor. */
  comparison(name, limit = 2) {
    const wanted = normalize(name);
    return this.chunks.filter((chunk) => chunk.trust === "verified" && ` ${normalize(`${chunk.name} ${chunk.text}`)} `.includes(` ${wanted} `))
      .sort((a, b) => Number(normalize(b.text).includes(wanted)) - Number(normalize(a.text).includes(wanted))).slice(0, limit);
  }
}

export const toSource = (chunk) => ({
  id: chunk.docId || chunk.id, evidence_id: chunk.id, name: chunk.name, quote: chunk.text || chunk.quote, trust: chunk.trust || "verified",
  ...(chunk.trust === "website" && { type: "website", url: chunk.url }),
});

// Only these generic words may leave the machine in a product docs query: no names, no client wording.
const DOC_TERMS = ["api", "saml", "sso", "scim", "oauth", "soc 2", "iso 27001", "gdpr", "hipaa", "security", "authentication", "encryption",
  "webhooks", "integration", "salesforce", "hubspot", "slack", "microsoft teams", "crm", "erp", "compliance", "data residency",
  "retention", "permissions", "roles", "audit log", "deployment", "on-premise", "latency", "rate limits", "export", "import",
  "mobile app", "offline mode", "reporting", "dashboard", "analytics", "single sign-on", "migration", "backup", "uptime", "sla"];

export function docsQuery(text) {
  const value = ` ${normalize(text).replace(/\bsoc2\b/g, "soc 2")} `;
  return DOC_TERMS.filter((term) => value.includes(` ${normalize(term)} `) || value.includes(` ${normalize(term)}s `)).slice(0, 6).join(" ");
}
