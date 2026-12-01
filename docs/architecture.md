# Architecture

MeetStream sends transcript and status events to authenticated callbacks. The workspace streams live session updates to the browser and Client Lens over WebSockets. Client profiles, approved documents, reports, and follow-ups are stored in the configured SQLite or PostgreSQL database.

```mermaid
flowchart LR
    Browser["Workspace and Client Lens"] -->|"Private HTTP and WebSocket"| Server["Cuelensa server"]
    Server -->|"Send or remove bot"| MeetStream["MeetStream"]
    MeetStream -->|"Token-protected callbacks"| Server
    Server --> Database[("SQLite or PostgreSQL")]
    Server -->|"Restricted public crawl"| Website["Client website"]
    Server -->|"Optional analysis"| AI["Gemini, Claude, OpenAI or Grok"]
    Server -->|"Trusted read-only tool"| MCP["Product docs MCP"]
```

- The **meeting bot** captures speech without participating in the conversation.
- The **meeting assistant** answers when called by its wake phrase. Its authenticated tools use the client bound to the assistant's bot ID. A separate silent bot can capture the transcript when the assistant cannot stream it directly.
- **Meeting bot + Client Lens** uses the meeting bot’s transcript and starts [Live Cue](live-cue.md) on. Turning Client Lens off pauses live analysis while the bot continues capture. Ending either meeting bot mode builds the report from the transcript.
- With a cloud provider enabled, the selected provider receives the client context and transcript needed for analysis. MeetStream processes meeting media when a bot joins.
- Website Intelligence stores bounded, sourced excerpts per client. The crawler checks robots rules, validates and pins public DNS addresses, and treats page content as untrusted. Approved technical documents are the separate source of product claims during coaching.

Live sessions and WebSocket connections belong to one server process. End active calls before updating or backing up the workspace. The application stores completed reports with the client and serializes writes to each client within that process.

See the [self-hosting guide](self-hosting.md) for the workspace and callback boundaries.
