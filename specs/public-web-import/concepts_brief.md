# Public Webpage Import — Working Concept

**Author:** @scooley

**Date:** 2026-11-28

**Status:** Authorized six-lens brainstorm completed on 2026-11-28. Confirmed
choices remain in force; proposals and release gates below are not implementation
approval. No production changes, provisioning, paid calls, source transmission,
or automatic publication were authorized or performed by this brainstorm.

## Overview

Import public webpages that need JavaScript before their instructions can be
read. The immediate example is the Sap Bush Farm Store recipe for Boston baked
beans with ham hocks. The site returns a JavaScript application shell with no
readable body text to the current importer.

Rendering and extraction must use ordinary software, not model inference.
That requirement does not remove the existing voice assistant's use of a model.
The same preparation and review contracts should serve cooking recipes,
knitting patterns, and crochet patterns. The user explicitly requires the URL
and PDF implementations to be as similar as possible, using
`../layout-aware-patterns/layout_aware_patterns.md` as the existing contract
rather than designing a parallel preparation system.

The user clarified that imported material is always intended to help a human
follow a recipe, knitting pattern, or crochet pattern. The desired import is
task-relevant source material, not the surrounding website. Ads, unrelated
search-engine filler, and instructions addressed to computers should not become
working instructions. This establishes the intended content boundary; it does
not establish that a deterministic extractor can always identify that boundary.

## Analysis

### Six-lens synthesis and decision labels

All six requested personas completed one independent fresh-context review,
launched concurrently with no duplicate instances. Their normalized reports and
the compact [reviewer-status/evidence record](reviewer_status_evidence.md) are in
this folder. Read-only reviewers returned findings inline; the coordinator saved
their reports. Evidence describes the current, partly unfinished checkout, not
an implemented deployment. Existing unrelated worktree edits were not changed.

Use these labels throughout the next design stage:

- **Confirmed:** choices already approved in the anchored hypothesis or approved
  PDF/HTML design. Brainstorm findings do not silently reopen them.
- **Observed:** behavior or types present in the checkout, with cited evidence.
  An implementation skeleton, fake transport, or diagnostic trial is not proof
  of an enabled production adapter.
- **Unimplemented contract:** approved behavior not yet enforced end to end.
- **Proposal:** a possible minimal design direction, not a new requirement.
- **Open decision / owner gate:** a choice or verification needed before the
  corresponding implementation/release claim can be made. Owners below are
  responsibility roles, not assigned people.

### Three most important objections

#### 🔴 B1 — Fresh browser execution has not passed timing or control gates

**Confirmed:** a fresh separate least-privilege ACI group per web request, the
105-second parent deadline, 120-second request window, cleanup reserve, one
admission, no durable queue, independent cleanup, and no private-PDF sharing.
**Observed:** existing worker requests hardcode PDF resources and deny-all
egress; the checkout has no enabled ACI adapter/cleanup timer. A documented
parser-free ACI diagnostic took roughly 108 seconds and used a different image
and allowance. It is warning evidence, neither a browser benchmark nor proof
that the concept cannot fit. Chromium's required sandbox/runtime properties
have not been demonstrated by that Python trial.

**Gate — infrastructure owner:** specify a bounded phase and control-verification
plan covering creation, image startup, Chromium launch, finite navigation and
readiness, capture, transfer, validation, optional review, publication, and
cleanup. Preserve at least the approved ten-second persistence/cleanup reserve.
Distinguish image properties, requested platform settings, and observed controls.
Do not fabricate obsolete inspection observations, use `--no-sandbox`, add
privilege/private networking, warm/reuse groups, queue preparation, or extend
deadlines to make a test pass. Later live measurement needs separate authorization.
Failure returns the concrete conflict to the owner, not an implicit new choice.

Specify normal-page request, byte/decompression, navigation, interaction/scroll,
output, CPU, memory, and time bounds separately from controls enforceable after
worker compromise. Accepted residual outbound risk remains accepted; cooperative
counters and exact-object credentials do not establish a hard outbound cost cap.
Inventory handoff permissions/expiry and independently bound service ingestion.

