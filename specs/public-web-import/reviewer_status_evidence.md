# Brainstorm reviewer status and evidence

**Date:** 2026-11-28 · **Mode:** BRAINSTORM · **Target:** `concepts_brief.md`

Six independent fresh-context personas were launched concurrently, one instance
each. All returned substantive reports; no retry or duplicate instance was needed.
Reviewers were read-only and returned findings inline. The coordinator persisted
normalized reports without changing their substantive conclusions. No reviewer
with absent output is being counted as having zero findings.

## Reviewer status

| Requested lens | Registered persona | Status | Report |
| --- | --- | --- | --- |
| egm-design | `egm:design_critic` | completed | [design](design_brainstorm.md) |
| egm-codebase-details | `egm:codebase_details` | completed | [codebase details](codebase-details_brainstorm.md) |
| egm-zoom-out | `egm:zoom_out` | completed | [zoom out](zoom-out_brainstorm.md) |
| egm-comprehension | `egm:comprehension` | completed | [comprehension](comprehension_brainstorm.md) |
| egm-implementation-readiness | `egm:implementation_readiness` | completed | [implementation readiness](implementation-readiness_brainstorm.md) |
| egm-structural | `egm:structural` | completed | [structural](structural_brainstorm.md) |

## Compact evidence register

Paths below are repository-root-relative. Line ranges describe the reviewed
checkout, including pre-existing unfinished changes; they are not deployment
evidence. References to the anchored brief in individual reports describe the
pre-synthesis version; prefer section titles after the brief update.

| Finding / classification | Evidence | Consequence |
| --- | --- | --- |
| B1 · Observed PDF-shaped worker request | `assistant/src/sandbox.ts:35–118`; `assistant/src/operations.ts:474–476` | Browser policy and truthful lifecycle observations need explicit extension. |
| B1 · Observed limited diagnostic, not browser proof | `assistant/converter/README.md:14–29`; `extensions/models/aci_pdf_trial.ts:200–239`; `specs/layout-aware-patterns/converter_isolation_research.md:283–303` | About 108-second parser-free trial does not establish feasibility or impossibility within 105 seconds. No enabled adapter/timer. |
| B1 · Confirmed timing/control contract | `specs/layout-aware-patterns/layout_aware_patterns.md:305–312,438–457`; anchored brief, confirmed goals | Keep deadlines, reserve, separate fresh groups, least authority, cleanup, no queue. Actual browser timing/controls unverified. |
| B2 · Observed pre-evidence exclusion | `assistant/src/sources.ts:363–405`; `assistant/src/preparation.ts:56–87` | Line accounting cannot prove selection or completeness. |
| B2 · Existing targets, missing web omission semantics | `assistant/src/documents.ts:11–34,217–247`; `assistant/src/preparation.ts:601–633` | Decide bounded capture evidence and section/dependency scoping; acknowledge unknown omissions. |
| B3 · Approved but unimplemented shared guidance contract | `specs/layout-aware-patterns/layout_aware_patterns.md:43–71,459–479`; `assistant/src/server.ts:335–338`; `assistant/src/projects.ts:764–792` | Current full-source voice path does not enforce working-view withholding/additions. |
| M1 · Observed PDF-specific evidence/publication | `assistant/src/converter.ts:24–54`; `assistant/src/assistance.ts:14–31`; `assistant/src/projects.ts:847–873`; `assistant/src/operations.ts:534–535,587–645` | Narrow compatibility changes, not fake PDF pages/paths or weaker PDF validation. |
| M1 · Existing reuse/test seams | `assistant/src/operations.ts:89–192,451–655`; `assistant/src/model-budget.ts:37–39,162–169`; `assistant/tests/sandbox.test.ts:81–115,235–249`; `assistant/src/storage.ts:23–39,261–290` | Reuse admission, fencing, receipts, accounting and offline fault injection; not proof of ACI behavior. |
| M2 · Observed deletion boundary | `assistant/src/projects.ts:1114–1143,1204–1238`; `assistant/src/operations.ts:89–160` | New Markdown paths must inherit ownership and late-write fencing explicitly. |
| M2 · Confirmed triage/deletion contract; storage remains open | `specs/layout-aware-patterns/layout_aware_patterns.md:198–204,286–294`; anchored brief, feedback section | Private intake is deferred human triage, not automatic fixes/issues or retention exemption. |
| M3 · Observed discrepancy-only review and coverage | `assistant/src/assistance.ts:4–12,55–68,79–121`; `assistant/src/preparation.ts:169–205,240–327,576–595`; `assistant/src/operations.ts:637–643` | Relevance, summary and feedback assistance need narrow bounded extension; silence/praise is not verification. |
| M3 · Confirmed clarification semantics | `specs/layout-aware-patterns/layout_aware_patterns.md:299–303`; `assistant/src/documents.ts:48–62` | Permission to proceed is not factual resolution; preserve attribution. |

## Consolidation and disposition

- **Three deduplicated Blocker gates:** B1 browser timing/runtime control proof;
  B2 supported selection/evidence and missing-content semantics; B3 shared usable
  guidance enforcement. “Blocker” means a gate on implementation/release claims,
  not rejection of the concept or evidence of an exploitable vulnerability.
- **Three deduplicated Major gaps:** M1 minimal source-specific evidence seams;
  M2 private feedback lifecycle; M3 honest capture/review/clarification semantics.
- **Resolved Nit:** stale authorization/status metadata updated; no repeated
  readiness confirmation is required.
- **Preserved:** approved shared contracts, deadlines/admission, $25 model
  allowance, least-authority fresh web groups separate from PDFs, advisory-only
  model review, additive corrections, independent cleanup, residual outbound risk,
  and deferred human feedback triage.
- **Proposals only:** one fixed-state single-page support profile, bounded
  selection record, minimal evidence adapters, versioned capture procedure.
  Static-first/embedded-data paths are still undecided. No new framework/schema
  or general crawler is approved.
- **Not performed:** production edits, PDF design edits, tests, provisioning,
  paid calls, external source transmission/research, live browser measurement,
  automatic issue publication, or unrelated-worktree changes by this task.

The updated [concept brief](concepts_brief.md) retains its required Overview,
Analysis, Goals vs. Non-Goals, Alternatives Weighed, and Key Decisions & Staging
sections. Runtime feedback storage is an open private design decision; this
repository folder holds brainstorm artifacts, not runtime feedback or sources.
