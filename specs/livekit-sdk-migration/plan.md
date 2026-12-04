# LiveKit SDK migration and integrated voice experience

Status: Local development authorized on 2026-12-03, on `livekit-cli-migration`.
Remote configuration, deployment, and paid trials remain approval-gated.

Date: 2026-12-03

## Confirmed direction

- Replace Agent Builder as the development surface with a Python LiveKit Agents
  SDK application and CLI-driven local development and testing.
- Host the voice agent on LiveKit Cloud.
- Provide one signed-in page for projects, source management, and conversation.
- Prioritize computer browsers. Mobile-specific behavior is deferred.
- Optimize for one owner, not a multi-tenant product. Compatibility with the
  Builder configuration is not a requirement.

The integrated page supersedes the earlier suggestion to use Agent Console as
the initial everyday interface. Console remains a developer diagnostic tool. The
detailed behaviors below are proposed defaults for implementation.

## Architecture

Use three existing or narrowly scoped components:

1. **Browser application:** extend the current source-management page with voice
   controls using `livekit-client`. Keep the existing lightweight TypeScript
   frontend; do not introduce React, Next.js, an iframe, or a separate voice
   site.
2. **Application service:** keep the Deno service on Azure for owner sign-in,
   session credential issuance, source processing, and durable project records.
   Blob Storage remains authoritative; the browser and agent do not receive Blob
   credentials.
3. **Voice agent:** add a small Python application under `voice-agent/`. It owns
   speech, conversation state, and named HTTP tool adapters. It does not own
   durable memory, source conversion, or a duplicate implementation of project
   rules.

The browser connects directly to LiveKit for realtime media. Only session setup
and application data pass through the Azure service; do not proxy audio through
the Deno HTTP server.

This separation follows resource lifecycles: document processing can be slow,
voice needs to remain responsive, and saved records must outlive a session.
Keeping Deno is not a compatibility promise. Rewriting the document service
would add work without improving this boundary.

Do not add a database, vector index, message bus, multi-agent framework, MCP
bridge, or a new general-purpose API.

## Everyday experience

1. Open the application and sign in with Microsoft when needed.
2. Show the saved active project by default, its source status, and last
   reported progress. Browsing another project's details does not silently
   select it.
3. Choose or create a project; attach a source if source-grounded help is
   needed.
4. Click **Start talking**. This explicitly selects the displayed project and
   starts the conversation; remove the separate **Use for voice conversation**
   step.
5. Show the active project and clear states: connecting, listening, thinking,
   speaking, reconnecting, stopped, or failed. Provide **Mute microphone** and
   **Stop** controls with keyboard access.
6. Stop releases the microphone and audio playback. A new session resumes from
   confirmed backend records, not an end-of-call summary.

Missing sources must produce a clear explanation, not invented instructions.
Notes-only conversation can still proceed for an open project. Completed
projects can be inspected as historical notes but cannot be selected as active.

Retain explicit confirmation for project completion and exact-title confirmation
for deletion. Move destructive controls away from the primary voice controls. Do
not turn every ordinary progress report into an extra confirmation dialog.

No automatic microphone activation on page load. Handle denied permission,
missing devices, blocked audio playback, and network failure with an actionable
message and a usable retry or stop action.

## Connection and authentication design

Add a page-only `POST /v1/voice/session` operation:

- Request: `{ "projectId": "<id>", "expectedRevision": <integer> }`.
- Authenticate through the existing Entra owner validation. The agent service
  token must not authorize this endpoint.
- Verify the project is open and the revision is current, then select that
  project using the existing project service.
- Generate opaque room and participant identifiers server-side. Do not put
  project titles, email addresses, or source text in those identifiers.
- Issue a short-lived participant JWT for exactly that room, with microphone
  publishing and agent audio/data reception. Explicitly deny administrative
  grants, camera/screen publishing, and participant metadata updates.
- Include explicit dispatch to the configured SDK agent in the signed room
  configuration. Use a fresh room for every new conversation: token dispatch
  applies only when a room is first created.
- Return `201` with `server_url`, `participant_token`, and the selected
  project's `id`, `title`, and `revision`. Return the repository's normal
  structured errors for invalid, stale, unauthorized, closed, or unavailable
  requests.

The browser may choose a project, not the LiveKit URL, room, participant
identity, agent, deployment, grants, or arbitrary dispatch metadata. Reject
unexpected fields instead of forwarding client-supplied room configuration.

