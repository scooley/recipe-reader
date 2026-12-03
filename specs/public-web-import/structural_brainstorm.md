# Document Architect-Brainstormer

**Mode:** BRAINSTORM · **Reviewer:** `egm:structural` · **Status:** completed

Reviewer returned a report under read-only permissions; the coordinator saved it here. Findings are concept/design gates, not implementation approval. Line references describe the reviewed checkout.

## Prioritized objections

### 🟡 Major — Shared contracts are not yet shared implementation

`PdfPreparationPreview` requires `ConverterManifest` and `PageEvidence[]`; preparation constructs `kind: "pdf"` and requires every extracted line exactly once. Transport hardcodes PDF resource candidates and deny-all egress. Distinguish reusable implementation, required extensions, acquisition policies, and unimplemented contracts. Do not turn the private-PDF worker into a permissive web worker.

**Evidence:** `assistant/src/preparation.ts:26–32,38–95`; `assistant/src/sandbox.ts:35–42,89–106`; `specs/layout-aware-patterns/layout_aware_patterns.md:63–71`.

### 🟡 Major — Selection needs an explicit evidence boundary

Preservation can be measured against captured evidence, not material never loaded or discarded first. The HTML parser removes element classes before returning flattened text. Propose a bounded selection record distinguishing acquisition state, captured source, selection decisions, working references, and review coverage. Record detectable exclusions/unavailability without claiming detection of unknown omissions. Decide supported shapes and essential visuals before defining import success.

**Evidence:** `assistant/src/sources.ts:363–407,495–500`; `assistant/src/preparation.ts:83–87`; `specs/layout-aware-patterns/layout_aware_patterns.md:279–284`.

### 🟡 Major — Browser feasibility needs an owner gate

Fresh ACI startup, readiness, capture, review, persistence, and cleanup share the approved deadline. A documented parser-free trial took approximately 108 seconds and was not a browser benchmark. Require measured stop/go criteria; preserve 105-second parent, 120-second request window, cleanup reserve, no durable queue, and no hidden retry/deadline expansion.

**Evidence:** `assistant/converter/README.md:24–29`; `specs/layout-aware-patterns/layout_aware_patterns.md:444–457`.

### 🟡 Major — Feedback requires lifecycle ownership

Markdown intake still needs private location, ownership, retention, access, and deletion rules. Links and context may themselves be private/source-derived. Keep positive feedback, observations, model suspicions, and confirmed defects distinct; deferred intake must coexist with later human regression/issue triage rather than replace it.

**Evidence:** `specs/layout-aware-patterns/layout_aware_patterns.md:286–294`; anchored brief, “Feedback applies to both converters.”

### 🟡 Major — Avoid a second approval state machine

Attach concise review reasons and clarification outcomes to existing evidence-backed issues/additions. Do not introduce an “approved import” flag. Capture identity remains immutable across changes of serving count, units, or tabs; acknowledging a warning does not resolve an unclear reading.

**Evidence:** `assistant/src/documents.ts:18–61`; `specs/layout-aware-patterns/layout_aware_patterns.md:299–303`.

### 🟢 Nit — Authorization metadata is stale

Update the anchored brief’s pre-review status and readiness staging to reflect explicit authorization and completed brainstorming, without implying implementation approval.

## Preserved decisions

Deterministic acquisition; immutable evidence; additive corrections; tool-less advisory review; passage-level withholding; shared $25 model allowance; approved deadlines/admission; independent cleanup; atomic publication; fresh dedicated web ACI groups; no private-PDF sharing, application identity, or private mounts; accepted residual outbound risk; human-only improvement work.

## Opportunities, proposals, and open decisions

- Add a compact decision/evidence register; distinguish confirmed choices, proposals, observed implementation, unimplemented contracts, and owner gates.
- Propose one minimal supported capture profile before generic extraction/site adapters.
- Extend existing evidence/issues/publication primitives, not a new importer framework.
- Decide evidence scope, clarification presentation, and private feedback ownership before implementation.
- Browser measurements require separate authorization; no provisioning or paid work occurred in this review.

## Structural assessment

The anchored brief already has Overview, Analysis, Goals vs. Non-Goals, Alternatives Weighed, and Key Decisions & Staging. Its heading hierarchy is coherent; no missing-header finding is justified.
