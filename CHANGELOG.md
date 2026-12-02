# Changelog

## Unreleased

- Document which assistant models MeetStream's built-in key accepts, and add a dated update to the audit report.
- Retry removing a bot until MeetStream confirms it, warn when it cannot be confirmed, and try again at shutdown.
- Give the meeting assistant's tools their own secret, derived from `MIA_WEBHOOK_SECRET`, so a leaked callback URL no longer unlocks client history. The next call updates the assistant configuration; a call already running keeps the old secret and loses its tools.
- Wait up to 15 seconds for a PostgreSQL connection, so a sleeping hosted database can wake.
- Read transcripts sentence by sentence: an unapproved budget, a reassurance beside a real concern, and a question without a question mark are no longer misread. Keep a requirement the client changed, and settle the concern the client named.
- Show a sourced answer when the same question is answered from another document, drop held cues whose evidence went stale, stop an unrelated question counting as a probe, and let a gap that was never shown be raised again.
- Keep report wording unchanged by the matching rewrites, compare equivalent Unicode spellings, and keep every document's excerpt resolvable when two share a sentence.
- Treat a repeated `log_commitment` call from the same bot and meeting as one promise.
- Refuse to delete a client while a call for it is being set up, and discard a brief made from an older client record.
- Read `max-snippet:0` style robots directives correctly, and keep `<` in uploaded HTML as text unless a tag follows.
- Keep unsaved settings when removing a saved key, report a saved settings change even if the status refresh fails, keep Ctrl-click on meeting history, move focus to a selected cue, and restore the recording dot if ending a call fails.
- Close the overlay tab the extension opened when pairing fails or ends, rebuild the Windows source cards when a cue's citations change, and keep the finished-call state when the cue feed briefly fails.
- Buffer tunnel output between chunks, and give the hosted smoke check a close deadline.
- Refuse a PostgreSQL connection that cannot use channel binding when the URL requires it, discard connections after a failed rollback, and survive a connection lost during a write.
- End a quiet call only when MeetStream reports that its bot has gone, so a failing status check no longer ends it.
- Keep two model cues from one line separate when they differ, and close a cue only after a related presenter reply.
- Keep both updates when two calls for a client end together, and keep website crawls recoverable after a failed save.
- Create a new assistant configuration after the MeetStream account changes.
- Keep the live cheat-sheet on the active call, stay on the current page when a report finishes, and find the running call after one is cancelled.
- Write the Windows native host manifest as UTF-8, and document that the local tunnel needs a source install.
- Apply a client's local-only setting during a live call, including the meeting assistant's tools and the report.
- Reject cue wording that contradicts its source's negation or changes a figure's unit.
- Rank source excerpts against the question asked, and keep a follow-up on its earlier subject.
- Require a local connection address for the local workspace. A container started without Compose needs `MIA_TRUST_PRIVATE_PEERS=1` and a port published on `127.0.0.1`.
- Keep new facts in full client profiles, and leave the deal stage unchanged in reports built without AI.
- Remove documents by ID. `DELETE /api/clients/:id/documents/:documentId` replaces the position-based route.
- Add OpenAI and xAI (Grok) as system AI providers for briefs, live cues and reports. With the `auto` provider, a server that already has `OPENAI_API_KEY` or `XAI_API_KEY` set, and no Gemini or Claude key, now sends client context and call text to that vendor. Remove the key to prevent this.
- Remove the Local rules choice from Settings. Basic analysis still runs without an AI key, and the per-client local-only option is unchanged.
- Turn Client Lens into a proactive copilot: call memory, typed cues with priority, tracked concerns and missing information, talk coaching, competitor and expansion cues, and a deadline with rule-based fallback for live analysis.
- Check AI wording for unsupported prices, claims and quotes before showing it.
- Add a call map, a presenter picker, and open items in reports.
- Choose Gemini live cue speed in Settings. Live cues now default to Flash-Lite.
- Show approved answers and waiting cues in full on the browser cue overlay, and put the latest cue on top.
- Keep a call open with a warning when the transcript goes quiet while the bot is still in the meeting.
- Block more unsupported product claims, answer retention and offline questions from approved sources, and stop repeated cues.
- Transcribe meetings as English by default. Set `MIA_TRANSCRIPT_LANGUAGE=auto` to detect the language.
- Read uploaded HTML in linear time and reject uploads that are not text, so one file cannot stall the server.
- Escape speech, names and uploads in brief, report and profile prompts, and give those requests and assistant requests a deadline.
- Stop the offline brief from suggesting product claims, and keep objections open until a report resolves them.
- Keep deal context and stage away from the meeting assistant.
- Refuse a second call for a meeting that already has one, and remove bots when the server stops.
- Load the client list and home page without document text or old transcripts.
- Improve keyboard and screen reader access in the live view and overlay, add HSTS to the bundled proxy, and document the HTTP API.

- Rename the application to Cuelensa and make the browser workspace the primary setup.
- Add Prepare, Live Call, Reports, Settings, and a compact, sourced Client Lens overlay.
- Replace browser audio capture with a Meeting Bot + Client Lens preset that starts live coaching from the bot transcript.
- Show sourced Client Lens answers as soon as a client asks a technical question, including reported questions, topics named just before the question, follow-ups that use other word forms, and questions MeetStream credits to the rep.
- Request MeetStream raw transcription and answer technical questions from interim text while the client is still speaking.
- Remove the duplicate signal counts from Live Call.
- Add per-client website research, product documentation MCP, hosted authentication, and PostgreSQL storage.
- Remove the legacy replay and practice workflows from the release tree.
- Remove Electron and Windows packaging. The cue overlay opens in the browser.
- Authenticate callbacks before parsing, isolate workspace access, redact provider failures, and delete saved reports with their client.
- Add browser, accessibility, hosted security, and real PostgreSQL checks to the release workflow.

## 0.1.0

- Client preparation, live coaching, and Markdown reports.
- Compact browser and desktop overlays.
- Fictional demonstration, local recording replay, and optional MeetStream and AI practice modes.
- Source and Docker setup, automated tests, and MIT licensing.