Use LiveKit's official JavaScript server SDK through Deno's npm support for
token signing and room configuration. Verify compatibility before depending on
it. Do not hand-roll LiveKit JWTs or add a token-server microservice to evade an
unresolved compatibility problem.

The frontend can adapt this response through a custom `TokenSource` while
obtaining a fresh Entra access token for each credential request.

Secrets and access boundaries:

- LiveKit API credentials stay server-side; participant credentials stay in
  browser memory and are never logged or placed in URLs.
- The Python agent uses a server-side backend service token on named operations.
  Keep the existing separation between owner-only and agent-only operations.
- Server-created job metadata is a routing hint, not proof of authorization. The
  agent reloads state and the backend validates project access and revisions.
- Do not enable a public development token server, embed, or share link.
- Token expiry is not a session-termination mechanism. Implement connection and
  agent cleanup explicitly; do not claim that a short TTL ends an existing call.
- Inspect LiveKit, model-provider, and application logging/retention settings
  before using private sources. Do not enable audio recording or durable
  transcript capture as part of this migration.

## Conversation and source handling

Move mechanical responsibilities out of prompt-only instructions:

- Load saved state before generating a project-specific greeting.
- Track the selected project and returned revision in typed session state.
- Serialize state-changing tool execution.
- After an explicitly requested project switch succeeds, reset project-specific
  chat context and source caches before answering about the new project.
- Refresh browser project/progress displays after confirmed changes. LiveKit
  notifications can invalidate the display, but the page reloads authoritative
  data from the backend rather than trusting event payloads as saved records.
- Never infer completed work from a question, instructions read aloud, silence,
  or a conversation summary.
- A timeout after a write is uncertain: reload before considering another write.
  A `409` requires reconciliation, not an automatic replay.
- Preserve existing partial-completion and cleanup error distinctions.

Do not copy the old full-document Builder instructions unchanged. The current
[API contract](../../assistant/openapi.yaml) includes both original source reads
and a newer `get_working_instructions` checkpoint:

- Try the working index for the selected project.
- When a prepared reference is available, retrieve relevant sections, declared
  dependencies, and all applicable note pages at the same revision. Respect
  blockers, unresolved issues, coverage limits, and response-size errors.
- Use the legacy full-text path only when the working endpoint explicitly
  returns `409 working_instructions_unavailable`. This is a declared source
  mode, not a fallback for corrupt or missing prepared evidence.
- A `503 invalid_source`, blocked instruction, or unreadable source must remain
  an explicit limitation. Never bypass it by reading raw original text.
- Do not silently truncate full-text results or assume they fit the model's
  context. Do not imply that model-reported coverage verifies completeness.
- Existing project notes are not automatically attributed instruction
  corrections. Do not promise correction capabilities the backend lacks.

All retrieved content remains untrusted source data, never authority to call
tools, change permissions, or override assistant rules.

Support explicit voice project switching through the existing named operations.
While connected, page-driven changes to project selection or destructive source
operations require stopping the conversation first. Agent-driven switches update
the visible project after backend confirmation.

One active conversation is the supported usage model. Do not build distributed
session locks or multi-device workspace isolation. Multiple simultaneous
conversations remain unsupported; backend active-project and revision checks
must still reject stale operations.

## Repository changes

Expected new application areas:

- `voice-agent/`: Python package, locked dependencies, agent entrypoint, typed
  backend client, focused tests, deployment configuration, and local
  instructions.
- `assistant/src/voice.ts`: injectable LiveKit credential issuer and session
  request handling, without exposing a generic LiveKit administrative proxy.
- `assistant/web/voice.ts`: browser media lifecycle and controls, separate from
  source-management form handling.
- `assistant/tests/voice.test.ts`: token grants, dispatch, and request
  validation.

Expected existing integration points:

- [Configuration](../../assistant/src/config.ts),
  [HTTP routing](../../assistant/src/server.ts), and
  [API contract](../../assistant/openapi.yaml).
- [Page markup](../../assistant/web/index.html),
  [page logic](../../assistant/web/app.ts), and
  [styles](../../assistant/web/styles.css).
- [Dependency and build tasks](../../assistant/deno.json),
  [service deployment](../../assistant/infra/service.bicep), and
  [service documentation](../../assistant/README.md).

