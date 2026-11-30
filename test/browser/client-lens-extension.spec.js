import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { chromium, expect, test } from "@playwright/test";

test("Client Lens saves the workspace once and sends only the matching Meet cue to Windows", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "cuelensa-extension-test-"));
  const extension = path.join(temp, "extension");
  const meetUrl = "https://meet.google.com/abc-defg-hij";
  const docsUrl = "https://docs.example.com/product";
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    if (req.url !== "/overlay/?meet=abc-defg-hij") return res.end("<title>Fixture workspace</title>");
    res.end(`<section class="stack" data-meet-code="abc-defg-hij" data-session-id="mtg_deadbeef">
      <div id="status">Bot listening</div><div id="say"><h2 id="sayTitle">Product scope</h2>
      <p id="sayText" hidden>Example answer</p><a id="sourceBtn" href="/?session=mtg_deadbeef&amp;cue=sug_abcdef"
      data-sources='[{"name":"Product docs","url":"${docsUrl}","quote":"Example verified excerpt"}]'>View source</a></div>
      </section>`);
  });
  let context;
  try {
    await fs.cp("browser-extension", extension, { recursive: true });
    const manifestPath = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    manifest.host_permissions = ["https://meet.google.com/*", "http://localhost/*"];
    manifest.permissions.push("nativeMessaging");
    delete manifest.optional_permissions;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await new Promise(resolve => server.listen(0, resolve));
    const base = "http://localhost:" + server.address().port;
    context = await chromium.launchPersistentContext(path.join(temp, "profile"), {
      channel: "chromium", headless: true,
      args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const extensionOrigin = new URL(worker.url()).origin === "null"
      ? worker.url().replace(/\/[^/]+$/, "") : new URL(worker.url()).origin;

    const popup = await context.newPage();
    await popup.goto(extensionOrigin + "/popup.html");
    await expect(popup.getByRole("button")).toHaveCount(1);
    const [settings] = await Promise.all([context.waitForEvent("page"), popup.getByRole("button", { name: "Open Client Lens" }).click()]);
    await settings.getByLabel("Cuelensa workspace address").fill(base);
    await settings.getByRole("button", { name: "Save workspace" }).click();
    await expect(settings.getByRole("status")).toContainText("Workspace saved");
    await settings.reload();
    await expect(settings.getByLabel("Cuelensa workspace address")).toHaveValue(base);

    // Fake only the Windows transport here. The native smoke test exercises the actual protected windows.
    await worker.evaluate(() => {
      self.testNative = { updates: [], receive: null };
      chrome.runtime.connectNative = () => ({
        onDisconnect: { addListener() {} }, disconnect() {},
        postMessage(data) { self.testNative.updates.push(data); },
        onMessage: { addListener(callback) {
          self.testNative.receive = callback;
          queueMicrotask(() => callback({ type: "ready" }));
        } },
      });
    });
    const meet = await context.newPage();
    await meet.route(meetUrl, route => route.fulfill({ body: "<button>Meet control</button>" }));
    await meet.goto(meetUrl);
    expect(await worker.evaluate(async meetUrl => {
      const [tab] = await chrome.tabs.query({ url: meetUrl });
      return pair(tab.id);
    }, meetUrl)).toEqual({ ok: true });
    const feed = context.pages().find(page => page.url() === base + "/overlay/?meet=abc-defg-hij");
    expect(feed).toBeTruthy();
    const lastCue = () => worker.evaluate(() => self.testNative.updates.at(-1));
    await expect.poll(lastCue).toMatchObject({ title: "Product scope", text: "Example answer", sources: [{ url: docsUrl }] });
    await expect(meet.getByText("Example answer")).toHaveCount(0);
    await expect(meet.getByText("Product scope")).toHaveCount(0);

    await context.route(docsUrl, route => route.fulfill({ body: "Fixture product documentation" }));
    const [docs] = await Promise.all([context.waitForEvent("page"), worker.evaluate(() => {
      self.testNative.receive({ type: "open", value: 0 });
    })]);
    await docs.waitForURL(docsUrl);

    await feed.evaluate(() => { document.querySelector(".stack").dataset.meetCode = "xyz-zzzz-xyz"; });
    await expect.poll(lastCue).toEqual({ status: "This workspace needs an update to match your Meet." });
    await feed.evaluate(() => {
      const stack = document.querySelector(".stack");
      stack.dataset.meetCode = "abc-defg-hij";
      delete stack.dataset.sessionId;
    });
    await expect.poll(lastCue).toEqual({ status: "Bot listening" });
  } finally {
    await context?.close();
    server.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
