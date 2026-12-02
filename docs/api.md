# HTTP API

The API serves the bundled workspace. It is not versioned, so treat it as internal and expect changes between releases.

## Access

| Surface | Who can call it |
| --- | --- |
| Workspace (`/api/*`, `/ws`, static files) | Loopback requests with a loopback `Host` and same origin. In hosted mode, only requests forwarded by the authenticating proxy. |
| Webhooks (`/webhooks/meetstream/*`) | MeetStream, with the `token` query parameter. |
| Assistant tools (`/mia-tools/*`) | The MeetStream assistant, with `Authorization: Bearer <assistant tool secret>` and the bot ID of a live assistant call. |

Request bodies are JSON. The limit is 256 KB, and 30 MB for document uploads. Most errors return `{ "error": "message" }`, but a request that is not JSON gets a bare `415`, and the access guard can answer in plain text, so check `Content-Type` before parsing an error body. Common statuses are 400 (invalid input), 401 (bad callback secret), 403 (cross-origin), 404, 409 (conflicts with a live call or a changed record), 413, 415, 500 and 502 (an outside service failed).

## Workspace

| Method and path | Body | Result |
| --- | --- | --- |
| `GET /api/status` | | Analysis engine, MeetStream and callback readiness, assistant status |
| `GET /api/workspace` | | Active calls, six newest reports, open follow-ups, totals |
| `GET /api/settings` | | Settings without secret values |
| `PUT /api/settings` | Setting names and values, `clear: []` for secrets | 409 during a call |
| `POST /api/settings/test-database` | `{ url? }` | `{ connected }` |
| `POST /api/settings/test-docs` | | Checks the saved docs MCP tool |
| `GET /api/mia`, `POST /api/mia/sync` | | Assistant configuration status; create or update it |

## Clients

| Method and path | Body | Result |
| --- | --- | --- |
| `GET /api/clients` | | Clients without document text, briefs or website research |
| `GET /api/clients/:id` | | One client with documents, brief, research and meeting list |
| `POST /api/clients` | `{ id?, name, company?, industry?, deal?, offering?, notes?, contacts?, local_only?, website_url? }` | Create or update |
| `DELETE /api/clients/:id` | | Removes the client and its meetings; 409 during a call |
| `GET`, `POST`, `DELETE /api/clients/:id/website` | | Read, recrawl or remove website research |
| `POST /api/clients/:id/documents` | `{ name, text }` or `{ name, data }` (base64 PDF, DOCX or text file) | Updated client |
| `PATCH /api/clients/:id/technical-sources/:source` | `{ approved }` | Approve or revoke a source |
| `DELETE /api/clients/:id/documents/:documentId` | | Remove the document with that ID |
| `POST /api/clients/:id/kb` | | Generate the pre-call brief |
| `PATCH /api/clients/:id/follow-ups/:followUpId` | `{ status: "open" \| "done" }` | Updated follow-up |

## Calls and reports

| Method and path | Body | Result |
| --- | --- | --- |
| `POST /api/sessions` | `{ clientId, meetingLink, source?: "meetstream" \| "mia", repName?, lensEnabled? }` | Sends the bot; 409 if a call for that meeting is running |
| `GET /api/live`, `GET /api/sessions/:id` | | Running calls |
| `GET /api/sessions/:id/brief` | | Cheat sheet for the call |
| `PATCH /api/sessions/:id/lens` | `{ enabled }` | Switch Client Lens |
| `PATCH /api/sessions/:id/speakers` | `{ repSpeaker }` | Say which speaker is the presenter |
| `POST /api/sessions/:id/suggestions/:cueId` | `{ status: "used" \| "dismissed" }` | `{ ok }` |
| `POST /api/sessions/:id/end` | | Remove the bot and return the report |
| `GET /api/meetings/:id` | | Saved report, transcript and cues |
| `POST /api/meetings/:id/follow-ups` | `{ index }` | Track a commitment quoted in the report |

## Live feed

Open `ws://<workspace>/ws?session=<id>` on a local workspace, or `wss://` when the workspace is served over HTTPS (take the scheme from the workspace origin). The first message is `{ "type": "hello", "data": … }` with the whole call so far. Later messages use these types: `utterance`, `signal`, `suggestion`, `cue_update`, `intel`, `speakers`, `roles`, `pulse`, `analyzing`, `lens`, `bot`, `status`, `commitment`, `agent_tool`, `ended` and `cancelled`. An unknown session closes with code 4404.

## Callbacks

| Method and path | Sender |
| --- | --- |
| `POST /webhooks/meetstream/transcript` | Live transcript events |
| `POST /webhooks/meetstream/status` | Bot lifecycle events |
| `POST /mia-tools/get_client_context`, `search_client_history`, `log_commitment`, `search_product_docs` | Assistant custom functions |

There is no request rate limiting. Keep the workspace on loopback or behind the authenticating proxy.
