// Regressions for the first nine findings of the whole-repository review.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { unsupportedClaim, unsupportedFigure } from "../backend/lib/cue/verify.js";
import { latestClientQuestion, findTechnicalSource } from "../backend/lib/technical-sources.js";
import { mergeProfile } from "../backend/lib/heuristic.js";
import { trustedPeer } from "../backend/lib/local-access.js";
import { toolSecret } from "../backend/lib/tool-secret.js";

test("a claim must agree with its source on negation", () => {
  const verified = (text) => [{ trust: "verified", name: "guide", text }];
  const yes = verified("Our SSO integration uses SAML authentication.");
  assert.ok(unsupportedClaim("Our SSO integration does not use SAML authentication.", yes));
  assert.ok(unsupportedClaim("Our SSO integration doesn't use SAML authentication.", yes));
  assert.equal(unsupportedClaim("Our SSO integration uses SAML authentication.", yes), null);
  const no = verified("Our mobile app does not work offline.");
  assert.ok(unsupportedClaim("Our mobile app does work offline.", no));
  assert.equal(unsupportedClaim("Our mobile app does not work offline.", no), null);
});

test("a figure must keep the unit its source gave it", () => {
  const source = "Recordings are kept for 30 days. Setup costs $5,000 and covers 40 seats.";
  for (const wrong of ["Retention: 30 months", "A 30-year archive", "It costs €5,000", "Covers 40 days"]) {
    assert.ok(unsupportedFigure(wrong, source), wrong);
  }
  for (const right of ["Retention: 30 days", "A 30-day window", "It costs 5000 dollars", "Covers 40 users"]) {
    assert.equal(unsupportedFigure(right, source), null, right);
  }
  assert.equal(unsupportedFigure("Plan for 12 weeks", "They said the number 12."), null, "a bare number still counts");
});

test("sources answer the question asked and stay on a follow-up's subject", () => {
  const client = (text) => ({ documents: [{ id: "d", name: "guide", text, approved_technical: true }] });
  const answer = (text, lines) => {
    const turns = lines.map((line) => ({ role: "client", speaker: "client", text: line }));
    return findTechnicalSource(client(text), turns, [], latestClientQuestion(turns))?.sources[0].quote || null;
  };
  const webhookThread = ["How does your webhook deliver updates?", "And which payload fields come through?"];
  assert.equal(answer("API updates require a JSON payload.", webhookThread), null);
  assert.equal(answer("API updates require a JSON payload. Webhook updates send a JSON payload with event fields.", webhookThread),
    "Webhook updates send a JSON payload with event fields.");
  assert.equal(answer("Webhooks are supported for every event. Security audit logs track access every month.",
    ["Do you support webhooks? Our security team audits access logs every month."]), "Webhooks are supported for every event.");
  assert.equal(answer("Webhook delivery happens within two seconds.", ["We use webhooks a lot. Do they fire within two seconds?"]),
    "Webhook delivery happens within two seconds.");
});

test("a report without AI keeps new facts and leaves the deal stage alone", () => {
  const report = { executive_summary: "s", transcript_quality: "good", conversion_likelihood: 50, pain_points: [], objections: [],
    client_requirements: [{ requirement: "New requirement" }] };
  const old = Array.from({ length: 15 }, (_, i) => `old ${i}`);
  const merged = mergeProfile({ client: { profile: { requirements: old, deal_stage: "closed_won" } }, report });
  assert.equal(merged.requirements.length, 15);
  assert.equal(merged.requirements.at(-1), "New requirement");
  assert.equal(merged.requirements.includes("old 0"), false);
  assert.equal(merged.deal_stage, "closed_won");
  assert.equal(mergeProfile({ client: { profile: { deal_stage: "prospect" } }, report }).deal_stage, "prospect");
  assert.equal(mergeProfile({ client: {}, report }).deal_stage, "discovery");
});

test("only this computer, or a trusted container bridge, counts as local", () => {
  for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.equal(trustedPeer(address), true, address);
  for (const address of ["192.168.1.20", "172.17.0.1", "::ffff:10.0.0.5", "8.8.8.8", "", undefined]) {
    assert.equal(trustedPeer(address), false, String(address));
  }
  assert.equal(trustedPeer("::ffff:172.17.0.1", { privatePeers: true }), true);
  assert.equal(trustedPeer("8.8.8.8", { privatePeers: true }), false);
});

