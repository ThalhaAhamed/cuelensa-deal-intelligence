import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { latestClientQuestion, findTechnicalSource } from "../backend/lib/technical-sources.js";
import { analyzeLive } from "../backend/lib/heuristic.js";
import { CueEngine } from "../backend/lib/cue/engine.js";

// Phrasings below come from a live Google Meet test with a fictional client and fictional product guide.
const guide = { id: "guide", name: "Example security and integration guide", approved_technical: true, text: [
  "Our SSO supports SAML 2.0 with any standard identity provider, including Okta, Microsoft Entra ID and Google Workspace.",
  "Webhooks deliver event payloads in JSON within two seconds of the event in normal operation.",
  "Failed webhook deliveries are retried with exponential backoff for up to 24 hours.",
  "Audit logs record sign-ins and admin changes and are retained for one year.",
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
  const live = (lines) => {
    const engine = new CueEngine({ client: { name: "Example", documents: [guide] } });
    lines.forEach((line, index) => engine.observe({ id: index + 1, ...line }));
    engine.dispose();
    return engine.gate.cues;
  };
  // MeetStream credited this line to the rep because the client spoke right after the rep finished.
  const misattributed = said("OK, great. Next, do web hooks fire within 2 seconds of an event?", "rep");
  const [cue] = live([misattributed]);
  assert.equal(cue.sources[0].quote, guide.text.split("\n")[1]);
  for (const text of ["Which identity provider do you use for SSO?", "Do you use webhooks today?"]) {
    assert.equal(latestClientQuestion([said(text, "rep")]), null, text);
  }
  const unanswered = live([said("Does it support SOC 2 audits?", "rep")]);
  assert.ok(unanswered.every(item => item.title !== "Clarify before answering"));
});

test("requests and unfinished interim questions don't reuse the previous sentence's topic", () => {
  const thanks = "Thank you for confirming that the audit logs are kept for one year.";
  assert.equal(latestClientQuestion([said(`${thanks} Could you please`)], [], { interim: true }), null);
  assert.equal(latestClientQuestion([said(`${thanks} Could you please send me the SSO setup guide by Friday?`)]), null);
  assert.ok(latestClientQuestion([said("How long are audit logs")], [], { interim: true }));
});

test("follow-ups only borrow an earlier topic when they open the turn and name a facet while interim", () => {
  const recent = [said("And what about retries if our receiver is down?"), said("Retried for 24 hours.", "rep")];
  // From the live call: the pain point's "that" means the spreadsheets, not the earlier webhook question.
  const pain = said("Our team spends hours every week copying shipment updates into spreadsheets by hand. How does your product help with that?");
  assert.equal(latestClientQuestion([pain], recent), null);
  const webhook = [said("Do webhooks fire within 2 seconds of an event?"), said("Yes.", "rep")];
  assert.equal(latestClientQuestion([said("And what about")], webhook, { interim: true }), null);
  assert.ok(latestClientQuestion([said("And what about retries")], webhook, { interim: true }));
  assert.ok(latestClientQuestion([said("Can you confirm that it integrates specifically with Okta?")]));
});

test("politeness is not reported as a pain point", () => {
  for (const text of ["No problem. I was asking about SSO.", "That's not a problem for us."]) {
    const result = analyzeLive({ newUtterances: [said(text)], client: { name: "Example" } });
    assert.equal(result.signals.filter(signal => signal.type === "pain_point").length, 0, text);
  }
  for (const text of ["The real problem is copying shipment updates by hand.",
    "Our team spends hours every week copying shipment updates into spreadsheets by hand."]) {
    const pain = analyzeLive({ newUtterances: [said(text)], client: { name: "Example" } });
    assert.equal(pain.signals.filter(signal => signal.type === "pain_point").length, 1, text);
  }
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

test("raw-mode interim text answers before the phrase is final, without repeating the cue", { timeout: 10_000 }, async (t) => {
  const meetstream = await import("../backend/lib/meetstream.js");
  // Shapes captured from MeetStream raw mode: interim results carry is_final false and the text in `transcript`.
  const interim = meetstream.parseTranscriptEvent({ bot_id: "b", transcription_mode: "raw", is_final: false, utterance: "",
    transcript: "How long are audit logs", speakerName: "Client", timestamp: "2026-01-01T00:00:00.000Z" });
  const final = meetstream.parseTranscriptEvent({ bot_id: "b", transcription_mode: "raw", is_final: true, utterance: "",
    transcript: "How long are audit logs kept?", speakerName: "Client", timestamp: "2026-01-01T00:00:00.300Z" });
  const sentence = meetstream.parseTranscriptEvent({ bot_id: "b", transcription_mode: "sentence", utterance: "Hello there.", transcript: "Hello there." });
  assert.deepEqual([interim.partial, final.partial, sentence.partial], [true, false, false]);
  assert.equal(meetstream.transcriptMode(), "raw");

  const data = await fs.mkdtemp(path.join(os.tmpdir(), "cuelensa-interim-"));
  t.after(() => fs.rm(data, { recursive: true, force: true }).catch(() => {}));
  process.env.MIA_DATA_DIR ||= data;
  process.env.MIA_PROVIDER = "offline";
  const store = await import("../backend/lib/store.js");
  const { startSession } = await import("../backend/lib/session.js");
  const stored = await store.updateClient("cli_interim", () => ({
    id: "cli_interim", name: "Example Client", profile: null, meetings: [], documents: [guide],
  }));
  const session = startSession({ client: stored, kb: null, repName: "Rep", source: "meetstream", lensEnabled: true });
  const cues = [];
  session.emit = (type, value) => { if (type === "suggestion") cues.push(value); };
  assert.equal(session.previewQuestion({ ...interim.utterance, role: "client" }), true);
  assert.equal(cues[0].sources[0].quote, guide.text.split("\n")[3]);
  assert.equal(session.transcript.length, 0); // interim text is not transcript
  session.addUtterance({ ...final.utterance, role: "client" });
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal(session.transcript.length, 1);
  assert.equal(cues.length, 1);
  session.status = "ended";
});

test("live transcription asks for English and drops the language only if MeetStream refuses it", async () => {
  const meetstream = await import("../backend/lib/meetstream.js");
  const languages = [];
  const send = (refuse) => async (config) => {
    const { language } = config.transcript.provider.meetstream_streaming;
    languages.push(language);
    if (refuse && (language || refuse !== "language")) throw Object.assign(new Error("refused"), { status: refuse === "language" ? 400 : refuse });
    return "bot";
  };
  assert.equal(await meetstream.withLiveLanguage("raw", send()), "bot");
  assert.equal(await meetstream.withLiveLanguage("raw", send("language")), "bot");
  await assert.rejects(meetstream.withLiveLanguage("raw", send(401)), /refused/);
  assert.deepEqual(languages, ["en", "en", undefined, "en"]);
});
