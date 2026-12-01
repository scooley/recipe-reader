# Offline PDF converter

This is a thin, content-agnostic wrapper around PyMuPDF4LLM's heuristic Markdown
conversion and PyMuPDF's native text/link extraction and full-page rendering. It
does not implement its own column detector, pattern vocabulary, size parser,
OCR, or layout model. Pattern-specific strings occur only in synthetic
regression fixtures. Short extractable text is accepted without a minimum
character count.

The worker is not connected to production uploads. Use synthetic local PDFs only
until managed sandbox isolation is verified. Offline model flags are not a
network security boundary.

The owner selected one-shot ACI with NAT-free Blob handoff as the next hosting
target. The [handoff decision](../../specs/layout-aware-patterns/converter_isolation_research.md#d-one-shot-aci-worker-with-nat-free-blob-handoff)
requires short-lived exact-blob tokens, HTTPS-only access with certificate and
hostname verification, externally enforced no-internet access, bounded evidence,
late-write protection, and independent
cleanup targeting five minutes after expiry. No ACI adapter or cleanup timer is
implemented or enabled. NAT-free supportability and the Blob/private-registry
path still need verification; the existing Sandbox contract below is not a
drop-in ACI contract.

An owner-authorized [parser-free Azure network spike](../../specs/layout-aware-patterns/converter_isolation_research.md#authorized-network-spike-2026-11-28-utc)
started a digest-pinned Python image without NAT and observed timeouts/no replies
for tested public, DNS and metadata destinations. The fixed `network_probe.py`
is diagnostic code, not the converter entrypoint; it never receives PDFs or
credentials. This does not verify Blob handoff, TLS/SAS handling or crash cleanup,
and the roughly 108-second trial run does not meet the production timing gate.

## Local checks

From the repository root, using `uv` and Python 3.12:

```sh
uv venv --python 3.12 assistant/converter/.venv
uv pip install --python assistant/converter/.venv/bin/python \
  --default-index https://packagefeedproxy.microsoft.io/pypi/simple/ \
  --require-hashes --only-binary=:all: -r assistant/converter/requirements.lock
PYTHONDONTWRITEBYTECODE=1 assistant/converter/.venv/bin/python -B \
  -m unittest discover -s assistant/converter -p converter_test.py
```

The tests call the conversion function with temporary fixture paths. The actual
entry point accepts no arguments: it reads `/work/input/source.pdf` and creates
`/work/output`. Fixed paths, dependency versions, and resource caps are
execution contracts, not document-content assumptions. The entry point requires
Linux and spawns a supervised, resource-limited child; calling the function
directly does not exercise that isolation. Timeout termination gets a bounded
reap attempt; `termination_uncertain` must not be interpreted as confirmed
cleanup.

The image build context is this directory, targeting Linux amd64. Its allowlist
excludes tests, virtual environments, caches, and user PDFs. The Python base is
digest-pinned, and installation uses the Microsoft package proxy. Docker was not
running during this checkpoint, so the image, Linux memory limits, and XS
sandbox performance have not been validated. Do not publish or deploy the image
until the licensing and isolation gates below are resolved.

## Evidence contract

`manifest.json` binds results to the input's SHA-256 and length. Each ordered
page has Markdown, contiguous raw-line IDs and bounding boxes in rendered-page
point coordinates, inert link metadata, and a full-page RGB PNG including
annotations and vector overlays. Rotation is temporarily normalized for library
extraction, then restored before collecting visual evidence. No link is fetched.

The worker targets 150 DPI, reduces scale uniformly to satisfy pixel bounds, and
rejects pages needing less than 96 DPI. That floor is a conservative guard, not
demonstrated legibility. Illustration-only pages in an otherwise readable
document retain their image and `visual-only` status; a wholly image-only
document is rejected. Extractable text alone does not establish that a page is
not scanned instructions or that Markdown covers every source line. Coverage,
interpretation, and legibility still require the later preparation/review gates.

The TypeScript boundary in `../src/converter.ts` checks allowed relative paths,
versions, source binding, counts, geometry, byte limits, hashes, and page
schemas before returning a complete result. It reads artifacts serially through
an injected reader, which must enforce limits while streaming. PNG checking is
structural (signature, RGB header, dimensions, bounded chunks, image data and
terminal IEND), not decoding or CRC verification. No storage publication or
Azure SDK transport is implemented here.

Pattern review remains outside the worker. The injected Deno review path keeps
source text unchanged and records cited, impact-bearing findings for triage;
model attribution is not proof of a converter defect. The quality loop is
documented in the
[assistant status](../README.md#layout-aware-pdf-implementation-status). The
selected heuristic mode still interleaves a short, aligned-column fixture:
[#5](https://github.com/scooley/recipe-reader/issues/5) links the investigation.
Its column-order regression is explicitly `expectedFailure`, while a separate
check requires all markers to survive. A future fix must make the ordering test
an unexpected success, prompting verification and promotion to an ordinary
passing regression. No local layout engine or converter-mode switch was added.

## Sandbox lifecycle boundary

The Python worker remains stateless across requests. The separate Deno
`SandboxConverter` in `../src/sandbox.ts` owns coordination through an injected
`SandboxTransport`; no Azure adapter is enabled. Its transport exposes fixed
source-write, converter-execution and artifact-read operations, not arbitrary
commands, source URLs, storage credentials, or user filenames. Resource/poller
identifiers are bounded group-local tokens, not URLs or serialized API bodies.

The controller uses exact-ETag state changes and a create-if-absent admission
record at `state/preparation/admission.json`. A per-attempt receipt under
`state/preparation/attempts/<UUID>.json` reserves retry identity before
creation. Receipts contain only IDs, source hashes/lengths, immutable image
references, deadlines and outcomes. Ownership labels precede creation; reported
poller IDs and returned sandbox IDs are persisted before input transfer. A
repeated attempt ID never starts another conversion or overwrites its historical
receipt. Converted artifacts are returned in memory only after successful
validation and confirmed cleanup; `converted` in a receipt does not mean project
publication.

Before sending input, the controller requires verified image/digest and resource
matches, no runtime-injected environment overrides, identities, ports, volumes
or connections, and effective full-inspection deny-all egress with no bypass or
allow rules. It also requires verified bounded termination and source/snapshot
deletion after controller loss. Immutable image defaults are reviewed
separately. Missing observations fail closed; an adapter must not manufacture
these facts from an absent SDK field, requested policy, or configuration flag.

Work ends before the 105-second parent deadline to leave at least 10 seconds for
persistence/cleanup. Cancellation ends ordinary work but does not cancel the
bounded cleanup attempt. Recovery gets a fresh cleanup-only window, cannot
interrupt an unexpired active attempt, and never uploads or executes again.
Deadline passage alone does not release admission.

Reconciliation must enumerate the complete owned resource set, verify ownership
and snapshot parentage, and explicitly establish absence of every known missing
ID. It must also confirm all issued and automatic provider operations are
terminal: an empty label listing alone cannot exclude a late create or snapshot.
Observed IDs are durably recorded before deletion. Uncertain creation,
incomplete enumeration, late snapshots, or unconfirmed deletion retain recovery
pointers and block new attempts. A cleaned receipt is archived before the
conditional admission release. No receipt pruning or background queue is
implemented.

These are fake-transport contract tests, **not proof of Azure isolation**. The
injected `POST /v1/projects/from-pdf` service path now registers the attempt
under a hidden project's source fence before transfer, preserves exact validated
extraction bytes, and conditionally publishes registered evidence only after
confirmed sandbox cleanup. Its separate service admission spans review and
publication; the converter receives the same absolute parent deadline, not a
fresh 105-second allowance. Owner-only receipts support cleanup without
reconversion. Unknown cleanup retains admission, late content writes cannot
restore sealed evidence, and unconfirmed initial root writes are blocked by
content-free tombstones. Published evidence participates in ordinary project
completion/deletion. No production transport is configured, and the legacy PDF
attachment path has not yet been switched; all-call-site cutover remains a
release gate.

### Official SDK gate

This gate concerns the previous Container Apps Sandbox candidate, not ACI.

Offline assessment of `@azure/containerapps-sandbox@1.0.0-beta.1` confirmed Deno
imports/types and `SandboxGroupClient`/`endpointForRegion` availability. A fake
HTTP transport demonstrated that `files.read` still sends an already-cancelled
request without forwarding its abort signal; the API buffers a complete
`Uint8Array` and offers no streaming size bound. The published `Sandbox` model
also omits observations needed to verify runtime identities, volume attachments,
and egress-proxy bypass. It cannot currently satisfy the transport contract. The
release registry was rechecked during service integration and still exposes only
`1.0.0-beta.1`; no newer SDK resolves these gates.

No live SDK dependency, custom REST endpoint, CLI wrapper, or sidecar fallback
was added. A future adapter must resolve those gaps and verify actual service
behavior, file transfer/command deadlines, image startup behavior, effective
network/identity restrictions, provider-operation reconciliation, and bounded
termination/retention on controller failure before accepting private PDFs.

The assessment used the published package and the official
[egress](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress) and
[file-transfer](https://sandboxes.azure.com/docs/sandboxes/sandbox/files)
documentation; it made no Azure requests.

## Dependencies and unresolved licensing

`requirements.lock` was resolved for Python 3.12/Linux x86_64 using
`uv pip
compile --generate-hashes` against the Microsoft proxy.
Mirror-advertised MD5 alternatives were removed; only SHA-256 hashes are
accepted. Regeneration must preserve that restriction. The heuristic path
disables layout inference but the upstream packages still declare
layout/model-related dependencies.

These are installed distribution metadata declarations, **not legal clearance**:

| Distribution   | Version  | Declared license                                   |
| -------------- | -------- | -------------------------------------------------- |
| pymupdf        | 2.1      | AGPL-3.0 or Artifex Commercial                     |
| pymupdf4llm    | 2.1      | Not declared in inspected metadata; unresolved     |
| pymupdf-layout | 2.1      | Not declared in inspected metadata; unresolved     |
| flatbuffers    | 25.12.19 | Apache-2.0                                         |
| networkx       | 3.7      | BSD-3-Clause                                       |
| numpy          | 2.5.5    | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 |
| onnxruntime    | 1.32.0   | MIT                                                |
| packaging      | 26.3     | Apache-2.0 OR BSD-2-Clause                         |
| protobuf       | 7.36.2   | BSD-3-Clause                                       |
| psutil         | 7.2.2    | BSD-3-Clause                                       |
| pyyaml         | 6.0.3    | MIT                                                |
| tabulate       | 0.10.0   | MIT                                                |

Review direct and transitive licenses, bundled native code and model assets, and
any required commercial license before image distribution or deployment.
Verified deny-egress sandbox configuration, identity isolation, cleanup and
snapshot reconciliation, actual Linux resource limits, accuracy, and cost are
also outstanding release gates in the approved design.
