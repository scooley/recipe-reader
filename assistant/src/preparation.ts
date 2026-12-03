import type {
  ConvertedPdf,
  ConverterManifest,
  PageEvidence,
} from "./converter.ts";
import {
  type OriginalLine,
  type OriginalReference,
  type OriginalTarget,
  parseReference,
  type ReferenceIssue,
  sha256,
} from "./documents.ts";
import { HttpError, requireObject, StorageUncertain } from "./errors.ts";
import {
  type PatternReviewRequest,
  type PatternReviewTransport,
  REVIEW_CATEGORIES,
  REVIEW_INSTRUCTIONS,
  REVIEW_SCHEMA,
  reviewTextTokenBound,
  ReviewTransportError,
} from "./assistance.ts";
import { type ModelBudget, type ModelCallId } from "./model-budget.ts";

export interface PdfPreparationPreview {
  status: "unreviewed-preview";
  sectioning: "page-fallback" | "proposed";
  reference: OriginalReference;
  evidence: { manifest: ConverterManifest; pages: PageEvidence[] };
  unreviewedPages: number[];
}

function invalid(message: string): never {
  throw new HttpError(422, "invalid_preparation", message);
}

// Conversion must already have passed readConvertedPdf's artifact validation.
export function preparePdfPreview(
  converted: ConvertedPdf,
  sectionPlan?: unknown,
): PdfPreparationPreview {
  const evidence = structuredClone({
    manifest: converted.manifest,
    pages: converted.pages.map((page) => page.evidence),
  });
  if (
    !evidence.pages.length ||
    evidence.pages.length !== evidence.manifest.pages.length ||
    evidence.pages.some((page, index) =>
      page.page !== index + 1 ||
      evidence.manifest.pages[index].page !== page.page
    )
  ) invalid("Preparation requires complete ordered page evidence");

  const sourceLines: OriginalLine[] = evidence.pages.flatMap((page) =>
    page.lines.map((line) => ({
      id: line.id,
      text: line.text,
      page: page.page,
      kind: "instruction" as const,
    }))
  );
  const linesById = new Map(sourceLines.map((line) => [line.id, line]));
  if (!sourceLines.length || linesById.size !== sourceLines.length) {
    invalid("Preparation requires unique original text lines");
  }
  if (
    sourceLines.reduce((sum, line) => sum + line.text.length, 0) !==
      evidence.manifest.rawCharacters ||
    evidence.pages.reduce((sum, page) => sum + page.markdown.length, 0) !==
      evidence.manifest.textCharacters
  ) invalid("Preparation text evidence does not match the converter manifest");

  const sections = sectionPlan === undefined
    ? evidence.pages.filter((page) => page.lines.length).map((page) => ({
      id: `page-${page.page}`,
      title: `Page ${page.page}`,
      dependsOn: [],
      lines: sourceLines.filter((line) => line.page === page.page),
    }))
    : parseSectionPlan(sectionPlan, linesById);
  const lines = sections.flatMap((section) => section.lines);
  if (
    lines.length !== sourceLines.length ||
    new Set(lines.map((line) => line.id)).size !== sourceLines.length
  ) invalid("Section mapping must preserve every original line exactly once");

  const reference = parseReference({
    schema: 1,
    kind: "pdf",
    sourceSha256: evidence.manifest.source.sha256,
    textSha256: sha256(lines.map((line) => line.text).join("\n")),
    pageCount: evidence.pages.length,
    sections,
    sizes: [],
    issues: [],
    coverage: {
      reviewedLineIds: [],
      unreviewedLineIds: lines.map((line) => line.id),
    },
  });
  return {
    status: "unreviewed-preview",
    sectioning: sectionPlan === undefined ? "page-fallback" : "proposed",
    reference,
    evidence,
    unreviewedPages: evidence.pages.map((page) => page.page),
  };
}