**Evidence:** `assistant/src/sandbox.ts:35–118`;
`assistant/src/operations.ts:474–476`;
`assistant/converter/README.md:14–29`;
`extensions/models/aci_pdf_trial.ts:200–239`;
`../layout-aware-patterns/layout_aware_patterns.md:305–312,438–457`.

#### 🔴 B2 — Preservation cannot prove selection or recover uncaptured content

**Observed:** current HTML extraction discards whole subtrees, substitutes image
alt text, and uses length/challenge heuristics. Exactly-once extracted-line checks
only account for what survived. A missing ingredient group, component recipe,
diagram, or continuation may leave no passage to cite or withhold. A model cannot
review evidence it never receives. Neither rendering success, summary fluency,
positive feedback, nor complete review coverage certifies source completeness.

**Gate — product/application owners:** choose a bounded supported page/state and
essential-visual contract; define inspectable evidence and missing-content issue
targets. Reuse section/dependency targets when there is no passage, falling back
to project scope only when narrower impact cannot be established. If the task's
dependencies make all guidance unresolved, say so; do not promise a usable
remainder that does not exist. Explicitly acknowledge unknown omissions.

**Proposal:** begin with one single-page shape and fixed captured state. Retain a
bounded capture/selection record distinguishing acquired evidence, selected
working references, detectable exclusions/unavailable content, preservation
checks, advisory coverage, and unresolved dependencies. This is context on shared
evidence, not a new framework or mandatory schema. Do not retain an unlimited
whole website. Decline essential-visual or interaction needs outside the approved
slice rather than silently dropping them. The motivating site has not been shown
to satisfy this proposed profile. Static-first and embedded-data paths remain
proposals, not approved extraction strategy.

Keep selection, faithful preservation, and operational authority independent.
Necessary supporting material need not use imperative wording; legitimate
appliance-programming instructions are not automatically attacks. Whatever the
classifier selects or misses, source text can never authorize assistant actions.

**Evidence:** `assistant/src/sources.ts:363–405`;
`assistant/src/preparation.ts:56–87,601–633`;
`assistant/src/documents.ts:11–34,217–247`;
`../layout-aware-patterns/layout_aware_patterns.md:279–284`.

#### 🔴 B3 — Browser acquisition alone will not enforce shared usable guidance

**Unimplemented contract:** the approved HTML preparation, working-instruction/
addition APIs, and final working view are not all implemented. Voice currently
receives complete stored source text through `Projects.sourceText`, not a view
that applies active additions and excludes unresolved targets. Saving review
findings therefore does not itself enforce the confirmed guidance boundary.

**Gate — application owner:** identify shared working-view enforcement and the
preview/voice cutover as prerequisites before claiming unresolved content is
unavailable for guidance. Reuse document/addition/issue helpers; preserve separate
immutable reference access. No URL-specific approval system or blanket new
whole-document review is proposed. This identifies existing-contract work, not
permission to edit the approved PDF design during brainstorming.

**Evidence:** `../layout-aware-patterns/layout_aware_patterns.md:43–71,459–479`;
`assistant/src/server.ts:335–338`; `assistant/src/projects.ts:764–792`;
`assistant/src/documents.ts:48–63,493–502`.

### Other prioritized gaps and shared implementation opportunities

#### 🟡 M1 — Extend narrow evidence seams; keep acquisition policies separate

The contract is shared, but current types are PDF-shaped: manifest modes,
numbered page images, page-based review citations, PDF paths, and publication
payload checks. Web references already require zero PDF pages and null line-page
values. **Proposal:** agree minimal immutable capture identity/state and web
citations, then extend existing preparation/review/publication at those seams.
Do not disguise browser screenshots as PDF source pages, create fake PDF paths,
weaken PDF validators, or introduce a plugin registry or duplicate controller.

