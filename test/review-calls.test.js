// Regressions for the remaining major findings of the whole-repository review: storage, calls and cues.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

let botStatusCode = 200;
let removeStatus = 200;
let rejectAssistant = false;
const removals = [];
const assistantRequests = [];
const provider = http.createServer((req, res) => {
  req.resume();
  if (req.url.startsWith("/mia")) {
    assistantRequests.push({ method: req.method, auth: req.headers.authorization });
    if (rejectAssistant) { res.statusCode = 400; return res.end(JSON.stringify({ message: "model.model 'gpt-4o' has no MeetStream price. Use one of: gpt-4o-mini." })); }
    return res.end(JSON.stringify({ agent_config_id: `agent-${assistantRequests.length}` }));
  }
  if (req.url.endsWith("/remove_bot")) {
    removals.push({ bot: req.url.split("/")[2], status: removeStatus });
    res.statusCode = removeStatus;
    return res.end("{}");
  }
  if (req.url.endsWith("/status")) {
    res.statusCode = botStatusCode;
    return res.end(JSON.stringify({ status: "InMeeting" }));
  }
  res.end("{}");
});
await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
const data = await fs.mkdtemp(path.join(os.tmpdir(), "cuelensa-review-calls-"));
for (const key of Object.keys(process.env)) if (/^(MIA_|GEMINI|GOOGLE_|ANTHROPIC|OPENAI|XAI|MEETSTREAM|PUBLIC_URL$)/.test(key)) delete process.env[key];
Object.assign(process.env, { MIA_DATA_DIR: data, MIA_PROVIDER: "offline", MIA_IDLE_END_MS: "300", MIA_STITCH_MS: "20", MIA_BOT_REMOVE_RETRY_MS: "20",
  MEETSTREAM_API_KEY: "account-a", MEETSTREAM_BASE_URL: `http://127.0.0.1:${provider.address().port}` });
const store = await import("../backend/lib/store.js");
const { startSession, bindBot } = await import("../backend/lib/session.js");
const { ensureAgent } = await import("../backend/lib/mia-agent.js");
const { runTransaction, ChannelBoundClient } = await import("../backend/lib/postgres-store.js");
const { parseDatabaseUrl } = await import("../backend/lib/settings.js");
const { createWebsiteJobs, queueWebsiteCrawl } = await import("../backend/lib/website-jobs.js");
const { CueGate } = await import("../backend/lib/cue/gate.js");
const { logCommitment } = await import("../backend/lib/mia-tools.js");

test.after(() => { provider.close(); return fs.rm(data, { recursive: true, force: true }).catch(() => {}); });

const newClient = (id) => store.updateClient(id, () => ({ id, name: "Example", meetings: [], documents: [] }));

test("two calls ending together both reach the client profile", async () => {
  const client = await newClient("cli_two");
  const calls = ["We need audit logs kept for a full year.", "We need single sign-on with our identity provider."].map((text) => {
    const session = startSession({ client, kb: null, repName: "Alex", source: "meetstream", lensEnabled: false });
    session.addUtterance({ speaker: "Dana", text });
    return session;
  });
  await Promise.all(calls.map((session) => session.end()));
  const { profile, meetings } = await store.getClient("cli_two");
  assert.equal(meetings.length, 2);
  assert.match(profile.requirements.join(" "), /audit logs/);
  assert.match(profile.requirements.join(" "), /single sign-on/);
});

test("a quiet call stays open while the bot status cannot be checked", async () => {
  botStatusCode = 500;
  const session = startSession({ client: await newClient("cli_quiet"), kb: null, repName: "Alex", source: "meetstream", lensEnabled: false });
  bindBot(session, "quiet-bot");
  session.addUtterance({ speaker: "Dana", text: "We are talking about the project today." });
  await delay(1500);
  assert.equal(session.status, "live");
  botStatusCode = 404; // MeetStream no longer knows the bot
  for (let i = 0; i < 40 && session.status === "live"; i++) await delay(100);
  assert.notEqual(session.status, "live");
  await session.ending;
});