function parseSectionPlan(
  value: unknown,
  linesById: Map<string, OriginalLine>,
) {
  if (!Array.isArray(value) || !value.length || value.length > 200) {
    invalid("Section mapping must contain 1-200 sections");
  }
  const usedIds = new Set<string>();
  return value.map((value: unknown) => {
    const section = requireObject(value);
    if (
      Object.keys(section).some((key) =>
        !["id", "title", "lineIds", "dependsOn"].includes(key)
      ) ||
      !Array.isArray(section.lineIds) ||
      section.lineIds.length > linesById.size
    ) invalid("Section mapping must reference original line IDs only");
    const lines = section.lineIds.map((id: unknown) => {
      const line = typeof id === "string" ? linesById.get(id) : undefined;
      if (!line) invalid("Section mapping references an unknown original line");
      if (usedIds.has(line.id)) {
        invalid("Section mapping repeats an original line");
      }
      usedIds.add(line.id);
      return { ...line };
    });
    return {
      id: section.id,
      title: section.title,
      dependsOn: section.dependsOn,
      lines,
    };
  });
}

export type ReviewEvidence =
  | { kind: "page"; page: number }
  | {
    kind: "passage";
    page: number;
    lineId: string;
    start: number;
    end: number;
    quote: string;
  };

export interface PatternReviewFinding {
  id: string;
  category: typeof REVIEW_CATEGORIES[number];
  originClaim: "converter" | "source" | "uncertain";
  observation: string;
  readerImpact: string;
  evidence: ReviewEvidence[];
  verification: "unverified";
  converterTriage: "required";
}

export type PatternReviewStop =
  | "complete"
  | "coverage-incomplete"
  | "call-limit"
  | "disabled"
  | "deadline"
  | "cancelled"
  | "input-limit"
  | "invalid-response"
  | "refused"
  | "filtered"
  | "truncated"
  | "transport-uncertain"
  | "usage-unknown"
  | "budget-unavailable"
  | "budget-exhausted"
  | "accounting-error"
  | "accounting-uncertain";

export interface PatternReviewResult {
  status: "reviewed" | "partial" | "not-reviewed";
  sectioning: PdfPreparationPreview["sectioning"];
  reference: OriginalReference;
  evidence: PdfPreparationPreview["evidence"];
  findings: PatternReviewFinding[];
  review: {
    coverageBasis: "model-reported-not-independently-verified";
    reviewedPages: number[];
    unreviewedPages: number[];
    attempts: {
      call: ModelCallId;
      pages: number[];
      dispatched: boolean;
      accounted: boolean;
    }[];
    stopReason: PatternReviewStop;
    failureCode: string | null;
  };
}

export interface PatternReviewOptions {
  budget: ModelBudget | null;
  transport: PatternReviewTransport | null;
  deadline: number;
  signal: AbortSignal;
  clock?: () => number;
  sectionPlan?: unknown;
  recordCall?: (call: ModelCallId) => Promise<void>;
}

