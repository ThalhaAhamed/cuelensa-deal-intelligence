import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { latestClientQuestion, findTechnicalSource } from "../backend/lib/technical-sources.js";
import { analyzeLive } from "../backend/lib/heuristic.js";

// Phrasings below come from a live Google Meet test with a fictional client and fictional product guide.
const guide = { id: "guide", name: "Example security and integration guide", approved_technical: true, text: [
  "Our SSO supports SAML 2.0 with any standard identity provider, including Okta, Microsoft Entra ID and Google Workspace.",
  "Webhooks deliver event payloads in JSON within two seconds of the event in normal operation.",
  "Failed webhook deliveries are retried with exponential backoff for up to 24 hours.",
].join("\n") };
const client = { documents: [guide] };
const said = (text, role = "client") => ({ role, text });
const quoteFor = (lines, recent = []) => findTechnicalSource(client, lines, recent)?.sources[0].quote;

test("a technical topic named just before the question still counts", () => {
  const line = said("Excellent. Next, we use web hooks extensively. Do they fire within 2 seconds of an event.");
  assert.ok(latestClientQuestion([line]));
  assert.equal(quoteFor([line]), guide.text.split("\n")[1]);
});

test("reported questions such as 'I was asking if' are detected", () => {
  const line = said("No problem. I was asking if your product supports SAML SSO.");
  assert.ok(latestClientQuestion([line]));
  assert.equal(quoteFor([line]), guide.text.split("\n")[0]);
});

test("a short follow-up matches other word forms in the source", () => {
  const recent = [said("We use web hooks extensively. Do they fire within 2 seconds of an event?"), said("Yes.", "rep")];
  for (const text of ["What about retries?", "And what about retries if our receiver is down?"]) {
    assert.equal(quoteFor([said(text)], recent), guide.text.split("\n")[2], text);
  }
});

test("a client question credited to the rep still gets a sourced answer", async () => {
  process.env.MIA_PROVIDER = "offline";
  const { analyzeLive: analyzeCall } = await import("../backend/lib/ai.js");
  const live = async (lines) => (await analyzeCall({ c: { name: "Example", documents: [guide] }, kb: {}, transcript: lines,
    newUtterances: lines, recentSuggestions: [], alreadySeen: new Set() })).suggestions || [];
  // MeetStream credited this line to the rep because the client spoke right after the rep finished.
  const misattributed = said("OK, great. Next, do web hooks fire within 2 seconds of an event?", "rep");
  const [cue] = await live([misattributed]);
  assert.equal(cue.sources[0].quote, guide.text.split("\n")[1]);
  for (const text of ["Which identity provider do you use for SSO?", "Do you use webhooks today?"]) {
    assert.equal(latestClientQuestion([said(text, "rep")]), null, text);
  }
  const unanswered = await live([said("Does it support SOC 2 audits?", "rep")]);
  assert.ok(unanswered.every(item => item.title !== "Clarify before answering"));
});

test("politeness is not reported as a pain point", () => {
  for (const text of ["No problem. I was asking about SSO.", "That's not a problem for us."]) {
    const result = analyzeLive({ newUtterances: [said(text)], client: { name: "Example" } });
    assert.equal(result.signals.filter(signal => signal.type === "pain_point").length, 0, text);
  }
  const pain = analyzeLive({ newUtterances: [said("The real problem is copying shipment updates by hand.")], client: { name: "Example" } });
  assert.equal(pain.signals.filter(signal => signal.type === "pain_point").length, 1);
});

test("a single technical question gets its sourced cue without waiting for more speech", { timeout: 10_000 }, async (t) => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "cuelensa-live-cues-"));
  t.after(() => fs.rm(data, { recursive: true, force: true }).catch(() => {}));
  process.env.MIA_DATA_DIR = data;
  process.env.MIA_PROVIDER = "offline";
  const store = await import("../backend/lib/store.js");
  const { startSession } = await import("../backend/lib/session.js");
  const stored = await store.updateClient("cli_livecue", () => ({
    id: "cli_livecue", name: "Example Client", profile: null, meetings: [], documents: [guide],
  }));
  const session = startSession({ client: stored, kb: null, repName: "Rep", source: "meetstream", lensEnabled: true });
  const cue = new Promise(resolve => { session.emit = (type, value) => { if (type === "suggestion") resolve(value); }; });
  const started = Date.now();
  session.addUtterance({ speaker: "Client", role: "client", text: "Does your product support SAML SSO with Okta?" });
  const suggestion = await cue;
  assert.equal(suggestion.sources[0].quote, guide.text.split("\n")[0]);
  assert.ok(Date.now() - started < 2000, `cue took ${Date.now() - started} ms`);
  session.status = "ended";
});
