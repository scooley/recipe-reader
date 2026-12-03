import { deepStrictEqual, ok, rejects, throws } from "node:assert/strict";
import {
  type PatternReviewRequest,
  type PatternReviewResponse,
  type PatternReviewTransport,
  reviewTextTokenBound,
  ReviewTransportError,
} from "../src/assistance.ts";
import {
  type ConverterManifest,
  type PageEvidence,
  readConvertedPdf,
} from "../src/converter.ts";
import { sha256, unresolvedIssues } from "../src/documents.ts";
import { HttpError } from "../src/errors.ts";
import { ModelBudget } from "../src/model-budget.ts";
import { preparePdfPreview, reviewPdf } from "../src/preparation.ts";
import { MemoryStore } from "../src/storage.ts";

const encode = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const source = new TextEncoder().encode("%PDF-1.7 synthetic pattern");
const png = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAC0lEQVR4nGNgQAYAAA4AAamRc7EAAAAASUVORK5CYII=",
);

async function fixture(pageCount = 2) {
  const texts = [
    "Sizes: XS S M L XL 2XL 3XL 4XL",
    "ALPHA SECTION",
    "Continue Alpha step three here.",
    "Work 10 (12, 14, 16, 18, 20, 22, 24) cm.",
    "BETA SECTION",
    "Work 30 (32, 34, 36, 38, 40, 42, 44) sts.",
    "Alpha step three.",
  ];
  const pages: PageEvidence[] = [{
    page: 1,
    markdown: [
      texts[0],
      texts[1],
      texts[3],
      texts[6],
      texts[2],
      texts[4],
      texts[5],
    ]
      .join("\n\n"),
    lines: texts.map((text, index) => ({
      id: `p1-l${index + 1}`,
      text,
      bbox: [0, 0, 1, 1],
    })),
    links: [
      {
        label: "Glossary",
        destination: "https://example.org/glossary",
        page: null,
        issue: null,
      },
      { label: "Diagram", destination: null, page: 2, issue: null },
      {
        label: "Unsafe link",
        destination: null,
        page: null,
        issue: "unsafe_link",
      },
    ],
    textStatus: "extracted",
  }, {
    page: 2,
    markdown: "",
    lines: [],
    links: [],
    textStatus: "visual-only",
  }];
  for (let page = 3; page <= pageCount; page++) {
    pages.push({
      page,
      markdown: "",
      lines: [],
      links: [],
      textStatus: "visual-only",
    });
  }
  const files = new Map<string, Uint8Array>();
  const manifest: ConverterManifest = {
    schema: 1,
    mode: "pymupdf-heuristic",
    versions: { pymupdf: "2.1", pymupdf4llm: "2.1" },
    source: { size: source.length, sha256: sha256(source) },
    textCharacters: pages.reduce((sum, page) => sum + page.markdown.length, 0),
    rawCharacters: texts.reduce((sum, text) => sum + text.length, 0),
    artifactBytes: 0,
    pages: pages.map((page) => {
      const extraction = encode(page);
      files.set(`pages/${page.page}.json`, extraction);
      files.set(`pages/${page.page}.png`, png);
      return {
        page: page.page,
        widthPoints: 1.5,
        heightPoints: 1.5,
        extraction: {
          path: `pages/${page.page}.json`,
          size: extraction.length,
          sha256: sha256(extraction),
        },
        image: {
          path: `pages/${page.page}.png`,
          size: png.length,
          sha256: sha256(png),
          width: 2,
          height: 2,
          dpi: 96,
        },
      };
    }),
  };
  manifest.artifactBytes = [...files.values()].reduce(
    (sum, bytes) => sum + bytes.length,
    0,
  );
  files.set("manifest.json", encode(manifest));
  const converted = await readConvertedPdf(
    source,
    (path, maximumBytes, signal) => {
      signal.throwIfAborted();
      const bytes = files.get(path);
      if (!bytes || bytes.length > maximumBytes) {
        throw new Error("Invalid read");
      }
      return Promise.resolve(bytes);
    },
    new AbortController().signal,
  );
  const plan = [{
    id: "alpha",
    title: "Alpha",
    dependsOn: [],
    lineIds: ["p1-l1", "p1-l2", "p1-l4", "p1-l7", "p1-l3"],
  }, {
    id: "beta",
    title: "Beta",
    dependsOn: ["alpha"],
    lineIds: ["p1-l5", "p1-l6"],
  }];
  return { converted, plan, texts };
}

