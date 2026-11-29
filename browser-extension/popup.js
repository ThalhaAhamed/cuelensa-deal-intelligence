const button = document.querySelector("#open");
const status = document.querySelector("#status");

button.addEventListener("click", async () => {
  button.disabled = true;
  status.textContent = "";
  try {
    const { workspaceOrigin } = await chrome.storage.local.get("workspaceOrigin");
    if (!workspaceOrigin) return await chrome.runtime.openOptionsPage();
    const url = new URL(workspaceOrigin);
    if (!await chrome.permissions.contains({ permissions: ["nativeMessaging"], origins: [url.protocol + "//" + url.hostname + "/*"] })) {
      return await chrome.runtime.openOptionsPage();
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const result = await chrome.runtime.sendMessage({ type: "openPrivateLens", meetId: tab?.id });
    if (!result?.ok) throw new Error(result?.error || "Could not open Client Lens.");
    status.textContent = "Private Client Lens is open.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
