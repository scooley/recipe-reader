# Local PDF Converter Comparison

* **Date:** 2026-11-24
* **Community comparison completed:** 2026-11-27
* **Status:** Retain heuristic PyMuPDF as the tested baseline; layout accuracy
  and licensing remain release gates
* **Related design:** [Approved layout-aware PDF design](./layout_aware_patterns.md)

## Scope and method

On 2026-11-24, converted the user's four-page `liya_top.pdf` locally, without generative model
assistance. Compared the Markdown and exported visuals against original-page
renders, with particular attention to pages 2-4. The source PDF was not changed
or added to the repository. No hosted document or LLM API was invoked by the
evaluation code. Package and Docling model downloads were needed for setup.

Source SHA-256:
`4ccdc0662b8c48f6c6180b5d2044f60310254da7bca53e43fe3a4f9b728ad454`.

Ran CPU conversion on an ARM64 Mac with 24 GiB RAM and Python 3.12.16. Requested
two threads through environment settings and Docling's CPU accelerator options;
this is not a two-vCPU Azure benchmark. Ran candidates sequentially to avoid
direct contention. Model-based layout is different from generative language
model assistance. Docling's optional picture-description and chart-understanding
features were disabled, but its standard document models were used for layout
and tables.

| Configuration | Versions and settings |
| --- | --- |
| Docling | `docling==2.150.1`, `docling-core==2.107.1`, `docling-ibm-models==4.0.4`; standard PDF pipeline, CPU, OCR off, table structure on; remote services and external plugins disabled; picture description, chart extraction, code and formula enrichment off. Page/picture rendering at 150 DPI equivalent. |
| PyMuPDF default layout | `pymupdf==2.1`, `pymupdf4llm==2.1`, `pymupdf-layout==2.1`; default layout enabled, OCR off, page chunks and image export on, 150 DPI. |
| PyMuPDF heuristic layout | Same package versions, using the supported `pymupdf4llm.use_layout(False)` configuration; page chunks and image export on, 150 DPI. Uses the non-layout-model extraction path, without OCR. |

The third configuration was added after the default PyMuPDF layout interleaved
columns. It materially changes the result; judging PyMuPDF solely by the default
would miss a viable lower-memory extraction path. This was bounded configuration
testing, not an exhaustive converter tuning exercise.

## Swamp community comparison: 2026-11-27

Both extensions were installed in a separate local session repository, not the
application repository. Their published source matched the repository source
inspected before execution. The original four-page sample and seven synthetic
PDFs were each assessed twice with both extensions and the current offline
PyMuPDF worker. The original PDF and evaluation copy retained their original
SHA-256 after the runs. Docling and default-layout PyMuPDF were not rerun; their
results below remain the dated 2026-11-24 comparison.

Package/native-binary downloads were completed before conversion. All conversion
processes and their children ran under a macOS `sandbox-exec` network-denial
policy; a socket probe confirmed denial. npm was additionally configured
offline. No PDF was uploaded, no hosted conversion or model API was used, and
no application dependency or production configuration changed. This local
network restriction is not verification of the production Azure sandbox.

