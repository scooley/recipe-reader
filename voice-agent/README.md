# Private SDK voice agent

Python LiveKit Agents adapter for the existing Deno application service. The
browser sends audio directly to LiveKit; documents and saved records remain
behind the application's named HTTP operations.

## Local setup

Use Python 3.11 or newer, [uv](https://docs.astral.sh/uv/), and
[LiveKit CLI 2.19 or newer](https://docs.livekit.io/reference/developer-tools/livekit-cli/).

```sh
cd voice-agent
uv sync --frozen
cp .env.example .env.local
uv run agent.py download-files
```

Populate the ignored `.env.local` through your existing secret-handling process.
Use the backend's existing service token, not a new token. Copy the initial
model and voice choices from Builder so the migration does not also change the
voice pipeline. Inference model IDs must use LiveKit's supported model names;
the example deliberately does not choose a billed model for you.

Register a local worker on an explicit non-production deployment:

```sh
lk agent dev --deployment local agent.py
```

If the CLI is not installed yet, the pinned SDK also provides:

```sh
LIVEKIT_AGENT_DEPLOYMENT=local uv run agent.py dev
```

Starting a worker connects to LiveKit; actual conversation uses inference
credits. Offline tests below require neither. Check access and retention
settings before using private sources.

## Application connection

In the Deno application's environment, configure:

- `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` for the same
  project.
- `LIVEKIT_AGENT_NAME=recipe-assistant-sdk`, matching the Python agent.
- `LIVEKIT_AGENT_DEPLOYMENT=local`, matching the local worker registration.

The CLI normally chooses a random development deployment; that would not match
the backend's `production` default. Always set the matching deployment
explicitly when connecting the integrated page to a local worker.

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

## Offline validation

```sh
uv run python -m unittest discover -s tests -v
uv run agent.py --help
cd ../assistant
deno task check
deno task build:web
deno test --allow-read --allow-env --allow-sys=osRelease \
  tests/voice.test.ts tests/voice-browser.test.ts tests/service.test.ts
```

These checks use synthetic data and mocked HTTP; they do not prove live speech,
browser microphone permission, actual model grounding, or cloud cleanup. Live
audio trials and model-backed conversation tests remain approval-gated. The
LiveKit CLI itself and the Docker image have not been validated locally.

## Deployment status

A Dockerfile and locked dependencies are supplied, but no image has been built
or deployed here. The Azure template's LiveKit secret/configuration wiring and
the LiveKit deployment must be completed through the repository's Swamp
integration process, after approval. Keep the existing Builder deployment until
the integrated experience and private-access boundary have been verified.

See the [migration plan](../specs/livekit-sdk-migration/plan.md) for the cutover
gates. Do not enable a public development token server or public embed. Do not
log room tokens, source text, or complete tool responses. Audio recording and
durable transcript retention are not enabled by this application code; verify
provider/dashboard retention independently before private use.