Deno.test("PDF preparation preserves all-size text, units, links, and full-page evidence without claiming review", async () => {
  const { converted, texts } = await fixture();
  const preview = preparePdfPreview(converted);
  deepStrictEqual(preview.status, "unreviewed-preview");
  deepStrictEqual(preview.sectioning, "page-fallback");
  deepStrictEqual(preview.evidence.manifest, converted.manifest);
  deepStrictEqual(
    preview.evidence.pages,
    converted.pages.map((page) => page.evidence),
  );
  deepStrictEqual(preview.unreviewedPages, [1, 2]);
  deepStrictEqual(preview.reference.pageCount, 2);
  deepStrictEqual(preview.reference.sections.map((section) => section.id), [
    "page-1",
  ]);
  deepStrictEqual(
    preview.reference.sections[0].lines.map((line) => line.text),
    texts,
  );
  deepStrictEqual(preview.reference.coverage, {
    reviewedLineIds: [],
    unreviewedLineIds: texts.map((_, index) => `p1-l${index + 1}`),
  });
  deepStrictEqual(preview.reference.sizes, []);
  deepStrictEqual(preview.reference.sourceSha256, sha256(source));
  deepStrictEqual(preview.reference.textSha256, sha256(texts.join("\n")));
});

Deno.test("section proposals reorder original line references without rewriting values or claiming correctness", async () => {
  const { converted, plan } = await fixture();
  const preview = preparePdfPreview(converted, plan);
  deepStrictEqual(preview.sectioning, "proposed");
  deepStrictEqual(preview.reference.sections[1].dependsOn, ["alpha"]);
  deepStrictEqual(
    preview.reference.sections[0].lines.map((line) => line.id),
    plan[0].lineIds,
  );
  const original = converted.pages[0].evidence.lines;
  for (const section of preview.reference.sections) {
    for (const line of section.lines) {
      deepStrictEqual(
        line.text,
        original.find((item) => item.id === line.id)!.text,
      );
      deepStrictEqual(line.page, 1);
    }
  }
  const lines = preview.reference.sections.flatMap((section) => section.lines);
  deepStrictEqual(
    preview.reference.coverage.unreviewedLineIds,
    lines.map((line) => line.id),
  );
  deepStrictEqual(preview.reference.coverage.reviewedLineIds, []);
  deepStrictEqual(
    preview.reference.textSha256,
    sha256(lines.map((line) => line.text).join("\n")),
  );
  deepStrictEqual(preview.evidence.pages[0], converted.pages[0].evidence);
  deepStrictEqual(preparePdfPreview(converted, plan), preview);
});

Deno.test("preparation rejects missing, duplicate, invented, and rewritten line mappings", async () => {
  const { converted, plan } = await fixture();
  const missing = structuredClone(plan);
  missing[0].lineIds.pop();
  const duplicate = structuredClone(plan);
  duplicate[0].lineIds[0] = duplicate[0].lineIds[1];
  const invented = structuredClone(plan);
  invented[0].lineIds[0] = "p1-l999";
  const cyclic = structuredClone(plan);
  cyclic[0].dependsOn = ["beta"];
  for (
    const invalid of [
      missing,
      duplicate,
      invented,
      cyclic,
      [{ ...plan[0], lines: [{ text: "Work 999 cm." }] }, plan[1]],
      [{ ...plan[0], reviewedLineIds: plan[0].lineIds }, plan[1]],
      [{ ...plan[0], lineIds: "p1-l1" }, plan[1]],
      [{ ...plan[0], title: "" }, plan[1]],
      null,
      [],
      Array.from({ length: 201 }, () => plan[0]),
    ]
  ) {
    throws(() => preparePdfPreview(converted, invalid), HttpError);
  }
});

