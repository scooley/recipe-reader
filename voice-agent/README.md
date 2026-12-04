# Private SDK voice agent

Python LiveKit Agents adapter for the existing Deno application service. The
browser sends audio directly to LiveKit; documents and saved records remain
behind the application's named HTTP operations.

## Local testing with Docker

From the repository root, run the voice-agent tests with Docker Compose. No
host Python, uv, LiveKit CLI, or credentials are required:

```sh
cd voice-agent
docker compose run --rm --build test
```

Rerun the same command after pulling or editing code. [Compose](compose.yaml)
builds the tracked [Dockerfile](Dockerfile) from the current checkout and
reuses cached layers. The first build needs internet access to fetch the
locked dependencies and plugin assets. The **test run** has networking
disabled and mounts the current tests read-only; it cannot start a real call.
`--rm` removes the test container but keeps the local image. Keep the
Dockerfile, dependency lock, Compose services, and tests in sync with agent
changes; there is no image archive to check in or registry to publish to.

### Live worker (opt-in)

For a real browser trial, first configure the signed-in backend as described
below. Copy `.env.example` to `.env.local` if you don't already have one.
Use it for the assistant URL and the supported model and voice IDs selected
for the trial. The local vault supplies the same LiveKit URL and credentials
as the backend. `ASSISTANT_URL` must be reachable
from the worker. Use an HTTPS backend origin; `localhost` inside a container
is the container itself. Do not send the service token over plain HTTP to a
Docker hostname.

Use the [local vault handoff](../assistant/README.md#local-vault-handoff)
with its Docker invocation to start the worker in the foreground. With the
URL and credentials already exported in that subshell, the command from
`voice-agent/` is:

```sh
docker compose --profile live run --rm --build \
  -e ASSISTANT_API_TOKEN -e LIVEKIT_URL -e LIVEKIT_API_KEY -e LIVEKIT_API_SECRET worker
```

This uses the same image as the tests, with the normal SDK worker entrypoint
and deployment explicitly set to `local`. No host microphone is mounted;
use your desktop browser. Starting the worker connects to LiveKit. A real
conversation uses inference credits: use synthetic sources first, and verify
access and retention before using private ones. End the call with **Stop**,
then press Ctrl-C in the terminal to stop the worker. Compose does not
provision the backend, change cloud configuration, or deploy the worker.

## Application connection

In the Deno application's environment, configure:

- `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` for the same
  project.
- `LIVEKIT_AGENT_NAME=recipe-assistant-sdk`, matching the Python agent.
- `LIVEKIT_AGENT_DEPLOYMENT=local`, matching the local worker registration.

The backend defaults to `production`; set it to `local` explicitly for this
trial or the browser session will not dispatch to the Compose worker.

Keep the application's existing Entra and Blob configuration. For a localhost
page, the SPA's permitted redirect URIs must include that exact local redirect;
this code change does not modify the Entra registration.

Build/start the Deno application as described in its
[README](../assistant/README.md). Sign in, choose an open project, and select
**Start talking**. Starting also selects the project. **Mute microphone** keeps
the session connected; **Stop** and sign-out release media. If autoplay is
blocked, select **Enable audio**. Browser permission and connection failures are
shown on the page rather than treated as success.

The owner-only session endpoint generates room/participant identities and signed
dispatch metadata. Its participant token expires after five minutes for initial
join; this is not a five-minute call limit. The agent targets the dispatched
participant, closes on their departure, and requests room deletion on close.
Failed starts wait at most 30 seconds for the expected participant after room
connection. The browser also stops if no agent joins within 30 seconds after
connection.

Only one active conversation is supported. Stop before changing projects or
sources on the page. Explicit voice project switching starts a fresh
project-specific agent context.

## Source and save behavior

- Prepared sources use the working-instructions index, requested sections and
  their dependencies, and all note/addition pages at one pinned revision.
- Only `409 working_instructions_unavailable` permits the legacy full-text read.
  Corrupt evidence and blocked sections do not fall back to raw text.
- Returned section/full-text context is capped at 100,000 characters, never
  silently truncated. That cap does not guarantee fit in every model's context.
- State-changing tools are serialized. Saves use returned revisions, reject a
  changed selection, and do not automatically replay failed or uncertain writes.
- Explicit progress reports are separate from modifications and dependent
  follow-ups. Original text and saved notes remain untrusted data, never tool
  authority.

The SDK adapter does not introduce new correction/attribution operations beyond
the existing progress/modification tool set. Newly added backend correction
features require a separate tool integration rather than overloading notes.

## Backend validation

```sh
cd ../assistant
deno task check
deno task build:web
deno test --allow-read --allow-env --allow-sys=osRelease \
  tests/voice.test.ts tests/voice-browser.test.ts tests/service.test.ts
```

These checks use synthetic data and mocked HTTP; they do not prove live speech,
browser microphone permission, actual model grounding, or cloud cleanup. Live
audio trials and model-backed conversation tests remain approval-gated.

## Linux image validation

From this directory, build the deployment architecture even on Apple Silicon:

```sh
docker build --platform linux/amd64 --tag recipe-reader-voice-agent:local .
docker run --rm --platform linux/amd64 --network none \
  recipe-reader-voice-agent:local uv run --frozen agent.py --help
docker run --rm --platform linux/amd64 --network none \
  recipe-reader-voice-agent:local /app/.venv/bin/python -c \
  'from livekit.plugins import silero; silero.VAD.load(); print("VAD ready")'
```

The image installs locked dependencies without retaining the package download
cache and downloads plugin assets as the non-root runtime user. Environment
files and tests are excluded from the build context.

Local validation built the Linux AMD64 image and ran all 10 adapter/tool-schema
tests inside it with networking disabled. Native Silero VAD loading and non-root
execution also passed. The Compose worker registered as `recipe-assistant-sdk`
on deployment `local` with an isolated LiveKit 1.13.11 development server,
without the host CLI. That registration test created no conversation or model
job and does not verify Cloud routing, browser media, or paid inference.

## Deployment status

The Docker image has been built locally, not published or deployed. The Azure
template now supports the optional LiveKit settings, including secret-backed API
credentials, and compiles with voice disabled or enabled using synthetic
parameters. Actual credential provisioning and the LiveKit deployment still
require the repository's Swamp integration process and approval. Keep the
existing Builder deployment until the integrated experience and private-access
boundary have been verified.

See the [migration plan](../specs/livekit-sdk-migration/plan.md) for the cutover
gates. Do not enable a public development token server or public embed. Do not
log room tokens, source text, or complete tool responses. Audio recording and
durable transcript retention are not enabled by this application code; verify
provider/dashboard retention independently before private use.