test("a new MeetStream account gets its own assistant configuration", async () => {
  const sync = () => ensureAgent({ toolBaseUrl: "https://tools.example.test", secret: "s" });
  const first = await sync();
  assert.equal(await sync(), first);
  assert.equal(assistantRequests.length, 1);
  process.env.MEETSTREAM_API_KEY = "account-b";
  assert.notEqual(await sync(), first);
  assert.deepEqual(assistantRequests.map((request) => request.method), ["POST", "POST"]);
  const state = await fs.readFile(path.join(data, "mia-agent.json"), "utf8");
  assert.doesNotMatch(state, /account-[ab]/);
});

test("a crawl that cannot be saved does not stall the queue", async () => {
  const records = new Map(["one", "two"].map((id) => {
    const record = { id, website_url: "https://example.test/" };
    queueWebsiteCrawl(record, `job-${id}`);
    return [id, record];
  }));
  let fail = true;
  const jobs = createWebsiteJobs({
    updateClient: async (id, edit) => {
      if (id === "one" && fail) throw new Error("database unavailable");
      return edit(records.get(id));
    },
    listClients: async () => [...records.values()],
  }, { betweenJobs: async () => {}, crawl: async () => ({ sections: {}, attempted: 1, indexed: 1, skipped: 0 }) });
  jobs.enqueue("one");
  jobs.enqueue("two");
  await delay(100);
  assert.equal(records.get("two").website_crawl.status, "ready");
  assert.equal(records.get("one").website_crawl.status, "queued");
  assert.equal(jobs.isQueued("one"), false, "so Refresh can run it again");
  fail = false;
  jobs.enqueue("one");
  await delay(100);
  assert.equal(records.get("one").website_crawl.status, "ready");
});

test("two different needs from one line stay separate, and a rewording still merges", () => {
  let n = 0;
  const gate = new CueGate({ newId: () => `cue-${++n}` });
  const cue = (topic, title, action) => ({ origin: "ai", type: "requirement", topic, title, action, say: "", what: "", why: "",
    priority: "high", confidence: 0.9, lineId: 4 });
  gate.submit(cue("requirement:audit", "Security audit needed", "Confirm the audit scope"));
  gate.submit(cue("requirement:billing", "Billing export needed", "Confirm the export format"));
  assert.equal(gate.active().length, 2);
  gate.submit(cue("requirement:audit-review", "Security audit needed", "Confirm the audit scope today"));
  assert.equal(gate.cues.length, 2);
});

function connection({ rollbackFails = false } = {}) {
  const fake = new EventEmitter();
  fake.released = [];
  fake.query = async (sql) => { if (sql === "ROLLBACK" && rollbackFails) throw new Error("timeout"); return { rows: [] }; };
  fake.release = (error) => fake.released.push(error);
  return fake;
}

test("a failed or lost database connection is discarded without ending the process", async () => {
  const work = async () => { throw new Error("write failed"); };
  const clean = connection();
  await assert.rejects(runTransaction(clean, work), /write failed/);
  assert.deepEqual(clean.released, [undefined]);
  assert.equal(clean.listenerCount("error"), 0);
  const stuck = connection({ rollbackFails: true });
  await assert.rejects(runTransaction(stuck, work), /write failed/);
  assert.match(stuck.released[0].message, /timeout/);
  const lost = connection();
  await runTransaction(lost, async () => { lost.emit("error", new Error("connection lost")); });
  assert.match(lost.released[0].message, /connection lost/);
});