export async function reviewPdf(
  converted: ConvertedPdf,
  options: PatternReviewOptions,
): Promise<PatternReviewResult> {
  const preview = preparePdfPreview(converted, options.sectionPlan);
  const clock = options.clock ?? Date.now;
  if (
    !Number.isSafeInteger(options.deadline) ||
    options.deadline > clock() + 105_000
  ) {
    throw new HttpError(
      503,
      "invalid_preparation_deadline",
      "Review requires a bounded parent deadline",
    );
  }
  const reviewedLines = new Set<string>();
  const reviewedPages = new Set<number>();
  const attemptedPages = new Set<number>();
  const attempts: PatternReviewResult["review"]["attempts"] = [];
  let reference = preview.reference;
  let findings: PatternReviewFinding[] = [];
  let failureCode: string | null = null;
  const finish = (stopReason: PatternReviewStop): PatternReviewResult => ({
    status: stopReason === "complete"
      ? "reviewed"
      : reviewedPages.size || reviewedLines.size || findings.length
      ? "partial"
      : "not-reviewed",
    sectioning: preview.sectioning,
    reference,
    evidence: preview.evidence,
    findings,
    review: {
      coverageBasis: "model-reported-not-independently-verified",
      reviewedPages: preview.evidence.pages.filter((page) =>
        reviewedPages.has(page.page)
      ).map((page) => page.page),
      unreviewedPages: preview.evidence.pages.filter((page) =>
        !reviewedPages.has(page.page)
      ).map((page) => page.page),
      attempts,
      stopReason,
      failureCode,
    },
  });
  const transport = options.transport;
  const budget = options.budget;
  if (!transport) return finish("disabled");
  if (!budget) return finish("budget-unavailable");

  while (attempts.length < 3) {
    if (options.signal.aborted) return finish("cancelled");
    if (options.deadline - clock() <= 10_000) return finish("deadline");
    const remaining = preview.evidence.pages.filter((page) =>
      !attemptedPages.has(page.page)
    );
    if (!remaining.length) break;
    const request = makeReviewRequest(
      converted,
      remaining.slice(0, 10),
      preview.evidence.manifest,
    );
    let inputTokens = 0;
    while (request.pages.length) {
      inputTokens = transport.inputTokenUpperBound(request);
      if (
        !Number.isSafeInteger(inputTokens) ||
        inputTokens < reviewTextTokenBound(request)
      ) {
        throw new HttpError(
          503,
          "invalid_model_token_bound",
          "Review transport must conservatively bound complete model input",
        );
      }
      if (inputTokens <= 128_000) break;
      request.pages.pop();
    }
    if (!request.pages.length) return finish("input-limit");
    const milliseconds = Math.floor(
      Math.min(30_000, options.deadline - clock() - 10_000),
    );
    if (milliseconds < 1) return finish("deadline");
    const callSignal = AbortSignal.any([
      options.signal,
      AbortSignal.timeout(milliseconds),
    ]);
    const pages = request.pages.map((page) => page.evidence.page);
    const attempt = {
      call: budget.callId(),
      pages,
      dispatched: false,
      accounted: false,
    };
    attempts.push(attempt);
    for (const page of pages) attemptedPages.add(page);
    try {
      await options.recordCall?.(attempt.call);
      const response = await budget.run(attempt.call, {
        inputTokens,
        outputTokens: 8_000,
      }, async () => {
        const value = await reviewUntilAborted(() => {
          attempt.dispatched = true;
          return transport.review(request, callSignal);
        }, callSignal);
        return { value, usage: value.usage };
      }, callSignal);
      attempt.accounted = true;
      if (response.finish !== "stop") {
        if (response.finish === "refusal") return finish("refused");
        if (response.finish === "filtered") return finish("filtered");
        if (response.finish === "length") return finish("truncated");
        invalidReview("Review returned an unknown completion status");
      }
      const parsed = parsePatternReview(
        response.output,
        pages,
        preview.reference,
      );
      const nextFindings = [...findings, ...parsed.findings];
      if (
        nextFindings.length > 200 ||
        new Set(nextFindings.map((item) => item.id)).size !==
          nextFindings.length
      ) {
        invalidReview("Review findings exceed their bound or repeat");
      }
      const nextReviewed = new Set([
        ...reviewedLines,
        ...parsed.reviewedLineIds,
      ]);
      const nextReference = parseReference({
        ...preview.reference,
        issues: [
          ...preview.reference.issues,
          ...nextFindings.map((item) => findingIssue(item, preview.reference)),
        ],
        coverage: {
          reviewedLineIds: preview.reference.coverage.unreviewedLineIds.filter((
            id,
          ) => nextReviewed.has(id)),
          unreviewedLineIds: preview.reference.coverage.unreviewedLineIds
            .filter((id) => !nextReviewed.has(id)),
        },
      });
      reference = nextReference;
      findings = nextFindings;
      for (const id of parsed.reviewedLineIds) reviewedLines.add(id);
      for (const page of parsed.reviewedPages) reviewedPages.add(page);
    } catch (error) {
      const stop = reviewFailure(error, options.signal);
      if (!stop) throw error;
      failureCode = error instanceof HttpError
        ? error.code
        : error instanceof StorageUncertain
        ? "storage_uncertain"
        : error instanceof ReviewTransportError
        ? error.reason
        : "review_aborted";
      return finish(stop);
    }
  }
  if (
    reviewedPages.size === preview.evidence.pages.length &&
    !reference.coverage.unreviewedLineIds.length
  ) return finish("complete");
  return finish(
    attemptedPages.size < preview.evidence.pages.length
      ? "call-limit"
      : "coverage-incomplete",
  );
}

