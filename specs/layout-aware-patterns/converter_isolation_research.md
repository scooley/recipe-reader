# Converter Isolation Options

**Date:** 2026-11-24 **Updated (UTC):** 2026-11-28 **Scope:** Review finding M06
and follow-on ACI feasibility. The owner accepted ACI isolation, Blob handoff
without NAT as the target, and an independent orphan-cleanup timer with a
five-minute target. Short-lived tokens and MITM protection are required. The ACI
transport is not implemented or enabled. **Method:** Public documentation,
repository inspection, Swamp registry/type searches and the owner-authorized
synthetic network spike below. No PDF parser was deployed, image published or
private document transmitted. This is not a complete security assessment.

## Findings

The original sidecar is not a demonstrated credential-isolation boundary.
Microsoft documents managed identity at Container App scope. Its lifecycle
controls distinguish initialization from running containers, not the Deno
container from a simultaneously running converter sidecar. Main/Init/None cannot
by itself give Deno runtime access while denying only that sidecar.

Microsoft also documents that containers in one app share network resources and
lifecycle. Non-root execution, process timeouts, and memory bounds remain
useful, but do not establish protection from a compromised native PDF parser
obtaining application authority. Removing identity environment variables alone
is not a verified security boundary.

The original assessment considered A-C; D records the subsequent ACI
exploration. They offer different guarantees. D now has limited real
startup/connectivity observations; A-C and the complete PDF handoff have not
been exercised here.

## A. Keep the sidecar; restrict the PDF worker process

Linux supports unprivileged restrictions through `no_new_privs`, seccomp system
call filters, and Landlock access rules. In principle, a trusted launcher could
start the converter with only necessary input/output channels, restrict
filesystem access, prevent network connections and process interference, and
apply limits before processing any untrusted PDF bytes.

**Advantage:** Retains one app, local transfer, and existing deployment shape.
No additional managed compute service is inherently required.

**Limitations:** This becomes sandbox engineering, not just a Docker setting.
The Linux documentation explicitly says seccomp filtering alone is not a
sandbox. Environment cleanup does not restrict filesystem/process access;
closing inherited descriptors and covering alternate syscall paths and threads
matter. Landlock features depend on the actual kernel ABI and enabled host
policy. Container Apps does not permit privileged containers, and the reviewed
Microsoft documentation does not establish that the required unprivileged
restriction combination works on this managed host.

**Before selection/release:** Demonstrate the restrictions on the actual Linux
hosting platform with synthetic probes. Test blocked identity-endpoint access,
internet/DNS connections, unwanted file/process access, inherited descriptors,
and child/thread behavior, as well as successful conversion. Refuse conversion
when required isolation cannot be installed; never silently degrade. A local
macOS or Docker result alone does not establish Azure host support. Define who
maintains the policy as Python/native dependencies change.

## B. Run the converter as a separate private Container App

Give its runtime no application storage/model identity or credentials. If
private registry pulls need an identity, keep that identity registry-scoped and
unavailable to runtime code using the documented `None` lifecycle setting.
Authenticate and authorize Deno-to-converter calls; internal ingress alone does
not authorize them. Transfer bounded bytes and results, not general storage
credentials or shared volumes. Keep processing within the initiating request; a
separate service does not require a durable queue or job system.

**Advantage:** Uses an established app boundary rather than a custom parser
sandbox to separate the main service's identity. Independent scaling can stop
conversion compute when unused.

**Limitations:** Adds another deployment, service-authentication path, failure
boundary, and potentially another cold start. A separate app with private
ingress is not an outbound network restriction: it can still transmit its
current input unless separate controls prevent that. Microsoft documents
VNet/NSG/UDR/firewall controls, but their exact topology, scope, platform
exceptions, and cost require design and verification. Do not claim internal
ingress means no internet access.

