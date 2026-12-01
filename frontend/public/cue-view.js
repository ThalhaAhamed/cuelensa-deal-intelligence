// Live Cue rendering shared by the workspace and the overlay. Every string here can come from a transcript,
// an uploaded file, a website or a model, so all of it is escaped.
export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const CUE_LABEL = { opportunity: "Opportunity", risk: "Risk", buying_signal: "Buying signal", coaching: "Coaching",
  requirement: "Requirement", competitor: "Competitor", action: "Suggested action" };
const NO_SOURCE_LABEL = { ai: "AI suggestion", playbook: "Playbook advice", client_record: "AI suggestion", website: "AI suggestion", verified: "AI suggestion" };
const TRUST_LABEL = { verified: "Verified source", record: "Client record · check first", website: "Client website · their claim" };
const HANDLED_LABEL = { used: "Used", dismissed: "Dismissed", addressed: "Handled in conversation", expired: "Moment passed" };
const CONCERN_STATUS = { open: "Unanswered", addressed: "Answered", resolved: "Resolved" };

/** Technical answers and anything quoting a source: not for a screen that may be shared. */
export const isPrivate = (cue) => Boolean(cue.technical || cue.sources?.length);

export const cueType = (cue) => CUE_LABEL[cue.type || cue.kind] || String(cue.type || cue.kind || "cue").replace("_", " ");
const trustOf = (source) => source.trust || (source.type === "website" ? "website" : "verified"); // older saved cues cited approved documents

/** A web address safe to link: http(s) without a username or password that could disguise the host. */
function webAddress(value) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

export function sourceHtml(source) {
  const trust = trustOf(source);
  const address = source.type === "website" ? webAddress(source.url) : "";
  const link = address
    ? ` · <a href="${esc(address)}" target="_blank" rel="noopener noreferrer">Open page</a>` : "";
  return `<blockquote class="cue-source trust-${esc(trust)}"><small>${esc(TRUST_LABEL[trust])} · ${esc(source.name)}${link}</small><span>${esc(source.quote)}</span></blockquote>`;
}

/** The full card for the one cue to act on now. */
export function cueCard(cue, { open = false, evidenceButton = true } = {}) {
  const sources = cue.sources || [];
  return `<article class="cue cue-${esc(cue.type || cue.kind)} p-${esc(cue.priority)} s-${esc(cue.status || "new")}" data-cue="${esc(cue.id)}">
    <header><span class="cue-type">${esc(cueType(cue))}</span>${cue.priority === "high" ? '<span class="cue-urgent">Act now</span>' : ""}${sources.length ? "" : `<span class="cue-ground">${esc(NO_SOURCE_LABEL[cue.grounding] || "Suggestion")}</span>`}</header>
    <h3>${esc(cue.title)}</h3>
    ${cue.action ? `<p class="cue-action">${esc(cue.action)}</p>` : ""}
    ${cue.say ? `<p class="cue-say"><small>Try saying</small>“${esc(cue.say)}”</p>` : ""}
    ${sources.slice(0, 1).map(sourceHtml).join("")}
    <details class="cue-context"${open ? " open" : ""}><summary>What happened and why it matters</summary>
      ${cue.what ? `<p>${esc(cue.what)}</p>` : ""}${cue.why ? `<p>${esc(cue.why)}</p>` : ""}${sources.slice(1).map(sourceHtml).join("")}</details>
    <div class="cue-buttons"><button type="button" class="btn sm" data-a="used">Used it</button><button type="button" class="btn sm" data-a="dismissed">Dismiss</button>${evidenceButton && sources.length ? '<button type="button" class="btn sm" data-evidence>View source</button>' : ""}</div>
  </article>`;
}

/** A one-line cue; selecting it brings its full card forward. */
export const cueRow = (cue) => `<button type="button" class="cue-row-next cue-${esc(cue.type || cue.kind)}" data-pick="${esc(cue.id)}"><span class="cue-type">${esc(cueType(cue))}</span><b>${esc(cue.title)}</b></button>`;

export const handledRow = (cue) => `<li><b>${esc(cue.title)}</b><span>${esc(cueType(cue))} · ${esc(HANDLED_LABEL[cue.status] || cue.status)}</span></li>`;

