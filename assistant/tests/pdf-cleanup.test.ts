import { deepStrictEqual, rejects } from "node:assert/strict";
import {
  type PdfCleanupTarget,
  type PdfCleanupTransport,
  sweepPdfCleanup,
} from "../src/pdf-cleanup.ts";
import { HttpError } from "../src/errors.ts";

const now = Date.parse("2026-11-28T20:00:00.000Z");
const attemptId = "00000000-0000-4000-8000-000000000001";
const signal = new AbortController().signal;
function target(kind: "container" | "group", age: number): PdfCleanupTarget {
  return {
    kind,
    id: kind === "container"
      ? `rrpdf-${attemptId}`
      : `/dedicated/containerGroups/rrpdf-${attemptId}`,
    attemptId,
    expiresAt: new Date(now - age).toISOString(),
  };
}
function fixture(targets: PdfCleanupTarget[]) {
  const calls: string[] = [];
  const transport: PdfCleanupTransport = {
    list: async function* () {
      yield* targets;
    },
    retire: (target) => {
      calls.push(target.kind);
      return Promise.resolve("accepted");
    },
  };
  return { transport, calls };
}

Deno.test("independent cleanup retires expired namespaces before groups and never touches active attempts", async () => {
  const test = fixture([target("group", 1), target("container", 1), {
    ...target("container", -1000),
    attemptId: attemptId.replace(/1$/, "2"),
    id: `rrpdf-${attemptId.replace(/1$/, "2")}`,
  }]);
  const result = await sweepPdfCleanup(test.transport, now, signal);
  deepStrictEqual(test.calls, ["container", "group"]);
  deepStrictEqual(result.requests.map((request) => request.outcome), [
    "accepted",
    "accepted",
  ]);
  deepStrictEqual(result.attentionRequired, false);
});

Deno.test("cleanup surfaces uncertain and overdue operations but still attempts independent resources", async () => {
  const test = fixture([target("container", 1), target("group", 300_001)]);
  test.transport.retire = (target) => {
    test.calls.push(target.kind);
    if (target.kind === "container") {
      return Promise.reject(
        new HttpError(503, "pdf_cleanup_transport", "uncertain"),
      );
    }
    return Promise.resolve("accepted");
  };
  const result = await sweepPdfCleanup(test.transport, now, signal);
  deepStrictEqual(result.attentionRequired, true);
  deepStrictEqual(result.requests.map((request) => request.outcome), [
    "uncertain",
    "accepted",
  ]);
  deepStrictEqual(test.calls, ["container", "group"]);
});

Deno.test("invalid, duplicated, oversized or incomplete inventories cause no destructive calls", async () => {
  const valid = target("container", 1);
  for (
    const inventory of [
      [valid, valid],
      [{ ...valid, id: "assistant" }],
      [{ ...valid, expiresAt: "yesterday" }],
      Array.from({ length: 1001 }, (_, index) => ({
        ...valid,
        attemptId: index.toString(16).padStart(32, "0").replace(
          /(.{8})(.{4})(.{4})(.{4})(.{12})/,
          "$1-$2-$3-$4-$5",
        ),
        id: "rrpdf-" +
          index.toString(16).padStart(32, "0").replace(
            /(.{8})(.{4})(.{4})(.{4})(.{12})/,
            "$1-$2-$3-$4-$5",
          ),
      })),
    ]
  ) {
    const test = fixture(inventory);
    await rejects(() => sweepPdfCleanup(test.transport, now, signal));
    deepStrictEqual(test.calls, []);
  }
  const test = fixture([]);
  test.transport.list = async function* () {
    yield valid;
    throw new Error("incomplete inventory");
  };
  await rejects(
    () => sweepPdfCleanup(test.transport, now, signal),
    /incomplete inventory/,
  );
  deepStrictEqual(test.calls, []);
});
