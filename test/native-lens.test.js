import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

test("Windows private Lens keeps answers and sources protected in both pointer modes", {
  skip: process.platform !== "win32",
  timeout: 15000,
}, async t => {
  const folder = await mkdtemp(path.join(tmpdir(), "cuelensa-private-lens-"));
  let host;
  try {
    await promisify(execFile)("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-File", path.resolve("browser-extension/windows/install.ps1"),
      "-BuildOnly", "-SmokeTest", "-InstallDirectory", folder, "-ExtensionId", "a".repeat(32),
    ], { windowsHide: true });
    host = spawn(path.join(folder, "PrivateLens.exe"), { windowsHide: true });
    const exited = once(host, "exit");
    function send(message) {
      const payload = Buffer.from(JSON.stringify(message));
      const length = Buffer.alloc(4);
      length.writeUInt32LE(payload.length);
      host.stdin.write(Buffer.concat([length, payload]));
    }
    let buffer = Buffer.alloc(0);
    let layered = false;
    let step = 0; // 0: first cue, 1: same cue with another citation, 2: a cue from an older feed
    const answer = "The live transcript is sent to a webhook.";
    const citation = {
      ownership: "Product capability",
      name: "Fixture documentation",
      quote: "A longer excerpt that wraps in the private source window. ".repeat(5),
    };
    for await (const chunk of host.stdout) {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
        const size = buffer.readUInt32LE(0);
        const reply = JSON.parse(buffer.subarray(4, 4 + size));
        buffer = buffer.subarray(4 + size);
        if (reply.type === "error" && process.env.GITHUB_ACTIONS === "true") {
          assert.match(reply.value, /Windows could not (exclude both Lens windows|verify capture exclusion)/);
          host.stdin.end();
          assert.deepEqual(await exited, [0, null]);
          t.diagnostic("The hosted runner lacks capture exclusion. The companion refused to show cues.");
          return;
        }
        if (reply.type === "ready") {
          assert.ok(reply.value.cueOpacity > 0 && reply.value.cueOpacity <= 1);
          assert.ok(reply.value.sourcesOpacity > 0 && reply.value.sourcesOpacity <= 1);
          layered = reply.value.cueOpacity < 1;
          send({
            title: "Fixture cue with a long title that wraps across the private card",
            text: answer,
            link: "https://example.test/?session=mtg_a11ce&cue=sug_a11ce",
            sources: [citation],
          });
          send({ action: "showSources" });
        } else {
          assert.deepEqual(reply, { type: "sourceCheck", value: {
            visible: true,
            cards: step === 1 ? 2 : 1,
            answer: step ? citation.quote.slice(0, 280) : answer,
            pointer: layered ? { on: true, off: false, sourceOn: false, sourceOff: false, restored: true } : null,
          } });
          if (step === 0) {
            step = 1;
            // The gate keeps a cue's link when it adds a citation, so new citations must replace the old cards.
            send({
              title: "Same cue, one more citation",
              link: "https://example.test/?session=mtg_a11ce&cue=sug_a11ce",
              sources: [citation, { ...citation, name: "Second fixture documentation" }],
            });
            send({ action: "showSources" });
            continue;
          }
          if (step === 1) {
            step = 2;
            send({
              title: "Cue from an older feed",
              link: "https://example.test/?session=mtg_a11ce&cue=sug_faded",
              sources: [citation],
            });
            send({ action: "showSources" });
            continue;
          }
          host.stdin.end();
          assert.deepEqual(await exited, [0, null]);
          return;
        }
      }
    }
    assert.fail("The companion closed before displaying the protected source box.");
  } finally {
    if (host?.exitCode === null && host?.signalCode === null) {
      const stopped = once(host, "exit");
      host.kill();
      await stopped;
    }
    await rm(folder, { recursive: true, force: true });
  }
});
