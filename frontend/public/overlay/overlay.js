// Compact cue view. The Chrome extension reads #status, #say, #sayTitle, #sayText, #sourceBtn and the .stack data
// attributes to feed the private Windows Lens, so those stay stable.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const LABEL = { pain_point: "Pain", objection: "Objection", buying_signal: "Buying", requirement: "Requirement", question: "Question", risk: "Risk" };
const CUE_LABEL = { opportunity: "Opportunity", risk: "Risk", buying_signal: "Buying signal", coaching: "Coaching",
  requirement: "Requirement", competitor: "Competitor", action: "Suggested action" };
const GROUNDING = { verified: "Verified source", client_record: "Client record · check first", website: "Client website · their claim",
  playbook: "Playbook advice", ai: "AI suggestion" };
const TRUST = { verified: "Verified source", record: "Client record · check first", website: "Client website · their claim" };

let sessionId = null, ws = null, current = null;
let finishing = false;
let lensEnabled = true;
let callStatus = "";
let intel = null, speakers = [], picked = null;
const cues = new Map();
const painted = new Map();

// Follow the selected call, or the newest call when opened without a session.
const params = new URLSearchParams(location.search);
const pinned = params.get("session");
const meetCode = params.get("meet");
const stack = $(".stack");
if (meetCode) stack.dataset.meetCode = meetCode;
async function poll() {
  try {
    const response = await fetch("/api/live");
    if (!response.ok) throw new Error("Feed unavailable");
    const live = await response.json();
    const call = live.find(item => item.source === "meetstream" &&
      (!pinned || item.id === pinned) && (!meetCode || item.meetCode === meetCode));
    const next = call?.id || null;
    if (next !== sessionId && (next || !finishing)) connect(next, call);
  } catch {
    if (meetCode && sessionId && !finishing) connect(null); // keep the finished-call state so the report link can still appear
  }
}
setInterval(poll, 2000);
poll();

function paint(selector, markup) {
  if (painted.get(selector) === markup) return;
  painted.set(selector, markup);
  $(selector).innerHTML = markup;
}

function reset() {
  current = null; intel = null; speakers = []; picked = null;
  cues.clear();
  for (const id of ["#say", "#heardTile", "#signal"]) $(id).hidden = true;
  render();
}