**Before selection/release:** Verify absence of application identity access,
app-to-app authentication, network controls if required, two-app cold/warm
latency, source cleanup, and the full cost envelope. Do not attach the existing
broadly capable app identity to the converter as a shortcut.

## C. Use Azure Container Apps Sandboxes for conversion

The current Microsoft overview and linked product documentation describe a
managed sandbox product, distinct from ordinary sidecars, apps, jobs, and
dynamic sessions. The product documentation labels it generally available. Each
sandbox runs in an isolated microVM; custom container images are supported. An
egress proxy outside the sandbox can enforce a deny-default policy. Without a
configured policy, outbound access is unrestricted.

The service could use a prebuilt converter image in a fresh sandbox, pass one
PDF through the authenticated file data plane, execute the fixed converter,
collect bounded results, and delete the sandbox. The parser needs no
storage/model credentials, exposed application port, mounted project volume, or
allowed outbound destination. Deno's control-plane access must not be passed
into the sandbox. This can remain request-bound; no background job queue is
implied.

**Advantage:** Managed microVM and outside-the-sandbox egress enforcement
address both identity separation and outbound containment without maintaining a
custom Linux syscall policy. The documented smallest tier is 0.25 CPU/0.5 GiB,
consistent with the proposed converter resource candidate, not proof it will
fit.

**Limitations:** Adds a sandbox group, narrowly scoped management authorization,
image import, SDK/REST integration, and explicit lifecycle cleanup. Subscription
access, supported region/API, identity behavior, file-transfer limits, and
actual latency were not verified. Advertised sub-second startup applies to
cached images, not the complete upload/convert/download path.

CPU and memory use Consumption-style per-second billing. Custom images,
snapshots, and volumes introduce storage categories; the cost document marks
storage billing as forthcoming. Do not assume it will remain free or that
ordinary app estimates cover it. Stopping a sandbox can preserve a
source-containing snapshot, so merely stopping it is not acceptable source
cleanup.

**Before selection/release:** Verify tenant/region availability and exact
identity and API contracts; configure deny-default egress before any input is
processed; test blocked internet, DNS/direct-IP and identity access. Verify
PDF/result size limits and request deadline, persistent/snapshot behavior,
deletion including failure recovery, and total compute/image/snapshot/storage
cost. Use permission- cleared synthetic documents; no paid provisioning/test is
authorized by research.

## D. One-shot ACI worker with NAT-free Blob handoff

**Decision, 2026-11-28 UTC:** The owner accepted ACI's isolation, selected Blob
handoff without NAT as the target, and allowed an independent orphan-cleanup
timer. This is a hosting/protocol direction, not proof that Azure supports or
meets every requirement. No PDF adapter or cleanup timer is enabled. The later
parser-free Azure spike below used disposable infrastructure only.

### Data and authority

**Runtime boundary:** The converter must have no internet access. Deny inbound
connections and new outbound connections by default, including public internet,
other private workloads, arbitrary DNS and metadata/identity endpoints. Permit
only the exact private input/result handoff and explicitly allowlisted,
content-free health/security signals. This must be enforced outside converter
code; merely omitting HTTP calls or NAT is not containment. No model calls,
external URL fetching, package downloads, online updates or general telemetry
from the converter. Provider image pulls and lifecycle management must not grant
those capabilities to the running worker. Any necessary DNS must be constrained
to the handoff, not become an arbitrary query/exfiltration channel.

The owner confirmed the allowed data flow: PDF input; Markdown plus bounded page
images and extraction evidence as output; and the limited operational signals
above. These derived artifacts preserve citations and review evidence; they do
not authorize any other input, destination or network capability.

Deno stages one PDF in separate temporary Blob storage and starts a fresh,
digest-pinned Linux amd64 ACI group. The worker reads that input and creates one
bounded result bundle. Deno validates the original manifest, exact artifact
bytes, hashes and source binding before existing immutable project publication.
The API stays outside the worker VNet; no private worker HTTP server, new API
load balancer, conversion queue or general command interface is required.

