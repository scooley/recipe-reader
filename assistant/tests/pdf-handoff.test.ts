import { deepStrictEqual, ok, rejects, throws } from "node:assert/strict";
import { inspect } from "node:util";
import type { UserDelegationKey } from "@azure/storage-blob";
import {
  PdfBlobHandoff,
  type PdfBlobReceipt,
  type PdfScratch,
} from "../src/pdf-handoff.ts";
import { HttpError } from "../src/errors.ts";

const attemptId = "00000000-0000-4000-8000-000000000001";
const source = new TextEncoder().encode("%PDF-1.7 synthetic input");
const signal = new AbortController().signal;

function fixture() {
  let now = Date.parse("2026-11-28T20:00:00.123Z");
  const calls: string[] = [];
  const recorded: PdfBlobReceipt[] = [];
  let uploaded: Uint8Array | undefined;
  let absent = true;
  const key: UserDelegationKey = {
    signedObjectId: attemptId,
    signedTenantId: attemptId,
    signedStartsOn: new Date(now - 300_000),
    signedExpiresOn: new Date(now + 95_000),
    signedService: "b",
    signedVersion: "2023-11-03",
    value: btoa("synthetic signing key, never for Azure"),
  };
  const scratch: PdfScratch = {
    create: () => {
      calls.push("create");
      return Promise.resolve();
    },
    upload: (_receipt, bytes) => {
      uploaded = bytes.slice();
      calls.push("upload");
      return Promise.resolve();
    },
    delegationKey: () => {
      calls.push("key");
      return Promise.resolve(key);
    },
    result: () => {
      throw new Error("Unexpected result read");
    },
    deleteContainer: () => {
      calls.push("delete");
      return Promise.resolve();
    },
    absent: () => {
      calls.push("absent");
      return Promise.resolve(absent);
    },
  };
  const handoff = new PdfBlobHandoff(
    scratch,
    "scratchtest",
    "10.242.1.4",
    () => now,
  );
  return {
    calls,
    recorded,
    scratch,
    handoff,
    get now() {
      return now;
    },
    set now(value: number) {
      now = value;
    },
    get uploaded() {
      return uploaded;
    },
    set absent(value: boolean) {
      absent = value;
    },
    record: (receipt: Readonly<PdfBlobReceipt>) => {
      calls.push("record");
      recorded.push({ ...receipt });
      return Promise.resolve();
    },
  };
}

Deno.test("PDF handoff records ownership first and grants only two HTTPS blob capabilities within the work deadline", async () => {
  const test = fixture();
  const deadline = test.now + 95_000;
  const result = await test.handoff.prepare(
    attemptId,
    source,
    deadline,
    test.record,
    signal,
  );
  deepStrictEqual(test.calls, ["record", "create", "upload", "key"]);
  deepStrictEqual(test.uploaded, source);
  const config = JSON.parse(result.grant.toSecureJson());
  for (
    const [field, permission, name] of [["inputUrl", "r", "source.pdf"], [
      "resultUrl",
      "c",
      "result.tar",
    ]]
  ) {
    const url = new URL(config[field]);
    deepStrictEqual(url.origin, "https://scratchtest.blob.core.windows.net");
    deepStrictEqual(url.pathname, `/rrpdf-${attemptId}/${name}`);
    deepStrictEqual(url.searchParams.get("sp"), permission);
    deepStrictEqual(url.searchParams.get("sr"), "b");
    deepStrictEqual(url.searchParams.get("spr"), "https");
    deepStrictEqual(
      Date.parse(url.searchParams.get("se")!),
      Date.parse(result.receipt.expiresAt),
    );
    ok(Date.parse(result.receipt.expiresAt) <= deadline);
    ok(url.searchParams.has("skoid"));
  }
  for (
    const text of [
      JSON.stringify(result),
      inspect(result.grant),
      Deno.inspect(result.grant),
      JSON.stringify({ ...result.grant }),
      JSON.stringify(test.recorded),
    ]
  ) {
    ok(!text.includes("sig="));
    ok(!text.includes("synthetic signing key"));
  }
});

Deno.test("no scratch write or token follows a failed reservation, uncertain upload or expired deadline", async () => {
  const reserved = fixture();
  await rejects(
    () =>
      reserved.handoff.prepare(
        attemptId,
        source,
        reserved.now + 30_000,
        () => Promise.reject(new Error("Attempt exists")),
        signal,
      ),
    /Attempt exists/,
  );
  deepStrictEqual(reserved.calls, []);
  const uncertain = fixture();
  uncertain.scratch.upload = () =>
    Promise.reject(new Error("upload uncertain"));
  await rejects(
    () =>
      uncertain.handoff.prepare(
        attemptId,
        source,
        uncertain.now + 30_000,
        uncertain.record,
        signal,
      ),
    /upload uncertain/,
  );
  deepStrictEqual(uncertain.calls, ["record", "create"]);
  const expired = fixture();
  expired.scratch.create = () => {
    expired.now += 30_000;
    return Promise.resolve();
  };
  await rejects(
    () =>
      expired.handoff.prepare(
        attemptId,
        source,
        expired.now + 30_000,
        expired.record,
        signal,
      ),
    (error) =>
      error instanceof HttpError && error.code === "pdf_handoff_deadline",
  );
  deepStrictEqual(expired.calls, ["record"]);
});

Deno.test("PDF scratch input is copied before async registration and invalid private endpoints are rejected", async () => {
  const test = fixture();
  const bytes = source.slice();
  await test.handoff.prepare(attemptId, bytes, test.now + 30_000, (receipt) => {
    bytes.fill(0);
    return test.record(receipt);
  }, signal);
  deepStrictEqual(test.uploaded, source);
  for (
    const ip of [
      "127.0.0.1",
      "169.254.169.254",
      "8.8.8.8",
      "10.242.1.004",
      "10.1.2.3.evil",
      "::1",
    ]
  ) {
    throws(() => new PdfBlobHandoff(test.scratch, "scratchtest", ip));
  }
});

Deno.test("Blob retirement requires durable observation, thirty seconds and all absence checks; deletion alone cannot finish", async () => {
  const test = fixture();
  const { receipt } = await test.handoff.prepare(
    attemptId,
    source,
    test.now + 30_000,
    test.record,
    signal,
  );
  let observedAt = 0;
  const record = (at: number) => {
    observedAt = at;
    return Promise.resolve();
  };
  deepStrictEqual(
    await test.handoff.retire(receipt, null, record, signal),
    "pending",
  );
  deepStrictEqual(observedAt, test.now);
  test.now += 29_999;
  deepStrictEqual(
    await test.handoff.retire(receipt, observedAt, record, signal),
    "pending",
  );
  ok(!test.calls.includes("absent"));
  test.now++;
  test.absent = false;
  deepStrictEqual(
    await test.handoff.retire(receipt, observedAt, record, signal),
    "pending",
  );
  test.absent = true;
  deepStrictEqual(
    await test.handoff.retire(receipt, observedAt, record, signal),
    "retired",
  );
  test.scratch.deleteContainer = () =>
    Promise.reject(new Error("unknown deletion"));
  observedAt = 0;
  await rejects(
    () => test.handoff.retire(receipt, null, record, signal),
    /unknown deletion/,
  );
  deepStrictEqual(observedAt, 0);
});