async function connect(id, info) {
  ws?.close(); ws = null; sessionId = id; reset();
  stack.dataset.sessionId = id || "";
  finishing = false;
  $("#finishedReport").hidden = true;
  $("#dot").classList.toggle("live", Boolean(id));
  if (!id) { $("#client").textContent = "Client Lens"; $("#status").textContent = "Waiting for a Meeting bot call…"; return; }
  $("#client").textContent = info.client;
  callStatus = "Meeting bot";
  setLens(info.lensEnabled);
  const socket = ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?session=${id}`);
  socket.onclose = () => {
    if (ws === socket && !finishing) connect(null);
  };
  socket.onmessage = (ev) => {
    if (ws !== socket) return;
    const { type, data } = JSON.parse(ev.data);
    if (type === "hello") {
      cues.clear();
      for (const cue of data.suggestions) cues.set(cue.id, cue);
      intel = data.intel;
      speakers = data.speakers || [];
      setLens(data.lensEnabled);
      if (data.bot) setBot(data.bot);
    }
    if (type === "lens") setLens(data);
    if (lensEnabled && type === "utterance" && data.role === "client" && data.substantive !== false) heard(data);
    if (lensEnabled && type === "signal") showSignal(data);
    if (lensEnabled && (type === "suggestion" || type === "cue_update")) {
      cues.set(data.id, data);
      if (data.status !== "new" && picked === data.id) picked = null;
    }
    if (lensEnabled && type === "intel") intel = data;
    if (type === "speakers") speakers = data;
    if (type === "roles") speakers = data.speakers;
    if (type === "bot") setBot(data);
    if (type === "status" && data === "ending") {
      finishing = true;
      reset();
      $("#status").textContent = "Building report…";
      $("#dot").classList.remove("live");
      return;
    }
    if (type === "ended" || type === "cancelled") {
      finishing = true;
      reset();
      $("#status").textContent = type === "ended" ? "Call ended · report ready" : data?.label || "Call ended";
      $("#dot").classList.remove("live");
      if (type === "ended") {
        $("#finishedReport").href = `/?session=${encodeURIComponent(id)}`;
        $("#finishedReport").hidden = false;
      }
      return;
    }
    render();
  };
}

function setLens(enabled) {
  lensEnabled = enabled;
  if (!enabled) { cues.clear(); intel = null; picked = null; $("#heardTile").hidden = true; }
  $("#status").textContent = enabled ? callStatus : "Client Lens off";
  render();
}
function setBot(b) {
  callStatus = b.label;
  $("#status").title = b.label;
  if (lensEnabled) $("#status").textContent = callStatus;
}
function heard(u) { $("#heardTile").hidden = false; $("#heard").innerHTML = `<q>${esc(u.text)}</q>`; }

function showSignal(s) {
  const el = $("#signal");
  $("#heardTile").hidden = false;
  el.hidden = false;
  el.innerHTML = `<span class="tag t-${esc(s.type)}">${esc(LABEL[s.type])}</span><span>${esc(s.summary)}</span>`;
}

/** The cue to act on first, then those waiting, in the order the server ranks them. */
function ordered() {
  const queue = intel?.queue || [];
  const rank = (cue) => (queue.indexOf(cue.id) + 1) || queue.length + 1;
  const active = [...cues.values()].filter(cue => cue.status === "new").sort((a, b) => rank(a) - rank(b) || b.at - a.at);
  const first = active.find(cue => cue.id === picked) || active[0] || null;
  return [first, active.filter(cue => cue !== first)];
}

function showSuggestion(s, fresh) {
  const say = $("#say");
  say.hidden = false;
  say.className = `tile say ${s.priority === "high" ? "high" : ""} ${fresh ? "fresh" : ""}`;
  $("#sayType").textContent = `${CUE_LABEL[s.type] || "Cue"}${s.priority === "high" ? " · Act now" : ""}`;
  $("#sayGrounding").textContent = s.sources?.length ? "" : GROUNDING[s.grounding] || "";
  $("#sayTitle").textContent = s.title;
  // An approved answer is its quote.
  const answer = s.technical && !s.say && Boolean(s.sources?.length);
  $("#sayAction").hidden = answer || !s.say || !s.action;
  $("#sayAction").textContent = s.action || "";
  // The extension relays this to the capture-protected Windows window.
  const line = answer ? s.text : s.say || s.action || s.text;
  $("#sayText").textContent = line;
  $("#saySources").innerHTML = (s.sources || []).slice(0, 2).map(source =>
    `<blockquote class="say-source"><span class="label">${esc(TRUST[source.trust || (source.type === "website" ? "website" : "verified")])} · ${esc(source.name)}</span>${
      source.quote === line ? "" : `<q>${esc(source.quote)}</q>`}</blockquote>`).join("");
  $("#sayContext").hidden = answer;
  $("#sayWhat").textContent = s.what || "";
  $("#sayWhy").textContent = s.why || "";
  const sourced = Boolean(s.sources?.length);
  $("#sourceBtn").hidden = !sourced;
  $("#sourceBtn").dataset.sources = JSON.stringify((s.sources || []).slice(0, 4).map(({ name, quote, point, ownership, url }) =>
    ({ name, quote, point, ownership, url })));
  if (sourced) $("#sourceBtn").href = `/?session=${encodeURIComponent(sessionId)}&cue=${encodeURIComponent(s.id)}`;
  else $("#sourceBtn").removeAttribute("data-sources");
}

function render() {
  const live = lensEnabled && !finishing && Boolean(sessionId);
  const [first, waiting] = live ? ordered() : [null, []];
  if (first) {
    const key = `${first.id}:${first.updated_at}`;
    if (current?.key !== key) showSuggestion(first, current?.id !== first.id);
    current = { id: first.id, key };
  } else {
    current = null;
    $("#say").hidden = true;
  }
  paint("#next", waiting.map(cue =>
    `<button type="button" class="next-cue" data-pick="${esc(cue.id)}"><span class="label">${esc(CUE_LABEL[cue.type] || "Cue")}</span><b>${esc(cue.title)}</b><span>${esc(cue.say || cue.text)}</span></button>`).join(""));

  const ai = live ? intel?.ai : null;
  const warning = ai?.mode === "degraded" ? `${ai.detail || "AI unavailable"}. Rule cues continue.` : "";
  $("#engine").hidden = !warning;
  $("#engine").textContent = warning;

  const ask = live && intel && !intel.rep_identified && speakers.length > 1;
  paint("#speakerPick", ask ? `<label>Which speaker are you? <select data-rep-speaker><option value="" disabled selected>Choose…</option>${
    speakers.map(item => `<option value="${esc(item.name)}">${esc(item.name)}</option>`).join("")}</select></label>` : "");
  $("#stateTile").hidden = !live || !intel || !speakers.length;
  if (live && intel) {
    $("#stage").textContent = intel.stage;
    $("#move").textContent = intel.next_move;
    paint("#chips", intel.concerns.filter(item => item.status !== "resolved")
      .map(item => `<span class="chip concern">${item.status === "open" ? "Unanswered" : "Check"}: ${esc(item.label)}</span>`)
      .concat(intel.discovery.filter(item => item.status !== "captured").map(item => `<span class="chip">${esc(item.label)}?</span>`)).join(""));
  }
}

function mark(status) {
  const cue = current && cues.get(current.id);
  if (!cue || !sessionId) return;
  const previous = cue.status;
  cue.status = status; picked = null; render();
  fetch(`/api/sessions/${sessionId}/suggestions/${cue.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) })
    .then(response => { if (!response.ok) throw new Error("not saved"); })
    .catch(() => { cue.status = previous; render(); });
}
$("#usedBtn").onclick = () => mark("used");
$("#skipBtn").onclick = () => mark("dismissed");
$("#next").onclick = (event) => {
  const pick = event.target.closest("[data-pick]");
  if (pick) { picked = pick.dataset.pick; render(); }
};
$("#speakerPick").onchange = (event) => {
  const select = event.target.closest("[data-rep-speaker]");
  if (select && sessionId) fetch(`/api/sessions/${sessionId}/speakers`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repSpeaker: select.value }) }).catch(() => {});
};