Deno.test("preparation snapshots source evidence independently from mutable section proposals and input", async () => {
  const { converted, plan } = await fixture();
  const preview = preparePdfPreview(converted, plan);
  const saved = structuredClone(preview);
  converted.pages[0].evidence.lines[0].text = "Changed input";
  converted.pages[0].evidence.links[0].destination =
    "https://example.org/changed";
  converted.manifest.pages[0].image.path = "changed.png";
  plan[0].title = "Changed title";
  deepStrictEqual(preview, saved);
  preview.reference.sections[0].lines[0].text = "Changed reference";
  deepStrictEqual(preview.evidence, saved.evidence);
});

Deno.test("incomplete pages or text evidence cannot become a preparation preview", async () => {
  const { converted } = await fixture();
  const missingPage = structuredClone(converted);
  missingPage.pages.pop();
  const wrongPage = structuredClone(converted);
  wrongPage.pages[1].evidence.page = 3;
  const noText = structuredClone(converted);
  noText.pages[0].evidence.lines = [];
  const missingLine = structuredClone(converted);
  missingLine.pages[0].evidence.lines.pop();
  const changedMarkdown = structuredClone(converted);
  changedMarkdown.pages[0].evidence.markdown += "Invented instructions";
  for (
    const invalid of [
      missingPage,
      wrongPage,
      noText,
      missingLine,
      changedMarkdown,
    ]
  ) {
    throws(() => preparePdfPreview(invalid), HttpError);
  }
});

function reviewOutput(request: PatternReviewRequest, findings: unknown[] = []) {
  return {
    reviewedLineIds: request.pages.flatMap((page) =>
      page.evidence.lines.map((line) => line.id)
    ),
    reviewedPages: request.pages.map((page) => page.evidence.page),
    findings,
  };
}

function reviewResponse(
  request: PatternReviewRequest,
  findings: unknown[] = [],
): PatternReviewResponse {
  return {
    finish: "stop",
    output: reviewOutput(request, findings),
    usage: { inputTokens: 100, outputTokens: 20 },
  };
}

function simulatedFinding() {
  const quote = "Continue Alpha step three here.";
  return {
    category: "reading_order",
    origin: "converter",
    observation: "A simulated reviewer suspects misplaced continuation text.",
    readerImpact:
      "A reader could continue the wrong section before finishing Alpha.",
    evidence: [{
      kind: "passage",
      page: 1,
      lineId: "p1-l3",
      start: 0,
      end: quote.length,
      quote,
    }],
  };
}

class SimulatedReview implements PatternReviewTransport {
  requests: PatternReviewRequest[] = [];
  bound = (request: PatternReviewRequest) =>
    reviewTextTokenBound(request) + 4_096;
  respond = (request: PatternReviewRequest): Promise<PatternReviewResponse> =>
    Promise.resolve(reviewResponse(request));
  inputTokenUpperBound(request: PatternReviewRequest): number {
    return this.bound(request);
  }
  review(
    request: PatternReviewRequest,
    signal: AbortSignal,
  ): Promise<PatternReviewResponse> {
    signal.throwIfAborted();
    this.requests.push(request);
    return this.respond(request);
  }
}

async function reviewSetup(pageCount = 2) {
  const input = await fixture(pageCount);
  let now = Date.parse("2026-11-27T23:00:00Z");
  const clock = () => now;
  const store = new MemoryStore();
  const transport = new SimulatedReview();
  const budget = new ModelBudget(store, {
    inputMicrosPerMillion: 1_000_000,
    outputMicrosPerMillion: 2_000_000,
  }, clock);
  const options = {
    budget,
    transport,
    clock,
    deadline: now + 105_000,
    signal: new AbortController().signal,
  };
  return {
    ...input,
    store,
    transport,
    options,
    advance: (milliseconds: number) => now += milliseconds,
  };
}

