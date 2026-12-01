# Naive Reader-Brainstormer

**Mode:** BRAINSTORM · **Reviewer:** `egm:comprehension` · **Status:** completed

Coordinator-persisted, normalized read-only report. Adds JavaScript acquisition to shared preparation, not a second instruction framework. PDF foundations exist; static webpage attachment and the final shared working view are not equivalent to implemented HTML preparation.

**Evidence:** `assistant/src/server.ts:359–364`; `assistant/src/sources.ts:363–399,495–500`; `specs/layout-aware-patterns/layout_aware_patterns.md:63–71`.

## Prioritized objections

### 🔴 Blocker — Missing-content review needs evidence and scope

“Review this passage” fails when an omitted ingredient group, diagram, or continuation has no passage. Existing PDF page-only findings fall back to sections or project. Treating a long webpage as one PDF page could block everything; invented narrow anchors could hide dependencies. Define web evidence and conservative section/dependency scope; show what remains usable and exactly what would resolve the issue. This is neither universal approval nor guaranteed omission detection.

**Evidence:** `assistant/src/preparation.ts:601–632`; `assistant/src/documents.ts:11–34`; anchored brief, web evidence and missing-content limitations.

### 🟡 Major — Expose selection, preservation, and authority separately

Users must distinguish absent-at-source, excluded-by-extractor, and captured-but-unresolved material. Computer-related wording can be legitimate human instruction. Current structural filtering discards subtrees; PDF preview marks every extracted line as instruction. Propose a compact evidence-linked explanation of included/excluded/uncertain content. Supporting materials need not be imperatives. Source distrust is independent of classification.

**Evidence:** `assistant/src/sources.ts:372–390`; `assistant/src/preparation.ts:56–62`; `specs/layout-aware-patterns/layout_aware_patterns.md:279–284`.

### 🟡 Major — A fluent summary can imply false completeness

Distinguish capture completion, advisory coverage, and unresolved issues. Summaries should cite supporting sections, captured serving/unit/size state, and relevant unavailable/unreviewed evidence. They are navigation aids, not replacement instructions. Decide producer and fallback without silently adding a model call/budget. Praise of a summary is not coverage.

**Evidence:** `assistant/src/preparation.ts:169–205`; `assistant/src/operations.ts:637–643`; `specs/layout-aware-patterns/layout_aware_patterns.md:459–477`.

### 🟡 Major — Clarification is a factual repair, not permission to proceed

State affected scope, uncertainty, usable remainder, and the precise missing fact/choice. Allow inspection or unresolved status if the user cannot answer. An explicit clarification creates an attributable addition only when it resolves the reading; adaptation and converter feedback remain distinct. Example: ask for missing glaze ingredients rather than “Approve this recipe?”

**Evidence:** `specs/layout-aware-patterns/layout_aware_patterns.md:299–303`; `assistant/src/documents.ts:48–62`; anchored brief, interactive state and passage-level withholding.

### 🟡 Major — Feedback lifetime conflicts with later reproduction

Source deletion invalidates links; copying quotations into observations defeats deletion. Decide private access/ownership/retention. Separate source-derived feedback, which follows source deletion, from later human-approved source-independent descriptions/synthetic reproductions. Expired evidence must say unavailable, not promise reproducibility.

**Evidence:** `specs/layout-aware-patterns/layout_aware_patterns.md:198–204,286–294`; anchored brief, feedback lifecycle.

### 🟡 Major — Acknowledge capture without turning suspicion into truth

“That worked” may concern one table, playback, or recipe quality—not converter validation. A correction may repair the original source rather than conversion. Keep scope and provenance; acknowledge project correction and deferred engineering feedback separately. Feedback alone cannot resolve an issue or imply engineering review. Proposed wording, not a schema: “Saved your correction for this step; recorded a possible conversion problem for later review.”

**Evidence:** `assistant/src/preparation.ts:158–166`; `assistant/src/documents.ts:48–62`; anchored brief, feedback distinctions.

### 🟡 Major — Failures need truthful stages and recovery

Distinguish startup failure, unsupported interaction, incomplete capture, review unavailable, and uncertain publication/reconciliation. Reuse the same attempt after an uncertain result; do not suggest resubmission as the only option. Deadline-limited text is not necessarily complete content.

**Evidence:** `assistant/web/app.ts:183–193`; `specs/layout-aware-patterns/layout_aware_patterns.md:447–457`.

## Preserved decisions and opportunities

Reuse references, issue/dependency targets, attribution, coverage/stop reasons and receipts. Keep review aids as evidence navigation, not a second instruction document. Preserve shared $25 allowance, 105/120-second windows, no durable queue, independent cleanup, tool-less advisory review, additive corrections, passage withholding, dedicated fresh web ACI, private-PDF separation, least authority, and accepted outbound risk. No automatic fixes, training, or publication.

## Open decisions and bounded next steps

Choose minimum shape/state/evidence scope and omission targets; specify shared review/clarification for partial coverage and missing dependencies; choose private feedback lifecycle. Test local examples for missing component ingredients, inconsistent servings, legitimate appliance programming, unavailable review, scoped praise and deleted evidence. Live timing/integration remains separately authorized.
