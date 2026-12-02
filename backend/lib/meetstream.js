// MeetStream adapter: send a bot into a Zoom / Meet / Teams call and receive its live transcript via webhook.
// Docs: https://docs.meetstream.ai/guides/transcription-recordings/live-transcription
const BASE = process.env.MEETSTREAM_BASE_URL || "https://api.meetstream.ai/api/v1";
import { setting } from "./settings.js";
import { setTimeout as delay } from "node:timers/promises";
const key = () => setting("MEETSTREAM_API_KEY");

export const meetstreamEnabled = () => Boolean(key());

async function request(method, path, body, signal = AbortSignal.timeout(15_000)) {
  return fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Token ${key()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
}

async function call(method, path, body) {
  const res = await request(method, path, body);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) throw Object.assign(new Error(`MeetStream rejected the request (HTTP ${res.status}). Check your credentials, meeting link and MeetStream settings.`),
    { status: res.status });
  return json;
}

const speakerId = (id) => typeof id === "string" && id.trim() ? id.trim() : Number.isSafeInteger(id) ? String(id) : undefined;

function eventTime(value) {
  if (typeof value !== "string" || !value.includes("T")) return undefined;
  // MeetStream also emits UTC timestamps without an explicit timezone suffix.
  const timestamp = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

// Raw mode streams interim text while someone is still speaking (is_final: false) and a final result per phrase.
// Client Lens matches technical questions on the interim text; only final results enter the transcript.
export const transcriptMode = () => process.env.MIA_MEETSTREAM_TRANSCRIPT_MODE === "sentence" ? "sentence" : "raw";

// English unless MIA_TRANSCRIPT_LANGUAGE says otherwise ("auto" restores language detection).
const transcriptLanguage = () => process.env.MIA_TRANSCRIPT_LANGUAGE || "en";

/**
 * Pass the live transcript config to `send`. MeetStream documents `language` for its engine but shows no
 * live-transcript example with it, so a request refused with 400 is repeated without it.
 */
export async function withLiveLanguage(mode, send) {
  const config = (extra) => ({ transcript: { provider: { meetstream_streaming: { transcription_mode: mode, ...extra } } } });
  try { return await send(config({ language: transcriptLanguage() })); }
  catch (e) {
    if (e.status !== 400) throw e;
    const out = await send(config({}));
    console.warn("[meetstream] The live transcript was accepted only without a language, so it uses automatic detection.");
    return out;
  }
}

/** Create a bot with live transcription streamed to our webhook, and lifecycle events to callbackUrl. */
export async function createBot({ meetingLink, webhookUrl, callbackUrl, meetingId, botName = "MIA Notetaker" }) {
  if (!key()) throw new Error("MEETSTREAM_API_KEY is not set");
  const body = {
    meeting_link: meetingLink,
    bot_name: botName,
    audio_required: true,
    video_required: false,
    callback_url: callbackUrl,
    live_transcription_required: { webhook_url: webhookUrl },
    custom_attributes: { mia_meeting_id: meetingId },
  };
  const out = await withLiveLanguage(transcriptMode(), (recording_config) => call("POST", "/bots/create_bot", { ...body, recording_config }));
  return { botId: out.bot_id || out.id, raw: out };
}

/** "active" while the bot is joining or in the meeting, "gone" once MeetStream says otherwise, "unknown" if unreachable. */
export async function botState(botId) {
  try {
    const { status } = await call("GET", `/bots/${encodeURIComponent(botId)}/status`);
    if (!status) return "unknown";
    return /^(joining|inwaitingroom|inmeeting|recording|recordingpermissionallowed)$/i.test(status) ? "active" : "gone";
  } catch (error) { return error.status === 404 ? "gone" : "unknown"; }
}

/** True once MeetStream has the bot removed (or no longer knows it), false if that could not be confirmed. */
export async function removeBot(botId) {
  if (!key() || !botId) return true;
  try { await call("GET", `/bots/${encodeURIComponent(botId)}/remove_bot`); return true; }
  catch (e) {
    if (e.status === 404) return true;
    console.warn("[meetstream] remove_bot failed:", e.message);
    return false;
  }
}

/** Normalise a live-transcript webhook POST into an utterance (`partial` for raw-mode interim text), or null. */
export function parseTranscriptEvent(p) {
  if (!p || typeof p !== "object") return null;
  if (p.transcription_mode === "word_level") return null; // word fragments; we request raw or sentence mode
  const text = p.utterance || p.transcript || p.text;
  if (typeof text !== "string" || !text.trim()) return null;
  const speaker = [p.speakerName, p.speaker_name, p.speaker].find(name => typeof name === "string" && name.trim());
  const id = speakerId(p.speakerId ?? p.speaker_id);
  const ts = eventTime(p.timestamp);
  return {
    botId: p.bot_id,
    meetingId: p.custom_attributes?.mia_meeting_id,
    deliveryKey: ts === undefined ? undefined : JSON.stringify([p.timestamp, id ?? speaker, text]),
    partial: p.is_final === false,
    utterance: { speaker, speakerId: id, text, ts },
  };
}

function parseRecordingTranscript(payload) {
  if (!Array.isArray(payload)) return [];
  const utterances = [];
  for (const segment of payload) {
    if (!segment || typeof segment !== "object") continue;
    const words = Array.isArray(segment.words) ? segment.words : [];
    const text = typeof segment.transcript === "string" && segment.transcript.trim()
      ? segment.transcript : words.map(word => word?.text ?? word?.punctuated_word ?? word?.word ?? "").join(" ");
    if (!text.trim()) continue;
    const id = speakerId(segment.participant?.id ?? words[0]?.speaker ?? (typeof segment.speaker === "number" ? segment.speaker : undefined));
    const name = segment.participant?.name ?? segment.speaker;
    const start = segment.start_time ?? words[0]?.start_timestamp ?? words[0]?.start;
    utterances.push({
      speaker: typeof name === "string" ? name : undefined,
      role: typeof name !== "string" || /^(speaker(?:[\s_-]*\d+)?|\d+|unknown)$/i.test(name.trim()) ? "unknown" : undefined,
      speakerId: id,
      text: text.trim(),
      recording_time: Number.isFinite(start) && start >= 0 ? start : undefined,
    });
  }
  if (utterances.every(line => line.recording_time !== undefined)) {
    utterances.sort((a, b) => a.recording_time - b.recording_time);
  }
  return utterances;
}

/** Start one post-call transcription job for an empty live stream, then poll its result. */
export async function recoverTranscript(botId, { signal, audioFinalized }) {
  if (!key()) return [];
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  const path = `/bots/${encodeURIComponent(botId)}/transcribe`;
  const dispatchDeadline = Date.now() + 30_000;
  let transcriptId;
  while (!transcriptId) {
    const response = await request("POST", path, { provider: { meetstream: { language: transcriptLanguage() } } }, timeout);
    if (response.ok) {
      transcriptId = (await response.json()).transcript_id;
      if (typeof transcriptId !== "string" || !transcriptId) throw new Error("MeetStream returned no transcript ID.");
      break;
    }
    await response.body?.cancel();
    // A recently removed bot may still be in the meeting or uploading its audio.
    if (Date.now() >= dispatchDeadline || (response.status !== 409 && response.status !== 404)) return [];
    if (response.status === 404 && audioFinalized()) return [];
    await delay(2_000, undefined, { signal: timeout });
  }
  const transcriptPath = `/transcript/${encodeURIComponent(transcriptId)}/get_transcript`;
  while (true) {
    const response = await request("GET", transcriptPath, undefined, timeout);
    if (response.status === 200) return parseRecordingTranscript(await response.json());
    await response.body?.cancel();
    if (response.status !== 202 && response.status !== 429 && response.status < 500) return [];
    await delay(4_000, undefined, { signal: timeout });
  }
}

const STATUS_LABEL = {
  "bot.joining": "Bot joining…", "bot.in_waiting_room": "Bot in waiting room - admit it", "bot.inmeeting": "Bot in meeting",
  "bot.recording": "Bot listening", "bot.leaving": "Bot leaving", "bot.stopped": "Meeting ended", "bot.kicked": "Bot was removed",
  "bot.denied": "Host denied the bot", "bot.notallowed": "Bot was not admitted in time", "bot.failed": "Bot failed",
  "bot.error": "MeetStream reported a live call issue", "audio.skipped": "MeetStream captured no usable audio",
};

/** Normalise a bot lifecycle event (callback_url). `ended` is true for the single ending event. */
export function parseStatusEvent(p) {
  if (!p?.bot_event && !p?.event) return null;
  const name = p.bot_event || p.event;
  return {
    botId: p.bot_id,
    meetingId: p.custom_attributes?.mia_meeting_id,
    event: name,
    label: STATUS_LABEL[name] || name,
    message: p.message || "",
    ended: p.event === "bot.stopped" || ["bot.stopped", "bot.kicked", "bot.denied", "bot.notallowed", "bot.failed"].includes(name),
    failed: ["bot.denied", "bot.notallowed", "bot.failed"].includes(name),
  };
}
