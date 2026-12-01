# Technical Reuse-Brainstormer

**Mode:** BRAINSTORM · **Reviewer:** `egm:codebase_details` · **Status:** completed

Coordinator-persisted, normalized read-only report. Evidence is the actual checkout, including unfinished work; design approval does not establish implementation. No cloud methods, tests, provisioning, or network research were performed.

## Preserved decisions

Deterministic acquisition; fresh dedicated web groups separate from private PDFs; no application identity/private mounts; accepted residual outbound risk; immutable evidence; additive corrections; tool-less advisory review; passage withholding; shared $25 allowance; 105/120-second windows; no durable queue; independent cleanup; private Markdown feedback without automatic fixes/publication.

## Prioritized objections

### 🔴 Blocker — Shared guidance enforcement remains unimplemented

The approved design identifies HTML preparation, additions APIs, and final working view as pending. Voice calls `Projects.sourceText`, which checks integrity/revision/closure but returns full stored text without unresolved-target filtering. Document addition/resolution helpers exist, but storing findings alone cannot withhold guidance. Name the shared working-view/service cutover as a prerequisite; retain separate reference access. Do not add a URL approval system.

**Evidence:** `specs/layout-aware-patterns/layout_aware_patterns.md:43–71`; `assistant/src/server.ts:335–338`; `assistant/src/projects.ts:764–792`; `assistant/src/documents.ts:48–63,493–502`.

### 🔴 Blocker — ACI feasibility and lifecycle observations are unverified

`SandboxRequest` fixes 0.25 CPU, 512 MiB, and deny-all egress. Its Sandbox-specific inspection observations have no enabled Azure implementation. Import sets a 105-second deadline/95-second work signal. The diagnostic ACI probe uses a different image, subnet, 1 CPU/2 GiB and 180-second polling allowance—not browser startup evidence. Specify truthful ACI observations and browser-specific policies before adapter work; never fabricate obsolete observations. Later measurement must include the complete lifecycle. Keep telemetry bounded and free of credentials/source bodies: phase durations, remaining time, resource identity, uncertain create, confirmed cleanup.

**Evidence:** `assistant/src/sandbox.ts:35–118`; `assistant/src/operations.ts:474–476`; `extensions/models/aci_pdf_trial.ts:200–239`; `specs/layout-aware-patterns/layout_aware_patterns.md:305–312`.

### 🟡 Major — Browser evidence needs explicit compatibility changes

Manifest types hardcode PyMuPDF mode/versions and page images; preparation creates PDF pages; web references require zero PDF pages and null line pages; advisory review requires PNG page evidence; publication requires a payload matching `pdfPath`; imports construct PDF-specific metadata. Use narrow source-specific evidence adapters around existing reference/review/hash/publication logic, keeping PDF validation strict. Do not mislabel screenshots as PDF pages or fake a PDF path. Web visual scope and omission citations remain owner decisions.

**Evidence:** `assistant/src/converter.ts:24–54`; `assistant/src/preparation.ts:38–109`; `assistant/src/documents.ts:217–247`; `assistant/src/assistance.ts:14–31`; `assistant/src/projects.ts:847–873`; `assistant/src/operations.ts:534–535,587–645`.

### 🟡 Major — Preservation cannot detect pre-evidence exclusion

HTML parsing removes `aside`, `svg`, `iframe` and other subtrees; images become alt text. Length/challenge heuristics cannot justify “complete readable text.” Preview validation proves consistency of already extracted lines, not correct content selection. Decide finite supported shapes. Distinguish acquisition, selection/exclusion, preservation, advisory coverage, and unresolved issues. Retain bounded controlled comparison evidence; source text remains inert regardless of classification.

**Evidence:** `assistant/src/sources.ts:363–405`; `assistant/src/preparation.ts:56–87`.

### 🟡 Major — Existing review does not satisfy all new review/feedback tasks

Current categories concern discrepancies/ambiguities; they do not explicitly capture relevance, positive feedback, or a concise summary. Findings remain unverified. Reuse existing three-attempt/token/deadline/accounting/coverage limits, not an unbudgeted second model path. Narrowly extend the advisory contract; distinguish human observation, suspicion, verified defect, and praise. Summary is not replacement instructions. Evidence supplied, summary presentation, and feedback assistance timing remain open.

**Evidence:** `assistant/src/assistance.ts:4–12,55–68`; `assistant/src/preparation.ts:240–327,576–595`.

### 🟡 Major — Arbitrary Markdown paths do not inherit source cleanup

Cleanup enumerates registered source-write artifacts; completion closes the fence before deletion. A new folder can escape ownership or race deletion. Choose private runtime ownership, retention/readers, uncertain-write recovery, and source-independent surviving dispositions. Use conditional storage/lifecycle helpers, not a database, queue, public folder, or autonomous agent. Surface save failure without silently undoing published import.

**Evidence:** `assistant/src/projects.ts:1114–1143,1204–1238`; `assistant/src/operations.ts:89–160`.

### 🟢 Nit — Authorization metadata is stale

Update the brief's pre-review status to reflect this authorized brainstorm, not implementation/provisioning approval.

## Concrete reuse opportunities

| Existing component | Reuse evidence | Qualification |
| --- | --- | --- |
| Receipts, admission, replay, source registration, atomic publication | `assistant/src/operations.ts:163–192,451–575,622–655` | Extend PDF-shaped artifact assumptions narrowly. |
| References, additions, issue resolution | `assistant/src/documents.ts:30–63,493–502` | Service working-view enforcement still required. |
| Persistent model accounting | `assistant/src/model-budget.ts:37–39,162–169` | Existing allowance is 25,000,000 micro-dollars. |
| Fake transport and injected clock | `assistant/tests/sandbox.test.ts:81–115,235–249` | Offline fault injection is not ACI proof. |
| Storage interface/MemoryStore | `assistant/src/storage.ts:23–39,261–290` | Reuse for controlled feedback writes/tests. |

## Open decisions and bounded next steps

Assign owners for working-view enforcement, browser evidence, finite capture, ACI feasibility, and private feedback. Specify minimal existing-component changes and offline cases for missing context, conflicting variants, unanchored omissions, partial review, uncertain publication, and feedback/deletion races. Live measurement/cloud integration requires separate authorization.
