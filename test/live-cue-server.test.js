// The whole path: MeetStream webhook -> session -> engine -> model -> WebSocket -> saved report,
// with stand-ins for MeetStream, the Gemini API and a docs MCP endpoint that is down.
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { WebSocket as Socket } from "ws";

test("live cues over the server: speed, memory, handled cues, reconnect and model failures", { timeout: 60_000 }, async (t) => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "live-cue-test-"));
  let mode = "ok";
  const prompts = [];
  const liveUrls = [];
  const botRequests = [];
  let docsRequests = 0;
  let bots = 0;
  const provider = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/bots/create_bot") { botRequests.push(body); return response.end(JSON.stringify({ bot_id: `bot-${++bots}` })); }
    if (request.url.includes("/remove_bot")) return response.end("{}");
    if (request.url === "/docs-mcp") { docsRequests++; response.statusCode = 503; return response.end("{}"); }
    if (!request.url.includes(":generateContent")) { response.statusCode = 404; return response.end("{}"); }
    const prompt = body.contents?.[0]?.parts?.[0]?.text || "";
    if (!prompt.includes("<new_lines>")) { response.statusCode = 500; return response.end("{}"); } // report: use local rules
    prompts.push(prompt);
    liveUrls.push(request.url);
    if (mode === "slow") return; // never answers
    if (mode === "rate_limit") { response.statusCode = 429; return response.end(JSON.stringify({ error: { code: 429, message: "quota" } })); }
    const reply = (text) => response.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }] }));
    if (mode === "garbage") return reply("{not json");
    const fresh = prompt.split("<new_lines>")[1];
    const cues = fresh.includes("numbers every Monday") ? [{ type: "opportunity", topic: "opportunity:reporting", title: "Weekly reporting need",
      what: "Leadership asks for weekly numbers", why: "A recurring task worth solving", action: "Ask what the update contains",
      say: "What goes into that Monday update?", quote: "my leadership asks for numbers every Monday", evidence_ids: [], priority: "high", confidence: 0.9 },
    { type: "risk", topic: "concern:invented", title: "Invented", what: "x", why: "y", action: "z", say: "Our price is $10.",
      quote: "words that were never spoken here", evidence_ids: [], priority: "high", confidence: 0.99 }] : [];
    await delay(60);
    return reply(JSON.stringify({ cues, addressed_cue_ids: [], concern_updates: [], discovery_updates: [], stage: "discovery",
      signals: [], sentiment: "neutral", deal_temperature: 50 }));
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const providerUrl = `http://127.0.0.1:${provider.address().port}`;
  t.after(() => { provider.closeAllConnections(); provider.close(); });

  const env = { ...process.env, PORT: "0", MIA_LISTEN_HOST: "127.0.0.1", MIA_DATA_DIR: path.join(workspace, "data"), MIA_DESKTOP: "1",
    MIA_STITCH_MS: "20", MIA_CUE_TIMEOUT_MS: "700", MIA_CUE_MIN_GAP_MS: "0", MIA_CUE_DEBOUNCE_MS: "10", MIA_CUE_REP_WAIT_MS: "50",
    MIA_WEBHOOK_SECRET: "test-secret", MEETSTREAM_BASE_URL: providerUrl, GOOGLE_GEMINI_BASE_URL: providerUrl };
  for (const name of ["MIA_OFFLINE", "MIA_PROVIDER", "MEETSTREAM_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "PUBLIC_URL",
    "MIA_DATABASE_PROVIDER", "MIA_DATABASE_URL", "MIA_DATABASE_PATH", "MIA_DATABASE_NAME", "MIA_DOCS_MCP_URL", "MIA_DOCS_MCP_TOOL", "MIA_TRANSCRIPT_LANGUAGE"]) delete env[name];
  Object.assign(env, { MIA_PROVIDER: "gemini", GEMINI_API_KEY: "test-key", MEETSTREAM_API_KEY: "fixture-only",
    MIA_DOCS_MCP_URL: `${providerUrl}/docs-mcp`, MIA_DOCS_MCP_TOOL: "search_docs" });
  const server = spawn(process.execPath, ["server.js"], { env, stdio: ["ignore", "pipe", "pipe"] });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) { const closed = once(server, "close"); server.kill(); await closed; }
    await fs.rm(workspace, { recursive: true, force: true });
  });
  server.stderr.resume();
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Server did not start")), 8_000);
    server.stdout.on("data", (data) => {
      const match = data.toString().match(/running at http:\/\/localhost:(\d+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  const origin = `http://127.0.0.1:${port}`;
  const send = (method, route, body) => fetch(origin + route, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const post = (route, body) => send("POST", route, body);

  const client = await (await post("/api/clients", { name: "Dana Cruz", company: "Fictional Freight" })).json();
  assert.equal((await send("PUT", "/api/settings", { MIA_GEMINI_LIVE_MODEL: "another-model" })).status, 400);
  await send("PUT", "/api/settings", { PUBLIC_URL: "https://tunnel.example.test", MIA_GEMINI_LIVE_MODEL: "gemini-flash-latest" });
  const started = await post("/api/sessions", { clientId: client.id, source: "meetstream", repName: "", lensEnabled: true,
    meetingLink: "https://meet.google.com/abc-defg-hij" });
  assert.equal(started.status, 200);
  const session = await started.json();
  assert.equal(botRequests[0].recording_config.transcript.provider.meetstream_streaming.language, "en");
  const route = `/api/sessions/${session.id}`;

  const open = async () => {
    const socket = new Socket(`${origin.replace("http:", "ws:")}/ws?session=${session.id}`);
    const messages = [];
    socket.on("message", (value) => messages.push({ ...JSON.parse(value), at: Date.now() }));
    const waitFor = async (check, what, timeout = 6_000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const found = messages.find(check);
        if (found) return found;
        await delay(10);
      }
      assert.fail(`Timed out waiting for ${what}`);
    };
    await waitFor((message) => message.type === "hello", "hello");
    return { socket, messages, waitFor };
  };
  const dashboard = await open();
  const overlay = await open();
  t.after(() => { dashboard.socket.close(); overlay.socket.close(); });
  const speak = (speaker, text) => post("/webhooks/meetstream/transcript?token=test-secret", { bot_id: "bot-1", speaker, utterance: text });
  const cueAbout = (topic) => (message) => message.type === "suggestion" && message.data.topic === topic;

  // 1. A statement raises a rule cue at once, to every open view.
  let sentAt = Date.now();
  await speak("Alex", "Thanks for joining, how is dispatch going today?");
  await speak("Dana Cruz", "Honestly this whole thing looks too expensive for us.");
  const price = await dashboard.waitFor(cueAbout("concern:price"), "price cue");
  const ruleMs = price.at - sentAt;
  assert.ok(ruleMs < 2_000, `rule cue took ${ruleMs} ms`);
  await overlay.waitFor(cueAbout("concern:price"), "price cue on the overlay");

  // 2. The presenter is identified, which re-reads the call.
  assert.equal((await send("PATCH", `${route}/speakers`, { repSpeaker: "Nobody" })).status, 400);
  assert.equal((await send("PATCH", `${route}/speakers`, { repSpeaker: "Alex" })).status, 200);
  const roles = await dashboard.waitFor((message) => message.type === "roles", "roles");
  assert.equal(roles.data.transcript[0].role, "rep");

  // 3. The model adds what rules cannot see; its invented cue is rejected.
  sentAt = Date.now();
  await speak("Dana Cruz", "Also my leadership asks for numbers every Monday.");
  const reporting = await dashboard.waitFor(cueAbout("opportunity:reporting"), "model cue");
  const modelMs = reporting.at - sentAt;
  assert.ok(!dashboard.messages.some(cueAbout("concern:invented")));
  assert.match(prompts.at(-1), /too expensive/, "earlier lines stay in context");
  assert.match(liveUrls.at(-1), /gemini-flash-latest:generateContent/, "the saved speed choice applies without a restart");

  // 4. Asking the suggested question closes the cue everywhere.
  await speak("Alex", "What goes into that Monday update?");
  await overlay.waitFor((message) => message.type === "cue_update" && message.data.id === reporting.data.id && message.data.status === "addressed", "addressed");

  // 5. Marking a cue syncs both views; unknown statuses are refused.
  assert.equal((await post(`${route}/suggestions/${price.data.id}`, { status: "deleted" })).status, 400);
  await speak("Dana Cruz", "We are also looking at Routewise for this.");
  const rival = await dashboard.waitFor(cueAbout("competitor:routewise"), "competitor cue");
  assert.deepEqual(await (await post(`${route}/suggestions/${rival.data.id}`, { status: "dismissed" })).json(), { ok: true });
  await overlay.waitFor((message) => message.type === "cue_update" && message.data.id === rival.data.id && message.data.status === "dismissed", "dismissal on the overlay");

  // 6. Reconnecting replays cues and call memory.
  overlay.socket.close();
  const again = await open();
  t.after(() => again.socket.close());
  const hello = again.messages[0].data;
  assert.ok(hello.suggestions.some((cue) => cue.id === rival.data.id && cue.status === "dismissed"));
  assert.ok(hello.intel.concerns.some((item) => item.key === "price"));
  assert.equal(hello.intel.competitors[0].name, "Routewise");
  assert.equal(hello.speakers.find((item) => item.name === "Alex").role, "rep");

  // 7. Docs search is down: cues are unaffected.
  await speak("Dana Cruz", "Do you support SAML single sign-on for our staff?");
  await dashboard.waitFor((message) => message.type === "suggestion" && /SAML/.test(message.data.what), "technical cue");
  // The lookup runs in the background, so the cue can arrive before the request reaches the stand-in.
  for (const end = Date.now() + 6_000; !docsRequests && Date.now() < end;) await delay(10);
  assert.ok(docsRequests >= 1, "the product docs lookup was attempted");

  // 8. Model failures are reported and rules keep cueing.
  const degraded = (pattern) => (message) => message.type === "intel" && message.data.ai.mode === "degraded" && pattern.test(message.data.ai.detail);
  mode = "garbage";
  await speak("Dana Cruz", "Our warehouse team starts very early each day.");
  // Wait for the line itself: the next one from the same speaker would otherwise be stitched onto it.
  await dashboard.waitFor((message) => message.type === "utterance" && /warehouse team/.test(message.data.text), "warehouse line");
  await dashboard.waitFor(degraded(/unreadable/), "unreadable answer");
  mode = "slow";
  await speak("Dana Cruz", "We are currently using Fleetio for the vans.");
  await dashboard.waitFor(cueAbout("competitor:fleetio"), "rule cue while the model hangs");
  await dashboard.waitFor(degraded(/longer than/), "deadline");
  await delay(30);
  mode = "ok";
  const before = Date.now();
  // Two failures in a row pause the model; speech during the pause still produces signals and cues.
  await speak("Dana Cruz", "Our finance director has to sign off on this.");
  await dashboard.waitFor((message) => message.type === "utterance" && /finance director/.test(message.data.text) && message.at >= before, "line during pause");

  const meetingResponse = await post(`${route}/end`, {});
  assert.equal(meetingResponse.status, 200);
  const meeting = await meetingResponse.json();
  assert.ok(Date.now() - before < 10_000);
  assert.equal(meeting.transcript.length, 9);
  assert.equal(meeting.transcript[0].role, "rep");
  assert.equal(meeting.call_state.discovery.find((item) => item.key === "decision_makers").status, "captured");
  assert.ok(meeting.call_state.timeouts >= 1);
  assert.ok(meeting.signals.length >= 1);
  assert.equal(new Set(meeting.suggestions.map((cue) => cue.topic)).size, meeting.suggestions.length, "no subject appears twice");
  assert.ok(meeting.suggestions.every((cue) => cue.title && cue.status && typeof cue.latency_ms === "number"));
  assert.doesNotMatch(JSON.stringify(meeting.suggestions), /\$10|never spoken/);
  assert.equal((await fetch(`${origin}/api/meetings/${session.id}`)).status, 200);
  t.diagnostic(`webhook to rule cue ${ruleMs} ms; webhook to model cue ${modelMs} ms with a 60 ms stand-in model`);
});

test("a model request that hangs cannot block ending the call", { timeout: 30_000 }, async (t) => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "live-cue-end-"));
  const liveUrls = [];
  const provider = http.createServer((request, response) => {
    request.resume();
    if (request.url.includes("flash")) liveUrls.push(request.url);
    if (request.url === "/bots/create_bot") return response.end(JSON.stringify({ bot_id: "bot-1" }));
    if (request.url.includes("/remove_bot")) return response.end("{}");
    if (request.url.includes("gemini-pro")) { response.statusCode = 500; return response.end("{}"); }
    // live model: never answer
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const providerUrl = `http://127.0.0.1:${provider.address().port}`;
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  const env = { ...process.env, PORT: "0", MIA_LISTEN_HOST: "127.0.0.1", MIA_DATA_DIR: path.join(workspace, "data"), MIA_DESKTOP: "1",
    MIA_STITCH_MS: "20", MIA_CUE_TIMEOUT_MS: "800", MIA_PROVIDER: "gemini", GEMINI_API_KEY: "test-key", MEETSTREAM_API_KEY: "fixture-only",
    MIA_WEBHOOK_SECRET: "test-secret", MEETSTREAM_BASE_URL: providerUrl, GOOGLE_GEMINI_BASE_URL: providerUrl };
  for (const name of ["MIA_OFFLINE", "GOOGLE_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "PUBLIC_URL", "MIA_GEMINI_MODEL", "MIA_GEMINI_LIVE_MODEL",
    "MIA_DATABASE_PROVIDER", "MIA_DATABASE_URL", "MIA_DATABASE_PATH", "MIA_DATABASE_NAME", "MIA_DOCS_MCP_URL", "MIA_DOCS_MCP_TOOL"]) delete env[name];
  const server = spawn(process.execPath, ["server.js"], { env, stdio: ["ignore", "pipe", "ignore"] });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) { const closed = once(server, "close"); server.kill(); await closed; }
    await fs.rm(workspace, { recursive: true, force: true });
  });
  const port = await new Promise((resolve) => server.stdout.on("data", (data) => {
    const match = data.toString().match(/running at http:\/\/localhost:(\d+)/);
    if (match) resolve(match[1]);
  }));
  const origin = `http://127.0.0.1:${port}`;
  const send = (method, route, body) => fetch(origin + route, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  // The pre-call brief uses the deep model, which fails fast here and falls back to local rules.
  const client = await (await send("POST", "/api/clients", { name: "Dana Cruz" })).json();
  await send("PUT", "/api/settings", { PUBLIC_URL: "https://tunnel.example.test" });
  const session = await (await send("POST", "/api/sessions", { clientId: client.id, source: "meetstream", lensEnabled: true,
    meetingLink: "https://meet.google.com/abc-defg-hij" })).json();
  await send("POST", "/webhooks/meetstream/transcript?token=test-secret", { bot_id: "bot-1", speaker: "Dana Cruz", utterance: "This is too expensive for our team." });
  await delay(600); // let the live request start
  const started = Date.now();
  const response = await send("POST", `/api/sessions/${session.id}/end`, {});
  assert.equal(response.status, 200);
  const meeting = await response.json();
  assert.ok(Date.now() - started < 5_000, `ending took ${Date.now() - started} ms`);
  assert.equal(meeting.suggestions.length, 1);
  assert.equal(meeting.signals.length, 1);
  assert.match(liveUrls[0], /gemini-flash-lite-latest:generateContent/, "live cues default to the fast model");
});
