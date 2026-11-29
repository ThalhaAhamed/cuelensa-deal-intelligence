(() => {
  if (globalThis.cuelensaCueReader) return;
  globalThis.cuelensaCueReader = true;

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.type !== "readCue" || sender.id !== chrome.runtime.id) return;
    const stack = document.querySelector(".stack");
    const status = stack?.querySelector("#status");
    if (!status) return reply({});
    const visible = stack.dataset.sessionId && !stack.querySelector("#say")?.hidden && stack.querySelector("#say");
    const link = stack.querySelector("#sourceBtn");
    let sources = [];
    if (visible && link && !link.hidden) {
      try { sources = JSON.parse(link.dataset.sources || "[]"); } catch { /* An older feed may only provide the link. */ }
    }
    reply({
      meetCode: stack.dataset.meetCode,
      sessionId: stack.dataset.sessionId,
      sources,
      status: status.textContent.slice(0, 100),
      title: visible ? (stack.querySelector("#sayTitle")?.textContent || "").slice(0, 130) : "",
      text: visible ? (stack.querySelector("#sayText")?.textContent || "").slice(0, 280) : "",
      link: visible && link && !link.hidden ? link.href : null,
    });
  });
})();
