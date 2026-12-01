# Pragmatic Tech Lead-Brainstormer

**Mode:** BRAINSTORM · **Reviewer:** `egm:implementation_readiness` · **Status:** completed

Coordinator-persisted, normalized read-only report. Findings are next-stage design/release gates, not approval to implement or provision.

## Preserved decisions

Fresh separate web ACI groups; no private-PDF sharing/application identity/private mounts; accepted residual outbound risk; deterministic conversion; tool-less advisory review; shared $25 allowance; 105-second parent/120-second request window; no durable queue; independent cleanup; atomic publication/reconciliation; passage withholding; additive corrections; feedback without automatic fixes. These are confirmed choices, not implemented capabilities. No ACI adapter/cleanup timer is enabled (`assistant/converter/README.md:14–29`).

## Prioritized objections and owner gates

### 🔴 Blocker — No demonstrated fresh-browser request envelope

The existing PDF request fixes 0.25 CPU/512 MiB and deny-all egress. Fresh creation, Chromium launch, capture, handoff, optional review, publication and cleanup must fit approved timing. The roughly 108-second diagnostic is not browser proof. Specify owner-approved phase allocations, browser resource candidates, request/byte/output limits, finite interaction/scroll counts, readiness, and hard stop. Preserve at least ten seconds for persistence/cleanup. Later measure fresh images and slow/failing cases. Failure returns to the owner, not reuse, queueing, or deadline expansion.

**Evidence:** `assistant/src/sandbox.ts:35–42`; `assistant/converter/README.md:24–29`; `specs/layout-aware-patterns/layout_aware_patterns.md:438–457`.

### 🟡 Major — Selection requires supported inputs first

Current extraction removes entire `aside`, `svg`, `iframe`, and other subtrees, uses alt text, then largely accepts by length. Define initial shapes/states and inclusion of ingredients, materials, tables, component recipes, notes and essential visuals. Decide bounded comparison evidence and review/unsupported triggers. Preserve source inertness regardless of classification; legitimate appliance programming must not be stripped merely for computer-related wording.

**Evidence:** `assistant/src/sources.ts:363–405`; `assistant/src/preparation.ts:75–87`.

### 🟡 Major — Missing instructions may lack a passage to withhold

Omitted material has no line anchor. PDF page citations do not transfer directly to web references. Define web omission evidence and scope using existing sections/dependencies; fall back to project only when narrower impact cannot be established. Test missing ingredients/component recipes/inaccessible continuations. Extracted-line coverage cannot prove completeness; never invent absent instructions.

**Evidence:** `assistant/src/documents.ts:18–34,220–247,285–311`; `assistant/src/preparation.ts:147–156`; `specs/layout-aware-patterns/layout_aware_patterns.md:279–284`.

### 🟡 Major — Review is PDF-shaped, not acquisition-neutral

Web references exist but advisory requests require page evidence/PNGs and page citations. Categories lack explicit relevance assessment; summaries are not current outputs. Specify minimal capture identity/state, citations, bounded evidence and category/reader-impact extensions. Decide deterministic versus labelled model-produced summary, budget and fallback. Keep PDF serializers/tests strict; screenshots are not PDF pages. Do not invent legacy migration machinery; strict consumers still need compatibility tests.

**Evidence:** `assistant/src/documents.ts:36–45,74–78,217–247`; `assistant/src/assistance.ts:4–31,55–68`; `assistant/src/preparation.ts:188–206`; `specs/layout-aware-patterns/layout_aware_patterns.md:143`.

### 🟡 Major — Private Markdown is not automatically deletion-safe

Existing deletion only enumerates registered source-write artifacts. Comments, names, model observations and expected behavior can contain private text; late writes can recreate deleted content. Decide private location/ownership/readers/retention and completion/deletion policy. Register records under equivalent fencing; define retry identity and in-flight deletion. Only explicitly source-free dispositions may survive. Deleted links fail closed; safe reproduction is a later human engineering step. Test praise and correction equally, including quotations, expiry, failed writes and deletion races.

**Evidence:** `assistant/src/projects.ts:1114–1133`; `specs/layout-aware-patterns/layout_aware_patterns.md:198–204`.

### 🟡 Major — Intake is not synchronous engineering triage

Current findings say `converterTriage: "required"`; approved PDF guidance later links actionable gaps to regressions/issues. Distinguish capture, human disposition, safe reproduction, and eventual engineering work. Do not block import on triage or call every suspicion a defect. Decide no-budget/deadline/save-failure behavior without automatic background retries. Keep historical findings unchanged.

**Evidence:** `assistant/src/preparation.ts:158–166`; `specs/layout-aware-patterns/layout_aware_patterns.md:286–294`; anchored brief, feedback section.

## Opportunities and bounded next steps

Reuse references, additions, fencing, budget accounting and reconciliation. Use synthetic fixtures before cloud work. Product owner chooses shapes/states/visuals/review modality; technical lead specifies evidence/review extensions, omission scope and feedback lifecycle; later implementation tests cover delayed/mutating content, ambiguous candidates, hidden variants, essential visuals, missing continuations, exhausted budget and deletion races. Infrastructure timing requires separate authorization and safe inputs. No provisioning or paid calls are authorized here.