function makeReviewRequest(
  converted: ConvertedPdf,
  pages: PageEvidence[],
  manifest: ConverterManifest,
): PatternReviewRequest {
  return {
    purpose: "pattern-review",
    instructions: REVIEW_INSTRUCTIONS,
    pages: pages.map((evidence) => {
      const index = evidence.page - 1;
      const image = manifest.pages[index].image;
      const bytes = converted.pages[index].image;
      if (bytes.length !== image.size || sha256(bytes) !== image.sha256) {
        throw new HttpError(
          502,
          "invalid_conversion",
          "Source image changed before pattern review",
        );
      }
      return {
        evidence: structuredClone(evidence),
        image: {
          bytes: bytes.slice(),
          width: image.width,
          height: image.height,
          mimeType: "image/png",
          detail: "high",
        },
      };
    }),
    store: false,
    tools: [],
    reasoningEffort: "low",
    maxCompletionTokens: 8000,
    responseSchema: structuredClone(REVIEW_SCHEMA),
  };
}

function invalidReview(message: string): never {
  throw new HttpError(502, "invalid_pattern_review", message);
}

function reviewObject(
  value: unknown,
  fields: string[],
): Record<string, unknown> {
  if (
    !value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).some((key) => !fields.includes(key))
  ) {
    invalidReview("Review output does not match its strict schema");
  }
  return value as Record<string, unknown>;
}

function reviewArray(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) {
    invalidReview("Review collection exceeds its bound or is missing");
  }
  return value;
}

function reviewText(value: unknown, maximum: number): string {
  if (
    typeof value !== "string" || !value.trim() || value.length > maximum ||
    [...value].some((char) =>
      char.charCodeAt(0) < 32 && !"\t\n\r".includes(char)
    )
  ) {
    invalidReview(
      "Review requires bounded observations and meaningful reader impact",
    );
  }
  return value.trim();
}

function reviewEnum<T extends string>(value: unknown, values: readonly T[]): T {
  const result = values.find((item) => item === value);
  if (result === undefined) {
    invalidReview("Review contains an unknown classification");
  }
  return result;
}

function parsePatternReview(
  value: unknown,
  pages: number[],
  reference: OriginalReference,
) {
  const root = reviewObject(value, [
    "reviewedLineIds",
    "reviewedPages",
    "findings",
  ]);
  const lines = reference.sections.flatMap((section) => section.lines);
  const original = new Map(lines.map((line) => [line.id, line]));
  const reviewedLineIds = reviewArray(root.reviewedLineIds, lines.length).map(
    (value) => {
      const line = typeof value === "string" ? original.get(value) : undefined;
      if (!line || line.page === null || !pages.includes(line.page)) {
        invalidReview("Review claims an unknown or unsubmitted line");
      }
      return line.id;
    },
  );
  const reviewedPages = reviewArray(root.reviewedPages, pages.length).map(
    (value) => {
      if (typeof value !== "number" || !pages.includes(value)) {
        invalidReview("Review claims an unsubmitted page");
      }
      return value;
    },
  );
  if (
    new Set(reviewedLineIds).size !== reviewedLineIds.length ||
    new Set(reviewedPages).size !== reviewedPages.length
  ) {
    invalidReview("Review coverage must not repeat");
  }
  const findings = reviewArray(root.findings, 200).map(
    (value): PatternReviewFinding => {
      const item = reviewObject(value, [
        "category",
        "origin",
        "observation",
        "readerImpact",
        "evidence",
      ]);
      const category = reviewEnum(item.category, REVIEW_CATEGORIES);
      const originClaim = reviewEnum(item.origin, [
        "converter",
        "source",
        "uncertain",
      ]);
      const observation = reviewText(item.observation, 500);
      const readerImpact = reviewText(item.readerImpact, 400);
      const evidence = reviewArray(item.evidence, 10).map(
        (value): ReviewEvidence => {
          const anchor = reviewObject(value, [
            "kind",
            "page",
            "lineId",
            "start",
            "end",
            "quote",
          ]);
          if (typeof anchor.page !== "number" || !pages.includes(anchor.page)) {
            invalidReview("Review evidence cites an unsubmitted page");
          }
          if (anchor.kind === "page" && Object.keys(anchor).length === 2) {
            return { kind: "page", page: anchor.page };
          }
          const line = typeof anchor.lineId === "string"
            ? original.get(anchor.lineId)
            : undefined;
          if (
            anchor.kind !== "passage" || !line || line.page !== anchor.page ||
            typeof anchor.start !== "number" ||
            !Number.isSafeInteger(anchor.start) || anchor.start < 0 ||
            typeof anchor.end !== "number" ||
            !Number.isSafeInteger(anchor.end) || anchor.end <= anchor.start ||
            anchor.end > line.text.length ||
            line.text.slice(anchor.start, anchor.end) !== anchor.quote
          ) {
            invalidReview(
              "Review passage does not match its exact source occurrence",
            );
          }
          return {
            kind: "passage",
            page: anchor.page,
            lineId: line.id,
            start: anchor.start,
            end: anchor.end,
            quote: line.text.slice(anchor.start, anchor.end),
          };
        },
      );
      const citations = evidence.map((anchor) => JSON.stringify(anchor)).sort();
      if (!evidence.length || new Set(citations).size !== citations.length) {
        invalidReview("Review findings require unique source evidence");
      }
      return {
        id: `review-${
          sha256(
            JSON.stringify([
              reference.sourceSha256,
              category,
              originClaim,
              citations,
              observation,
            ]),
          ).slice(0, 24)
        }`,
        category,
        originClaim,
        observation,
        readerImpact,
        evidence,
        verification: "unverified",
        converterTriage: "required",
      };
    },
  );
  return { reviewedLineIds, reviewedPages, findings };
}

