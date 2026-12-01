import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

test("OpenAI and Grok are selectable system providers that return validated structured output", async (t) => {
  const requests = [];
  let reply;
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push({ url: req.url, authorization: req.headers.authorization, body: JSON.parse(raw) });
    const [status, json] = reply(requests.at(-1).body);
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(json));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "cuelensa-providers-"));
  t.after(() => { server.close(); return fs.rm(data, { recursive: true, force: true }).catch(() => {}); });
  for (const key of Object.keys(process.env)) if (/^(MIA_|GEMINI|GOOGLE_|ANTHROPIC|OPENAI|XAI)/.test(key)) delete process.env[key];
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  Object.assign(process.env, { MIA_DATA_DIR: data, OPENAI_API_KEY: "openai-test", XAI_API_KEY: "xai-test", OPENAI_BASE_URL: base, XAI_BASE_URL: base });

  const { engine, cueModel } = await import("../backend/lib/ai.js");
  const { createOpenAI, createGrok } = await import("../backend/lib/providers/responses.js");
  assert.equal(engine(), "openai (gpt-6.2-sol)"); // auto: OpenAI comes before Grok
  assert.deepEqual(cueModel(), { name: "openai (gpt-6-luna)", timeoutMs: 15000 });
  process.env.MIA_PROVIDER = "xai";
  assert.equal(engine(), "grok (grok-4.7)");
  process.env.MIA_PROVIDER = "openai";
  delete process.env.OPENAI_API_KEY;
  assert.equal(engine(), "offline", "an explicit choice never falls back to another vendor");

  const schema = z.object({ answer: z.string() });
  const message = (text, type = "output_text") => ({ status: "completed",
    output: [{ type: "reasoning" }, { type: "message", content: [type === "refusal" ? { type, refusal: text } : { type, text }] }] });
  const input = { system: "rules", prompt: "question", schema };

  for (const [create, key, model] of [[createOpenAI, "openai-test", "gpt-6-luna"], [createGrok, "xai-test", "grok-4.7"]]) {
    reply = () => [200, message('{"answer":"yes"}')];
    assert.deepEqual(await create(key).generate({ ...input, tier: "live", effort: "low" }), { answer: "yes" });
    const { url, authorization, body } = requests.at(-1);
    assert.equal(url, "/v1/responses");
    assert.equal(authorization, `Bearer ${key}`);
    assert.equal(body.model, model);
    assert.equal(body.store, false);
    assert.deepEqual(body.reasoning, { effort: "low" });
    assert.equal(body.text.format.strict, true);
    assert.deepEqual(body.text.format.schema, { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false });
  }

  const openai = createOpenAI("openai-test");
  reply = () => [200, message("no", "refusal")];
  assert.equal(await openai.generate(input), null);
  reply = () => [200, message('{"answer":5}')];
  assert.equal(await openai.generate(input), null);
  reply = () => [200, { status: "incomplete", output: [] }];
  assert.equal(await openai.generate(input), null);
  reply = (body) => (body.reasoning ? [400, { error: { message: "Unsupported parameter: reasoning.effort" } }] : [200, message('{"answer":"ok"}')]);
  const sent = requests.length;
  assert.deepEqual(await openai.generate(input), { answer: "ok" });
  assert.deepEqual(requests.slice(sent).map((request) => Boolean(request.body.reasoning)), [true, false]);
  reply = () => [401, { error: { message: "bad key openai-test" } }];
  await assert.rejects(openai.generate(input), (error) => {
    assert.equal(openai.describeError(error), "OpenAI auth failed - check OPENAI_API_KEY");
    return error.status === 401 && !error.message.includes("openai-test");
  });
  assert.equal(createGrok(""), null);
});

test("every system output schema meets strict structured output rules", async () => {
  const { KnowledgeBase, PostCallReport, ProfileUpdate } = await import("../backend/lib/schemas.js");
  const { CueAnalysis } = await import("../backend/lib/cue/model.js");
  const check = (node, at) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false, at);
      assert.deepEqual([...(node.required || [])].sort(), Object.keys(node.properties || {}).sort(), at);
    }
    for (const [key, child] of Object.entries(node)) check(child, `${at}.${key}`);
  };
  for (const [name, schema] of Object.entries({ KnowledgeBase, PostCallReport, ProfileUpdate, CueAnalysis })) check(z.toJSONSchema(schema), name);
});
