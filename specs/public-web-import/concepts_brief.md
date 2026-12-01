# Public Webpage Import — Working Concept

**Author:** @scooley

**Date:** 2026-11-28

**Status:** Clarification in progress. No Goldfish review has been authorized or run.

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

Before delegation, present a short working hypothesis and obtain explicit
readiness confirmation. Subsequent Goldfish findings and related artifacts
belong in this folder. This file is not an implementation plan, a security
verification, or approval to provision infrastructure.