function findingIssue(
  finding: PatternReviewFinding,
  reference: OriginalReference,
): ReferenceIssue {
  let targets: OriginalTarget[] = [];
  const passages = finding.evidence.filter((item) => item.kind === "passage");
  if (passages.length) {
    targets = passages.map((anchor) => {
      const section = reference.sections.find((section) =>
        section.lines.some((line) => line.id === anchor.lineId)
      );
      if (!section) invalidReview("Review target section is missing");
      return {
        kind: "passage",
        sectionId: section.id,
        lineId: anchor.lineId,
        start: anchor.start,
        end: anchor.end,
        quote: anchor.quote,
      };
    });
  } else {
    const pages = new Set(finding.evidence.map((anchor) => anchor.page));
    targets = reference.sections.filter((section) =>
      section.lines.some((line) => line.page !== null && pages.has(line.page))
    ).map((section) => ({ kind: "section", sectionId: section.id }));
    if (!targets.length || targets.length > 10) targets = [{ kind: "project" }];
  }
  return {
    id: finding.id,
    reason: `${finding.observation} Reader impact: ${finding.readerImpact}`,
    targets,
  };
}

function reviewFailure(
  error: unknown,
  parentSignal: AbortSignal,
): PatternReviewStop | null {
  if (error instanceof ReviewTransportError) return "transport-uncertain";
  if (error instanceof StorageUncertain) return "accounting-uncertain";
  if (
    error instanceof DOMException &&
    ["AbortError", "TimeoutError"].includes(error.name)
  ) {
    return parentSignal.aborted ? "cancelled" : "deadline";
  }
  if (!(error instanceof HttpError)) return null;
  if (
    ["invalid_pattern_review", "invalid_document", "invalid_input"].includes(
      error.code,
    )
  ) return "invalid-response";
  if (error.code === "model_usage_unknown") return "usage-unknown";
  if (error.code === "model_budget_exhausted") return "budget-exhausted";
  if (["model_accounting_error", "invalid_model_ledger"].includes(error.code)) {
    return "accounting-error";
  }
  if (
    ["model_budget_busy", "model_ledger_full", "model_call_already_dispatched"]
      .includes(error.code)
  ) return "budget-unavailable";
  return null;
}

function reviewUntilAborted<T>(
  invoke: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const aborted = () =>
      reject(new DOMException("Pattern review was aborted", "AbortError"));
    signal.addEventListener("abort", aborted, { once: true });
    const cleanup = () => signal.removeEventListener("abort", aborted);
    try {
      invoke().then((value) => {
        cleanup();
        resolve(value);
      }, (error) => {
        cleanup();
        reject(error);
      });
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