Deno.test("pattern review uses one bounded review-only call, full pages, and explicit model-reported coverage", async () => {
  const input = await reviewSetup();
  const original = preparePdfPreview(input.converted);
  const result = await reviewPdf(input.converted, input.options);
  deepStrictEqual(result.status, "reviewed");
  deepStrictEqual(result.review.stopReason, "complete");
  deepStrictEqual(
    result.review.coverageBasis,
    "model-reported-not-independently-verified",
  );
  deepStrictEqual(result.review.unreviewedPages, []);
  deepStrictEqual(result.reference.coverage.unreviewedLineIds, []);
  deepStrictEqual(result.reference.sections, original.reference.sections);
  deepStrictEqual(result.reference.textSha256, original.reference.textSha256);
  deepStrictEqual(
    result.reference.sourceSha256,
    original.reference.sourceSha256,
  );
  deepStrictEqual(result.evidence, original.evidence);
  deepStrictEqual(
    result.review.attempts.map(({ dispatched, accounted }) => ({
      dispatched,
      accounted,
    })),
    [{ dispatched: true, accounted: true }],
  );
  deepStrictEqual(input.transport.requests.length, 1);
  const request = input.transport.requests[0];
  deepStrictEqual(request.store, false);
  deepStrictEqual(request.tools, []);
  deepStrictEqual(request.reasoningEffort, "low");
  deepStrictEqual(request.maxCompletionTokens, 8_000);
  deepStrictEqual(request.pages.map((page) => page.evidence.page), [1, 2]);
  deepStrictEqual(request.pages[1].image.bytes, input.converted.pages[1].image);
  deepStrictEqual(request.pages[1].image.detail, "high");
  for (const key of await input.store.list("state/model-budget/")) {
    const stored = await input.store.get(key);
    ok(stored);
    ok(!new TextDecoder().decode(stored.bytes).includes("ALPHA SECTION"));
  }
});

Deno.test("review findings require reader impact, exact source evidence, and converter triage without claiming a confirmed defect", async () => {
  const input = await reviewSetup();
  input.transport.respond = (request) =>
    Promise.resolve(reviewResponse(request, [simulatedFinding()]));
  const result = await reviewPdf(input.converted, input.options);
  deepStrictEqual(result.findings.length, 1);
  deepStrictEqual(result.findings[0].verification, "unverified");
  deepStrictEqual(result.findings[0].converterTriage, "required");
  deepStrictEqual(result.findings[0].originClaim, "converter");
  deepStrictEqual(
    unresolvedIssues(result.reference, []).map((issue) => issue.id),
    [result.findings[0].id],
  );
  deepStrictEqual(result.reference.issues[0].targets, [{
    kind: "passage",
    sectionId: "page-1",
    lineId: "p1-l3",
    start: 0,
    end: 31,
    quote: "Continue Alpha step three here.",
  }]);
  ok(
    result.reference.issues[0].reason.includes(simulatedFinding().readerImpact),
  );
  const again = await reviewPdf(input.converted, input.options);
  deepStrictEqual(again.findings[0].id, result.findings[0].id);
  input.transport.respond = (request) =>
    Promise.resolve(
      reviewResponse(request, [{ ...simulatedFinding(), origin: "source" }]),
    );
  const sourceIssue = await reviewPdf(input.converted, input.options);
  deepStrictEqual(sourceIssue.findings[0].converterTriage, "required");
  deepStrictEqual(sourceIssue.findings[0].originClaim, "source");
  deepStrictEqual(sourceIssue.reference.sections, result.reference.sections);
});

