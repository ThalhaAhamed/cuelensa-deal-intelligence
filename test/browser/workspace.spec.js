import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dataDir, child, provider, origin, dispatch;

test.beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "cuelensa-browser-"));
  provider = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/bots/create_bot") {
      dispatch = JSON.parse(raw);
      return res.end(JSON.stringify({ bot_id: "browser-fixture-bot" }));
    }
    if (req.url === "/bots/browser-fixture-bot/remove_bot") return res.end("{}");
    res.writeHead(404).end("{}");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  child = spawn(process.execPath, ["server.js"], {
    stdio: ["ignore", "pipe", "inherit"],
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      PORT: "0", MIA_DATA_DIR: dataDir, MIA_PROVIDER: "offline", MIA_LISTEN_HOST: "127.0.0.1",
      PUBLIC_URL: "https://callback.example.test", MEETSTREAM_API_KEY: "fixture-only",
      MEETSTREAM_BASE_URL: `http://127.0.0.1:${provider.address().port}`,
      MIA_STITCH_MS: "25", MIA_ANALYZE_EVERY: "1",
    },
  });
  origin = await new Promise((resolve, reject) => {
    let output = "";
    child.stdout.on("data", part => {
      output += part;
      const match = output.match(/running at http:\/\/localhost:(\d+)/);
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    });
    child.once("error", reject);
    child.once("exit", code => reject(Error(`Preview exited with code ${code}.`)));
  });
});

test.afterAll(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = once(child, "close");
    child.kill();
    await closed;
  }
  if (provider?.listening) await new Promise(resolve => provider.close(resolve));
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

test("all main routes fit desktop, tablet, and mobile and pass automated accessibility checks", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin);
  const nav = page.getByRole("navigation", { name: "Application" });
  for (const width of [1440, 768, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [link, view] of [["Workspace", "home"], ["Prepare", "prep"], ["Live call", "live"], ["Reports", "report"], ["Settings", "settings"]]) {
      const target = nav.getByRole("link", { name: link, exact: true });
      await target.click();
      await expect(target).toHaveAttribute("aria-current", "page");
      await expect(page.locator(`#view-${view}`)).toBeVisible();
      const widthDelta = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(widthDelta, `${link} at ${width}px`).toBeLessThanOrEqual(1);
      if (width === 1440) {
        const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
        expect.soft(report.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), link).toEqual([]);
      }
    }
  }
  expect(errors).toEqual([]);
});