Give the worker only per-attempt SAS capabilities: read for the exact input blob
and create-only for the exact result blob. No account/container-wide SAS,
listing, overwrite/delete permission, project prefix, account key, delegation
key, application token, model authority or runtime application identity. A SAS
is a credential, not an exception to secret handling. Use user-delegation SAS
signed by Deno's managed identity; never give the signing key to the worker.
Image-pull authority must also remain unavailable to converter code.

The offline implementation uses uncompressed USTAR with an attempt/source-bound
`result.json`, then the original manifest and ordered page JSON/PNG bytes.
`assistant/src/pdf-bundle.ts` streams a strict regular-file subset without disk
extraction and reuses the existing evidence validator. It preserves the 25 MiB
input, 128 MiB aggregate artifact, 8 MiB per-page artifact and 256 KiB manifest
bounds; total tar/status overhead is separately capped. Traversal, links,
extension headers, extra members, truncation and altered evidence fail closed.
Synthetic Python-to-TypeScript round trips preserve exact artifact hashes; this
is not an Azure transport check.

### Token and transport requirements

- Issue fresh tokens for one attempt only, expiring no later than its absolute
  work deadline: at most 95 seconds under the existing 105-second parent bound.
  Do not mint them substantially before dispatch or extend them automatically
  after a timeout. Clock skew and delayed startup must fail explicitly, not
  cause longer-lived credentials or repeated conversion. The SDK drops
  fractional seconds: receipt, configuration and SAS expiry are all rounded down
  to the same whole second.
- Set SAS `spr=https`. Connect only to the configured scratch account's
  canonical Blob hostname on port 443, with certificate-chain and hostname
  verification enabled and TLS 1.2 or newer. Preserve that hostname for TLS/SNI
  when routing through the private endpoint. Private IPs/DNS do not authenticate
  the server. No disabled certificate checks, HTTP fallback, or redirects to
  another URL.
- Carry tokens only in ACI secure configuration. Never put them, document bytes,
  or full signed URLs in logs, tags, receipts, exceptions or serialized SDK
  pollers/request bodies. Record only content-free IDs, expiry and outcomes.
- Bind dispatch/results to the attempt, original input digest/size and pinned
  image. Validate lengths and hashes independently in Deno while bounding reads;
  successful TLS or worker exit alone is not evidence that output is valid.
- Exercise replay and late-write fencing before release. Deleting a blob while a
  create capability remains usable can allow its recreation. Confirm the
  create-only authorization and content-free sealing protocol, including
  in-flight requests; token expiry alone is not confirmed cleanup. The worker
  must never receive permission to write final project artifacts directly.