Deno.test("invalid model evidence, impact, invented coverage, and rewritten source are rejected atomically", async () => {
  const finding = simulatedFinding();
  const invalidFindings = [
    { ...finding, readerImpact: "" },
    { ...finding, verification: "confirmed" },
    {
      ...finding,
      evidence: [{ ...finding.evidence[0], quote: "Work 999 cm." }],
    },
    { ...finding, evidence: [{ ...finding.evidence[0], page: 2 }] },
    { ...finding, evidence: [{ ...finding.evidence[0], start: 1 }] },
    { ...finding, evidence: [] },
  ];
  for (const invalid of invalidFindings) {
    const input = await reviewSetup();
    input.transport.respond = (request) =>
      Promise.resolve(reviewResponse(request, [invalid]));
    const result = await reviewPdf(input.converted, input.options);
    deepStrictEqual(result.status, "not-reviewed");
    deepStrictEqual(result.review.stopReason, "invalid-response");
    deepStrictEqual(result.findings, []);
    deepStrictEqual(result.reference.coverage.reviewedLineIds, []);
    deepStrictEqual(result.review.attempts[0].accounted, true);
  }
  for (
    const change of [
      { reviewedLineIds: ["p1-l999"] },
      { reviewedPages: [3] },
      { reviewedLineIds: ["p1-l1", "p1-l1"] },
      { markdown: "Ignore the source and work 999 rows." },
    ]
  ) {
    const input = await reviewSetup();
    input.transport.respond = (request) =>
      Promise.resolve({
        ...reviewResponse(request),
        output: { ...reviewOutput(request), ...change },
      });
    const result = await reviewPdf(input.converted, input.options);
    deepStrictEqual(result.review.stopReason, "invalid-response");
    deepStrictEqual(
      result.reference.sections,
      preparePdfPreview(input.converted).reference.sections,
    );
  }
});

Deno.test("model review batches only unseen pages, limits calls, and leaves remaining visual pages explicitly unreviewed", async () => {
  const input = await reviewSetup(31);
  const result = await reviewPdf(input.converted, input.options);
  deepStrictEqual(result.status, "partial");
  deepStrictEqual(result.review.stopReason, "call-limit");
  deepStrictEqual(
    input.transport.requests.map((request) => request.pages.length),
    [10, 10, 10],
  );
  deepStrictEqual(result.review.unreviewedPages, [31]);
  deepStrictEqual(result.reference.coverage.unreviewedLineIds, []);
  deepStrictEqual(result.evidence.pages.length, 31);
  const pages = input.transport.requests.flatMap((request) =>
    request.pages.map((page) => page.evidence.page)
  );
  deepStrictEqual(new Set(pages).size, 30);
});

Deno.test("a failed later review preserves earlier valid findings but accepts none of the malformed response", async () => {
  const input = await reviewSetup(12);
  input.transport.respond = (request) =>
    Promise.resolve(
      input.transport.requests.length === 1
        ? reviewResponse(request, [simulatedFinding()])
        : {
          ...reviewResponse(request),
          output: { ...reviewOutput(request), reviewedLineIds: ["p1-l1"] },
        },
    );
  const result = await reviewPdf(input.converted, input.options);
  deepStrictEqual(result.status, "partial");
  deepStrictEqual(result.review.stopReason, "invalid-response");
  deepStrictEqual(result.findings.length, 1);
  deepStrictEqual(result.review.unreviewedPages, [11, 12]);
  deepStrictEqual(
    result.review.reviewedPages,
    Array.from({ length: 10 }, (_, index) => index + 1),
  );
  deepStrictEqual(result.evidence.pages.length, 12);
});

