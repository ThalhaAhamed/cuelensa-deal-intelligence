# Privacy and data handling

| Mode or feature | Where the data goes |
| --- | --- |
| Meeting bot and Meeting bot + Client Lens | MeetStream records mixed audio and generates the live transcript. The Lens consumes that transcript. Cuelensa stores completed reports and related client data in the configured database. |
| Meeting assistant | MeetStream handles the assistant’s audio and model pipeline. The assistant’s workspace tools are scoped to the client on that call. |
| Optional cloud analysis | The configured provider (Gemini, Claude, OpenAI or xAI) receives the conversation and relevant client context used for analysis. |
| Website Intelligence | The server fetches public pages and stores excerpts on the selected client’s record. Cuelensa may send relevant excerpts to the selected cloud analysis provider. |
| Product docs MCP | The configured documentation service receives search queries from the meeting assistant. During Client Lens it also receives generic technical terms (such as `saml sso`) when no approved document answers, never names or transcript text, and nothing for local-only clients. |

## Access and retention

Live Call hides technical answers, their clarification cues and any cue quoting a source in the browser workspace by default. **Reveal technical cues** displays them for that visit to Live Call. The browser cue overlay shows approved excerpts directly, so keep it off a shared screen. General coaching cues and the call map, which quotes what the client said and lists earlier open objections and follow-ups, are visible on that page. The Windows Client Lens keeps its floating cue and source box separate from the browser, and the post-call report retains the citations. A shared browser view can show any cues you reveal there.

Keep the app on loopback or behind the authenticated [HTTPS deployment](hosting.md). Expose only the token-protected callbacks and assistant tools your setup needs. Restrict access to the database, local settings, and backups.

Deleting a client removes its associated records from the active workspace database. Handle exported reports, backups, and older database files separately. Review recording retention and deletion in MeetStream for media it stores. Refreshing website research updates the client’s active index and can invalidate its generated brief. Existing reports retain their original content.

Keep recordings, client profiles, private links, and credentials out of screenshots, issues, logs, and commits. Use the [security policy](../SECURITY.md) for private reporting.