The handoff now reserves a never-reused `rrpdf-<attempt UUID>` container before
remote writes. Retire that entire namespace, not a reusable blob prefix.
[Azure documents](https://learn.microsoft.com/en-us/rest/api/storageservices/delete-container)
that reads/writes can continue for up to 30 seconds after container deletion is
accepted. Persist the controller's retirement observation before waiting at
least 30 seconds and checking the container, input and result are all absent.
Only trusted durable controller state may restore that timestamp. Blob
retirement is not ACI disappearance/provider-operation terminality and cannot
independently release admission or authorize publication.

### Network and lifecycle gates

Use a private Blob endpoint reachable from the ACI subnet, with no inbound
worker port. Restrict new outbound traffic to that endpoint; do not allow all
regional `Storage` destinations. Explicitly cover DNS, metadata and private
network paths. Free service endpoints alone are not account-specific egress
containment, and Microsoft excludes most managed services from service endpoint
policy support. Do not assume those policies solve ACI egress. Before release,
verify denied public HTTPS, external DNS, metadata and unrelated private/storage
destinations from the running worker, not just successful allowed transfers.

**NAT-free supportability remains unresolved.** Microsoft's ACI networking
documentation still says NAT is the only supported configuration for VNet
outbound connectivity. Blob private-endpoint traffic does not itself need
internet NAT, but that does not establish a supported ACI startup/image-pull
path without it. The spike below demonstrated startup from one public image
without runtime egress; it does not establish supportability or a private
registry path. Resolve the private-only support boundary before release. Do not
silently add NAT, public egress, another registry endpoint or an ACR tier
upgrade if this target fails. A successful local/fake test is not Azure proof.
Public Q&A is not sufficient to override product documentation.

Keep the 25-second conversion-child bound and 105-second request deadline. The
owner accepted cleanup targeting five minutes after the recorded deadline if the
controller disappears; this is an operational target, not a hard retention
guarantee during an Azure outage. A read/delete-only independent timer should
reconcile owned expired groups and temporary data, alert on overdue cleanup and
never convert, retry, review or publish. Source/result capability expiry and
late writes are part of cleanup. Unknown cleanup still blocks admission and
publication; the timer is not permission to publish early.

ACI `restartPolicy: Never` is not a TTL or exactly-once guarantee: Microsoft
documents possible restarts after nonzero exits. Preserve explicit conversion
failure in the handoff protocol even if a future wrapper exits normally after
handling it. Unexpected crashes must not repeat publication. Delete the group,
not merely stop it; `202 Accepted` means deletion is still pending. Reconcile
lost create replies and late provider operations before declaring cleanup.

`assistant/src/pdf-cleanup-main.ts` now supplies the independent cleanup-only
entrypoint. Its sweep validates complete bounded ownership inventories, skips
unexpired attempts, retires namespaces before groups and emits only content-free
accepted/absent/uncertain observations. The separate identity has container
metadata-read/delete and ACI read/delete authority, no blob DataActions, SAS
signing, group creation/exec or project-store access. No sweep outcome releases
admission. `assistant/infra/pdf-cleanup.bicep` defines an undeployed hosted job:
manual by default, with an opt-in one-minute schedule. Effective Azure role
permissions, orphan tests and external failure/overdue alerts remain gates.
`assistant/infra/pdf-scratch.bicep` defines the separate scratch account/private
endpoint and endpoint-specific deny-default NSG; worker-subnet association and
effective policy still need verification.

The 30-second Blob deletion window is not covered by the original ten-second
cleanup reserve. The unchanged 105-second parent budget must accommodate
verified retirement plus group cleanup and review; no longer deadline, early
publication or longer-lived token is implied by these helpers.

The existing `SandboxTransport` is not a drop-in ACI contract. Its fixed
0.25-core allocation, proxy observations and provider-expiry proof need explicit
replacement, not fabricated observations. ACI CPU billing rounds up to whole
cores. Keep the existing evidence, ownership, conditional-publication and
uncertain-outcome protections when revising the runtime boundary.

### Cost and next checkpoint

At the earlier East US assumptions, 1,000 PDFs using 1 vCPU/2 GiB for 60 billed
seconds each cost about $0.82 in ACI compute. One Blob private endpoint costs
about $7.30 for 730 hours: **$8.12 compute-plus-endpoint subtotal**, not an
all-in bill or validated deployment quote. DNS, storage/transactions, traffic,
cleanup hosting, existing API/registry/model costs and any required image-pull
networking are excluded. The remaining platform/image-pull gates can invalidate
this estimate.

Swamp searches found Azure networking and Container Apps/Jobs/registry types,
but no matching ACI runtime adapter. The subsequent spike adds a local
`@scooley/aci-pdf-trial` behavior and a narrow subnet-delegation extension to
the installed Azure VNet type; it reuses existing registration/RG/NSG/VNet
methods. Offline tests now cover scoped grants, token-safe serialization, TLS
rejection, input integrity, bounded bundles, explicit conversion failures,
expiry kill/reap, retirement settling and cleanup inventory failures. The `blob`
image target preserves isolated Python imports; the default image target remains
offline. The actual Linux amd64 image now builds and converts a generated
one-page PDF as UID/GID 10001 with networking disabled, a read-only root
filesystem and all capabilities dropped. The one-CPU/2-GiB local container
retained the conversion child's existing 512-MiB/25-second limits; this was not
an exhaustion or ACI performance test. TypeScript accepted its exact evidence
bundle. Blob HTTP was mocked, so no Azure transfer or credential authorization
was exercised. The separate Deno `pdf-cleanup` image target loads frozen
dependencies offline and rejects missing identity/unsafe scope; it bypasses
browser bundling, whose esbuild registry download failed in the default
service-image build here. Real Blob handoff, effective account-specific network
denials and controller-loss cleanup still require synthetic Azure checks. The
owner authorized an isolated synthetic trial, not private uploads or production
cutover. License/image gates remain.

### Authorized network spike: 2026-11-28 UTC

Used a separate tagged East US resource group, empty /24 ACI subnet, no NAT, no
route table or service endpoint, and `defaultOutboundAccess: false`. Four NSG
rules denied all inbound/outbound plus explicit `AzurePlatformDNS` and
`AzurePlatformIMDS` traffic. Swamp enabled the previously unregistered ACI
provider; this subscription-level registration remains enabled.

A digest-pinned public Python image started successfully. No custom image,
parser, PDF, Blob credential, managed identity, worker port or persisted log
sink was supplied. The fixed probe dropped to UID/GID 10001 before network calls
and returned only these observations through bounded ACI diagnostic logs:

| Check                            | Observation                                 |
| -------------------------------- | ------------------------------------------- |
| Public HTTPS: `1.1.1.1:443`      | TCP timeout                                 |
| Public DNS: `8.8.8.8:53`         | TCP timeout                                 |
| Metadata: `169.254.169.254:80`   | TCP timeout                                 |
| Platform DNS: `168.63.129.16:53` | No reply to a fixed `example.invalid` query |

The successful run took about 108 seconds including controller/image startup and
probe execution. That is not conversion latency or proof the 105-second
production deadline can be met. Negative connectivity observations plus the
observed NSG/subnet configuration are useful evidence, not exhaustive isolation
proof. No Blob endpoint, TLS/SAS handoff, PDF conversion, private registry,
unrelated private-destination test or controller-loss cleanup was exercised.

The standard ACI request rejected the trial's `securityContext` override with
`SecurityContextNotSupported`. The parser-free probe therefore dropped its own
privileges before connectivity checks. Production must use the existing non-root
converter image and verify its effective restrictions separately; this does not
establish support for arbitrary security-context overrides.

Swamp receipts are `pdf-trial-preflight`, `pdf-trial-aci-provider`,
`pdf-trial-rg`, `pdf-trial-nsg`, `pdf-trial-vnet` and `pdf-network-trial`.
`runProbe` refuses an existing group and persists its exact ID before create;
uncertain creates must be reconciled, not retried. The trial uses a 180-second
startup observation window and a 20-second probe alarm, not the production PDF
request contract. Its resource group was explicitly submitted for deletion;
confirmed absence is recorded by `verifyDeleted`, not inferred from delete
acceptance. This is manual trial cleanup, not the independent five-minute timer.
Deletion was requested at 18:01:17 UTC; an immediate check still found the
group, and the later check at 18:07:03 UTC confirmed absence. This observation
interval does not establish the deletion duration or a five-minute cleanup
guarantee.

## Choices that do not solve the runtime problem

- Converting in an init container cannot handle new documents arriving after
  startup. Identity lifecycle settings are not per-running-container isolation.
- A non-root user and a killable child constrain some failures but do not by
  themselves remove identity/network authority.
- Merely moving to a private second endpoint does not stop outbound
  exfiltration.
- Privileged nested-container or namespace assumptions are unsuitable without
  documented platform support; ordinary Container Apps prohibit privileged mode.

## Decision boundary

The owner initially selected C, which produced the current injected sandbox
checkpoint, then selected D's ACI/Blob direction with a NAT-free target and
independent cleanup. These choices authorize design work, not provisioning,
spending, image publication or sample transmission. Actual platform validation
remains necessary; no live PDF transport is enabled.

## Sources

- [Container Apps managed identity](https://learn.microsoft.com/en-us/azure/container-apps/managed-identity#control-managed-identity-availability):
  app identities and phase-based availability.
- [Containers in Container Apps](https://learn.microsoft.com/en-us/azure/container-apps/containers):
  multiple-container lifecycle/network sharing, supported resource combinations,
  and privileged-container prohibition.
- [Secure Container Apps deployment](https://learn.microsoft.com/en-us/azure/container-apps/secure-deployment):
  service authentication and VNet/NSG/UDR/firewall controls.
- [Linux seccomp](https://docs.kernel.org/userspace-api/seccomp_filter.html):
  unprivileged filtering prerequisites, limitations, and syscall pitfalls.
- [Linux Landlock](https://docs.kernel.org/userspace-api/landlock.html):
  unprivileged filesystem/network restrictions and runtime ABI detection.
- [Microsoft Sandbox overview](https://learn.microsoft.com/en-us/azure/container-apps/sandboxes-overview):
  microVM boundary, custom images, management scope, file data plane, tiers, and
  lifecycle.
- [Sandbox product documentation](https://sandboxes.azure.com/docs/sandboxes):
  current GA label and SDK/REST entry points.
- [Sandbox egress policy](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress):
  explicit deny-default policy; unrestricted outbound access without one.
- [Sandbox file transfer](https://sandboxes.azure.com/docs/sandboxes/sandbox/files):
  authenticated input/output operations; exact production size limits remain
  unverified.
- [Sandbox costs](https://sandboxes.azure.com/docs/sandboxes/cost): compute and
  stored images/snapshots/volumes, including forthcoming storage billing.
- [ACI overview](https://learn.microsoft.com/en-us/azure/container-instances/container-instances-overview),
  [restart policy](https://learn.microsoft.com/en-us/azure/container-instances/container-instances-restart-policy)
  and
  [delete API](https://learn.microsoft.com/en-us/rest/api/container-instances/container-groups/delete?view=rest-container-instances-2026-07-01):
  isolation, nonzero-exit restart caveat and asynchronous deletion.
- [ACI networking](https://learn.microsoft.com/en-us/azure/container-instances/container-instances-virtual-network-concepts)
  and
  [NAT guidance](https://learn.microsoft.com/en-us/azure/container-instances/container-instances-nat-gateway):
  current support wording and the unresolved NAT-free startup boundary.
- [Storage private endpoints](https://learn.microsoft.com/en-us/azure/storage/common/storage-private-endpoints)
  and
  [NSG behavior](https://learn.microsoft.com/en-us/azure/virtual-network/network-security-groups-overview):
  private Blob connectivity, normal TLS hostname, default allows and DNS/IMDS
  exceptions.
- [Storage SAS](https://learn.microsoft.com/en-us/azure/storage/common/storage-sas-overview):
  scoped resources, permissions, expiry, HTTPS and user-delegation signing.
- [Delete Container](https://learn.microsoft.com/en-us/rest/api/storageservices/delete-container):
  asynchronous retirement and up to 30 seconds of continuing blob access after
  acceptance.
- [Service endpoint policies](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-service-endpoint-policies-overview#limitations):
  managed-service exclusions; no assumed ACI account-specific filtering.
- [ACI pricing](https://azure.microsoft.com/en-us/pricing/details/container-instances/)
  and
  [Private Link pricing](https://azure.microsoft.com/en-us/pricing/details/private-link/):
  compute and Blob endpoint estimate, checked 2026-11-28 UTC.