test("a URL that requires channel binding never authenticates without it", () => {
  const url = (mode) => `postgresql://tester:fixture@db.example.test/db?channel_binding=${mode}`;
  assert.equal(parseDatabaseUrl(url("require")).requireChannelBinding, true);
  assert.equal(parseDatabaseUrl(url("prefer")).requireChannelBinding, false);
  const attempt = (step, { tls = true } = {}) => {
    const wire = new EventEmitter();
    wire.stream = tls ? { getPeerCertificate: () => ({}) } : {};
    wire.sent = [];
    wire.sendSASLInitialResponseMessage = (mechanism) => wire.sent.push(mechanism);
    wire.password = () => wire.sent.push("password");
    const errors = [];
    wire.on("error", (error) => errors.push(error.message));
    const client = new ChannelBoundClient({ connection: wire, user: "tester", password: "fixture", enableChannelBinding: true });
    client._connecting = true;
    step(client);
    return { sent: wire.sent, errors };
  };
  for (const step of [(c) => c._handleAuthCleartextPassword({}), (c) => c._handleAuthMD5Password({ salt: Buffer.alloc(4) }),
    (c) => c._handleAuthSASL({ mechanisms: ["SCRAM-SHA-256"] }), (c) => c._handleReadyForQuery({})]) {
    const { sent, errors } = attempt(step);
    assert.deepEqual(sent, []);
    assert.match(errors[0], /channel binding/);
  }
  const noTls = attempt((c) => c._handleAuthSASL({ mechanisms: ["SCRAM-SHA-256-PLUS"] }), { tls: false });
  assert.deepEqual(noTls.sent, []);
  const good = attempt((c) => c._handleAuthSASL({ mechanisms: ["SCRAM-SHA-256-PLUS", "SCRAM-SHA-256"] }));
  assert.deepEqual(good, { sent: ["SCRAM-SHA-256-PLUS"], errors: [] });
});

test("a retried log_commitment call records one promise", async () => {
  await newClient("cli_promise");
  const call = () => logCommitment("cli_promise", { owner: "us", commitment: "Send the security report", due: "Friday" }, { meetingId: "mtg_1", botId: "bot_1" });
  const [first, retry] = [await call(), await call()];
  assert.equal(first.repeated, false);
  assert.equal(retry.repeated, true);
  assert.equal((await store.getClient("cli_promise")).commitments.length, 1);
  await logCommitment("cli_promise", { owner: "us", commitment: "Send the security report", due: "Friday" }, { meetingId: "mtg_2", botId: "bot_2" });
  assert.equal((await store.getClient("cli_promise")).commitments.length, 2, "the same words in another meeting are a new promise");
});

test("a bot MeetStream never confirmed removed is retried until it is", async () => {
  removeStatus = 500;
  botStatusCode = 200; // MeetStream still lists the bot as in the meeting
  const session = startSession({ client: await newClient("cli_stuck"), kb: null, repName: "Alex", source: "meetstream", lensEnabled: false });
  bindBot(session, "stuck-bot");
  session.addUtterance({ speaker: "Dana", text: "We need audit logs kept for a full year." });
  removeStatus = 500;
  await session.end();
  const failed = removals.filter((item) => item.bot === "stuck-bot");
  assert.equal(failed.length, 3, "the call end tried three times");
  removeStatus = 200;
  for (let i = 0; i < 40 && !removals.some((item) => item.bot === "stuck-bot" && item.status === 200); i++) await delay(100);
  assert.ok(removals.some((item) => item.bot === "stuck-bot" && item.status === 200), "a later retry reached MeetStream");
  const settled = removals.length;
  await delay(1300);
  assert.equal(removals.length, settled, "it stops once MeetStream has confirmed");
});

test("a rejected assistant configuration says what MeetStream asked to change", async () => {
  rejectAssistant = true;
  try {
    await assert.rejects(ensureAgent({ toolBaseUrl: "https://tools.example.test", secret: "changed" }), /\(HTTP 400\)\. model\.model 'gpt-4o' has no MeetStream price\. Use one of: gpt-4o-mini/);
  } finally { rejectAssistant = false; }
});