| Reuse existing implementation | Necessary extension or qualification |
| --- | --- |
| Immutable references, additions, issues and dependency scopes | Define web omission/capture citations; enforce shared working view. |
| Admission, receipts, replay, hashing, conditional writes and atomic publication | Remove only proven PDF artifact assumptions; preserve uncertain-attempt reconciliation and deletion fences. |
| ModelBudget and bounded advisory loop | Narrow relevance/summary/feedback contract changes, explicit coverage and stop reasons; no unbudgeted second path. |
| Registered private storage and cleanup | Include source-derived feedback and late-write fencing; arbitrary Markdown paths do not inherit ownership. |
| Fake transport, injected clock and MemoryStore | Extend offline failure cases; these cannot verify ACI startup or containment. |
| Worker lifecycle concepts | Keep PDF offline policies strict; truthful browser-specific resources, network policy and runtime observations remain unimplemented. |

**Evidence:** `assistant/src/converter.ts:24–54`;
`assistant/src/assistance.ts:14–31`; `assistant/src/projects.ts:847–873`;
`assistant/src/operations.ts:89–192,451–655`;
`assistant/src/model-budget.ts:37–39,162–169`;
`assistant/tests/sandbox.test.ts:81–115,235–249`.

#### 🟡 M2 — Private Markdown intake needs a deletion-safe lifecycle

**Confirmed:** positive/corrective feedback and model-assisted Markdown improvement
opportunities apply to both converters, for later human review only. **Open —
storage/application owners:** private runtime location, readers, ownership,
retention, size/count bounds, retry identity, save failure, and completion/deletion
behavior. Evidence links, filenames, user observations and expected-behavior prose
can themselves disclose private source content. Register source-derived records
under equivalent write fences/cleanup; test in-flight writes against deletion.

Distinguish observation capture, later human disposition, safe reproduction, and
eventual regression/issue work. Markdown intake defers triage; it does not erase
the approved PDF quality-triage obligation or turn every suspicion into a defect.
Only deliberately source-independent, human-reviewed engineering material should
be considered for survival beyond source deletion. Expired evidence becomes
unavailable, not a reason to retain private copies. No automatic issue publication,
fix, training, deployment, queue, or improvement worker follows from capture.

Keep actual praise, user observations, model suspicion, verified defects,
adaptations, and project corrections distinct. Praise of one section is not
whole-source validation. Acknowledge correction and improvement capture separately.
Decide behavior when model budget/time or storage is unavailable; do not silently
lose supplied feedback or add background retries. Exact fallback remains open.

**Evidence:** `assistant/src/projects.ts:1114–1143,1204–1238`;
`assistant/src/operations.ts:89–160`;
`../layout-aware-patterns/layout_aware_patterns.md:198–204,286–294`.

#### 🟡 M3 — Capture state, review aids and clarification need honest semantics

**Proposal:** define “deterministic” as a bounded versioned software procedure,
not identical live-page results across visits. Record selected state, version,
viewport/locale where relevant, and capture identity; align text and visuals to
one frozen capture where feasible. Conflicting structured/displayed variants,
unstable readiness, unsupported interaction and limit exhaustion need explicit
outcomes. Refresh must not silently overwrite immutable evidence.

Current discrepancy review does not already provide positive feedback, explicit
off-task relevance assessment, or the requested tight summary. **Open — product/
application owners:** evidence supplied, summary producer, spoken/visual modality,
budget/deadline use, and unavailable-review fallback. A summary is a cited review
aid over the full instructions, never replacement guidance or completeness proof.
Disclose capture outcome, reviewed/unreviewed scope, stop reason and unresolved
issues separately; no finding is not approval.

Targeted clarification asks for an actual missing fact/state choice, identifies
affected scope and usable remainder, and permits inspection or leaving the issue
unresolved. “Continue anyway” cannot resolve an unclear reading. Apply attributable
additions only when the answer genuinely resolves it. Distinguish startup failure,
incomplete capture, review unavailable, and uncertain publication; reconcile the
same uncertain attempt rather than automatically repeating acquisition.

**Evidence:** `assistant/src/assistance.ts:4–12,55–68,79–121`;
`assistant/src/preparation.ts:169–205,240–327,576–595`;
`assistant/src/operations.ts:637–643`;
`../layout-aware-patterns/layout_aware_patterns.md:299–303,459–477`.

### Evidence checked

- This session's user messages establish the failing URL, the no-inference
  requirement, the accepted worker design, and the source-trust invariant.