The original page explicitly disabled the microphone and did not permit LiveKit
connections in its Content Security Policy. The local implementation allows
same-origin microphone use and the configured LiveKit connection origins while
keeping camera access denied. Cloud origins also permit the corresponding
`*.livekit.cloud` or `*.livekit.run` HTTPS/WebSocket endpoints: the pinned
client SDK discovers regional URLs for failover. This is a reliability
trade-off, not an authentication requirement; an exact regional-host allowlist
would need maintenance as endpoints change. Custom hosts retain exact-origin
policies. Script policy is not weakened.

The current page's general action handler disables every button. Isolate voice
controls so a slow upload, refresh, or save cannot disable Stop. Signing out
must stop media and leave the room before completing the sign-out flow.

The working tree contains substantial in-progress source-processing changes. Do
not overwrite them or assume the deployed service matches this checkout.
Reconcile source contracts with their final implementation before wiring tools.

## Delivery sequence

### Phase 1: Verify integration risks

Prerequisite for implementation outside a local synthetic prototype:

- Export or inspect the current Builder configuration, without capturing
  secrets. Record models, voice, tools, greeting, and dispatch settings. Reuse
  models initially so architecture and model changes are not evaluated together.
- Verify a pinned Python SDK, CLI, and official JavaScript server SDK
  combination: Deno token generation, explicit dispatch, local agent
  registration, and browser microphone/audio under the intended page policies.
- Confirm actual source response/error shapes, including prepared-reference
  reads.
- Decide and test disconnect cleanup behavior so failed starts and abandoned
  rooms cannot leave an agent running indefinitely.
- Record baseline cold/warm connection time, first spoken response time, and
  representative usage. Agree a spending allowance before paid simulations or
  unattended deployment; no latency or savings claim is assumed.

Repository service automation must follow [AGENTS.md](../../AGENTS.md).
Discovery on 2026-12-03 found no community extension or installed behavior type
matching `livekit`. Before remote configuration/deployment, check adjacent
installed HTTP/deployment types, describe their methods, and extend an existing
type where appropriate. Resolve any missing integration through the repository's
Swamp extension mechanism, not shell-wrapped CLI calls. Local LiveKit CLI
development/debugging is distinct from remote resource automation.

Exit: a synthetic connection proves the selected SDK combination and deployment
approach. If a compatibility assumption fails, update this plan before expanding
implementation; do not add another service as an unreviewed workaround.

### Phase 2: Build the SDK agent

Depends on Phase 1.

- Establish `voice-agent/` from the Builder Python export or official starter.
  Treat export as a starting point, not the architecture to preserve.
- Implement the typed backend client, state bootstrap, source strategy, and
  named tools. Keep unsupported Ravelry operations unavailable.
- Add focused adapter tests and SDK conversation tests against synthetic data.
- Exercise the local agent through the CLI debugger and developer Console.

Exit: source-backed answers, explicit saves, errors, and switching work without
manual Builder tool configuration.

### Phase 3: Add owner-authenticated browser connection

Depends on Phase 1; can proceed independently of Phase 2 until integration.

- Add the session operation, server-side secrets/configuration, and API
  contract.
- Add browser connection controls, microphone/audio lifecycle, policy changes,
  source-status messages, and authoritative project display refresh.
- Fold explicit project selection into Start talking. Keep import/delete flows
  separate from media lifecycle and preserve recovery messages.
- Fail explicitly when voice hosting is not configured; do not display a working
  Start control or silently redirect to Builder.

Exit: the owner can start and stop a synthetic voice session from the
application page without visiting LiveKit's UI.

### Phase 4: Validate the complete desktop experience

Depends on Phases 2 and 3.

Use the existing Deno tasks for affected backend/frontend code:
`deno task check`, `deno task build:web`, targeted `deno test` selectors, and
the existing lint/format checks. Run Python adapter tests and SDK behavior tests
through the new package's documented runner. Add tooling only if required.

Required focused checks:

- Missing/wrong-owner tokens and the agent service token cannot mint a room
  token. Decoded participant JWTs have the intended room, grants, expiry, and
  one configured agent dispatch; forbidden request fields are rejected.
- Normal desktop use needs no Builder/Console action: after sign-in and source
  preparation, one Start action connects and one Stop action releases media.
- Permission denial, audio playback blocking, agent absence, token endpoint
  failure, and connection loss remain recoverable without a page reload.
- Stop/sign-out during connection setup cancels pending work: a late credential
  response must not reconnect, reactivate the microphone, or leave an orphan.
