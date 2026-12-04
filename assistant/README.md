# Personal pattern and recipe assistant

Deno HTTP backend and signed-in project/voice page at `/manage/`. Private Azure
Blob Storage holds Markdown project records and source snapshots. The new
[Python SDK agent](../voice-agent/README.md) replaces manual Builder tool setup;
its local implementation is tested, but production cutover is not yet verified.

**Implemented:** project creation/selection/listing, explicit progress and
corrections, separate modifications and pending follow-ups, text-only PDFs,
public HTTPS HTML imports, completion cleanup, and title-confirmed deletion.
Ravelry routes return `501 ravelry_unavailable`; no Ravelry credentials or write
operations are supported. This checkout is not an Azure deployment.

## Where to add your information

Use an ignored `.env` inside `assistant/` for local **configuration**, not
credentials. Fill in the Entra IDs and storage settings there. For voice,
also set the agent name and matching deployment. Use the
[local vault handoff](#local-vault-handoff) for the LiveKit URL and credentials.
Do not send secrets in chat. Azure uses Container App secret references instead.

For the document service's [Bicep deployment](#azure-deployment-with-bicep),
supply the Entra IDs, image tag, and service token. Bicep wires up storage,
managed identity, and the remaining Azure configuration; no production `.env`
file is needed. The additional integrated-voice settings are described below.

| Variable                       | What you supply / where to find it                                                                                                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ASSISTANT_API_TOKEN`          | New random secret, at least 32 characters. Generate locally, for example `openssl rand -hex 32`. Save the same value in Azure Container Apps Secrets and LiveKit agent Secrets. Never put it in the prompt or browser. |
| `ENTRA_TENANT_ID`              | Directory (tenant) ID of your Entra tenant.                                                                                                                                                                            |
| `ENTRA_OWNER_OID`              | Your **user object ID in that tenant**, not an email, subscription ID, or app object ID. Only this user can use page APIs.                                                                                             |
| `ENTRA_API_AUDIENCE`           | Backend API app registration's Application (client) ID UUID. Configure v2 access tokens; the `aud` claim must match this value.                                                                                        |
| `ENTRA_SCOPE`                  | Exposed delegated scope name, normally `access_as_user`. Not the full URI.                                                                                                                                             |
| `ENTRA_SPA_CLIENT_ID`          | Separate source-page SPA app registration's Application (client) ID. Public client: no client secret.                                                                                                                  |
| `STORAGE_ACCOUNT_URL`          | `https://YOURACCOUNT.blob.core.windows.net`. No SAS or account key.                                                                                                                                                    |
| `STORAGE_CONTAINER`            | Existing private container name, for example `assistant`.                                                                                                                                                              |
| `AZURE_CLIENT_ID`              | Only for a user-assigned managed identity; omit for system-assigned identity.                                                                                                                                          |
| `ENABLE_AUTH_PROBE`            | Temporarily `true` for the synthetic Builder connection proof, then `false`.                                                                                                                                           |
| `ASSISTANT_API_TOKEN_PREVIOUS` | Optional old token only during a short rotation overlap; remove after LiveKit is updated.                                                                                                                              |

For integrated voice, supply all of `LIVEKIT_URL` (a `wss://` origin),
`LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and `LIVEKIT_AGENT_NAME` to the backend.
`LIVEKIT_AGENT_DEPLOYMENT` defaults to `production`; use `local` with a local
worker registered under that deployment. These credentials stay server-side.
Without them, the page explicitly disables voice while source management works.
The service Bicep template accepts these optional settings and stores both
LiveKit credentials as Container App secrets. Leaving the group omitted keeps
voice disabled; a partial group is rejected rather than silently ignored.
Actual credential provisioning and production enablement remain cutover steps.

The owner-only `POST /v1/voice/session` endpoint selects the displayed project and
issues a five-minute, microphone-only room token with explicit agent dispatch.
The browser never receives the backend service token or LiveKit API credentials.
The page's connection policy permits the configured origin and, for LiveKit
Cloud origins, that provider's HTTPS/WebSocket subdomains for regional failover.
This intentionally trusts more destinations than an exact project-host policy;
it does not grant room access. Custom hosts retain exact-origin policies.

There is deliberately nowhere to add Ravelry credentials until read access is
verified. Use your own synthetic PDF or a public recipe URL first.

## Authentication and the existing vault

No provider PATs are required. Azure deployment uses interactive `az login`,
registry publication uses Entra authentication, the running app uses managed
identity for image pulls and Blob Storage, and the management page uses Entra
user access tokens. Registry passwords and storage account keys remain disabled.

The exception is **voice agent -> backend**: `ASSISTANT_API_TOKEN` is a random,
long-lived service bearer secret, not a personal access token. The SDK agent
retains this service credential; vaulting it protects storage, not authentication.
It authenticates the agent, not the person speaking. The integrated browser
connection separately requires the existing Entra owner sign-in.

Use the repository's existing Swamp vault named **`default`**, defined under
`vaults/local_encryption/`, as its local store. This is **not Azure Key Vault**.
The tracked YAML contains configuration only; the encryption key and encrypted
values stay in the ignored local `.swamp/` store. Back them up securely: a new
clone does not have the secret. Never copy the local encryption key into the
image, Azure, LiveKit, or source control.

From `assistant/`, check key names only, then generate/store the token **once if
`ASSISTANT_API_TOKEN` is absent**:

```sh
swamp vault list-keys default --repo-dir .. --json
# Only if the key is absent; do not rerun this for ordinary deployments:
(set -o pipefail; openssl rand -hex 32 | \
  swamp vault put default ASSISTANT_API_TOKEN --repo-dir .. --json)
```

Generation is piped directly into the vault; only metadata is printed. Do not
paste a token into chat or put its literal value in a command, parameter file,
or `.env` file. The deployment instructions below retrieve it into a temporary
process environment without displaying it. Container Apps and LiveKit still need
their own runtime secret copies; neither can read your local vault.

### Local vault handoff

From `assistant/`, create the config once without overwriting an existing file:

```sh
(umask 077; set -C; cat .env.example > .env)
```

For voice, keep the project's `wss://` origin under `LIVEKIT_URL` in the
same vault as its key pair so the connection check, backend, and worker
use one source of configuration. Check `swamp vault list-keys default --repo-dir ..` first. For each
missing entry, run its command **in your own terminal** and paste the
value only at the hidden prompt. Reuse the service token already shared with
the backend; adding LiveKit keys is not a token rotation.

```sh
swamp vault put default LIVEKIT_URL --repo-dir ..
swamp vault put default LIVEKIT_API_KEY --repo-dir ..
swamp vault put default LIVEKIT_API_SECRET --repo-dir ..
```

Check the credentials against the configured LiveKit Cloud project, from
`assistant/`:

```sh
swamp behavior run livekit-connection check --repo-dir ..
```

The check performs an authenticated room lookup filtered to a random name. It
doesn't create a room, register an agent, or use inference. A successful
`connection` resource contains only `authenticated` and `checkedAt`; a failed
request fails the run. This checks API access, not browser audio or dispatch.

For a voice-enabled local launch, use the following subshell from `assistant/`.
It keeps credentials out of command arguments and stops if a read fails.
For a backend **without voice**, omit the `LIVEKIT_` assignments/export and leave the
LiveKit settings in `.env` commented out.

```sh
(
  set +x
  set -e
  set -o pipefail
  from_vault() {
    swamp vault read-secret default "$1" --repo-dir .. --force --json |
      jq -er '.value | select(type == "string" and length > 0 and test("^[^[:space:]]+$"))'
  }
  ASSISTANT_API_TOKEN="$(from_vault ASSISTANT_API_TOKEN)"
  export ASSISTANT_API_TOKEN
  LIVEKIT_URL="$(from_vault LIVEKIT_URL)"
  LIVEKIT_API_KEY="$(from_vault LIVEKIT_API_KEY)"
  LIVEKIT_API_SECRET="$(from_vault LIVEKIT_API_SECRET)"
  export LIVEKIT_URL LIVEKIT_API_KEY LIVEKIT_API_SECRET
  exec deno task start:env
)
```

To start the **Docker voice worker** instead, use the same subshell and replace
the final `exec` line with the two lines below. Its ignored `.env.local` should
contain only the worker's non-secret settings (see the [worker
guide](../voice-agent/README.md#live-worker-opt-in)). Compose takes the URL and
credentials from the process environment by name. Don't print the environment,
dump Docker inspection output, or mount the vault into a container. Anyone
with Docker daemon access can inspect a running container's environment.

```sh
cd ../voice-agent
exec docker compose --profile live run --rm --build \
  -e ASSISTANT_API_TOKEN -e LIVEKIT_URL -e LIVEKIT_API_KEY -e LIVEKIT_API_SECRET worker
```

## Azure deployment with Bicep

Deployment is **bootstrap → publish image → deploy service**. Bicep does not
build Docker images, register Entra apps, grant consent, or configure LiveKit.

| File                               | Purpose                                                                                                                                                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `infra/main.bicep`                 | Create a Basic Container Registry, private Blob container/storage account, user-assigned managed identity, scoped role assignments, and Consumption Container Apps environment. No running service or secret is required yet. |
| `infra/service.bicep`              | Reapply the same infrastructure, then deploy the published image, secret-backed configuration, HTTPS ingress, health probes, and scale from zero to one replica.                                                              |
| `infra/service.example.bicepparam` | Copy to ignored `service.local.bicepparam`; replace the three dummy UUIDs and image tag. Read the token from the deployment process environment.                                                                              |

The identity receives **AcrPull only on the new registry** and **Storage Blob
Data Contributor only on the assistant container**. Using a user-assigned
identity lets these assignments exist before the first private image pull.
Registry admin credentials, shared storage keys, and anonymous Blob access are
disabled. The service uses managed identity, not a storage connection string.

### Prerequisites and personal Microsoft accounts

Use Swamp, `jq`, a recent Azure CLI with `az bicep install`, Docker
Desktop/Buildx, and an Azure public-cloud subscription in a region supporting
Container Apps Consumption. The deployer needs resource creation **and
role-assignment** permissions in the group: for example Owner, or Contributor
plus Role Based Access Control Administrator. Contributor alone is insufficient.
Image publication also needs registry push access (for example AcrPush).
Register the `Microsoft.App`, `Microsoft.ContainerRegistry`,
`Microsoft.Storage`, and `Microsoft.ManagedIdentity` providers under the
subscription's Resource providers page if not registered.

A personal Microsoft account (MSA) is fine for Azure, but every subscription
still uses an Entra directory. Use **that directory** for app registrations and
your authorized user object ID, not the consumer-account tenant ID. Your account
must be present there and allowed to register apps; Azure subscription ownership
does not automatically grant directory permissions. If the directory cannot
issue a token for your account, resolve membership/sign-in policy before private
use. Do not switch to `common`/`consumers` or remove issuer/owner validation.

Entra registration remains separate from the Azure Bicep deployment because the
[Graph Bicep applications reference](https://learn.microsoft.com/en-us/graph/templates/bicep/reference/applications?view=graph-bicep-1.0)
states that personal-account permissions cannot deploy Graph Bicep resources.
This does not require a corporate tenant or change the service's authentication.

The portal instructions below work for the one-time setup. For separate Graph
provisioning, this repository's `extensions/models/entra_public_application.ts`
extends `@dougschaefer/azure-ad-app-registration` with
`configurePublicApplication` and `ensureEnterpriseApplication`. It requires the
installed `@dougschaefer/azure` extension, verifies the active tenant, and never
creates client secrets or grants tenant-wide consent.

### 1. Register the two Entra apps once

In the subscription's directory:

1. Register a **single-tenant backend API** app. Under Expose an API, use
   `api://<API Application (client) ID>` and expose delegated `access_as_user`.
   Set the API manifest's `api.requestedAccessTokenVersion` to `2`.
2. Register a separate **single-tenant SPA**. Add delegated permission for the
   API's `access_as_user` scope and grant consent as required by the directory.
   Add its deployed redirect URI in step 5, once known.
3. Save both **Application (client) IDs** and your user's **Object ID in this
   directory** from Entra Users. The latter may be a directory-local guest
   object for your personal account. Do not use an email address, app object ID,
   or user ID from another directory.

When using Graph rather than the portal, also create each registration's local
enterprise application (service principal). The Swamp
`ensureEnterpriseApplication` method does this without creating credentials. A
missing API service principal causes Microsoft sign-in error `AADSTS650052`.

### 2. Bootstrap Azure resources

Run these Bash commands from the repository root, replacing the subscription and
region. They create billable resources; compiling templates does not.

```sh
cd assistant
az login
az account set --subscription YOUR_SUBSCRIPTION_ID
RESOURCE_GROUP=recipe-reader
LOCATION=westus2
az group create --name "$RESOURCE_GROUP" --location "$LOCATION"
az deployment group what-if --resource-group "$RESOURCE_GROUP" \
  --template-file infra/main.bicep
az deployment group create --resource-group "$RESOURCE_GROUP" \
  --name assistant-infra --mode Incremental --template-file infra/main.bicep
```

Names are generated deterministically from the group and
`namePrefix=recipe-reader`. Keep the group, prefix, and location unchanged for
updates. If you override the prefix/location here, add the same overrides to the
service parameter file. Use a new dedicated storage account, not an existing
shared account with backup or immutability policies.

The templates disable Blob versioning, soft delete (blob and container), change
feed, and point-in-time restore so source deletion has the intended meaning.
**Do not enable snapshots, backups, object replication, or immutability later
without revisiting retention.** Bicep does not purge historical copies, backups,
or LiveKit records. Storage and registry endpoints are network-public but
authenticated; a private container is not a private endpoint.

### 3. Publish the service image

```sh
REGISTRY_NAME=$(az deployment group show --resource-group "$RESOURCE_GROUP" \
  --name assistant-infra --query properties.outputs.registryName.value -o tsv)
REGISTRY_SERVER=$(az deployment group show --resource-group "$RESOURCE_GROUP" \
  --name assistant-infra --query properties.outputs.registryLoginServer.value -o tsv)
IMAGE_TAG=v1
az acr login --name "$REGISTRY_NAME"
docker buildx build --platform linux/amd64 \
  --tag "$REGISTRY_SERVER/assistant:$IMAGE_TAG" --push .
```

Build **linux/amd64**, including on Apple Silicon; do not deploy an ARM-only
local image. Use a new tag for each build and the same tag in the service
parameters. For build networks needing an npm mirror, add
`--build-arg NPM_CONFIG_REGISTRY=https://YOUR-NPM-MIRROR`; never pass
credentials as build arguments.

### 4. Configure and deploy the service

```sh
cp infra/service.example.bicepparam infra/service.local.bicepparam
```

Edit `infra/service.local.bicepparam`:

| Parameter          | Value to supply                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `imageTag`         | Published tag from step 3, initially `v1`.                                                  |
| `entraOwnerOid`    | Your directory-local user Object ID.                                                        |
| `entraApiClientId` | Backend API Application (client) ID.                                                        |
| `entraSpaClientId` | SPA Application (client) ID.                                                                |
| `enableAuthProbe`  | Temporarily `true` for the synthetic LiveKit proof; restore `false` afterward and redeploy. |

The selected subscription supplies `entraTenantId`; `entraScope` defaults to
`access_as_user`. No account names, container names, or managed identity IDs
need to be copied by hand.

#### Optional integrated voice

Uncomment the full LiveKit group in `infra/service.local.bicepparam`:

- `livekitUrl`: the project's secure WebSocket origin.
- `livekitAgentName`: `recipe-assistant-sdk`, matching the deployed Python worker.
- `livekitApiKey` and `livekitApiSecret`: read from the deployment process's
  `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` environment values, not literals.
- `livekitAgentDeployment`: normally `production`; it must match the worker.

Retrieve both LiveKit credentials from the existing vault using the same guarded
handoff pattern as the service token below. Require all three retrievals to
succeed before a voice-enabled deployment, and unset all three values afterward.
For LiveKit values, validate nonempty, non-whitespace strings; the 32-character
minimum below is specific to the service token, not the LiveKit API key.
The bearer-token-only command below is sufficient only when voice is disabled.
Do not print secrets, use shell tracing, or save compiled parameter JSON with
real values. The template uses `secretRef` bindings for both LiveKit credentials;
neither appears in deployment outputs.

Store the token in the [existing vault](#authentication-and-the-existing-vault)
first. Load it without displaying it, and deploy only if retrieval succeeds. Run
with shell tracing (`set -x`) **off**; tracing would expose assignments.

```sh
if ASSISTANT_API_TOKEN="$(
  set -o pipefail
  swamp vault read-secret default ASSISTANT_API_TOKEN --repo-dir .. --force --json | \
    jq -er '.value | select(type == "string" and length >= 32 and test("^[^[:space:]]+$"))'
)"; then
  export ASSISTANT_API_TOKEN
  DEPLOYMENT_NAME="assistant-service-$(date -u +%Y%m%d%H%M%S)"
  az deployment group what-if --resource-group "$RESOURCE_GROUP" \
    --name "$DEPLOYMENT_NAME" --parameters infra/service.local.bicepparam &&
  az deployment group create --resource-group "$RESOURCE_GROUP" \
    --name "$DEPLOYMENT_NAME" --mode Incremental \
    --parameters infra/service.local.bicepparam --query properties.outputs
else
  printf 'Vault token retrieval failed; deployment was not started.\n' >&2
fi
unset ASSISTANT_API_TOKEN
```

The parameter file reads the token from the environment, and Bicep marks the
parameter secure. It becomes a Container App secret and never appears in
outputs. Do not use literal tokens in parameter files, `--debug` with secrets,
or compiled parameter JSON containing real tokens. Local parameter files and
generated ARM JSON under `infra/` are ignored by Git.

If identity/role-assignment propagation delays the first image pull or storage
access, wait, then retry with a **new deployment name**. Do not enable registry
admin credentials or storage keys as a workaround. Authorization failures
require the proper role, not repeated retries.

### 5. Finish Entra and LiveKit setup

Outputs include `serviceUrl`, `manageUrl`, and `spaRedirectUri`. Add the exact
**`spaRedirectUri`** to the SPA registration's Authentication page as a
**Single-page application** redirect URI (ends `/manage/redirect`, no trailing
slash). For local login, separately add `http://127.0.0.1:8080/manage/redirect`.
The MSAL v5 redirect bridge must not receive Cross-Origin-Opener-Policy headers
from a proxy. The management page is `/manage/`; that page is not the callback
URI.

Open `manageUrl` and test with synthetic sources. In LiveKit, use `serviceUrl`
as the tool base URL and the same token from the local vault as its
`ASSISTANT_API_TOKEN` Secret. On macOS, copy it without printing it:

```sh
(set -o pipefail
  swamp vault read-secret default ASSISTANT_API_TOKEN --repo-dir .. --force --json | \
    jq -erj '.value | select(type == "string" and length >= 32 and test("^[^[:space:]]+$"))' | \
    pbcopy)
```

Only paste after the command succeeds, and clear the clipboard afterward. The
clipboard temporarily holds plaintext; clipboard history/sync may retain it. Do
not run a bare `read-secret` command that prints the token. Follow the
[Builder setup](#livekit-agent-builder-exactly-what-to-add) below to prove the
secret header and owner-only invocation before private data. Disable the probe
in the parameter file and redeploy afterward.

### Updates, rotation, and costs

For code updates, publish a new image tag, update `imageTag`, and repeat step 4
with the same group and a **unique deployment name**. The revision suffix
derives from that name, so secret-only deployments also create a fresh revision.
Single-revision mode routes to the new healthy revision. Do not reuse deployment
names for changed service settings or manually pin `revisionSuffix`.
Infrastructure-only deployments use Incremental mode and do not remove the app.

For deliberate rotation only, preserve the current vault value under
`ASSISTANT_API_TOKEN_PREVIOUS` before replacing `ASSISTANT_API_TOKEN`. Use a
direct pipe between vault commands with the JSON value filter above and
`pipefail`, not a terminal display or plaintext file. Add this line to the local
parameter file during the short overlap:

```bicep
param assistantApiTokenPrevious = readEnvironmentVariable('ASSISTANT_API_TOKEN_PREVIOUS')
```

Load the previous vault value into that environment variable with the same
guarded read pattern from step 4, using `ASSISTANT_API_TOKEN_PREVIOUS` in place
of `ASSISTANT_API_TOKEN`. Do not proceed if that read fails. Step 4 then loads
the new current vault value. Redeploy with a unique name, update LiveKit from
the vault, then remove the previous-token parameter line and redeploy to stop
accepting the old token. Unset both shell variables afterward, verify rejection
on every serving revision, and delete the retired vault entry when no longer
needed. Editing an Azure secret alone is insufficient.

Compute scales from zero to one replica (0.5 vCPU/1 GiB). **ACR Basic still has
an ongoing charge at zero replicas**, as does stored Blob data. The templates do
not create a database, Key Vault, private endpoint, Log Analytics workspace, or
persisted application-log destination. `/healthz` checks process liveness, not
ongoing Blob availability. Add monitoring deliberately if needed; deployment
does not change LiveKit's retention settings.

### Swamp health check

From the repository root, run:

```sh
swamp extension install
swamp workflow validate recipe-reader-health
swamp workflow run recipe-reader-health
```

The persistent `recipe-reader-health` behavior targets the deployed service's
`/healthz`. It requires HTTP 200, verified TLS, no redirect, and JSON
`status: "ok"`. The workflow asserts the recorded result so an unreachable or
unhealthy endpoint fails the run. The two-minute request timeout allows for
scale-from-zero startup; it is not a voice-latency target. Frequent checks can
keep the service warm and incur compute charges. Nothing is scheduled.

This checks liveness only, not Blob access, Entra sign-in, or LiveKit tool
authentication. Change the behavior's `globalArguments.url` after moving the
deployment. Inspect the latest recorded result with:

```sh
swamp data query 'behavior("recipe-reader-health") && name == "health"' --select content --json
```

## Local development

### Layout-aware PDF implementation status

The first offline foundation slice of
[`layout_aware_patterns.md`](../specs/layout-aware-patterns/layout_aware_patterns.md)
is implemented: runtime-validated immutable reference/line/size/coverage
contracts, attributed additive records, explicit supersession/deactivation and
scoped size resolution. A read-side checkpoint now exposes
`GET /v1/projects/{id}/working-instructions` for prepared references: fetch the
section index, then repeat `sectionId` for 1-4 sections with `expectedRevision`.
The view preserves original text and exact passage targets, identifies unresolved
issues and transitively blocked dependencies, and returns explicit coverage.
Original text remains reference material, not automatically usable guidance.
The shared projection now reads persisted corrections/adaptations and reopens
issues when corrections are deactivated. Default-size persistence is still
pending, so `defaultSizeId` remains null. Existing modification notes are not
silently promoted to attributed corrections.

`save_modification` accepts an optional `instructionChange` for prepared
references. An `add` supplies category, exact original targets (or existing
addition IDs resolving to original scope), text, optional source size,
`supersedes`, `resolvesIssueIds` and owner `clarification`, alongside the existing
modification-summary fields. IDs, timestamp and page/voice attribution come from
the server. Overlapping changes require explicit supersession or narrower
targets; this checkpoint does not infer noncontradictory coexistence from prose.
A `deactivate` request supplies only `expectedRevision` and
`instructionChange: { kind: "deactivate", additionIds, clarification }`; omit the
separate note/follow-up fields. It saves bounded server summaries per changed ID,
not new source bodies, and never changes reported progress or unrelated notes.
Both instruction operations accept the owner page caller; voice still requires
active selection. Notes-only calls retain their voice-only behavior.

Immutable addition bodies use the same registered placeholder/exact-ETag write
fence as imports, with root activation, summaries and confirmed retry outcome
published together. Root headers contain only IDs, category/scope/activity and
timestamps, not instruction text. Original evidence is unchanged. Keep the
original revision and identical payload for retries: project, revision, operation
kind and canonical payload/channel fingerprint identify the attempt. Confirmed
replay returns `instructionOutcome` without applying it again; a changed payload
is a new request subject to revision checks. Pending/uncertain retries never
start another writer. After expiry, the identical request can fence and clean an
unpublished attempt, but cannot republish it. Completion/deletion closes writes,
removes addition bodies and headers, and retains only notes and content-free
recovery metadata; incomplete cleanup remains explicit.

Limits include 1,000 addition records, 100 active size overrides, 64 MiB of
registered addition data and a 26 MiB root budget with 4 KiB reserved per active
addition for deactivation. All root-growing writes respect that reserve.
Instruction-change JSON allows up to 512 KiB, with smaller field limits; ordinary
JSON remains 16 KiB. No model or preparation admission is used for these writes.

Voice reads require active selection, rechecked before returning; owner preview
may inspect another project without switching voice. Prepared reference reads
verify registered ownership, byte count, hashes, source identity and revision,
and fail explicitly on missing/corrupt evidence. Legacy attachments without a
prepared reference return `409 working_instructions_unavailable`; the original
read API remains unchanged. Notes use groups of 20 and a revision-pinned
`notesCursor`. Applicable active bodies are independently paged in groups of 20
using `additionsCursor`/`additionsNextCursor`, retaining the same revision and
section selection. Fetch all relevant pages before giving guidance.
`additionHeaders` exposes bounded active/inactive metadata. Responses exceeding
1 MiB of UTF-8 JSON are rejected, not truncated; missing/corrupt addition data is
an error, never permission to omit a saved change. Browser preview controls and
the Builder cutover remain pending until default/size context and the remaining
shared contracts are implemented. Document review
coverage is not a correctness guarantee.

An [offline converter slice](converter/README.md) now delegates generic Markdown
extraction to pinned PyMuPDF4LLM in heuristic mode, with PyMuPDF raw line/link
evidence and full-page PNGs preserving diagrams and overlays. A separate
TypeScript boundary validates source-bound manifests and serially checks page
artifacts. Synthetic fixtures cover columns, short generic text, all-size
values, rotation, and visual evidence; they are not hard-coded conversion rules.
No live Azure transport is enabled. The owner selected ACI with NAT-free Blob
handoff as the next target, with no converter internet access, short-lived
tokens, verified TLS and independent cleanup. The
[handoff decision and release gates](../specs/layout-aware-patterns/converter_isolation_research.md#d-one-shot-aci-worker-with-nat-free-blob-handoff)
separate that choice from unverified Azure support/startup. The previous Sandbox
SDK blocker is not an ACI limitation. An injected service path now publishes
validated PDF evidence; the production entry point does not enable it. Python
dependencies use the Microsoft package proxy and a SHA-256-only lock.

A separate
[synthetic Azure network spike](../specs/layout-aware-patterns/converter_isolation_research.md#authorized-network-spike-2026-11-28-utc)
started a parser-free ACI container without NAT and recorded no successful
tested public/DNS/metadata connections. Its disposable resource group was
deleted and absence verified. Blob transfer, private registry access,
independent cleanup and production timing remain unverified; no PDF was uploaded
or production service changed.

The offline handoff slice adds `src/pdf-handoff.ts`, a private-IP/verified-TLS
Python wrapper, strict bounded USTAR evidence reads and an independent
metadata-only reaper. Each attempt gets its own temporary container and two
short-lived user-delegation SAS capabilities: input read and result create.
Container retirement requires a durable observation, at least 30 seconds of
settling and container/blob absence checks; it does not release admission or
prove ACI cleanup. The
[converter handoff checkpoint](converter/README.md#blob-handoff-and-independent-cleanup)
describes the protocol and the undeployed scratch/cleanup Bicep templates. The
local Blob worker image converts a generated fixture as non-root with networking
disabled; Blob HTTP was mocked and the exact output bundle was validated. The
Deno `pdf-cleanup` image target avoids browser bundling and rejects unsafe
startup settings. The cleanup job defaults to manual, not a running schedule.
Azure handoff, least-privilege enforcement, external cleanup alerts and the
unchanged 105-second end-to-end budget remain release gates.

`src/aci-pdf.ts` now connects an injected ACI lifecycle to the shared PDF import
service through `src/pdf-converter.ts`. It records ownership before remote I/O,
requires verified ACI-specific policy/runtime observations, and withholds results
until Blob retirement and settled container-group deletion are confirmed.
Uncertain cleanup retains admission for explicit recovery. The 105-second parent
budget reserves 40 seconds for remote cleanup and 10 for publication/review,
leaving at most 55 seconds for acquisition, conversion and result validation.
Offline tests cover authenticated multipart upload, publication/replay,
cancellation and uncertain provider operations. `src/aci-pdf-azure.ts` adds an
authenticated, bounded ARM transport with scoped operation polling and owned
resource inspection/deletion. It requires an explicit isolation-evidence
provider; there are no affirmative policy defaults or production startup
enablement. Simulated ARM responses also exercise the complete controller
path. These tests do not establish Azure isolation or cold-start feasibility.
`src/aci-pdf-policy.ts` now supplies the read-only infrastructure preflight:
six pinned ARM reads check the subnet/NSG, Blob endpoint/account/retention, and
scheduled cleanup job before consulting a required independent runtime-evidence
provider. Drift or missing evidence blocks source transfer; configuration alone
never produces affirmative isolation flags. Production remains disabled.

The Deno-side `src/sandbox.ts` controller now provides an injected lifecycle
boundary without adding state to the Python worker. It conditionally admits one
attempt, persists content-free ownership/recovery receipts, verifies isolation
before input transfer, and confirms sandbox/snapshot disappearance before
releasing admission. Unknown creation/deletion outcomes remain blocked for
explicit recovery; neither retries nor recovery repeat conversion. This path is
exercised with fake transports only. The new import API uses it through
dependency injection, not through an enabled production Azure client. See the
[lifecycle contract and SDK blockers](converter/README.md#sandbox-lifecycle-boundary).

`src/preparation.ts` now builds an offline, explicitly unreviewed PDF preview
from validated converter output. It preserves raw Markdown, lines, link flags,
and full-page extraction/image references independently of proposed section
order. The default groups raw lines by page without claiming logical reading
order. Optional section maps must account for every original line exactly once;
they can reorder references but cannot rewrite text or claim reviewed coverage.
Visual-only pages remain referenced and unreviewed. Size labels are not
inferred; all-size values and units remain verbatim in the source lines.
Automatic logical section discovery, size interpretation, HTML preparation, and
the browser's reference-plus-additions preview are not implemented yet.

`reviewPdf` adds an offline, injected review-only path. It sends full-page
images and converter evidence, never asks for rewritten instructions, and
accepts only exact source citations, specific reader impact, and model-reported
coverage. Findings become unresolved reference issues without changing source
text. Review uses at most three calls, ten images per call, 128,000 conservative
input tokens and 8,000 completion tokens including reasoning, with a 30-second
call deadline and ten seconds left for persistence/cleanup. It reviews
additional unseen pages only, never retries an uncertain call, and leaves
incomplete text/visual coverage explicit. Refusals, filtering, truncation,
invalid evidence, missing usage, and transport uncertainty cannot become
successful review. `reviewed` means complete model-reported coverage, not
independently verified correctness or resolution of the reported issues.

`src/model-budget.ts` reserves the shared $25 UTC-month allowance through
conditional Blob writes at `state/model-budget/YYYY-MM.json`, using injected
prices and complete token envelopes. It settles once, retains full reservations
for unknown usage, and uses recoverable release-before-reserve month handoffs
without holding both months. Accounting discrepancies freeze new model calls
across months. Ledgers contain only call IDs, prices, counts and accounting
state, never pattern content. The allowance controls admission, not Azure's
invoice. Verified deployment prices, image/token accounting, and the actual
managed-identity Azure adapter are still release gates; only simulated model
responses have been used.

**Service integration checkpoint:** `POST /v1/projects/from-pdf` accepts an
owner-page multipart `file` and retained `importId` UUID. `createApp` can
receive `pdfPreparation` with a sandbox transport/immutable image and optional
review transport/prices. Without that injected dependency, this new route
returns `503 pdf_preparation_unavailable`; it never falls back to the legacy
parser. No environment flag, live client, cloud resource, or private-source
upload was enabled. The existing text-only attachment and HTML routes remain
unchanged.

`PdfImports` registers a hidden project/source fence before transfer and holds
`state/preparation/import-admission.json` across conversion, review and
publication. The sandbox's separate admission guards remote-resource cleanup.
Both stages share one 105-second parent deadline, with a ten-second cleanup
reserve. Only complete, hash-verified artifacts are staged under the project's
registered source prefix; original extraction bytes retain their manifest
hashes. The root becomes visible after sandbox cleanup and artifact
verification, without changing active selection. Public source metadata includes
review coverage and finding counts; publication is not proof of correct
instructions. Model call identities are persisted in the owning receipt before
dispatch.

Owner-only `GET /v1/import-attempts`, `GET /v1/import-attempts/{id}` and
`POST /v1/import-attempts/{id}/cleanup` expose content-free recovery. Listing is
bounded to 20 UUID-ordered receipts per page. Reusing an import UUID never
repeats conversion or model work; changed input/name conflicts. Cleanup
reconciles lost publication replies, preserves referenced evidence, and retains
admission on uncertainty. Failed staged writes are fenced and sealed; an
unacknowledged root creation leaves a content-free hidden tombstone to reject
late creation. Receipt pruning/tombstone expiry are not implemented.
Authenticated selected-project `source-pages/{page}` serves verified PNGs to the
owner, never the agent token. Completion/deletion waits for confirmed import
cleanup, then removes registered PDF evidence and review findings; concurrent
deletion cannot discard an unconfirmed publication's recovery proof. `/readyz`
reports process/config/client initialization only and performs no remote or
model work.

**Converter quality feedback:** every review finding requires triage, even when
the model attributes it to the source. Its attribution is not proof. Retain the
private evidence and reader impact, reproduce with a synthetic case, search
existing GitHub issues, then file or update a fix/investigation issue when a
converter gap is actionable. Record source-only or non-actionable dispositions
rather than filing cosmetic bugs. Link the issue to a regression and verify the
fix before closure; do not mark a model suspicion confirmed automatically.
Findings are source-derived content and stay under registered project cleanup
keys. Do not copy them to global telemetry or publish model text, private
patterns, screenshots, or identifying hashes to GitHub automatically; no GitHub
credentials or publisher were added to the service. The independently reproduced
heuristic-column gap is tracked in
[#5](https://github.com/scooley/recipe-reader/issues/5), with an
expected-failure ordering regression plus a passing marker-preservation check.
Simulated review findings are not reported as real bugs.

Existing source attachment now registers destination hashes and keys before I/O,
uses empty placeholders followed by exact-ETag content writes, and verifies
stored hashes before publication. Completion/deletion closes the source fence
before sealing every registered key. Unsettled writers return partial cleanup
rather than discarding the recovery root. Internal registration does not advance
public revision; newer visible edits still invalidate stale attachment
publication.

New roots use schema 2. Schema-1 records are not migrated or accepted by this
implementation; do not roll this development image onto an existing store
without confirming the design's no-existing-records premise. A schema-1 image
cannot safely read schema-2 records either.

**Complex PDFs remain unsupported.** The current text-only parser stays in place
until the sandbox converter and all production PDF call sites can switch
together. The injected PDF service path is a partial Phase 3 checkpoint, not a
production cutover. Wiring every legacy/copy/HTML preparation path into the same
admission protocol, receipt pruning, default-size/copy APIs, the live
sandbox/model clients, and browser preview remain later work. No new cloud
resources, model calls, private samples, or deployments are part of this slice.
All licensing, isolation, performance, accuracy and cost release gates remain
outstanding. The converter image and Linux resource limits are unverified
because the local Docker daemon was unavailable.

### Commands

Install Deno 2.9.6 (or use `npx --yes deno` in place of `deno` below).

```sh
cd assistant
deno task check
deno task test
deno task lint
deno task fmt
deno task build:web
deno task start:env
```

Azure storage mode uses managed identity and is intended for Azure hosting, not
developer account-key authentication. For **synthetic, disposable local smoke
tests only**, set `STORAGE_MODE=memory`, `ALLOW_INSECURE_LOCAL_DEV=true`, and
`HOST=127.0.0.1` in `.env`, plus valid-format Entra IDs and a synthetic service
token. Memory mode rejects non-loopback binding and loses every record at exit.
Real page sign-in still requires actual Entra registrations; there is no auth
bypass. Production defaults to Azure storage and fails on missing configuration.

The browser bundle is generated in ignored `dist/`. Rebuild after editing
`web/app.ts`. All private APIs use bearer tokens; there is no cross-origin API
support. Static assets contain no secret or source data.

## LiveKit Agent Builder: exactly what to add

These are legacy setup instructions retained until the SDK cutover is verified.
For new development, follow the [SDK agent guide](../voice-agent/README.md) and
[migration plan](../specs/livekit-sdk-migration/plan.md).

Use the existing agent's **open-ended conversation** mode and logged-in **Live
preview**, not a public embed, share link, telephony endpoint, or
data-collection summary as a substitute for saving progress. Do not enable
public access.

### Secrets and initial connection proof

In that agent's Secrets, add `ASSISTANT_API_TOKEN` with the same secret used by
the backend. Under **Actions → HTTP tools**, add a temporary tool:

| Field        | Value                                                                       |
| ------------ | --------------------------------------------------------------------------- |
| Name         | `check_connection`                                                          |
| Description  | Check the synthetic backend authentication probe. No user data is returned. |
| Method       | `GET`                                                                       |
| Endpoint     | `https://YOUR-SERVICE/v1/auth-probe`                                        |
| Header name  | `Authorization`                                                             |
| Header value | `Bearer {{secrets.ASSISTANT_API_TOKEN}}`                                    |
| Silent       | **Off**                                                                     |

Set `ENABLE_AUTH_PROBE=true` in the backend, ask Live preview to check the
connection, and require `{"authenticated":true,"syntheticOnly":true}`. A missing
or wrong token must fail. Confirm only you can invoke the agent: the service
token authenticates **the agent, not the speaker**. A logged-in dashboard alone
does not prove there is no other dispatch/share/embed path. If owner-only
invocation cannot be established, stop before private data and revisit per-user
voice authentication. Check LiveKit transcript/tool-result retention too; lack
of a preview session in observability is not evidence that no data is retained.
Remove the probe tool and disable `ENABLE_AUTH_PROBE` afterward.

### Conversation tools

Add the following HTTP tools. Replace `BASE` with `https://YOUR-SERVICE`.
**Every tool** gets the same secret-backed `Authorization` header above, Silent
**off**, and JSON `Content-Type: application/json` for POST bodies. Builder uses
`:id` path parameters (not OpenAPI's `{id}` notation). Add `id` and `followUpId`
as required string path parameters wherever present. Do not put them in the JSON
body. All listed body fields are required; revision is an integer; array items
are strings. Use `[]` for no consequences or follow-ups.

| Tool name and description                                                                                                | Method and endpoint                                         | JSON body parameters                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `get_state`: Resume the selected project and its last explicit report.                                                   | `GET BASE/v1/state`                                         | None                                                                                                                         |
| `list_projects`: Find saved assistant projects without switching selection; clarify ambiguous matches.                   | `GET BASE/v1/projects`                                      | None                                                                                                                         |
| `get_project`: Read an older project's notes without selecting it.                                                       | `GET BASE/v1/projects/:id`                                  | None                                                                                                                         |
| `create_project`: Create assistant notes, never a Ravelry project. Does not select it.                                   | `POST BASE/v1/projects`                                     | `title` string                                                                                                               |
| `select_project`: Switch only when the user chooses this project.                                                        | `POST BASE/v1/projects/:id/select`                          | None (`{}` is fine)                                                                                                          |
| `get_source_text`: Read the entire source of the active project before giving instructions.                              | `GET BASE/v1/projects/:id/source-text`                      | None                                                                                                                         |
| `save_progress`: Save only explicit completion reports or corrections, never questions or instructions read aloud.       | `POST BASE/v1/projects/:id/progress`                        | `expectedRevision` integer, `location` string, `report` string                                                               |
| `save_modification`: Save a user-directed instruction change independently from progress; dependent work starts pending. | `POST BASE/v1/projects/:id/modifications`                   | `expectedRevision` integer, `location` string, `change` string, `consequences` string array, `pendingFollowUps` string array |
| `complete_follow_up`: Mark only this explicitly reported dependent change applied.                                       | `POST BASE/v1/projects/:id/follow-ups/:followUpId/complete` | `expectedRevision` integer, `report` string                                                                                  |
| `complete_project`: Only after explicit user confirmation; retains notes but removes stored source content.              | `POST BASE/v1/projects/:id/complete`                        | `expectedRevision` integer                                                                                                   |

For `save_modification`, for example:

```json
{
  "expectedRevision": 2,
  "location": "first sleeve",
  "change": "Shorten the sleeve by two rows",
  "consequences": ["Recalculate increase-row spacing with the user"],
  "pendingFollowUps": ["Apply the same shortening to the second sleeve"]
}
```

If the Builder UI cannot express string arrays or preserve the full source tool
result, stop and record that limitation; do not silently flatten, truncate, or
replace full-document context with guesses. `openapi.yaml` is the canonical API
contract for parameter shapes, responses, and errors; these are manual HTTP tool
entries, not a promise of an OpenAPI import feature.

**Do not add** PDF upload, URL import, deletion, or any generic fetch tool to
Builder. Do not add the disabled Ravelry endpoints yet. No MCP server is
exposed. Leave the end-of-call summary endpoint unset; summaries do not
authorize saves.

### Instructions and greeting

Paste `builder-instructions.txt` into Builder's **Instructions**. In the welcome
greeting instructions use: “Call get_state before naming a project. State its
title and last user-reported location, invite correction, and ask what the user
wants next. If there is no active project, ask them to choose one.” Do not
hardcode a real pattern, private project, service token, or API credential into
either field.

### First session

Sign in at `/manage/`, create a synthetic project, attach a supported synthetic
PDF or public URL, then click **Use for voice conversation**. In Live preview
ask to resume, read the next instruction, save an explicit progress correction,
and record a sleeve modification with an unfinished matching-sleeve follow-up.
Start a new session and check the distinction survives. Looking up another
project must not select it. Mark completion only explicitly: it deletes the
source.

## Limits and failure recovery

- Sources: 25 MiB PDF, 1–60 text-readable pages, or 2 MiB uncompressed UTF-8
  HTML; at most 100,000 extracted characters. The character cap is not proof of
  fit in your selected model's context. Verify the entire tool result is
  available.
- PDF extraction rejects drawings/images and obvious separated columns; it does
  not perform OCR or understand arbitrary layout. HTML text extraction rejects
  obvious login/script-only pages but cannot prove every site's recipe is
  complete. Treat extracted text as untrusted source data, inspect synthetic
  examples, and ask for another source if context/layout is ambiguous. A stored
  snapshot is not independent semantic verification of all source instructions.
- Backend HTTP tools require the selected project for source reads and writes.
  Reads/listing do not switch projects. Only explicit selection changes it.
  Single-owner concurrent sessions are not supported as independent workspaces;
  avoid simultaneous calls or selection changes while another session is saving.
- `409 revision_conflict`: reload the project; reconcile the requested report
  before retrying against its new revision. Never blindly replay stale writes. A
  network timeout can follow a committed write: reload before retrying so a
  report is not duplicated. Source attach checks a lost commit response before
  deleting staged objects. Uncertain outcomes are errors, never saved claims.
- `partial_completion`: completion notes were saved but cleanup failed. Retry
  `complete_project` using `error.currentRevision`. `partial_deletion`: keep the
  title confirmation and retry deletion with `error.currentRevision`; the page
  keeps this retry information while open. A record being deleted is hidden from
  normal listing; retain its ID and returned revision if doing operational
  recovery.
- Reattachment/replacement is rejected even after completion. Make a new
  project. Notes remain until explicit deletion. No raw HTML, public Blob URLs,
  purchase actions, Ravelry project creation, or Ravelry modifications are
  available.
- Rotate by setting a new current secret and temporarily retaining the old as
  `ASSISTANT_API_TOKEN_PREVIOUS`; deploy/restart **all serving revisions**,
  update LiveKit, then remove the previous secret and roll again. Verify
  old-token rejection. An Azure secret edit alone does not refresh running
  revisions.

Reference:
[LiveKit Builder HTTP tools, secrets, and preview](https://docs.livekit.io/agents/start/builder/).
