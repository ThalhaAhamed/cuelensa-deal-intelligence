# Live Cue

Live Cue is what the **Client Lens** switch on a Meeting bot call does: a private, real-time copilot for the presenter.
It follows the whole conversation and raises a small number of actionable cues. Cues never reach the meeting.

## Technical questions

A client's technical question belongs to the approved sources. It shows the verbatim excerpt (**Technical source
available**), or **Clarify before answering** when no approved source covers it. Nothing generated appears for that
line. A sourced answer can appear from raw-mode interim text while the client is still speaking, including a question
MeetStream credited to the presenter. Each new question gets its own cue, and a newer moment replaces an older one.

## Where cues appear

| Surface | What it shows |
| --- | --- |
| Overlay | The latest cue to act on, with its answer and source excerpt, the waiting cues with their wording, the call stage and open items. Keep it off a shared screen. |
| Private Windows Lens | The cue to act on, with its source in a separate box. |
| Workspace, Live call | General coaching cues and the call map. Technical cues and anything quoting a source stay hidden until **Reveal technical cues**. |
| Report | Cue activity, cited sources, and what was still open at the end. |

## What was missing before

| Gap | Effect |
| --- | --- |
| The model was told to usually return nothing, and a matching document or website excerpt skipped or overwrote its analysis | Behaved like question-and-answer |
| The live prompt omitted the offering, notes, documents, past meetings and commitments | Generic advice |
| Only client speech could trigger analysis | No coaching, no tracking of what the presenter handled |
| No call memory beyond the last 40 lines and 12 cue titles | Forgot early facts, repeated itself |
| Duplicates matched on exact title or text only, under one shared 25 s cooldown that discarded cues | Rephrased repeats, lost cues |
| No deadline on live model calls | One hung request stopped cues and blocked the report |
| No check of quotes or claims | Invented facts could reach the presenter |

## Flow

```
transcript line
  └─ Session (stitch fragments, speaker role)
       └─ CueEngine
            1. CallState   memory: stage, discovery checklist, concerns, requirements, competitors, talk balance
            2. Detectors   rules, no network, run on every line (both speakers)
            3. Retrieval   approved documents, client record, past meetings, website; product docs MCP in background
            4. Model pass  one structured call with state + evidence + open cues; deadline and backoff
            5. Verifier    quotes must exist in the transcript; claims need approved evidence
            6. Gate        topic-level duplicates, priority, pacing, expiry, "addressed" tracking
       └─ WebSocket: suggestion, cue_update, intel  →  workspace and overlay
```

Rules produce a cue immediately. The model pass follows and can upgrade the same cue in place (same topic),
add cues the rules cannot see, and mark cues and concerns as handled. If the model is slow, failing, switched off,
or the client uses local-only coaching, rules carry on and the interface says so.

## A cue

`type` (opportunity, risk, buying_signal, coaching, requirement, competitor, action), `what`, `why`, `action`,
`say`, `priority`, `grounding`, `sources`, `status` (new, used, dismissed, addressed, expired) and `latency_ms`.
The earlier `title`, `text`, `why`, `sources`, `priority` and `status` fields keep their names, so saved reports
still open.

## Grounding labels

| Label | Meaning |
| --- | --- |
| Verified source | An excerpt the server retrieved from a document you approved, or from the configured product docs MCP. The excerpt is shown verbatim. |
| Client record | Your notes, unapproved documents, past meetings or commitments. Check before repeating. |
| Client website | The client's own public claims. Never evidence about your product. |
| AI suggestion / Playbook | Advice with no source. Phrased as a question or an action. |

Wording that states a price, number, product capability or competitor fact without support is replaced by a
"confirm first" line. These checks are pattern-based: they reduce the risk of unsupported claims and cannot
prove a sentence is true. The presenter should treat only the quoted excerpt as verified.

## Privacy

- Local-only clients: rules and local retrieval only. No cloud model and no docs MCP.
- Product docs MCP queries contain only generic technical terms, never names or transcript text.
- Cloud coaching sends the transcript and relevant client context to the selected provider.
- Cues are shown to the presenter only. Meeting assistant calls keep Live Cue off because that bot can speak.

## Settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `MIA_GEMINI_LIVE_MODEL` | `gemini-flash-lite-latest` | Live model, also **Settings → Gemini live cue speed** (the variable wins). `gemini-flash-latest` was about three times slower in testing |
| `MIA_LIVE_MODEL` | `claude-opus-5-5` | Live model with Claude (slower; consider a smaller model) |
| `MIA_OPENAI_LIVE_MODEL` | `gpt-6-luna` | Live model with OpenAI |
| `MIA_XAI_LIVE_MODEL` | `grok-4.7` | Live model with Grok |
| `MIA_CUE_TIMEOUT_MS` | 8000 (Gemini), 15000 (others) | Deadline for one model pass |
| `MIA_CUE_MIN_GAP_MS` | 2500 | Minimum time between model passes |
| `MIA_STITCH_MS` | 1800 | Fragment joining window. A finished technical question waits 300 ms, a long finished sentence 700 ms |

## Transcription language

Meetings are transcribed as English. Set `MIA_TRANSCRIPT_LANGUAGE` to another language code, or to `auto` to detect the
language. Speech in a language other than the one set is likely to be transcribed wrongly. If MeetStream refuses the
language on a live transcript, Cuelensa retries without it and logs a warning.

## A transcript that goes quiet

After `MIA_IDLE_END_MS` (3 minutes) with no interim or final transcript, Cuelensa asks MeetStream about the bot. While
it is still in the meeting the call stays open and shows a warning. It ends once MeetStream reports the bot gone, or
after three failed status checks. A bot left in a meeting keeps using credit until you end the call.

## Limits

- Detection rules are English.
- Competitor comparisons need an approved document that names the competitor.
- Knowledge is stored per client. There is no workspace-wide product library yet.
- Call memory lives in the running server; restarting it ends the live session.