test("profile, brief, document, toggle, compact overlay, report, and deletion work together", async ({ page, request }) => {
  await page.goto(origin + "/#view-prep");
  await page.getByRole("button", { name: "+ New", exact: true }).click();
  await page.getByRole("textbox", { name: "Contact name", exact: true }).fill("Fictional Contact");
  await page.getByRole("textbox", { name: "Company", exact: true }).fill("Browser Test Company");
  await page.getByRole("button", { name: "Save client", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Browser Test Company", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^(Generate|Regenerate) brief$/ }).click();
  await expect(page.getByText("What prompted you to look at this now?", { exact: true }).first()).toBeVisible();
  const [client] = await (await request.get(origin + "/api/clients")).json();
  await page.locator("#fileInput").setInputFiles({
    name: "Fictional integration guide.txt", mimeType: "text/plain", buffer: Buffer.from("Live transcript updates are delivered to a webhook."),
  });
  await page.getByRole("button", { name: "Approve source for Fictional integration guide.txt" }).click();
  await expect(page.getByText("Approved source", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: /^Meeting bot MeetStream/ })).toBeChecked();
  await expect(page.getByRole("button", { name: "Send bot", exact: true })).toBeVisible();
  await page.getByRole("radio", { name: /^Meeting bot \+ Client Lens/ }).check();
  await expect(page.locator("#meetingModeHelp")).toHaveText("Same MeetStream recording and report, with live coaching cues turned on.");
  await page.getByRole("textbox", { name: "Meeting link", exact: true }).fill("https://meet.google.com/abc-defg-hij");
  await page.getByRole("textbox", { name: "Your meeting name", exact: true }).fill("Demo Presenter");
  await page.getByRole("button", { name: "Send bot with Client Lens", exact: true }).click();
  const lens = page.getByRole("switch", { name: "Client Lens", exact: true });
  await expect(lens).toBeChecked();
  await lens.uncheck();
  await expect(lens).not.toBeChecked();
  await lens.check();
  await expect(lens).toBeChecked();
  await expect(page.locator("#cuePanel")).toBeVisible(); // the PATCH has finished and the hidden tiles are back
  // Every live panel stays readable at each layout breakpoint.
  for (const width of [1440, 1000, 720, 360]) {
    await page.setViewportSize({ width, height: 800 });
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      narrowest: Math.min(...[...document.querySelectorAll(".bento-live > .tile")].map(tile => tile.getBoundingClientRect().width)),
      grid: document.querySelector(".bento-live").clientWidth,
    }));
    expect(layout.overflow, `overflow at ${width}px`).toBeLessThanOrEqual(1);
    expect(layout.narrowest, `narrowest panel at ${width}px`).toBeGreaterThan(Math.min(240, layout.grid * 0.9));
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  const liveAxe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(liveAxe.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) }))).toEqual([]);
  const overlayEvent = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Open cue overlay" }).click();
  const overlay = await overlayEvent;
  let overlaySocket;
  let overlayConnections = 0;
  await overlay.routeWebSocket(url => url.pathname === "/ws", socket => {
    socket.connectToServer();
    overlaySocket = socket;
    overlayConnections++;
  });
  await overlay.reload();
  await expect(overlay.getByRole("heading", { name: "Browser Test Company", exact: true })).toBeVisible();
  await overlay.setViewportSize({ width: 360, height: 420 });
  expect(dispatch.audio_required).toBe(true);
  const callback = new URL(dispatch.live_transcription_required.webhook_url);
  const webhook = await request.post(origin + callback.pathname + callback.search, {
    data: { bot_id: "browser-fixture-bot", speakerName: "Fictional Contact", utterance: "How do we get live transcript updates via web hook? We need a 2 2nd latency target." },
  });
  expect(webhook.ok()).toBeTruthy();
  // The overlay shows the approved answer itself; the hidden link only feeds the Windows Lens.
  const sourceButton = overlay.locator("#sourceBtn");
  await expect(overlay.locator("#sayText")).toHaveText("Live transcript updates are delivered to a webhook.");
  await expect(overlay.locator("#saySources")).toContainText("Fictional integration guide.txt");
  await expect(overlay.getByRole("link", { name: "View source" })).toHaveCount(0);
  await overlaySocket.close({ code: 1012, reason: "Fixture connection restart" });
  await expect.poll(() => overlayConnections).toBe(2);
  await expect(overlay.locator("#sayText")).toBeVisible();
  await expect(overlay.locator("#sayText")).toHaveText("Live transcript updates are delivered to a webhook.");
  const firstSource = await sourceButton.getAttribute("href");
  const followUp = "How does using an existing session affect delivery of live transcript updates to the webhook?";
  const sendQuestion = async (utterance) => {
    const response = await request.post(origin + callback.pathname + callback.search, {
      data: { bot_id: "browser-fixture-bot", speakerName: "Fictional Contact", utterance },
    });
    expect(response.ok()).toBeTruthy();
    await expect(page.locator("#transcript")).toContainText(utterance);
  };
  await sendQuestion(followUp);
  await expect(sourceButton).not.toHaveAttribute("href", firstSource);
  const followUpSource = await sourceButton.getAttribute("href");
  await sendQuestion(`Sure. ${followUp}`);
  const reveal = page.getByRole("button", { name: "Reveal technical cues" });
  const workspaceSource = page.getByRole("button", { name: "View source", exact: true });
  await expect(reveal).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Technical source available", { exact: true })).toHaveCount(0);
  await expect(workspaceSource).toHaveCount(0);
  await reveal.click();
  await expect(page.getByRole("button", { name: "Hide technical cues" })).toHaveAttribute("aria-expanded", "true");
  await expect(workspaceSource).toHaveCount(2);
  await workspaceSource.first().click();
  await expect(page.getByRole("dialog")).toContainText("Live transcript updates are delivered to a webhook.");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Hide technical cues" }).click();
  await expect(workspaceSource).toHaveCount(0);
  await reveal.click();
  const nav = page.getByRole("navigation", { name: "Application" });
  await nav.getByRole("link", { name: "Prepare", exact: true }).click();
  await nav.getByRole("link", { name: "Live call", exact: true }).click();
  await expect(reveal).toHaveAttribute("aria-expanded", "false");
  await expect(workspaceSource).toHaveCount(0);
  const details = await page.context().newPage();
  await details.goto(origin + followUpSource);
  await expect(details.getByRole("dialog")).toContainText(followUp);
  await expect(details.getByRole("dialog")).toContainText("Live transcript updates are delivered to a webhook.");
  await expect(sourceButton).toHaveAttribute("href", followUpSource);
  await details.reload();
  await expect(details.getByRole("button", { name: "Reveal technical cues" })).toBeVisible();
  await expect(details.getByRole("dialog")).toBeHidden();
  await details.close();
  await sendQuestion("And which payload fields come through?");
  await expect(overlay.locator("#sayText")).toHaveText("Which event should trigger delivery, and what fields does your receiver need?");
  await expect(overlay.locator("#saySources")).toBeEmpty();
  await expect(page.getByText("Clarify before answering", { exact: true })).toHaveCount(0);
  await sendQuestion("We spend three hours every day reconciling the exports.");
  await expect(overlay.locator("#sayTitle")).toHaveText("Quantify the pain");
  await expect(page.getByText(/Operational pain described/).first()).toBeVisible();
  await page.getByRole("button", { name: "End call & build report" }).click();
  await expect(page.getByRole("button", { name: "Download report" })).toBeVisible();
  await expect(page.locator(".report-narrative")).toContainText("5-turn call with Browser Test Company");
  await expect(page.getByRole("heading", { name: "Technical sources", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^View source/ }).first().click();
  await expect(page.getByRole("dialog")).toContainText("Live transcript updates are delivered to a webhook.");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByText("No agreed follow-ups were captured.")).toBeVisible();
  await page.getByText("Corrected transcript (5 lines)", { exact: true }).click();
  await expect(page.locator(".report-transcript").getByText(/We need a two-second latency target/)).toBeVisible();
  await page.getByText("Raw transcript (5 lines)", { exact: true }).click();
  await expect(page.locator(".report-transcript").getByText(/We need a 2 2nd latency target/)).toBeVisible();
  const reportAxe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(reportAxe.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) }))).toEqual([]);
  const reportId = new URL(page.url()).searchParams.get("session");
  expect(reportId).toBeTruthy();
  const overlayReport = overlay.getByRole("link", { name: "Report", exact: true });
  await expect(overlayReport).toBeVisible();
  await expect(overlayReport).toHaveAttribute("href", `/?session=${encodeURIComponent(reportId)}`);
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download report" }).click();
  expect((await downloaded).suggestedFilename()).toMatch(/\.md$/);
  const deletion = await request.delete(`${origin}/api/clients/${client.id}`);
  expect(deletion.ok()).toBeTruthy();
  expect((await request.get(`${origin}/api/meetings/${reportId}`)).status()).toBe(404);
});