const slow = { mia: 0, responses: 0, brief: null }; // set by a test to make a stand-in answer late
/** A server with a stand-in for MeetStream and the AI vendor, and fictional data only. */
async function start(t, extra = {}) {
  const requests = [];
  const fake = http.createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    requests.push(req.url);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/bots/create_bot") return res.end(JSON.stringify({ bot_id: `bot-${requests.length}` }));
    if (req.url === "/mia") { await delay(slow.mia); return res.end(JSON.stringify({ agent_config_id: "agent-1" })); }
    if (req.url.endsWith("/responses")) {
      await delay(slow.responses);
      if (slow.brief) return res.end(JSON.stringify({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(slow.brief) }] }] }));
      res.statusCode = 500; return res.end("{}");
    }
    res.end("{}");
  });
  await new Promise((resolve) => fake.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${fake.address().port}`;
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "cuelensa-review-"));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(MIA_|GEMINI|GOOGLE_|ANTHROPIC|OPENAI|XAI|MEETSTREAM|PUBLIC_URL$)/.test(key)) delete env[key];
  Object.assign(env, { PORT: "0", MIA_LISTEN_HOST: "127.0.0.1", MIA_DATA_DIR: data, MIA_DESKTOP: "1", MIA_PROVIDER: "offline",
    MEETSTREAM_API_KEY: "fixture-only", MEETSTREAM_BASE_URL: url, OPENAI_BASE_URL: `${url}/v1`, MIA_WEBHOOK_SECRET: "review-secret",
    PUBLIC_URL: "https://tunnel.example.test", MIA_STITCH_MS: "20", ...extra });
  const server = spawn(process.execPath, ["server.js"], { stdio: ["ignore", "pipe", "ignore"], env });
  t.after(async () => {
    if (server.exitCode === null) { const closed = once(server, "close"); server.kill(); await closed; }
    fake.closeAllConnections(); fake.close();
    await fs.rm(data, { recursive: true, force: true }).catch(() => {});
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Server did not start")), 10_000);
    let output = "";
    server.stdout.on("data", (part) => {
      output += part;
      const found = output.match(/running at http:\/\/localhost:(\d+)/);
      if (found) { clearTimeout(timer); resolve(Number(found[1])); }
    });
  });
  const call = async (method, route, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers },
      body: body && JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return { port, call, requests };
}

test("documents are removed by ID, so a repeated request cannot delete another", async (t) => {
  const { call } = await start(t);
  const client = (await call("POST", "/api/clients", { name: "Example" })).json;
  await call("POST", `/api/clients/${client.id}/documents`, { name: "a.txt", text: "First document." });
  const added = await call("POST", `/api/clients/${client.id}/documents`, { name: "b.txt", text: "Second document." });
  const [first, second] = added.json.documents;
  assert.ok(first.id && second.id);
  const remove = () => call("DELETE", `/api/clients/${client.id}/documents/${first.id}`);
  assert.equal((await remove()).status, 200);
  assert.equal((await remove()).status, 404);
  assert.equal((await call("DELETE", `/api/clients/${client.id}/documents/0`)).status, 404);
  assert.deepEqual((await call("GET", `/api/clients/${client.id}`)).json.documents.map((doc) => doc.name), ["b.txt"]);
});

test("switching a client to local-only during a call stops cloud AI and the assistant's access", async (t) => {
  const { call, requests } = await start(t, { MIA_PROVIDER: "openai", OPENAI_API_KEY: "fixture-only" });
  const client = (await call("POST", "/api/clients", { name: "Dana Cruz" })).json;
  const asked = () => requests.filter((url) => url.endsWith("/responses")).length;
  const begin = async (source, link) => (await call("POST", "/api/sessions", { clientId: client.id, source, meetingLink: link, repName: "Alex" })).json;
  const assistant = await begin("mia", "https://meet.google.com/aaa-bbbb-ccc");
  const listener = await begin("meetstream", "https://meet.google.com/ddd-eeee-fff");
  const say = (utterance) => call("POST", "/webhooks/meetstream/transcript?token=review-secret",
    { bot_id: listener.botId, speaker: "Dana Cruz", utterance, timestamp: new Date().toISOString() });
  const tool = (name) => call("POST", `/mia-tools/${name}`, { args: { query: "budget" } },
    { Authorization: `Bearer ${toolSecret("review-secret")}`, "X-Bot-Id": assistant.botId });
  await say("We spend many hours on manual reporting every single week.");
  for (let i = 0; i < 100 && asked() < 2; i++) await delay(100);
  assert.ok(asked() >= 2, "the brief and a live pass reached the AI provider");
  assert.equal((await tool("get_client_context")).status, 200);

  assert.equal((await call("POST", "/api/clients", { id: client.id, name: "Dana Cruz", local_only: true })).status, 200);
  await delay(300); // lets a pass that was already in flight finish
  const before = asked();
  assert.equal((await tool("get_client_context")).status, 403);
  assert.equal((await tool("search_client_history")).status, 403);
  await say("The price looks far too expensive for our small operations team.");
  await delay(4000);
  const ended = await call("POST", `/api/sessions/${listener.id}/end`, {});
  assert.equal(ended.status, 200);
  assert.equal(asked(), before, "nothing more was sent, including the report and profile");
  assert.equal(ended.json.report_engine, "offline");
});

const lan = Object.values(os.networkInterfaces()).flat()
  .find((item) => item.family === "IPv4" && !item.internal && trustedPeer(item.address, { privatePeers: true }))?.address;

test("a network peer cannot pose as local with a Host header", { skip: !lan && "no private network address" }, async (t) => {
  const ask = (port, route) => new Promise((resolve, reject) => {
    const req = http.request({ host: lan, port, path: route, headers: { Host: `localhost:${port}` } }, (res) => {
      res.resume(); resolve(res.statusCode);
    });
    req.on("error", reject); req.end();
  });
  const upgrade = (port) => new Promise((resolve) => {
    const socket = new WebSocket(`ws://${lan}:${port}/ws?session=none`, { headers: { Host: `localhost:${port}` } });
    socket.on("error", (error) => resolve(error.message));
    socket.on("open", () => { socket.close(); resolve("open"); });
  });
  const strict = await start(t, { MIA_LISTEN_HOST: "0.0.0.0" });
  assert.equal(await ask(strict.port, "/api/clients"), 404);
  assert.equal(await ask(strict.port, "/"), 404);
  assert.match(await upgrade(strict.port), /401/);
  assert.equal((await strict.call("GET", "/api/clients")).status, 200, "this computer still works");
  const container = await start(t, { MIA_LISTEN_HOST: "0.0.0.0", MIA_TRUST_PRIVATE_PEERS: "1" });
  assert.equal(await ask(container.port, "/api/clients"), 200);
});