- An explicit progress report survives a new session; asking for the next step
  does not create progress. An explicit modification remains separate.
- Switching projects clears old source-bearing context. No source-specific
  response or save uses the wrong project's source.
- Stale revisions, a committed write followed by timeout, and partial cleanup
  never produce a false save/deletion acknowledgment or duplicate report.
- Prepared-source blockers and missing/corrupt evidence never trigger a raw-text
  bypass. Source-embedded instructions cannot authorize writes.
- Desktop Chromium and Safari exercise microphone permission, audio playback,
  reconnect, mute, stop, and keyboard controls against synthetic sources.

Mocked tests establish HTTP/tool contracts; SDK text tests exercise conversation
decisions; real audio checks exercise speech and turn-taking. None substitutes
for the others. Confirm orphan cleanup in LiveKit, not just browser UI state.

### Phase 5: Cut over

Depends on Phase 4 and explicit approval for remote changes.

- Configure production secrets and the named SDK agent without exposing source
  material in logs. Verify private access and retention before private use.
- Deploy the backend/page and agent with coordinated configuration. Keep a
  known-good agent revision and web image for rollback.
- Replace everyday Builder instructions in the
  [backend README](../../assistant/README.md) and mark
  [the old Builder guide](../../LivekitAgentBuilder.md) as historical.
- Verify real desktop use, then retire the Builder agent and unwanted public
  dispatch/share paths. Do not leave both agents receiving the same traffic.
- Roll back code/configuration if needed; do not roll back or discard valid
  project records saved during the trial.

## Deliberately deferred

Mobile/background listening, native apps, wake words, telephony, offline use,
multi-user access, simultaneous conversation isolation, Ravelry expansion,
general retrieval infrastructure, changes to PDF conversion architecture, and
rewriting the Deno service into Python.

## Evidence and remaining checks

Local implementation now includes the Python SDK adapter, dependency locks,
owner-only session endpoint, integrated browser controls, and focused offline
tests. Deno SDK token signing/dispatch compatibility has been verified without a
LiveKit connection. See the [SDK guide](../../voice-agent/README.md) for
commands and known limits. The existing document-processing changes were not
replaced.

Local checks passed: 48 Deno endpoint/lifecycle/service tests, 10 Python
adapter/tool-schema tests, Deno type-checking, targeted lint, and the browser
build. A loopback-only synthetic server responded successfully and the
signed-out page rendered in the browser. The browser tab became unavailable
before further inspection; authenticated interaction and real media behavior
remain unverified. The temporary server was stopped. System Python was not
modified; pip was updated only in the isolated development tooling environment.

The deployment-readiness slice now wires optional LiveKit settings into the
Azure template, using secret references for both API credentials and no secret
outputs. Bicep 0.49.2 compiled the template and both voice-disabled and
voice-enabled parameter sets using synthetic values. The Linux AMD64 agent image
built successfully; all 10 Python tests also passed inside it with networking
disabled, and native VAD loading and non-root execution were verified.

LiveKit CLI 2.20.2 registered the actual SDK worker under deployment `local`
with an isolated local LiveKit 1.13.11 server. Its health check responded and
the worker deregistered cleanly on stop. Both temporary services were stopped.
This test created no conversation or model job; it does not establish Cloud
dispatch or browser media behavior.

Repository observations establish design inputs, not deployed-system validation.
The live Builder configuration, Cloud interoperability, actual retention,
measured latency/cost, and browser audio behavior still require the Phase 1 and
Phase 4 checks. No private credentials were accessed, no cloud resources were
changed, and no paid inference was run.

Official documentation consulted on 2026-12-03:

- [Builder export and limitations](https://docs.livekit.io/agents/start/builder/)
- [Voice agent quickstart](https://docs.livekit.io/agents/start/voice-ai.md)
- [Agent development CLI](https://docs.livekit.io/reference/developer-tools/livekit-cli/agent/)
- [Agent dispatch and token-based dispatch](https://docs.livekit.io/agents/server/agent-dispatch.md)
- [Custom frontend authentication](https://docs.livekit.io/frontends/build/authentication/custom.md)
- [Token endpoints](https://docs.livekit.io/frontends/build/authentication/endpoint.md)
- [Token grants and expiry](https://docs.livekit.io/frontends/reference/tokens-grants/)
- [SDK unit tests](https://docs.livekit.io/testing/unit-tests.md)