test("settings preserve saved secrets and show database and MCP connection feedback", async ({ page, request }) => {
  await page.goto(origin + "/#view-settings");
  // This server runs without cloud AI, so that choice is listed for it; a new install never offers it.
  await expect(page.locator('select[name="MIA_PROVIDER"] option')).toHaveText(
    ["Auto-select from configured providers", "Google Gemini", "Anthropic Claude", "OpenAI", "xAI Grok", "No cloud AI"]);
  await page.getByRole("button", { name: "Test saved connection", exact: true }).click();
  await expect(page.locator("#docsStatus")).toContainText("Save the MCP endpoint");
  const speed = page.getByLabel("Gemini live cue speed");
  await expect(speed).toHaveValue("gemini-flash-lite-latest");
  await speed.selectOption({ label: "Standard (Flash)" });
  await page.getByLabel("SQLite filename", { exact: true }).fill("qa-workspace.sqlite");
  await page.getByLabel("Bearer token", { exact: true }).fill("fictional-browser-fixture");
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(page.locator("#settingsStatus")).toContainText("Restart Cuelensa");
  await expect(page.locator("#databaseStatus")).toContainText("qa-workspace.sqlite");
  await expect(page.getByLabel("Bearer token", { exact: true })).toHaveValue("");
  await expect(speed).toHaveValue("gemini-flash-latest");
  const settings = await (await request.get(origin + "/api/settings")).json();
  expect(settings.options.MIA_GEMINI_LIVE_MODEL).toBe("gemini-flash-latest");
  expect(settings.configured.MIA_DOCS_MCP_TOKEN).toBeTruthy();
  expect(JSON.stringify(settings)).not.toContain("fictional-browser-fixture");

  // Saving again with the token field blank keeps the configured token, and still never returns it.
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(page.locator("#settingsStatus")).not.toHaveText("Saving…");
  const again = await (await request.get(origin + "/api/settings")).json();
  expect(again.configured.MIA_DOCS_MCP_TOKEN).toBeTruthy();
  expect(JSON.stringify(again)).not.toContain("fictional-browser-fixture");

  // Removing a saved key does not discard unsaved edits to other fields.
  await page.getByLabel("SQLite filename", { exact: true }).fill("unsaved.sqlite");
  await page.locator('[data-remove-key="MIA_DOCS_MCP_TOKEN"]').click();
  await expect(page.locator("#settingsStatus")).toHaveText("Key removed.");
  await expect(page.getByLabel("SQLite filename", { exact: true })).toHaveValue("unsaved.sqlite");
  expect((await (await request.get(origin + "/api/settings")).json()).configured.MIA_DOCS_MCP_TOKEN).toBeFalsy();
});
