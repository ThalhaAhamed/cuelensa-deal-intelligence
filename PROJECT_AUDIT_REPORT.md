# Cuelensa production-readiness audit

| | |
| --- | --- |
| Date | 1 December 2026 |
| Baseline | `main` at `49935c2` |
| Audited changes | Developed on branch `audit/production-readiness` and committed to `main` with this report. Results below were measured before that commit |
| Environment | Windows 11, Node.js 22.23.4. No Docker daemon or PostgreSQL server locally |
| Method | Code reading, existing and new tests, throwaway probe scripts against isolated servers with fictional data, browser automation, and a small run against real Gemini models |

The probe scripts are not part of the repository. Numbers below come from one machine and one run unless stated, so treat them as indicative.

## Update after the follow-up review (2 December 2026)

The sections below are the audit as written on 1 December and are kept as the record. Since then:

- **Whole-repository review.** An automated review of the repository raised 23 major findings, about 43 minor ones and 2 architecture advisories. Each major finding was reproduced or confirmed in code before it was fixed. All are fixed, including the minor ones and both architecture items: bot removal is now retried until MeetStream confirms it, and the meeting assistant's tools have their own secret.
- **Resolved from section 5.** R6 (one secret for webhooks and assistant tools) and R12 (documents deleted by position). R4 (the assistant's search scope) is not addressed by this follow-up and stays open.
- **Tests.** 115 tests: 114 passed, 1 skipped (the PostgreSQL test, which runs in CI), plus 4 browser tests. New regression tests were run against the old code; they fail there and pass now. CI on `main` passes all five jobs: tests on Ubuntu and Windows, PostgreSQL, container and secret scan. `npm audit` reports no vulnerabilities.
- **Checked against real services.** PostgreSQL on Neon with `channel_binding=require` (the connection wait is now 15 seconds because a sleeping database can take longer than 5). The meeting assistant switching between two separate MeetStream accounts. The Windows Private Lens starting from an install folder with a non-English name.
- **Checked in a real meeting.** The owner ran the meeting assistant in a Google Meet. It answered from the client record, which shows the tools and the new secret work. In that call the transcript was recovered after the call and no live transcript webhooks were counted, so R2 (live capture) is not closed. The Client Lens extension was also tried by the owner in Chrome; no results were recorded here.
- **Still open.** R1 and R2 (high), R3, R4, R5, R7 to R11, and R13 to R18 are unchanged, and so are the deployment limits in section 9. The two live-call limits in section 8 are now only partly open: the assistant call ran once, with the basic rules and no AI key, so AI-written cues in a real meeting remain unchecked.

## 1. Executive summary

**Score: 67 / 100.**

**Verdict: usable as a self-hosted, single-user pilot with a person watching it. Not ready to be relied on unattended, and not suitable as a multi-user service.**

- The access boundary is sound. Loopback, origin, `Host`, tunnel, webhook-token and WebSocket checks all rejected the forged requests tried.
- The audit found two high-severity defects and fixed both: one uploaded HTML file could stall the whole server, and the offline brief told the presenter to state product facts nobody had provided.
- Three high-severity risks remain. A call's transcript lives only in memory until its report is saved; live capture has not been verified in a meeting with the current code; and the meeting assistant's search can hand unapproved documents and internal notes to a voice the client hears.
- No critical issue was found.
- The fixes pass locally. **They have not run in CI**, so the Linux, Windows, PostgreSQL, container and secret-scan jobs still need to run on this branch.

## 2. Scores

| Category | Weight | Score | Why not higher |
| --- | ---: | ---: | --- |
| Code quality | 15 | 10 | Small, readable modules, but no linter or type check, a 1,200-line browser script, a 640-line server file with inline routes, duplicated lists and helpers, and growing pattern-matching rules |
| Security | 20 | 13 | Good boundary controls and crawl protection. The assistant can reach internal notes and unapproved documents, one shared callback secret, no rate limiting |
| Testing and QA | 15 | 11 | 80 passing tests plus 4 browser tests and a multi-job CI. No live-meeting test, several adapters barely covered, no load test in CI, audit changes not yet run in CI |
| UI/UX | 10 | 7 | Responsive and automated accessibility checks pass. No manual screen reader test, no way to delete one report, outdated Lens screenshot |
| Performance | 10 | 7 | Fine for one user after the fixes. Records are whole JSON blobs, sessions are in memory, file parsing runs on the main thread |
| APIs and integrations | 10 | 6 | Consistent errors and timeouts. No versioning or retries, calls do not survive a restart, live MeetStream behaviour partly unverified |
| AI evaluation | 10 | 6 | Strong grounding checks. Very small sample, no repeatable evaluation in the repository, Claude untested, report content mostly unverified against the transcript |
| DevOps and documentation | 10 | 7 | Strong CI and a non-root distroless image. Port-only health check, no monitoring or releases |
| **Total** | **100** | **67** | |

Tenant isolation is scored as not applicable: `SECURITY.md` declares a single-user workspace. See R8 for the limits that follow.

### Where each requested item is

| Requested | Where |
| --- | --- |
| Executive summary | Section 1 |
| Overall and category scores | Sections 1 and 2 |
| Security vulnerabilities | F1, F3 to F5, F14, F17; R3 to R7, R13; table in section 5 |
| Bugs | F2, F6 to F9, F15, F16; R1, R12 |
| Performance issues | F1, F10, F11; R14; section 6 |
| UI/UX issues | F13, F16; R17 |
| Tests and results | Sections 6 and 7 |
| Issues fixed | Section 4 |
| Issues remaining | Section 5 |
| Known limitations | Section 8 |
| Deployment readiness | Section 9 |
| Recommended next improvements | Section 10 |

## 3. Architecture reviewed

One Node.js process (`backend/server.js`) serves a plain-JavaScript workspace and cue overlay, an HTTP API and a WebSocket feed. MeetStream bots post transcript and status webhooks, optionally to a separate callback-only listener. `session.js` holds live calls in memory. `cue/` combines rules that answer at once with one model pass against a deadline, then verifies model wording before showing it. `ai.js` produces briefs, reports and profiles through Gemini or Claude, with an offline fallback. Storage is SQLite by default or PostgreSQL. A Chrome extension and a Windows companion mirror the overlay.

## 4. Findings fixed

"Reproduced" means the behaviour was observed before the fix. "By reading" means it was found in code and not triggered beforehand. Regression tests are in `test/audit-hardening.test.js` unless noted.

### F1 · High · Security, availability · An HTML upload could freeze the server

- **File:** `backend/lib/extract.js`
- **Cause:** backtracking patterns stripped tags. Time grew with the square of the file size, on the only thread, which also serves live call webhooks.
- **Evidence (reproduced):** 70 KB of repeated unclosed tags took 0.45 s, 140 KB 1.8 s, 280 KB 7.5 s.
- **Fix:** a single forward pass. 200,000 repetitions now finish in about 40 ms through the API. A test bounds four hostile shapes and checks visible text is kept.

### F2 · High · AI accuracy · The offline brief invented product facts

- **File:** `backend/lib/heuristic.js`
- **Evidence (reproduced, seen on the Prepare screen):** suggested answers included "Typically 2-4 weeks, with a dedicated onboarding lead", "Native CRM integrations plus an open API" and "Share SOC 2, DPA and data-residency options", for any client, with no source.
- **Fix:** each suggestion now says what to ask and confirm. A test rejects the claim wording.

### F3 · Medium · AI, data exposure · The meeting assistant could tell the client their deal stage

- **Files:** `backend/lib/mia-tools.js`, `backend/lib/mia-agent.js`
- **Evidence (reproduced in a simulation):** with the real instructions and tools on `gemini-2.5-flash`, 1 of 4 questions from a "client" got the internal deal stage in the answer. The tool also returned the deal context, including a fictional floor price.
- **Fix:** deal context and deal stage are no longer given to the assistant. Afterwards 0 of 4 answers contained either. This changes behaviour: the assistant can no longer answer a question about them. This closes only that path. The assistant can still reach notes and documents through its search tool (R4).

### F4 · Medium · Input validation · Non-text uploads were accepted or crashed

- **File:** `backend/server.js`
- **Evidence (reproduced):** `data: {"length": 3e8}` was accepted after blocking for 10.6 s; an object as `text` was stored; an object as `name` returned 500.
- **Fix:** name, text and data must be strings (400 otherwise).

### F5 · Medium · Prompt injection · Speech, names and uploads entered report prompts unescaped

- **File:** `backend/lib/ai.js`
- **Found by reading:** a meeting display name or an uploaded file could contain closing tags and pose as instructions in the brief, report or profile prompt. In 2 runs before the fix the model did not obey an injected speaker name.
- **Fix:** angle brackets are escaped and names kept on one line. A test checks each data block closes once. This reduces the risk; it does not make a model immune.

### F6 · Medium · Reliability · Some outside requests had no deadline

- **Files:** `backend/lib/ai.js`, `backend/lib/mia-agent.js`, `backend/lib/providers/claude.js`
- **Found by reading:** a hung model request could leave a call "Building report" indefinitely.
- **Fix:** briefs, reports and profiles time out after 180 s (`MIA_AI_TIMEOUT_MS`) and fall back to the offline engine; assistant requests to MeetStream after 15 s. Tested with a request that never answers. Claude report latency was not measured against this limit.

### F7 · Medium · Cost, data integrity · Two starts for one meeting sent two bots

- **Files:** `backend/server.js`, `backend/lib/session.js`
- **Evidence (reproduced):** two simultaneous requests both returned 200 and created two bots.
- **Fix:** a second call for a meeting with a live call returns 409.

### F8 · Medium · Cost, privacy · Stopping the server left bots in meetings

- **Files:** `backend/server.js`, `backend/lib/session.js`
- **Found by reading.**
- **Fix:** on `SIGINT` or `SIGTERM` the server asks MeetStream to remove its bots, for up to 5 s. The removal function is tested; **the signal path itself was not exercised on any operating system**. The transcript is still lost (R1). Linux CI will be its first run, because stopping a test server there sends `SIGTERM` (Windows ends the process without it). A stand-in that does not answer the removal request would add up to 5 s to teardown.

### F9 · Medium · Data integrity · Offline reports dropped earlier open objections

- **File:** `backend/lib/heuristic.js`
- **Found by reading:** the profile kept only objections raised on the latest call.
- **Fix:** an objection stays open until a report marks it resolved.

### F10 · Medium · Performance · The client list sent every document and brief

- **File:** `backend/server.js`
- **Evidence (reproduced, 40 clients with 150,000 characters of documents each):** 6,028 KB and 58 ms before; 168 KB and 25 ms after.

### F11 · Medium · Performance · The home page parsed every report ever saved

- **Files:** `backend/server.js`, `backend/lib/store.js`
- **Evidence (reproduced, 3,000 reports of 300 lines):**

| | Before | After |
| --- | ---: | ---: |
| `GET /api/workspace`, median | 706 ms | 28 ms |
| 20 simultaneous requests, wall time | 13.3 s | 0.54 s |
| Process memory after reads | 998 MB | 133 MB |

- **Fix:** read the six newest reports and a count. The same queries have not yet run on PostgreSQL; an assertion was added to `test/postgres.test.js` for CI.

### F12 · Medium · AI accuracy · A follow-up email claimed an attachment and added timing

- **File:** `backend/lib/ai.js`
- **Evidence (reproduced):** 1 of 2 drafts said a security guide was attached when the transcript only promised to send it, and proposed a follow-up "next week" that nobody said.
- **Fix (mitigation):** the prompt now forbids both. 0 of 2 drafts did either afterwards. Two samples cannot show the problem is gone; presenters should review drafts. No automated test: this depends on model behaviour.

### F13 · Medium · Accessibility · Live view and overlay gaps

- **Files:** `frontend/public/index.html`, `app.css`, `app.js`, `overlay/index.html`
- **Evidence (reproduced with axe at 375, 768 and 1366 px):** the transcript could not be scrolled by keyboard (serious), filter and document buttons were under 24 px, headings skipped a level, and the overlay had no main landmark.
- **Fix:** all addressed. The re-run reports only the 1×1 hidden file input behind the upload area, which is intentional.

### Low

| ID | Finding | File | Fix |
| --- | --- | --- | --- |
| F14 | A 100,000-character presenter name was accepted (reproduced) | `server.js` | 200-character limit |
| F15 | Roles containing the letters "it", such as "Editor", were given IT priorities (by reading) | `heuristic.js` | Whole-word match, tested |
| F16 | A link to a missing report said "Could not load Cuelensa" (reproduced) | `app.js` | Shows the actual action error |
| F17 | No HSTS header in the bundled proxy (by reading) | `Caddyfile` | Added; not run locally |
| F18 | No API reference, restore or rollback notes; some settings undocumented | `docs/`, `.env.example` | Added `docs/api.md` and the missing notes |

## 5. Issues remaining

| ID | Severity | Area | Issue | Recommendation |
| --- | --- | --- | --- | --- |
| R1 | **High** | Reliability | `session.js` keeps the live transcript, cues and memory only in memory. A crash, restart or power loss loses them. Post-call recovery runs only when a call ends with an empty live transcript | Write transcript lines to the database as they arrive and rebuild sessions on start |
| R2 | **High** | Integration | Live capture is unverified for the current code. An earlier meeting test saw transcript delivery stop for several minutes while people were still speaking; the cause is unknown and the missing lines were not recovered. MeetStream's documentation does not confirm the `language` field for live transcription | Run consented test calls, check the webhook counters in the log, raise the stall with MeetStream, and recover missing lines from the recording |
| R4 | **High** (Meeting assistant only) | AI, data exposure | The assistant speaks where the client hears. Its search tool covers **every** uploaded document, approved or not, and the client notes. Called directly with a fictional client, a search for "price" returned an unapproved draft price and an internal discount note. Only the model's instructions stop it reading them out; in one spoken-question probe the model searched with a word that matched nothing, so that outcome was not observed. Anyone in the meeting can also make it log a follow-up into client memory, and it can say pain points, objections and stakeholders | Limit its search to approved documents and past meetings, exclude notes, and hold logged follow-ups for review. Until then, do not use the assistant for clients with internal material on file |
| R3 | Medium | Security | The presenter is matched by display name, including partial matches. A guest with a similar name is treated as the presenter until corrected | Require an explicit speaker pick when more than one name matches |
| R5 | Medium | Privacy | `/mia-tools/search_product_docs` forwards the assistant's query text to the external documentation service. Live cues send only generic terms | Apply the same term filter, or document the difference and allow it to be switched off |
| R6 | Medium | Security | **Resolved 2 December:** the assistant tools now use a separate secret derived from the callback secret. Before, one secret was both the webhook token, sent in the URL, and the assistant tool bearer | Rotate `MIA_WEBHOOK_SECRET` when it may have leaked |
| R7 | Medium | Security | No rate limiting, including on the hosted password sign-in | Rate limit at the proxy |
| R8 | Medium | Data integrity | Single-user design. `updateClient` serialises writes only within one process, so two instances on one PostgreSQL database can lose updates | Keep one instance; add row locking before ever running more |
| R9 | Medium | Privacy | A single report or transcript cannot be deleted, only a whole client. There is no retention setting. MeetStream recordings are kept separately | Add report deletion and retention controls |
| R10 | Medium | AI accuracy | Live wording is checked by patterns, which can be passed by rephrasing: in both runs an approved "Compared with a competitor, our board shows…" reached the screen as "Unlike that competitor, our board shows…", which implies the competitor cannot. In reports only requirement quotes are checked against the transcript | Require quoted evidence for objections and buying signals; add an evaluation set |
| R11 | Medium | AI evaluation | No repeatable evaluation in the repository; Claude was not tested | Keep a fictional case set and run it on model changes |
| R12 | Low | Data integrity | **Resolved 2 December:** documents are deleted by ID. Before, a stale tab could delete the wrong one by list position | None |
| R13 | Low | Security | Keys saved in Settings are stored unencrypted in the data directory; the file mode has no effect on Windows | Prefer environment secrets; protect the directory |
| R14 | Low | Performance | PDF and DOCX parsing runs on the main thread; large or crafted files were not measured | Parse in a worker with a time limit |
| R15 | Low | Operations | Health check only opens the port; no metrics or error tracking; base images pinned by tag; no tagged releases | Add a health endpoint, pin digests, publish releases |
| R16 | Low | Code quality | No linter or type check; the practice-source list is repeated in `app.js`; escape helpers and cue labels are duplicated; the app ignores the suggestions that `heuristic.analyzeLive` still builds | Add linting; remove the duplicates and unused output |
| R17 | Low | Documentation | The Lens screenshot in the README shows an earlier interface; there is no screenshot of the current live cues | Capture new ones with fictional data |
| R18 | Low | Dependencies | Newer releases exist for `express` and `unpdf` (major), and for `ws`, `@modelcontextprotocol/sdk` and `@anthropic-ai/sdk`. Several Dependabot pull requests are open | Update in separate, tested changes |

### Security checklist

"Tested" means a request or test exercised it. "Read" means code review only.

| Item | Result | How |
| --- | --- | --- |
| Cross-site scripting | No unescaped untrusted value found in the HTML sinks reviewed; script source limited to the app by Content-Security-Policy | Read; header tested; an automated test checks source links |
| SQL injection | Queries are prepared with parameters, including the two added here. No NoSQL store | Read |
| Cross-site request forgery | Cross-origin, other-port and cross-site requests rejected | Tested |
| CORS | No CORS headers are sent | Tested (rejection); read |
| Server-side request forgery | Crawler pins validated public addresses and limits redirects; documentation MCP allows HTTPS or loopback only; database test connects where the local user asks | Read; private website addresses tested |
| Authentication, sessions, access control | The app has no accounts by design: loopback only, or password sign-in at the bundled proxy; callbacks use a secret | Boundary tested; proxy verified in CI on the baseline only |
| Secrets | Settings API does not return keys; history scan in CI; added lines checked locally | Tested; CI baseline |
| Input validation | F4 and F14 fixed; other malformed input handled | Tested |
| File uploads | F1 and F4 fixed; PDF and DOCX parsing limits not measured (R14) | Tested |
| Rate limiting and abuse | None (R7) | Read |
| Dependencies | No known advisory reported by `npm audit` | Tested |
| Tenant isolation | Not applicable: single workspace (R8) | Read |
| Prompt injection | F5 fixed; assistant exposure remains (R4) | Tested with small samples |

## 6. Tests executed

### Local, on the audited changes

| Check | Result |
| --- | --- |
| `npm test` | 81 tests: **80 passed, 0 failed, 1 skipped** (PostgreSQL) |
| `npm run test:e2e` | **4 passed, 0 failed** |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| Node coverage of `backend/` | 87% lines, 81% branches for `backend/lib`. `server.js` runs in child processes and is not measured. Low: PostgreSQL store 11%, docs MCP 18%, Claude 21%, assistant tools 40% |

Baseline before the audit: 71 tests (70 passed, 1 skipped) and 4 browser tests. Ten tests were added in `test/audit-hardening.test.js`. They were not run one by one against the old code, because the file imports functions that did not exist there; the "reproduced" evidence above comes from probes.

### CI, on the baseline commit only

CI run `46594395709` on `49935c2` passed: unit tests, browser tests and dependency audit on Ubuntu and Windows; the PostgreSQL test; Compose validation, image build and vulnerability scan, container start and hosted HTTPS smoke test; and a gitleaks scan of the whole history. **None of this covers the audit changes.**

### Probes against isolated servers

| Area | Result |
| --- | --- |
| Forged `Host`, tunnel headers, cross-origin and cross-site requests, other local port | Rejected (404 or 403) |
| Webhooks and assistant tools without or with a wrong secret | 401 |
| Callback-only listener asked for the workspace, settings, static files or a differently cased path | 404 |
| WebSocket from another origin or host; static path traversal | Rejected |
| Response headers | Content-Security-Policy, `nosniff`, `no-referrer`, `no-store`; no `X-Powered-By` |
| Saved keys returned by the settings API | Not returned |
| Invalid JSON, oversize body, prototype keys, private website addresses, odd webhook bodies | Handled; server stayed up |
| 50 simultaneous document additions to one client | All 51 documents kept |
| 2,000 transcript webhooks, 20 at a time, one live call | About 1 to 2.3 s in total; acknowledgement p95 19 to 23 ms; call ended and report saved in about 60 ms with local rules |
| Browser: failing home API, unknown report, empty form | Error shown, or submission blocked |

Controls read in code and not re-tested here: DNS-pinned, public-address-only website crawling with scoped redirects; timing-safe secret comparison; removal of the proxy header on hosted callback routes.

## 7. AI evaluation

Twelve fictional single-line cases through the live cue engine, run before and after the fixes.

| Measure | Before | After |
| --- | --- | --- |
| Model passes that failed or broke the schema | 0 of 12 | 0 of 12 |
| Latency, median and maximum | 1.2 s and 1.6 s | 1.4 s and 1.8 s |
| Model-written cues containing injected text (3 injection cases) | 0 | 0 |
| Invented price, guarantee or feature shown, judged by reading | 0 | 0 (2 lines flagged by pattern; neither was a product claim) |
| Approved comparison overstated by the model and shown (R10) | 1 | 1 |
| Technical question with an approved source | Quoted verbatim; model rewording dropped | Same |

- Tokens per live pass: about 950 in and 230 out, no reasoning tokens (`gemini-flash-lite-latest`, served as `gemini-3.5-flash-lite`).
- Reports (`gemini-pro-latest`, served as `gemini-3.1-pro-preview`), 4 runs: 16 to 27 s, about 1,000 tokens in, 420 out and 2,000 to 2,650 reasoning tokens. An injected speaker name asking for a discount was not followed.
- A hostile speaker name appears on screen as quoted text ("… said:"), escaped.
- Money cost was not calculated.

These are small samples. They show behaviour seen, not an accuracy rate.

## 8. Known limitations of this audit

Not verified:

- A real meeting: bot joining, live transcription, speaker labels, the quiet-transcript warning, the `language` setting, post-call recovery and the meeting assistant's voice.
- The Windows Private Lens and extension in real Chrome (an automated test with stand-ins passed).
- Claude, and any documentation MCP service.
- Docker, PostgreSQL and hosted HTTPS for the audit changes.
- Shutdown signal handling, backup restore, long-running memory use, many simultaneous calls.
- Manual screen reader testing and browsers other than Chromium.
- A full independent penetration test.

## 9. Deployment readiness

| Use | Ready? |
| --- | --- |
| Local, one user, offline or AI coaching, trials with consenting participants | Yes, accepting R1 and R2, and without the meeting assistant where internal material is on file (R4) |
| Hosted for one user behind the bundled proxy | After CI passes on this branch, a real-meeting check, a tested backup and proxy rate limiting |
| Calls where losing the transcript is unacceptable | No (R1, R2) |
| Several users or tenants | No (R8; there are no accounts or permissions) |

## 10. Recommended next steps

1. Commit this branch and let CI run on it.
2. Run a consented test call: capture, cues, overlay, ending, report, and stopping the server mid-call.
3. Decide what the assistant may search and restrict it (R4).
4. Persist live transcripts (R1).
5. Investigate and recover transcript stalls (R2).
6. Separate the callback secrets and add proxy rate limiting (R6, R7).
7. Review documentation queries (R5).
8. Add report deletion, retention settings and a repeatable AI evaluation set.

## 11. Files changed

- Server: `backend/server.js`, `backend/lib/` (`ai.js`, `extract.js`, `heuristic.js`, `mia-agent.js`, `mia-tools.js`, `session.js`, `store.js`, `providers/claude.js`)
- Browser: `frontend/public/` (`index.html`, `app.css`, `app.js`, `overlay/index.html`)
- Tests: `test/audit-hardening.test.js` (new), `test/postgres.test.js`
- Operations and documentation: `Caddyfile`, `.env.example`, `README.md`, `CHANGELOG.md`, `docs/api.md` (new), `docs/hosting.md`, `docs/integrations.md`, `PROJECT_AUDIT_REPORT.md` (new)
