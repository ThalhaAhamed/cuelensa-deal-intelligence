# Integrations

## MeetStream

1. In the MeetStream dashboard, finish Dashboard Setup and create a key under **Configure → API Keys**. Add it in Cuelensa **Settings** or set `MEETSTREAM_API_KEY` in the server environment. [MeetStream quickstart](https://docs.meetstream.ai/guides/get-started/create-your-first-bot)
2. Choose a callback setup. On a hosted install, use the authenticated HTTPS deployment. On a source install on your computer, set `MIA_CALLBACK_PORT` and point a public HTTPS tunnel at that listener. Docker on your computer cannot expose that listener, so use the hosted deployment there. Set `PUBLIC_URL` or use the automatic address from Cuelensa’s Cloudflare tunnel script. [HTTPS hosting](hosting.md) · [Local tunnel](self-hosting.md#meetstream-integration)
3. Choose **Meeting bot**, **Meeting bot + Client Lens**, or **Meeting assistant** in **Prepare**. Enter the meeting URL and your display name, then admit the bot if necessary.
4. For a listening bot, confirm speech appears in **Live call**. The Client Lens preset enables live cues from that transcript. For the floating Windows overlay, open Client Lens from the Google Meet tab in Chrome. End the session to save its report. [Install Client Lens](../browser-extension/README.md)

Cuelensa uses MeetStream’s streaming engine in raw mode. Client Lens answers a technical question from an approved source while the client is still speaking, using interim text. Only final results enter the transcript. Set `MIA_MEETSTREAM_TRANSCRIPT_MODE=sentence` to receive finished phrases only. Meetings are transcribed as English; set `MIA_TRANSCRIPT_LANGUAGE=auto` to detect the language ([details](live-cue.md#transcription-language)). Streaming requires a reachable HTTPS webhook and your MeetStream API key. The streaming engine needs no separate transcription provider key. Live transcript webhooks are unsigned. Cuelensa authenticates the callback URL with a secret token and accepts transcripts only for a bot attached to an active session. [Live transcription guide](https://docs.meetstream.ai/guides/transcription-recordings/live-transcription)

When the live transcript is empty at the end of a call, Cuelensa asks MeetStream to transcribe the existing audio recording. Reports identify recovered transcripts. Recovery requires captured audio and can take up to three minutes after the bot is removed. MeetStream’s post-call transcription charges apply. [Post-call transcription guide](https://docs.meetstream.ai/guides/transcription-recordings/post-call-transcription#7-re-transcribe-a-recording) · [MeetStream pricing overview](https://docs.meetstream.ai/guides/introduction/integration-paths)

Reports analyze the transcript even when live coaching was off. **Agreed follow-ups** lists explicit promises by the presenter or client, with the speaker’s quote and any recognized deadline. Tentative suggestions and requests stay out of that list. When Cuelensa corrects a known term, the report and Markdown export include both the corrected and raw transcript.

Everyone in the meeting hears the assistant. Cuelensa does not give it a client’s deal context or deal stage, but it can read other client memory: pain points, objections, stakeholders, follow-ups, past transcripts, notes, and **every uploaded document, including ones you have not approved**. Do not keep anything you would not say to the client in a record you use with the assistant. Meeting assistant model and key settings control the assistant’s spoken answers. Bring your own model key in MeetStream’s **Integrations** when that model requires one. The system analysis provider is configured independently.

## System analysis

Without an AI key, basic built-in analysis covers briefs, cues, and reports. Add a Gemini, Claude, OpenAI or xAI (Grok) key under **System AI provider** for cloud analysis. The selected provider receives the relevant client context and transcript needed for the requested analysis. [Configuration](configuration.md#ai-and-documentation) · [Privacy](privacy.md)

## Product documentation MCP

1. In **Settings → Product docs (MCP)**, add a trusted Streamable HTTP endpoint.
2. Specify the search tool name and the field that accepts the query string. Add a scoped bearer token if the endpoint requires it.
3. Save and use **Test saved connection** to verify tool discovery. The tool must advertise `readOnlyHint: true`.

The meeting assistant can use the tool to look up product features. For sourced cues in a Meeting bot call, upload verified technical documents in **Prepare** and explicitly approve them as sources.

## Client Website Intelligence

Add a public URL under **Prepare → Client → Edit client**. The workspace shows crawl progress, extracted sections, and their source URLs. Generate a new brief after indexing. The crawler follows a bounded set of relevant public HTML pages, applies crawling restrictions, and treats the text it retrieves as untrusted evidence. If a refresh fails, the last successful index stays available.
