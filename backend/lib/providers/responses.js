// OpenAI and xAI (Grok) providers. Both serve the Responses API with strict JSON-schema output.
import { z } from "zod";

export const createOpenAI = (apiKey) => createResponses(apiKey, {
  id: "openai", label: "OpenAI", keyName: "OPENAI_API_KEY",
  baseUrl: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
  model: process.env.MIA_OPENAI_MODEL || "gpt-6.2-sol",
  liveModel: process.env.MIA_OPENAI_LIVE_MODEL || "gpt-6-luna",
});

export const createGrok = (apiKey) => createResponses(apiKey, {
  id: "grok", label: "Grok", keyName: "XAI_API_KEY",
  baseUrl: process.env.XAI_BASE_URL || "https://api.x.ai/v1",
  model: process.env.MIA_XAI_MODEL || "grok-4.7",
  liveModel: process.env.MIA_XAI_LIVE_MODEL || "grok-4.7",
});

function createResponses(apiKey, { id, label, keyName, baseUrl, model, liveModel }) {
  if (!apiKey) return null;
  const select = (tier) => (tier === "live" ? liveModel : model);
  const jsonSchemas = new Map();

  return {
    name: (tier) => `${id} (${select(tier)})`,
    async generate({ system, schema, prompt, effort = "medium", tier = "deep", maxTokens = 16000, signal }) {
      if (!jsonSchemas.has(schema)) {
        const { $schema, ...jsonSchema } = z.toJSONSchema(schema);
        jsonSchemas.set(schema, jsonSchema);
      }
      const body = {
        model: select(tier),
        input: [{ role: "system", content: system }, { role: "user", content: prompt }],
        text: { format: { type: "json_schema", name: "cuelensa_output", strict: true, schema: jsonSchemas.get(schema) } },
        reasoning: { effort },
        max_output_tokens: maxTokens,
        store: false, // client context and call text must not be retained for later retrieval
      };
      const send = () => fetch(`${baseUrl.replace(/\/+$/, "")}/responses`, {
        method: "POST", redirect: "error", ...(signal && { signal }),
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      let res = await send();
      // A model override without reasoning support rejects the field; retry once without it.
      if (res.status === 400 && /reasoning/i.test(await res.clone().text())) {
        delete body.reasoning;
        res = await send();
      }
      if (!res.ok) throw Object.assign(new Error(`${label} request failed`), { status: res.status });
      const data = await res.json();
      const parts = (data.output || []).flatMap((item) => (item.type === "message" ? item.content || [] : []));
      if (parts.some((part) => part.type === "refusal")) {
        console.warn(`[mia] ${label} declined the request.`);
        return null;
      }
      if (data.status !== "completed") {
        console.warn(`[mia] ${label} response status=${data.status}`);
        return null;
      }
      let output;
      try { output = JSON.parse(parts.filter((part) => part.type === "output_text").map((part) => part.text).join("")); }
      catch { output = undefined; }
      const parsed = schema.safeParse(output);
      if (!parsed.success) {
        console.warn(`[mia] ${label} output failed schema validation.`);
        return null;
      }
      return parsed.data;
    },
    describeError(err) {
      if (err.status === 401) return `${label} auth failed - check ${keyName}`;
      if (err.status === 429) return `${label} rate limited`;
      return err.status ? `${label} API error ${err.status}` : `${label} call failed`;
    },
  };
}