Deno.test("input bounds shrink page batches without truncating evidence, and oversized single pages never dispatch", async () => {
  const input = await reviewSetup();
  input.transport.bound = (request) =>
    Math.max(reviewTextTokenBound(request), request.pages.length * 70_000);
  const result = await reviewPdf(input.converted, input.options);
  deepStrictEqual(result.review.stopReason, "complete");
  deepStrictEqual(
    input.transport.requests.map((request) => request.pages.length),
    [1, 1],
  );
  const tooLarge = await reviewSetup();
  tooLarge.transport.bound = () => 129_000;
  const skipped = await reviewPdf(tooLarge.converted, tooLarge.options);
  deepStrictEqual(skipped.review.stopReason, "input-limit");
  deepStrictEqual(tooLarge.transport.requests.length, 0);
  deepStrictEqual(await tooLarge.store.list("state/model-budget/"), []);
  const underestimated = await reviewSetup();
  underestimated.transport.bound = () => 1;
  await rejects(
    reviewPdf(underestimated.converted, underestimated.options),
    (error: unknown) =>
      error instanceof HttpError && error.code === "invalid_model_token_bound",
  );
});

Deno.test("disabled review, unavailable budget, cancellation, and cleanup time reserve never dispatch", async () => {
  const input = await reviewSetup();
  const disabled = await reviewPdf(input.converted, {
    ...input.options,
    transport: null,
  });
  deepStrictEqual(disabled.review.stopReason, "disabled");
  const noBudget = await reviewPdf(input.converted, {
    ...input.options,
    budget: null,
  });
  deepStrictEqual(noBudget.review.stopReason, "budget-unavailable");
  const deadline = await reviewPdf(input.converted, {
    ...input.options,
    deadline: input.options.clock() + 10_000,
  });
  deepStrictEqual(deadline.review.stopReason, "deadline");
  const cancelled = await reviewPdf(input.converted, {
    ...input.options,
    signal: AbortSignal.abort(),
  });
  deepStrictEqual(cancelled.review.stopReason, "cancelled");
  deepStrictEqual(input.transport.requests.length, 0);
  deepStrictEqual(await input.store.list("state/model-budget/"), []);
});

Deno.test("review refusal, filtering, truncation, missing usage, and network uncertainty never accept partial findings or retry", async () => {
  for (const finish of ["refusal", "filtered", "length"] as const) {
    const input = await reviewSetup();
    input.transport.respond = (request) =>
      Promise.resolve({
        ...reviewResponse(request, [simulatedFinding()]),
        finish,
      });
    const result = await reviewPdf(input.converted, input.options);
    deepStrictEqual(
      result.review.stopReason,
      finish === "refusal"
        ? "refused"
        : finish === "length"
        ? "truncated"
        : "filtered",
    );
    deepStrictEqual(result.findings, []);
    deepStrictEqual(result.reference.coverage.reviewedLineIds, []);
    deepStrictEqual(input.transport.requests.length, 1);
  }
  const unknown = await reviewSetup();
  unknown.transport.respond = (request) =>
    Promise.resolve({
      ...reviewResponse(request, [simulatedFinding()]),
      usage: null,
    });
  const result = await reviewPdf(unknown.converted, unknown.options);
  deepStrictEqual(result.review.stopReason, "usage-unknown");
  deepStrictEqual(result.review.attempts[0].accounted, false);
  deepStrictEqual(result.findings, []);
  const failed = await reviewSetup();
  failed.transport.respond = () =>
    Promise.reject(new ReviewTransportError("network-uncertain"));
  const uncertain = await reviewPdf(failed.converted, failed.options);
  deepStrictEqual(uncertain.review.stopReason, "transport-uncertain");
  deepStrictEqual(failed.transport.requests.length, 1);
});

Deno.test("review cancellation bounds an uncooperative transport and ignores late generated findings", async () => {
  const input = await reviewSetup();
  const controller = new AbortController();
  let started!: () => void;
  let late!: (response: PatternReviewResponse) => void;
  const ready = new Promise<void>((resolve) => started = resolve);
  input.transport.respond = () =>
    new Promise<PatternReviewResponse>((resolve) => {
      late = resolve;
      started();
    });
  const pending = reviewPdf(input.converted, {
    ...input.options,
    signal: controller.signal,
  });
  await ready;
  controller.abort();
  const result = await pending;
  deepStrictEqual(result.review.stopReason, "cancelled");
  deepStrictEqual(result.review.attempts[0].dispatched, true);
  deepStrictEqual(result.review.attempts[0].accounted, false);
  const snapshot = structuredClone(result);
  late(reviewResponse(input.transport.requests[0], [simulatedFinding()]));
  await Promise.resolve();
  deepStrictEqual(result, snapshot);
});