/** Split cues into the one to act on, the ones waiting and the ones already handled. */
export function arrangeCues(cues, intel, picked) {
  const all = [...cues.values()];
  const queue = intel?.queue || [];
  const rank = (cue) => (queue.indexOf(cue.id) + 1) || queue.length + 1;
  const active = all.filter((cue) => (cue.status || "new") === "new").sort((a, b) => rank(a) - rank(b) || (b.at || 0) - (a.at || 0));
  const now = active.find((cue) => cue.id === picked) || active[0] || null;
  return { now, next: active.filter((cue) => cue !== now), handled: all.filter((cue) => (cue.status || "new") !== "new").reverse() };
}

export function aiStatus(ai) {
  if (!ai) return { text: "", warn: false };
  if (ai.mode === "off") return { text: "Live Cue off", warn: false };
  if (ai.mode === "local") return { text: "On this device: rules only", warn: false };
  if (ai.mode === "rules") return { text: "Rules only. Add an AI key in Settings for deeper cues.", warn: false };
  if (ai.mode === "degraded") return { text: `${ai.detail || "AI unavailable"}. Rule cues continue.`, warn: true };
  return { text: ai.last_ms ? `AI watching · last pass ${(ai.last_ms / 1000).toFixed(1)}s` : "AI watching", warn: false };
}

const titleCase = (value) => value.charAt(0).toUpperCase() + value.slice(1);

/** Where the conversation stands: stage, next move, what is known and what is unresolved. */
export function callMapHtml(intel) {
  if (!intel) return '<p class="muted small">The call map fills in as people speak.</p>';
  const missing = { missing: "Not yet known", asked: "Asked, no answer yet", captured: "Captured" };
  const section = (title, body) => body ? `<h3>${title}</h3>${body}` : "";
  return `<p class="map-move"><span>${esc(titleCase(intel.stage))}</span><b>${esc(intel.next_move)}</b></p>
    <ul class="map-slots" aria-label="Discovery checklist">${intel.discovery.map((item) => `<li class="slot-${esc(item.status)}" title="${esc(item.quote || missing[item.status])}"><span aria-hidden="true">${item.status === "captured" ? "✓" : item.status === "asked" ? "…" : "○"}</span>${esc(titleCase(item.label))}<span class="sr-only">: ${esc(missing[item.status])}</span></li>`).join("")}</ul>
    ${section("Concerns", intel.concerns.length && `<ul class="map-list">${intel.concerns.map((item) => `<li><span class="map-status status-${esc(item.status)}">${esc(CONCERN_STATUS[item.status])}</span><b>${esc(titleCase(item.label))}</b><q>${esc(item.quote)}</q></li>`).join("")}</ul>`)}
    ${section("Requirements heard", intel.requirements.length && `<ul class="map-list">${intel.requirements.slice(-5).map((item) => `<li><q>${esc(item)}</q></li>`).join("")}</ul>`)}
    ${section("Alternatives mentioned", intel.competitors.length && `<ul class="map-list">${intel.competitors.map((item) => `<li><b>${esc(item.name)}</b><q>${esc(item.quote)}</q></li>`).join("")}</ul>`)}
    ${section("From earlier meetings", (intel.previous.objections.length || intel.previous.commitments.length) && `<ul class="map-list">${intel.previous.objections.map((item) => `<li>Open objection: ${esc(item)}</li>`).join("")}${intel.previous.commitments.map((item) => `<li>Open follow-up (${item.owner === "client" ? "client" : "us"}): ${esc(item.text)}</li>`).join("")}</ul>`)}`;
}

/** "Which speaker is you?" Needed for talk coaching and to stop your words counting as the client's. */
export function speakerPicker(speakers = [], identified = false) {
  if (!speakers.length) return "";
  const current = speakers.find((item) => item.role === "rep")?.name || "";
  return `<label class="speaker-pick${identified || current ? "" : " needed"}"><span>${current ? "You are" : "Which speaker is you?"}</span>
    <select data-rep-speaker><option value="" disabled${current ? "" : " selected"}>Choose…</option>${speakers.map((item) => `<option value="${esc(item.name)}"${item.name === current ? " selected" : ""}>${esc(item.name)}</option>`).join("")}</select></label>`;
}
