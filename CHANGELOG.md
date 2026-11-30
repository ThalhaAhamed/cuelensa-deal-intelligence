# Changelog

## Unreleased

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