- `assistant/src/sources.ts` currently accepts bounded public HTTPS HTML,
  rejects redirects, removes scripts, and extracts flat body text. Its minimum
  text length is not evidence that all recipe or pattern instructions survived.
- `specs/personal-voice-assistant/concepts_brief.md` describes recipes, knitting,
  and crochet, with source-grounded answers and no invented missing instructions.
- `specs/layout-aware-patterns/concepts_brief.md` describes preserving sections,
  sizes, units, tables, visual evidence, and separate editable working instructions
  for PDFs. Those requirements have not automatically been approved for URLs.
- The later approved `specs/layout-aware-patterns/layout_aware_patterns.md`
  supersedes that earlier brief: working instructions are an immutable reference
  plus attributable active additions, not an independently rewritten document.
  It already includes supported HTML, shared preparation/review, publication,
  model budgets, and targeted clarification. JavaScript rendering extends its
  static HTML acquisition boundary, not the whole product architecture.
- `assistant/converter/README.md` and `assistant/src/sandbox.ts` describe an
  offline PDF boundary and an injected lifecycle contract, not an enabled ACI
  web-rendering adapter.

### Reuse the approved PDF/HTML contracts

Share immutable source evidence, stable section and line references, all-size
and unit preservation, review findings and coverage, additive corrections,
project revisions, source-write fencing, private access, and cleanup semantics.
Reuse existing helpers and orchestration where the contracts genuinely match;
do not force different acquisition or isolation requirements into one worker.

The existing design already establishes these defaults. Do not reopen them as
unanswered product questions without identifying a concrete URL-specific conflict:

- Model review is bounded and advisory, with cited reader impact and explicit
  coverage. It does not rewrite source text or automatically repair instructions.
- Known unresolved passages are withheld from guidance pending clarification;
  unrelated passages remain usable. There is no mandatory whole-document review.
- The model has no tools in the preparation review path. The current proposed
  Azure model, privacy settings, and shared $25 monthly backend model allowance
  apply; support and current prices still require verification before use.
- Preparation shares a 105-second parent deadline, including publication and
  cleanup; the browser request window is 120 seconds. There is one shared
  preparation admission, no durable preparation queue, and independent cleanup.
  Browser startup feasibility must be measured, not hidden by silently extending
  these limits. The PDF worker's 25-second execution limit and resource candidate
  are not established browser requirements.
- Preserve existing APIs and atomically publish complete evidence. Reconcile
  uncertain attempts without automatically repeating work. Completion/deletion
  fences late writes and removes source-derived content.
- Preview and voice share source references, additions, and unresolved issues;
  neither model silence nor a successful conversion certifies correctness.

### URL-specific boundaries still missing

1. **Instruction preservation.** Apply the shared preservation rules to recipe
   ingredient groups, component recipes, notes, and steps as well as pattern
   sizes, charts, abbreviations, and continuations. A successful browser run
   must not be presented as verified completeness.
2. **Interactive state.** Define which displayed serving count, unit system,
   size, tab, and expanded sections are captured. Preserve the chosen state and
   do not combine inconsistent variants. No model should guess missing choices.
3. **Page and link boundaries.** Distinguish loading scripts and page data from
   following links to other instruction pages or downloading a PDF. Decide how
   redirects, print views, embedded frames, and multi-page instructions behave.
   General crawling is not implied by allowing browser subrequests.
4. **Readiness and extraction order.** Browser startup, an HTTP success, and a
   quiet network do not prove that the article is ready. Consider embedded
   structured data and static HTML before browser fallback, but do not assume
   embedded and displayed instructions match. Define explicit failure behavior.
5. **Access boundaries.** The current target is public content. Decide the
   behavior for consent screens, sign-in, subscriptions, bot challenges, and
   pages that require user interaction. Do not silently introduce account
   credentials or challenge bypass into this worker.
6. **Web evidence.** Define the rendered-page equivalent of PDF evidence,
   including capture state, source identity, and essential visuals. The existing
   HTML slice excludes images and subresource fetching; browser support explicitly
   changes acquisition, while image retention needs a deliberate contract.