test("a client cannot be deleted while a call for it is being set up", async (t) => {
  const { call } = await start(t);
  const client = (await call("POST", "/api/clients", { name: "Example" })).json;
  slow.mia = 400;
  t.after(() => { slow.mia = 0; });
  const starting = call("POST", "/api/sessions", { clientId: client.id, source: "mia", meetingLink: "https://meet.google.com/aaa-bbbb-ccc", repName: "Alex" });
  await delay(100);
  assert.equal((await call("DELETE", `/api/clients/${client.id}`)).status, 409);
  assert.equal((await starting).status, 200);
});

test("a brief made from an older offering does not replace the current record", async (t) => {
  const { call } = await start(t, { MIA_PROVIDER: "openai", OPENAI_API_KEY: "fixture-only" });
  const client = (await call("POST", "/api/clients", { name: "Example", offering: "Old offering" })).json;
  Object.assign(slow, { responses: 400, brief: { summary: "Brief", company_context: [], stakeholders: [], pain_points: [], expectations: [],
    likely_objections: [], questions_to_ask: [], questions_they_may_ask: [], goals_for_call: [] } });
  t.after(() => Object.assign(slow, { responses: 0, brief: null }));
  const brief = call("POST", `/api/clients/${client.id}/kb`, {});
  await delay(150);
  await call("POST", "/api/clients", { id: client.id, name: "Example", offering: "New offering" });
  assert.equal((await brief).status, 409);
  assert.equal((await call("GET", `/api/clients/${client.id}`)).json.kb, undefined);
});
