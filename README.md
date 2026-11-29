<div align="center">

<img src="assets/branding/logo-mark.svg" alt="Cuelensa logo" width="112" />

# Cuelensa

**A self-hosted workspace for deal intelligence before, during, and after client calls.**

[![CI](https://github.com/ThalhaAhamed/cuelensa-deal-intelligence/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ThalhaAhamed/cuelensa-deal-intelligence/actions/workflows/ci.yml)
![Self-hosted](https://img.shields.io/badge/self--hosted-Docker%20%7C%20Node.js-183B2B)
[![Built on MeetStream](https://img.shields.io/badge/built%20on-MeetStream-C7EDDC)](https://meetstream.ai)
[![License: MIT](https://img.shields.io/badge/license-MIT-183B2B)](LICENSE)

[Quick start](#quick-start) · [Features](#features) · [Demos](#demos) · [Architecture](#architecture) · [Documentation](#documentation)

</div>

<div align="center">
<img src="docs/screenshots/workspace.png" alt="Cuelensa Workspace with call controls, client counts, and recent activity" width="900" />
<br />
<sub>Workspace overview with fictional client data</sub>
</div>

## Quick start

Install Node.js 22.13 or newer, then run these commands from the project directory.

```sh
npm ci
npm start
```

Open [localhost:4000](http://localhost:4000). In **Prepare**, create a client, optionally add their public website, and generate a brief. Local analysis works without an AI key.

To capture a call, configure a MeetStream API key and an [HTTPS callback route](docs/integrations.md#meetstream). Choose **Meeting bot**, paste your meeting link, and admit the bot if your host settings require it. In **Live call**, enable **Client Lens** to receive coaching and open the compact cue overlay. Choose **End call & build report** when you’re done.

## Installation

| Option | Start here |
| --- | --- |
| Source on your computer | `npm ci` and `npm start`. [Local setup](docs/self-hosting.md#source-installation) |
| Docker on your computer | `docker compose up --build -d` with Docker Compose 2.24 or newer. [Docker setup](docs/self-hosting.md#docker) |
| Server with HTTPS | Deploy the app behind Caddy with a hostname and password sign-in. [Hosted setup](docs/hosting.md) |

## Why Cuelensa?

Prepare with client and product research, get compact cues as the conversation unfolds, then review the transcript and follow-ups in the same workspace. A technical cue can point to the exact evidence behind it.

## Features

| Workflow | What Cuelensa does |
| --- | --- |
| Prepare | Build a client brief from profile notes and public website research. Review crawl progress, refresh or remove the index, and open the source beside each researched discovery question. |
| Meeting bot | Capture a live transcript from MeetStream. Optionally enable Client Lens for coaching cues and compact **View source** links. |
| Meeting assistant | Use a wake phrase, usually **Hey MIA**, to ask about the selected client, search connected product docs, or log a follow-up. |
| Client Lens only | Use local English recognition on shared tab audio in a supported desktop browser. This mode produces live cues without saving a transcript or report. |
| Private Client Lens for Google Meet | Open a private Windows cue from Chrome. Click **View source** to open evidence in a separate box. [Install Client Lens](browser-extension/README.md) |
| Reports | Review transcript-backed observations and explicit commitments with speaker quotes. Compare corrected terms with the raw transcript, track follow-ups, and export Markdown. |

Cuelensa connects to a trusted, read-only product documentation MCP tool. In Prepare, you can also approve client-specific documents as sources for live coaching. [Integrations](docs/integrations.md)

## Demos

<details>
<summary>Prepare a call · animated demo</summary>

![Cuelensa opens Prepare from Workspace, generates a brief for a fictional client, and scrolls to the discovery questions](docs/screenshots/prepare-workflow.gif)

[Still image of Prepare](docs/screenshots/prepare.png)

</details>

<details>
<summary>Private Client Lens</summary>

![Light mint Lens cue and separate citation box using fictional data](docs/screenshots/client-lens.png)

</details>

## Architecture

Cuelensa serves a browser workspace and a compact cue overlay from one Node.js process. MeetStream calls the server’s token-protected endpoints. WebSockets deliver live transcript and coaching updates to the browser. SQLite is the default store, with PostgreSQL available for deployments that need it. [Architecture and data flow](docs/architecture.md)

## Project structure

```text
cuelensa-deal-intelligence/
├── assets/branding/     Cuelensa logo
├── backend/             HTTP API, coaching, integrations, and storage
├── frontend/public/     Browser workspace and web cue view
├── browser-extension/   Chrome extension and private Windows cue
├── docs/                Setup, architecture, and screenshots
├── scripts/             Local tunnel and hosted smoke checks
├── test/                Unit, integration, and browser tests
└── .github/             CI and contribution templates
```

The root `server.js` starts the backend. Node and Docker startup commands run from the project root.

## Configuration

Use **Settings** for workspace connections and `.env` for deployment settings. Environment values take precedence. See [`.env.example`](.env.example) and the [configuration reference](docs/configuration.md) for defaults and restart requirements.

| Setting | Purpose |
| --- | --- |
| `MEETSTREAM_API_KEY` | Send and manage meeting bots |
| `PUBLIC_URL` | Set the HTTPS origin used by MeetStream callbacks |
| `MIA_PROVIDER` | Select local rules, Gemini, or Claude for prep, coaching, and reports |
| `MIA_DOCS_MCP_URL` | Connect product documentation search |
| `MIA_DATABASE_PROVIDER` | Select SQLite or PostgreSQL |

See [Privacy and data handling](docs/privacy.md) for what each mode stores and sends to providers.

## Technology stack

| Layer | Tools |
| --- | --- |
| Application | Node.js, Express, WebSockets, and browser JavaScript |
| Storage | SQLite or PostgreSQL |
| Call capture | MeetStream |
| Private Windows Lens | Chrome Native Messaging and Windows Forms |
| Verification | Node test runner, Playwright, and GitHub Actions |

## Running tests

```sh
npm ci
npm test
npx playwright install chromium
npm run test:e2e
```

## CI

GitHub Actions runs the test suite on Linux and Windows, verifies PostgreSQL and hosted HTTPS, and scans dependencies, the container image, and Git history. Live Google Meet audio and transcription require a separate test with a real meeting and MeetStream account. [Development checks](docs/development.md)

## Troubleshooting

| Symptom | First check |
| --- | --- |
| Bot waits in the lobby | Admit the bot in your meeting or check the host’s guest access settings. |
| Bot joins but the transcript is empty | Confirm someone is audible in the meeting. Check MeetStream’s audio status and transcript job, then verify the callback origin. |
| Client Lens only does not generate a report | This mode produces live cues. Use **Meeting bot** for an authorized call you intend to save and review. |

[Full troubleshooting guide](docs/troubleshooting.md)

## FAQ

**Do I need an AI key?** You can prepare with indexed website sources and use local coaching rules without an AI key. Connect Gemini or Claude for AI-assisted analysis.

**Where do I set the Lens address?** Save your workspace address once in [Client Lens Settings](browser-extension/README.md). The extension matches the Google Meet room automatically.

## Documentation

- [Setup](docs/self-hosting.md) · [HTTPS hosting](docs/hosting.md) · [Configuration](docs/configuration.md) · [Integrations](docs/integrations.md)
- [Architecture](docs/architecture.md) · [Privacy](docs/privacy.md) · [Troubleshooting](docs/troubleshooting.md)
- [Development](docs/development.md) · [Contributing](CONTRIBUTING.md) · [Agent guide](AGENTS.md) · [Changelog](CHANGELOG.md) · [Security policy](SECURITY.md)

## Contributing

Use fictional data when testing or reporting a problem. See [Contributing](CONTRIBUTING.md) to get started.

## License

Cuelensa is released under the [MIT license](LICENSE).