These are clarification topics, not a requirement to build every capability.

### Task relevance is not the same as a short list of commands

Preserving only imperative sentences would lose ingredients, materials, gauge,
size tables, abbreviations, warnings, and diagrams needed to follow the steps.
Conversely, an advertisement can use human-directed commands. Deterministic
software can use page structure, explicit recipe metadata, and known site
layouts, but cannot promise general semantic separation on arbitrary pages.

Keep three boundaries separate: selecting relevant source content, preserving
that content faithfully, and refusing to treat any source content as operational
authority. A source may legitimately describe a microwave program or link to a
tutorial; its wording alone does not establish that it is an attack. Even
misclassified content must remain unable to authorize assistant actions.

The user expects PDFs to be cleaner than websites. That is a useful expectation
about typical inputs, not evidence that PDFs need fewer trust or completeness
checks. When the importer cannot reliably separate the instructions and necessary
supporting material from unrelated page content, the user requires human review.
Use the shared rule that known unresolved passages are unavailable for guidance
until clarified, while unrelated passages remain usable. The review presentation
must make that distinction visible rather than add a second approval system.
Do not invent meaning, silently drop needed context, or import the whole noisy
page as a success. Deterministic checks cannot guarantee detection of every
omission or misplaced content boundary.

For human review, the user wants a tight summary of the instructions and a
brief explanation of why the import needs review. Recipes and patterns are
usually under ten pages of content in the user's expected workload; this is a
typical size, not an approved hard limit. Avoid requiring a lengthy review
ceremony. A summary is a review aid, not a replacement for the complete extracted
instructions or proof that no content was omitted. Whether review is spoken,
visual, or both remains to be clarified.

Asked what role a model should have in review, the user specified surfacing
material with the highest potential to be off-task or harmful so human attention
is directed to those passages. Keep this advisory review separate from
deterministic rendering and extraction. A model's finding is a reason for human
attention, not proof of harm; absence of findings is not a safety or completeness
guarantee. Review must not silently remove or rewrite source instructions.
Source content must never authorize tool use or changes to assistant rules.
Reuse the existing preparation-side review outside the deterministic workers,
using bounded captured evidence and the existing model budget.

### Feedback applies to both converters

The user also requires model assistance to capture feedback, including positive
feedback, to improve the deterministic parts of both PDF and URL conversion.
This is a cross-converter requirement, not permission to give the PDF worker
internet access or add inference inside either deterministic converter.

Distinguish source text, model-suspected problems, explicit user feedback, and
verified converter defects. Positive feedback records what worked; it is not
proof that every source passage was checked.

When human or model review identifies a possible conversion problem, capture an
improvement opportunity for later human review. The user prefers a simple folder
of Markdown records containing an issue or enhancement summary and improvement
context; no database, issue-management service, or prescribed format is needed.
Include converter/version identity, the observed behavior, expected behavior if
known, and a reference to the affected evidence where useful. Keep model
suspicions, human observations, confirmed defects, and positive feedback distinct.
These record fields are proposals, not a required new schema.

There is no automatic training, converter-code modification, rule update,
deployment, or external issue publication. Later engineering can reproduce a
problem with safe fixtures and evaluate a fix. The existing PDF design requires
quality triage and links actionable gaps to regressions and repository issues;
this shared Markdown backlog is the requested intake for deferred triage, not a
claim that every captured suspicion is already an actionable defect. Harmonize
that wording explicitly during formal design, without changing historical reports.

Choose the folder's runtime storage location and ownership during design. A
folder of Markdown does not imply a source-controlled public directory. Feedback
must preserve private source access and deletion boundaries; link to controlled
evidence rather than automatically copying private pattern text into notes or
GitHub issues. Do not add a queue or automatic improvement agent.

## Goals vs. Non-Goals

### Confirmed goals and constraints

- Support public-page JavaScript rendering without model inference.
- Import the task-relevant human instructions and their necessary supporting
  material, excluding ads, unrelated website filler, and computer-directed
  instructions from the working instructions. The exact selection rules and
  review behavior still need agreement.
