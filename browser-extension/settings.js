const form = document.querySelector("form");
const input = form.elements.workspace;
const button = form.querySelector("button");
const status = document.querySelector("#status");

chrome.storage.local.get(["workspaceOrigin", "overlayUrl"]).then(data => {
  if (input.value || !data.workspaceOrigin && !data.overlayUrl) return;
  const saved = new URL(data.workspaceOrigin || data.overlayUrl);
  if (data.workspaceOrigin || saved.protocol === "https:") input.value = saved.origin;
}).catch(() => {});

form.addEventListener("submit", async event => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = "";
  try {
    const url = new URL(input.value.trim());
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
        url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("Enter your Cuelensa workspace address without a meeting link or path.");
    }
    const pattern = url.protocol + "//" + url.hostname + "/*";
    if (!await chrome.permissions.request({ permissions: ["nativeMessaging"], origins: [pattern] })) {
      throw new Error("Allow Chrome to connect to your workspace and the Windows Lens.");
    }
    await chrome.storage.local.set({ workspaceOrigin: url.origin });
    await chrome.storage.local.remove("overlayUrl");
    input.value = url.origin;
    status.textContent = "Workspace saved. Open Client Lens from your Google Meet tab.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
