const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Overlay tabs this extension opened. Tabs that were already open are never closed. Kept in session storage because
// the service worker can restart while a call is running.
async function ownedOverlays() {
  return (await chrome.storage.session.get("ownedOverlays")).ownedOverlays || [];
}
async function claimOverlay(id) {
  await chrome.storage.session.set({ ownedOverlays: [...new Set([...await ownedOverlays(), id])] });
}
async function releaseOverlay(id) {
  const owned = await ownedOverlays();
  if (!owned.includes(id)) return;
  await chrome.storage.session.set({ ownedOverlays: owned.filter(item => item !== id) });
  await chrome.tabs.remove(id).catch(() => {});
}

let privateLens;
function closePrivateLens(keepTab) {
  privateLens?.close(keepTab);
}

function connectPrivateLens(meetId, pairing) {
  const port = chrome.runtime.connectNative("ai.cuelensa.private_lens");
  const connection = { meetId, close };
  privateLens = connection;
  let timer, activeCue, previous;
  let closed = false;

  function close(keepTab) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    if (privateLens === connection) privateLens = null;
    port.disconnect();
    if (pairing.id !== keepTab) releaseOverlay(pairing.id);
  }

  async function poll() {
    if (closed) return;
    try {
      const meet = await chrome.tabs.get(meetId);
      if (!meet.url || new URL(meet.url).origin !== "https://meet.google.com" ||
          new URL(meet.url).pathname !== new URL(pairing.meetUrl).pathname) return close();
      const next = await readCue(pairing);
      if (closed) return;
      const data = next || { status: "Waiting for a cue…" };
      const serialized = JSON.stringify(data);
      if (serialized !== previous) {
        activeCue = data;
        previous = serialized;
        port.postMessage(data);
      }
      timer = setTimeout(poll, 400);
    } catch {
      close();
    }
  }

  return new Promise((resolve, reject) => {
    const startup = setTimeout(() => {
      reject(new Error("Private Lens did not start. Check its Windows installation."));
      close();
    }, 5000);
    port.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError;
      clearTimeout(startup);
      reject(new Error(error
        ? "Install the Cuelensa Windows companion for this Chrome extension, then try again."
        : "The Windows Private Lens closed before it was ready."));
      close();
    });
    port.onMessage.addListener(message => {
      if (message.type === "ready") {
        clearTimeout(startup);
        resolve();
        poll();
      } else if (message.type === "error") {
        clearTimeout(startup);
        reject(new Error(message.value));
        close();
      } else if (message.type === "open" && !closed && activeCue?.link && Number.isInteger(message.value)) {
        const source = message.value === -1 ? activeCue.link : activeCue.sources?.[message.value]?.url || activeCue.link;
        chrome.tabs.create({ url: source }).catch(() => {});
      }
    });
  });
}

async function pair(meetId) {
  const meet = await chrome.tabs.get(meetId);
  const room = new URL(meet.url);
  const meetCode = room.origin === "https://meet.google.com"
    ? /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/.exec(room.pathname)?.[1] : null;
  if (!meetCode) throw new Error("Open Client Lens from your Google Meet call tab.");

  const { workspaceOrigin } = await chrome.storage.local.get("workspaceOrigin");
  if (!workspaceOrigin) throw new Error("Save your Cuelensa address in the extension’s Settings first.");
  const url = new URL("/overlay/", workspaceOrigin);
  url.searchParams.set("meet", meetCode);
  const tabs = await chrome.tabs.query({ url: url.protocol + "//" + url.hostname + "/overlay/*" });
  let overlay = tabs.find(tab => tab.url === url.href);
  if (!overlay) {
    overlay = await chrome.tabs.create({ url: url.href, active: false });
    await claimOverlay(overlay.id);
  }
  try {
    for (let attempt = 0; attempt < 12; attempt++) {
      const state = await chrome.tabs.get(overlay.id);
      if (state.status === "complete") {
        if (state.url !== url.href) throw new Error("Sign into Cuelensa in Chrome, then open Client Lens again.");
        await chrome.scripting.executeScript({ target: { tabId: overlay.id }, files: ["source.js"] });
        closePrivateLens(overlay.id); // pairing again with the same Meet keeps its overlay tab
        await connectPrivateLens(meetId, { id: overlay.id, url: url.href, meetUrl: meet.url, meetCode });
        return { ok: true };
      }
      await pause(350);
    }
    throw new Error("The Cuelensa cue feed is still loading. Try again in a moment.");
  } catch (error) {
    await releaseOverlay(overlay.id); // a failed pairing leaves no polling tab behind
    throw error;
  }
}

async function readCue(pair) {
  const sourceTab = await chrome.tabs.get(pair.id);
  if (sourceTab.url !== pair.url) throw new Error("Open the cue overlay again.");
  const data = await chrome.tabs.sendMessage(pair.id, { type: "readCue" }, { frameId: 0 });
  if (data?.meetCode !== pair.meetCode) return { status: "This workspace needs an update to match your Meet." };
  if (!/^mtg_[a-f0-9]+$/.test(data.sessionId || "")) {
    return { status: String(data.status || "Waiting for this meeting’s bot…").slice(0, 100) };
  }
  if (data.link) {
    let link;
    try { link = new URL(data.link); } catch { data.link = null; }
    const base = new URL(pair.url);
    if (!link || link.username || link.password || link.origin !== base.origin || link.pathname !== "/" ||
        link.searchParams.get("session") !== data.sessionId || link.searchParams.size !== 2 || link.hash ||
        !/^sug_[a-f0-9]+$/.test(link.searchParams.get("cue") || "")) data.link = null;
  }
  if (data.sources) {
    data.sources = (data.link && Array.isArray(data.sources) ? data.sources : []).slice(0, 4).map(source => {
      let url = null;
      try {
        const target = new URL(source.url);
        if (target.protocol === "https:" && !target.username && !target.password) url = target.href;
      } catch { /* Uploaded documents are opened in the workspace. */ }
      return {
        url,
        name: String(source.name || "").slice(0, 180),
        quote: String(source.quote || "").slice(0, 500),
        point: String(source.point || "").slice(0, 350),
        ownership: source.ownership === "application_to_build" ? "Your team builds" :
          source.ownership === "product_capability" ? "Product provides" : "",
      };
    });
  }
  return {
    status: String(data.status || "").slice(0, 100),
    title: String(data.title || "").slice(0, 130),
    text: String(data.text || "").slice(0, 280),
    link: data.link && data.link.length <= 2048 ? data.link : null,
    sources: data.sources || [],
  };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type !== "openPrivateLens" || sender.url !== chrome.runtime.getURL("popup.html")) return false;
  pair(message.meetId).then(reply, err => reply({ error: err.message }));
  return true;
});

chrome.tabs.onRemoved.addListener(id => {
  if (privateLens?.meetId === id) closePrivateLens();
});