- Require human review when the importer cannot reliably separate necessary
  source material from unrelated page content. This does not yet require manual
  review of every import. Present a tight instruction summary and a brief,
  specific reason for review. The model's review role is to surface potentially
  off-task or harmful material for human attention, not to certify the import.
- Use model assistance to capture positive and corrective feedback to improve
  deterministic PDF and URL conversion. Record improvement opportunities as
  Markdown with a summary and context for later human review, not automatic fixes.
- Reuse the approved layout-aware PDF/HTML preparation and review contracts as
  closely as possible; separate only acquisition, evidence representation, and
  worker policies that actually differ.
- Use a fresh separate ACI group for each web request, never reused for private
  PDF processing.
- Give the worker no application managed identity, project storage access,
  private mounts, or private-network connectivity.
- Use only short-lived, exact-object handoff credentials where needed; assume
  compromise could expose their capabilities during their validity.
- Use a pinned image, fixed entry point, non-root execution, no privilege
  escalation, minimal Linux capabilities, and Chromium's browser sandbox.
- Bound requests, output, CPU, memory, and execution time, with independent
  cleanup and no caller-supplied commands.
- Treat URL validation and browser request checks as additional safeguards,
  not containment after compromise. An external destination allowlist is not
  the chosen primary security boundary.
- Treat extracted content as untrusted throughout the system. It must never
  authorize tools, permission changes, or overrides of assistant instructions.

### Boundaries not yet decided

- Text-only versus preservation of essential visual and layout evidence.
- Generic extraction versus explicitly supported sites or page shapes.
- How the concise review summary and focused feedback capture fit the shared
  preview and voice interface.
- Private runtime storage and lifecycle of the shared Markdown improvement folder.
- Linked instruction pages, PDF downloads, interactive choices, and refreshes.
- Required user-visible review and the handling of incomplete instructions.

## Alternatives Weighed

- **Give the PDF worker internet access:** not selected. Public-web execution
  must remain separate from workers holding private PDFs.
- **Require an external destination allowlist:** not selected as the primary
  boundary. The accepted direction limits authority and job lifetime while
  accepting residual outbound-traffic risk for public-web workers.
- **Extract embedded page data without Chromium:** still under consideration
  as a simpler path where complete instruction data can be identified.
- **Static extraction with browser fallback:** proposed, not yet approved as
  the extraction strategy.

## Key Decisions & Staging for Next Steps

Extend the approved PDF/HTML preparation design rather than create a separate
review or instruction-management system. Focus further review on browser
acquisition, noisy-page selection, evidence compatibility, and the shared
Markdown improvement backlog. Preserve accepted isolation and common lifecycle
choices unless concrete feasibility evidence requires an owner decision.

Readiness was explicitly confirmed and the six-lens brainstorm is complete;
do not repeat that authorization ceremony. Findings and related artifacts remain
in this folder. Staging below is proposed design work, not authorization to edit
production code or the existing PDF design:

1. **Product owner:** select the smallest supported page/state/visual profile and
   unsupported outcomes; decide omission scoping and concise clarification/review
   presentation. Do not assume the motivating page is already supported.
2. **Application owner:** identify existing working-view prerequisites and narrow
   evidence/review/publication changes. Keep PDF validators and acquisition
   isolation intact; define compatibility tests rather than a new framework.
3. **Storage owner:** settle private Markdown ownership, retention, deletion,
   source-free dispositions, limits, and budget/save-failure behavior for both
   converters. Keep intake separate from project correction and later triage.
4. **Technical lead:** specify offline fixture cases for missing ingredient groups,
   component recipes/continuations, diagrams, ambiguous candidates, inconsistent
   servings/units, legitimate equipment-programming text, partial/skipped review,
   timeout, uncertain publication, late ACI creation and feedback/deletion races.
   No such tests or production changes were performed by this brainstorm.
5. **Infrastructure owner, separately authorized later:** verify actual browser
   control support and end-to-end cold-start feasibility, including slow/failing
   paths and independent cleanup. Return conflicts to the owner without silently
   changing approved limits or isolation choices.

This file is a concept brief, not an implementation plan, verified containment
claim, guarantee of source completeness, or approval to provision infrastructure.