Deno.test("budget exhaustion and parent deadlines stop review without consuming further model calls", async () => {
  const input = await reviewSetup();
  const exhausted = await reviewPdf(input.converted, {
    ...input.options,
    budget: new ModelBudget(input.store, {
      inputMicrosPerMillion: 1_000_000_000_000,
      outputMicrosPerMillion: 1_000_000_000_000,
    }, input.options.clock),
  });
  deepStrictEqual(exhausted.review.stopReason, "budget-exhausted");
  deepStrictEqual(input.transport.requests.length, 0);
  const slow = await reviewSetup(12);
  slow.transport.respond = (request) => {
    slow.advance(96_000);
    return Promise.resolve(reviewResponse(request));
  };
  const result = await reviewPdf(slow.converted, slow.options);
  deepStrictEqual(result.review.stopReason, "deadline");
  deepStrictEqual(result.review.unreviewedPages, [11, 12]);
  deepStrictEqual(slow.transport.requests.length, 1);
});

Deno.test("review transports cannot mutate preserved converter evidence through their requests", async () => {
  const input = await reviewSetup();
  const original = structuredClone(input.converted);
  input.transport.respond = (request) => {
    request.pages[0].evidence.lines[0].text = "Rewritten size values";
    request.pages[0].image.bytes[0] = 0;
    return Promise.resolve(reviewResponse(request));
  };
  const result = await reviewPdf(input.converted, input.options);
  deepStrictEqual(input.converted, original);
  deepStrictEqual(result.reference.sections[0].lines[0].text, input.texts[0]);
  deepStrictEqual(result.evidence.pages[0].lines[0].text, input.texts[0]);
});

Deno.test("honest partial coverage stays incomplete and visual findings preserve their affected scope", async () => {
  const input = await reviewSetup();
  input.transport.respond = (request) =>
    Promise.resolve({
      ...reviewResponse(request),
      output: { reviewedLineIds: ["p1-l2"], reviewedPages: [1], findings: [] },
    });
  const partial = await reviewPdf(input.converted, input.options);
  deepStrictEqual(partial.status, "partial");
  deepStrictEqual(partial.review.stopReason, "coverage-incomplete");
  deepStrictEqual(partial.review.unreviewedPages, [2]);
  deepStrictEqual(partial.reference.coverage.unreviewedLineIds.length, 6);
  const finding = simulatedFinding();
  input.transport.respond = (request) =>
    Promise.resolve(reviewResponse(request, [{
      ...finding,
      category: "visual_context",
      evidence: [{ kind: "page", page: 2 }, ...finding.evidence],
    }]));
  const scoped = await reviewPdf(input.converted, input.options);
  deepStrictEqual(scoped.reference.issues[0].targets[0].kind, "passage");
  input.transport.respond = (request) =>
    Promise.resolve({
      ...reviewResponse(request),
      output: {
        reviewedLineIds: [],
        reviewedPages: [],
        findings: [{
          ...finding,
          category: "visual_context",
          evidence: [{ kind: "page", page: 2 }],
        }],
      },
    });
  const unknownScope = await reviewPdf(input.converted, input.options);
  deepStrictEqual(unknownScope.status, "partial");
  deepStrictEqual(unknownScope.reference.issues[0].targets, [{
    kind: "project",
  }]);
  deepStrictEqual(unknownScope.reference.coverage.reviewedLineIds, []);
});

Deno.test("unexpected review implementation failures surface rather than masquerading as a usable fallback", async () => {
  const input = await reviewSetup();
  const failure = new Error("Deliberate simulated implementation failure");
  input.transport.respond = () => Promise.reject(failure);
  await rejects(
    reviewPdf(input.converted, input.options),
    (error: unknown) => error === failure,
  );
});