| Candidate | Tested package and parser | Execution path |
| --- | --- | --- |
| [`@tagur/pdf`](https://github.com/tagur87/swamp-extensions) | Extension `2026.10.22.1`, behavior `2026.09.29.1`; `unpdf@0.12.1` wrapping PDF.js. | Swamp `extract_batch`; local text/metadata extraction with merged pages, followed by line-based Markdown heuristics. |
| [`@webframp/anydoc-ingest`](https://github.com/webframp/swamp-extensions) | Extension/behavior `2026.11.03.1`; `@firecrawl/anydoc@0.1.8`. | Swamp `ingest`, forced on both runs; invokes the local anydoc native converter through cached `npx`. No Firecrawl API key or hosted service was needed. |
| Current PyMuPDF worker | `pymupdf==2.1`, `pymupdf4llm==2.1`, heuristic mode. | Existing `worker.convert`, including its rotation workaround, raw evidence, hashes, and full-page PNG generation. This is not unmodified `to_markdown`. |

### Measured fidelity and failure behavior

| Check | `@tagur/pdf` | `@webframp/anydoc-ingest` | Current PyMuPDF worker |
| --- | --- | --- | --- |
| Original sample: Back rows, Front/left-shoulder continuation/right-shoulder order, neck-band continuation | Passes all three checks. | Fails all three: interleaves columns and moves continuation text before its section. | Passes all three checks. |
| Original sample: eight-value numeric slash sequences | 24/24 occurrences retained; no extras. | 24/24 retained; no extras, despite incorrect instruction order. | 24/24 retained; no extras. |
| Original sample: measurement values and row order | All 64 values/eight rows match; both unit labels survive in flattened text. | All 64 values/eight rows match in separate unit tables; first data rows become Markdown headers. | All 64 values/eight rows match; both unit labels survive as plain text. |
| Original sample: hyperlink destinations in Markdown | 0/3 retained. | 0/3 retained; underlined labels are not links. | 3/3 retained. |
| Exported visual/page evidence | No images, page geometry, or positioned line/link evidence in the document resource. | No images, page geometry, or positioned line/link evidence in the document resource. | Four full-page PNGs; decoded pixels match direct original-page renders at 150 DPI on all four pages. Raw positioned evidence retained. |
| Existing synthetic columns/continuation fixture | Correct marker order, but prose flattened into one paragraph. | Incorrect marker order; column continuations interleave. | Correct marker order. |
| New short, aligned two-column fixture | Row-wise, not intended column-major order. | Becomes a row-wise Markdown table, not intended serial instruction order. | Row-wise, not intended column-major order. |
| Synthetic page rotation: 0, 90, 180, 270 degrees | Text retained at 4/4 rotations. | Text retained at 4/4 rotations. | Text retained at 4/4 rotations using the existing workaround. |
| Image-only PDF | Writes empty Markdown as a successful document, without an extraction error. | Writes an explicit OCR-required error; status records six conversions and one failure. Swamp method exit status is still success. | Explicit `unsupported_scan`; no successful manifest published. |
| Repeatability | All tested Markdown outputs identical across two runs. | Same. | Same. |

The new fixture contains independent Alpha/Beta instruction columns at x=40 and
x=330 on a 612-point-wide page, with four aligned text lines at y=70/92/114/136.
Content-stream insertion alternates left/right lines. Its intended reading order
is the entire Alpha section followed by Beta. All three retain the markers, but
none serializes that intended order; anydoc preserves the two-column adjacency
as a table instead. This exposes an additional layout limitation in the current
worker, not proof that either community extension is uniquely deficient. It is
not claimed as an exact reproduction of the original default-layout defect.

The sequence and measurement checks establish numeric preservation, not correct
instruction association or complete extraction. In particular, anydoc passes
those numeric checks while failing the original sample's reading-order checks.

### Local timing and deployment fit

| Candidate | Original sample, run 1 / run 2 | Measurement boundary |
| --- | --- | --- |
| `@tagur/pdf` | 0.549 / 0.544 s | Cached Swamp command, including startup and resource writes; no image rendering. |
| `@webframp/anydoc-ingest` | 0.834 / 0.856 s | Cached Swamp command, including native-launch and resource writes; no image rendering. |
| Current PyMuPDF worker | 0.630 / 0.610 s | Python imports, extraction, full-page rendering, and artifact writes; excludes Python process startup. |

These are different boundaries and outputs, not a fair extraction-speed ranking.
The current worker peaked at 116.8/115.2 MiB process RSS; community parser RSS
was not measured, so no comparative memory conclusion is supported. Download
time and subsequent Swamp data-query/export time are excluded. This remains a
small cached local test, not an Azure benchmark or a resource-limit guarantee.

The registry declares MIT for `@tagur/pdf` and Apache-2.0 for
`@webframp/anydoc-ingest`; npm declares MIT for `unpdf@0.12.1` and
`@firecrawl/anydoc@0.1.8`. This is metadata inspection, not complete transitive
license clearance. The unpdf path is worth retaining as an alternative if
PyMuPDF's licensing cannot be resolved, but it is not currently a drop-in
replacement for the required artifact/evidence contract.

Both Swamp wrappers persist document resources with lifetime `infinite`, including
source paths and conversion content; anydoc also records content hashes. That is
ingestion behavior, not the stateless isolated converter boundary required by the
[approved design](./layout_aware_patterns.md). Neither wrapper itself supplies
the required sandbox lifecycle, bounded artifact transport, or source/snapshot
cleanup. Missing wrapper outputs are not proof that the underlying PDF.js or
anydoc libraries cannot be extended; distinguish extraction work from adapter
and lifecycle work before deciding on reuse.

**Recommendation:** retain explicitly configured heuristic PyMuPDF as the best
tested baseline for this sample and the current evidence contract. Anydoc's
measured reading-order failures rule out replacing that baseline with its tested
configuration. Tagur/unpdf is credible for text-only ingestion, but its flattened
structure, missing links/visual evidence, and empty-success scan behavior would
need additional work. Do not equate this recommendation with general complex-PDF
correctness: the new column-order failure, existing rotation workaround, broader
sample coverage, licensing, and production isolation remain unresolved gates.

## Original comparison: output findings

| Requirement | Docling | PyMuPDF default layout | PyMuPDF heuristic layout |
| --- | --- | --- | --- |
| Page-2 instruction order | Preserves Back, Front/left shoulder, then right shoulder; left-shoulder continuation follows in the right column. | Interleaves columns. A row from the left-shoulder continuation appears inside Back; right-shoulder heading appears before Front. | Preserves the main column and shoulder order. |
| Page-3 neck-band continuation | Places the right-column continuation after Neck band. | Places that continuation near the beginning of page 3, before Body and Neck band. | Places the continuation after Neck band. |
| Section structure | Many useful Markdown headings, but Yarn and Gauge remain paragraph labels. Some stitch totals become false headings. | Several useful headings, but ordering errors undermine their meaning; some totals also become headings. | Major section labels are bold text rather than Markdown headings. More section normalization is needed. |
| Size information | Retains the ordered size list and all 24 eight-value numeric slash-sequence occurrences checked. | Same numeric preservation, despite incorrect instruction order. | Same numeric preservation. |
| Measurements | All 64 numeric values and their row order match the source. Combines the two unit tables into one Markdown table, inserting the imperial heading as a repeated cell row; the first measurement row becomes the Markdown header. | Same numeric preservation, but merges the unit tables and embeds pieces of the imperial heading inside a metric row. | Preserves both unit headings and all rows as plain text, not Markdown tables. |
| Glossary links | Retains all 3 distinct original destinations. | Extracts underlined labels but loses all 3 destinations from the Markdown. | Retains all 3 destinations; one wrapped label becomes two links to the same destination. |
| Annotated measurement image | Exported composite preserves arrows, ellipses, and a-d labels on visual inspection. | Exported composite also preserves those overlays. | Includes a full composite, but also exports an extra cropped duplicate missing the top context. |
| Page furniture and attribution | Repeats designer attribution on page 1; retains a footer inside the left-shoulder continuation. | Retains page numbers and copyright footers in the instruction stream. | Retains page furniture and extra line breaks in the instruction stream. |

The eight-value sequence checks are content-preservation checks, not proof of
correct association or completeness. All configurations passed those checks,
including the configuration with incorrect instruction order. Measurement
values were also compared row-by-row against the original PDF's positioned text;
that does not fix a converter's damaged unit structure.

All configurations returned repeatable Markdown across two conversions after
normalizing local image paths. Docling and default PyMuPDF were also rerun in a
fresh process with downloaded weights cached; their text remained unchanged
after image-path normalization. Repeatability is not correctness.

## Original comparison: local performance

The first two rows below use a fresh process with dependencies and model weights
already available. The heuristic path needs no additional layout-model download.
First-output time includes measured imports/setup plus conversion and Markdown/
JSON export. Warm conversion is a second conversion with the same converter
process. Peak RSS is the process high-water mark across both runs and exports;
PyMuPDF runs also rendered reference pages afterward. These are small-sample
measurements, not percentiles or container resource guarantees.

| Configuration | First output, cached setup | Warm conversion and export | Peak process RSS |
| --- | --- | --- | --- |
| Docling | 8.71 s | 3.02 s | 2293 MiB |
| PyMuPDF default layout | 0.75 s | 0.42 s | 457 MiB |
| PyMuPDF heuristic layout | 0.39 s | 0.31 s | 117 MiB |

Docling's initial process, including first-use model setup/downloads, took about
28.0 seconds to its first output and peaked at 2618 MiB over the two runs.
Dependency installation time is excluded. Production should not depend on
downloading model weights during an upload; image construction and caching must
be evaluated once the converter is selected.

Both viable extraction paths were within the approximate one-minute target on
this machine. This does not establish Azure upload, replica cold-start,
sidecar-startup, model-assistance, persistence, or preview latency. Docling's
measured process alone exceeded the current entire Container App's 1 GiB memory
allocation. Its selected sidecar deployment therefore needs separate resource
measurements and cost sizing; current settings cannot be assumed adequate.

## Cost, licensing, and remaining work

* No Azure inference or other paid conversion service was used in this test.
  Local timings cannot establish a monthly Azure bill or prove an assistance
  budget is sufficient. The design now uses a shared $25 monthly model budget
  rather than the earlier $0.10 per-stage allowance.
* Installed Docling, Docling Core, and Docling IBM Models packages declare MIT.
  Individual downloaded model licenses and the final dependency set still need
  deployment review; package licensing alone is not model-license clearance.
* Installed PyMuPDF declares dual AGPL-3.0/Artifex commercial licensing. Review
  the applicable obligations or commercial terms before choosing it for the
  service. No commercial price was obtained, and Azure-credit coverage for any
  license must not be assumed.
* Docling offers more structure here, with a larger runtime/memory footprint and
  remaining heading, attribution, and unit-table cleanup.
* Heuristic PyMuPDF preserves the main instruction flow with much lower measured
  memory, but needs section/table normalization, duplicate-image handling, and a
  resolved licensing path. Its behavior must be pinned explicitly rather than
  rely on the current default layout mode.
* Default PyMuPDF layout, as tested, does not meet the representative reading-order
  requirement. This finding applies to the tested version/configuration and
  document, not every PyMuPDF mode or PDF.
* Neither raw output is ready to publish unchanged as the final working
  instructions. Keep faithful full-page evidence whichever converter is chosen.
  More sample patterns are needed before claiming support for the entire layout
  class. No selected Azure model or production deployment was evaluated.

## Inspect the actual outputs

Full transformations, diagrams, diagnostics, dependency versions, and scratch
scripts are private local session artifacts, not tracked repository files. A
fresh clone cannot reproduce their links without obtaining the sample and
rerunning the evaluation. The report intentionally does not embed the pattern's
instructions or images.

* [Docling Markdown](/Users/scooley/.copilot/session-state/75d09f7a-8760-4054-9bff-8a3c78bbf440/files/pdf-comparison/docling/run-1/instructions.md)
* [PyMuPDF default-layout Markdown](/Users/scooley/.copilot/session-state/75d09f7a-8760-4054-9bff-8a3c78bbf440/files/pdf-comparison/pymupdf/run-1/instructions.md)
* [PyMuPDF heuristic-layout Markdown](/Users/scooley/.copilot/session-state/75d09f7a-8760-4054-9bff-8a3c78bbf440/files/pdf-comparison/pymupdf-legacy/run-1/instructions.md)
* [Private evaluation directory](/Users/scooley/.copilot/session-state/75d09f7a-8760-4054-9bff-8a3c78bbf440/files/pdf-comparison/)

The evaluation directory contains `compare.py`, `audit.py`, `audit.json`,
`requirements-resolved.txt`, original-page renders, and per-configuration
`metrics.json` files. Dependencies came through the Microsoft package feed proxy
specified by the owner after direct PyPI artifact downloads failed. One initial
heuristic-run export failed because the scratch harness did not serialize
rectangle objects; that harness bug was fixed and both successful runs repeated.
It was not a converter fidelity failure.

The community follow-up's scripts, fixtures, raw resource exports, Markdown,
per-run metrics, and machine-readable audit are also private local artifacts:
[community comparison directory](/Users/scooley/.copilot/session-state/f5f85563-d993-4385-ab08-3924b4c120d9/files/community-pdf-assessment/).
`prepare_cases.py` reuses the existing converter regression fixtures and adds the
aligned-column and rotation cases; `run_community.py` invokes the actual Swamp
methods and reads results with `swamp data query`; `run_baseline.py` calls the
current worker; `audit_results.py` writes `audit.json`. Swamp reports and anydoc's
per-document error/status were inspected rather than treating a successful
method exit as proof that every PDF converted. These artifacts are not available
from a fresh clone and no private source text or images are embedded here.

## Owner decision

After reviewing the output and the model-reader versus human-reader trade-off,
the owner selected explicitly configured heuristic PyMuPDF. The selection keeps
licensing resolution and downstream accuracy checks as release gates. Docling's
richer structure did not demonstrate better downstream answers in this
evaluation, because no downstream question-answering comparison was run.

This is a baseline selection, not approval of unmodified converter output,
Azure resource sizing, a commercial license purchase, or production readiness.
No hybrid of both converters has been selected. The
[approved design](./layout_aware_patterns.md) records the chosen mode and
remaining gates. The 2026-11-27 community follow-up supports retaining that
baseline, with the additional column-order limitation documented above.
