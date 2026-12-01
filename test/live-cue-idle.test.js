import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

test("a quiet transcript warns while the bot is in the meeting, and ends the call only once it has left", { timeout: 20_000 }, async (t) => {
  let status = "InMeeting";
  const provider = http.createServer((request, response) => {
    request.resume();
    response.end(request.url.endsWith("/status") ? JSON.stringify({ status }) : "{}");
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "cuelensa-idle-"));
  t.after(() => { provider.close(); return fs.rm(data, { recursive: true, force: true }).catch(() => {}); });
  Object.assign(process.env, { MIA_DATA_DIR: data, MIA_PROVIDER: "offline", MIA_IDLE_END_MS: "400", MIA_STITCH_MS: "20",
    MEETSTREAM_API_KEY: "fixture", MEETSTREAM_BASE_URL: `http://127.0.0.1:${provider.address().port}` });
  const store = await import("../backend/lib/store.js");
  const { startSession, bindBot } = await import("../backend/lib/session.js");
  const client = await store.updateClient("cli_idle", () => ({ id: "cli_idle", name: "Example", meetings: [], documents: [] }));
  const session = startSession({ client, kb: null, repName: "Rep", source: "meetstream", lensEnabled: false });
  const labels = [];
  session.emit = (type, value) => { if (type === "bot") labels.push(value.event); };
  bindBot(session, "idle-bot");
  session.addUtterance({ speaker: "Client", text: "We are talking about the project today." });

  // Interim text alone keeps the call alive without any warning.
  for (let i = 0; i < 8; i++) { await delay(100); session.previewQuestion({ speaker: "Client", text: "and also" }); }
  assert.deepEqual(labels, []);
  await delay(900);
  assert.deepEqual(labels, ["mia.quiet"]);
  assert.equal(session.status, "live");
  session.addUtterance({ speaker: "Client", text: "Sorry, we are still here." });
  assert.deepEqual(labels, ["mia.quiet", "mia.listening"]);

  status = "Stopped";
  await delay(1200);
  assert.ok(labels.includes("mia.idle"));
  assert.notEqual(session.status, "live");
  await session.ending;
});
