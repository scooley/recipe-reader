import { deepStrictEqual, ok, rejects, throws } from "node:assert/strict";
import type { UserDelegationKey } from "@azure/storage-blob";
import {
  AciPdfConverter,
  type AciPdfPolicy,
  type AciPdfProfile,
  type AciPdfReceipt,
  type AciPdfResource,
  type AciPdfTransport,
} from "../src/aci-pdf.ts";
import { PdfBlobHandoff, type PdfScratch } from "../src/pdf-handoff.ts";
import { sha256 } from "../src/documents.ts";
import { HttpError, StorageUncertain } from "../src/errors.ts";
import { MemoryStore } from "../src/storage.ts";
import { PdfImports } from "../src/operations.ts";
import { Projects } from "../src/projects.ts";
import { createApp } from "../src/server.ts";
import { readConfig } from "../src/config.ts";
import { AzureAciPdfTransport } from "../src/aci-pdf-azure.ts";
import { Auth } from "../src/auth.ts";
import { generateKeyPair, SignJWT } from "jose";

const firstId = "00000000-0000-4000-8000-000000000001";
const secondId = "00000000-0000-4000-8000-000000000002";
const source = new TextEncoder().encode("%PDF-1.7 synthetic input");
const encode = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const admissionKey = "state/preparation/aci-admission.json";
const profile: AciPdfProfile = {
  account: "scratchtest",
  image: `example.azurecr.io/pdf@sha256:${"a".repeat(64)}`,
  resourceGroupId: `/subscriptions/${firstId}/resourceGroups/rr-pdf-test`,
  subnetId:
    `/subscriptions/${firstId}/resourceGroups/rr-pdf-test/providers/Microsoft.Network/virtualNetworks/workers/subnets/pdf`,
  endpointIp: "10.243.1.4",
};
const signal = () => new AbortController().signal;

async function code(action: Promise<unknown>, expected: string) {
  await rejects(
    action,
    (error) => error instanceof HttpError && error.code === expected,
  );
}

function bundle(attemptId = firstId) {
  const png = Uint8Array.fromBase64(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAC0lEQVR4nGNgQAYAAA4AAamRc7EAAAAASUVORK5CYII=",
  );
  const extraction = encode({
    page: 1,
    markdown: "Mix.",
    lines: [{ id: "p1-l1", text: "Mix.", bbox: [0, 0, 1, 1] }],
    links: [],
    textStatus: "extracted",
  });
  const artifact = (path: string, value: Uint8Array) => ({
    path,
    size: value.length,
    sha256: sha256(value),
  });
  const files: [string, Uint8Array][] = [
    [
      "result.json",
      encode({
        schema: 1,
        attemptId,
        sourceSha256: sha256(source),
        status: "succeeded",
        code: "ok",
      }),
    ],
    [
      "manifest.json",
      encode({
        schema: 1,
        mode: "pymupdf-heuristic",
        versions: { pymupdf: "2.1", pymupdf4llm: "2.1" },
        source: { size: source.length, sha256: sha256(source) },
        textCharacters: 4,
        rawCharacters: 4,
        artifactBytes: png.length + extraction.length,
        pages: [{
          page: 1,
          widthPoints: 1.5,
          heightPoints: 1.5,
          extraction: artifact("pages/1.json", extraction),
          image: {
            ...artifact("pages/1.png", png),
            width: 2,
            height: 2,
            dpi: 96,
          },
        }],
      }),
    ],
    ["pages/1.json", extraction],
    ["pages/1.png", png],
  ];
  const blocks: Uint8Array[] = [];
  for (const [name, data] of files) {
    const header = new Uint8Array(512);
    header.set(new TextEncoder().encode(name));
    header.set(
      new TextEncoder().encode(
        data.length.toString(8).padStart(11, "0") + "\0",
      ),
      124,
    );
    header[156] = 48;
    header.set(new TextEncoder().encode("ustar\u000000"), 257);
    header.fill(32, 148, 156);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.set(
      new TextEncoder().encode(checksum.toString(8).padStart(6, "0") + "\0 "),
      148,
    );
    blocks.push(header, data, new Uint8Array((512 - data.length % 512) % 512));
  }
  blocks.push(new Uint8Array(1024));
  const result = new Uint8Array(
    blocks.reduce((sum, block) => sum + block.length, 0),
  );
  let at = 0;
  for (const block of blocks) {
    result.set(block, at);
    at += block.length;
  }
  return result;
}

function setup(store = new MemoryStore()) {
  let now = Date.parse("2026-12-03T20:00:00.000Z");
  const startedAt = now;
  const calls: string[] = [];
  let group = false;
  let blob = false;
  let creationSettled = true;
  let deletionSettled = true;
  let blobAbsent = true;
  let exitCode = 0;
  let policyChange: ((value: AciPdfPolicy) => void) | undefined;
  let resourceChange: ((value: AciPdfResource) => void) | undefined;
  let onCreate: (() => Promise<void>) | undefined;
  let onDelete: (() => Promise<void>) | undefined;
  let onPolicy: (() => Promise<void>) | undefined;
  let resultBytes: Uint8Array = bundle();
  let uploaded: Uint8Array | undefined;
  const signingKey: UserDelegationKey = {
    signedObjectId: firstId,
    signedTenantId: firstId,
    signedStartsOn: new Date(now - 300_000),
    signedExpiresOn: new Date(now + 95_000),
    signedService: "b",
    signedVersion: "2023-11-03",
    value: btoa("synthetic signing key"),
  };
  const scratch: PdfScratch = {
    create: async () => {
      calls.push("blob-create");
      const active = await store.get(admissionKey);
      ok(active);
      const receipt: AciPdfReceipt = JSON.parse(
        new TextDecoder().decode(active.bytes),
      );
      ok(receipt.blob);
      deepStrictEqual(receipt.creationStarted, false);
      blob = true;
    },
    upload: (_receipt, bytes) => {
      calls.push("blob-upload");
      uploaded = bytes.slice();
      return Promise.resolve();
    },
    delegationKey: () => {
      calls.push("key");
      return Promise.resolve(signingKey);
    },
    result: async function* () {
      calls.push("read");
      yield resultBytes;
    },
    deleteContainer: () => {
      calls.push("blob-delete");
      blob = false;
      return Promise.resolve();
    },
    absent: () => {
      calls.push("blob-absent");
      return Promise.resolve(!blob && blobAbsent);
    },
  };
  const transport: AciPdfTransport = {
    verifyPolicy: async () => {
      calls.push("policy");
      await onPolicy?.();
      const value: AciPdfPolicy = {
        account: profile.account,
        image: profile.image,
        subnetId: profile.subnetId,
        endpointIp: profile.endpointIp,
        noInternet: true,
        noUnrelatedPrivateTraffic: true,
        platformDnsBlocked: true,
        metadataBlocked: true,
        tlsVerified: true,
        imageRunsAsNonRoot: true,
        independentCleanupEnabled: true,
      };
      policyChange?.(value);
      return value;
    },
    create: async (request, record) => {
      calls.push("aci-create");
      const stored = await store.get(admissionKey);
      const receipt: AciPdfReceipt = JSON.parse(
        new TextDecoder().decode(stored!.bytes),
      );
      deepStrictEqual(receipt.creationStarted, true);
      deepStrictEqual(receipt.blob!.expiresAt, request.expiresAt);
      deepStrictEqual(request.restartPolicy, "Never");
      deepStrictEqual([request.cpuCores, request.memoryMiB], [1, 2048]);
      ok(request.grant.toSecureJson().includes("sig="));
      await record("create-operation");
      group = true;
      await onCreate?.();
    },
    inspect: (groupId) => {
      calls.push("inspect");
      const value: AciPdfResource = {
        groupId,
        attemptId: firstId,
        image: profile.image,
        subnetId: profile.subnetId,
        cpuCores: 1,
        memoryMiB: 2048,
        restartPolicy: "Never",
        identities: [],
        ports: [],
        volumes: [],
        publicIp: null,
        diagnosticsEnabled: false,
        environmentNames: ["PDF_BLOB_CONFIG"],
      };
      resourceChange?.(value);
      return Promise.resolve(value);
    },
    waitForExit: () => {
      calls.push("exit");
      return Promise.resolve({ exitCode });
    },
    reconcile: (receipt) => {
      calls.push("reconcile");
      return Promise.resolve({
        groupId:
          `${receipt.profile.resourceGroupId}/providers/Microsoft.ContainerInstance/containerGroups/rrpdf-${receipt.attemptId}`,
        attemptId: receipt.attemptId,
        creationSettled,
        deletionSettled,
        absent: !group,
      });
    },
    delete: async (_id, _attempt, record) => {
      calls.push("aci-delete");
      await record("delete-operation");
      await onDelete?.();
      group = false;
    },
  };
  const handoff = new PdfBlobHandoff(
    scratch,
    "scratchtest",
    profile.endpointIp,
    () => now,
  );
  const converter = new AciPdfConverter(
    store,
    handoff,
    transport,
    profile,
    () => now,
    (ms, pauseSignal) => {
      pauseSignal.throwIfAborted();
      calls.push(`pause:${ms}`);
      now += ms;
      return Promise.resolve();
    },
  );
  return {
    store,
    converter,
    transport,
    scratch,
    handoff,
    calls,
    startedAt,
    advance: (ms: number) => {
      now += ms;
    },
    get now() {
      return now;
    },
    get group() {
      return group;
    },
    set group(value: boolean) {
      group = value;
    },
    get blob() {
      return blob;
    },
    set creationSettled(value: boolean) {
      creationSettled = value;
    },
    set deletionSettled(value: boolean) {
      deletionSettled = value;
    },
    set blobAbsent(value: boolean) {
      blobAbsent = value;
    },
    set exitCode(value: number) {
      exitCode = value;
    },
    set resultBytes(value: Uint8Array) {
      resultBytes = value;
    },
    set policyChange(value: (policy: AciPdfPolicy) => void) {
      policyChange = value;
    },
    set resourceChange(value: (resource: AciPdfResource) => void) {
      resourceChange = value;
    },
    set onCreate(value: () => Promise<void>) {
      onCreate = value;
    },
    set onDelete(value: () => Promise<void>) {
      onDelete = value;
    },
    set onPolicy(value: () => Promise<void>) {
      onPolicy = value;
    },
    get uploaded() {
      return uploaded;
    },
  };
}

Deno.test("ACI Blob conversion reserves ownership, uses its own policy contract and verifies retirement before returning", async () => {
  const test = setup();
  const result = await test.converter.convert(
    firstId,
    source,
    signal(),
    test.now + 105_000,
  );
  deepStrictEqual(result.pages[0].evidence.markdown, "Mix.");
  deepStrictEqual(test.uploaded, source);
  deepStrictEqual([test.group, test.blob], [false, false]);
  deepStrictEqual(test.calls, [
    "policy",
    "blob-create",
    "blob-upload",
    "key",
    "aci-create",
    "inspect",
    "exit",
    "read",
    "blob-delete",
    "reconcile",
    "aci-delete",
    "reconcile",
    "pause:30000",
    "blob-absent",
  ]);
  const receipt = await test.converter.receipt(firstId);
  ok(receipt);
  deepStrictEqual(receipt.phase, "cleaned");
  deepStrictEqual(receipt.outcome, "converted");
  deepStrictEqual(Date.parse(receipt.workDeadline) - test.startedAt, 55_000);
  deepStrictEqual(Date.parse(receipt.cleanupDeadline) - test.startedAt, 95_000);
  deepStrictEqual(Date.parse(receipt.deadline) - test.startedAt, 105_000);
  deepStrictEqual(await test.store.get(admissionKey), null);
  const serialized = JSON.stringify(receipt);
  ok(
    !serialized.includes("sig=") &&
      !serialized.includes("synthetic signing key"),
  );
  ok(!serialized.includes("Mix.") && !serialized.includes("PDF_BLOB_CONFIG"));
});

for (
  const field of [
    "noInternet",
    "noUnrelatedPrivateTraffic",
    "platformDnsBlocked",
    "metadataBlocked",
    "tlsVerified",
    "imageRunsAsNonRoot",
    "independentCleanupEnabled",
  ] as const
) {
  Deno.test(`ACI policy rejects unverified ${field} before source transfer or token creation`, async () => {
    const test = setup();
    test.policyChange = (policy) => {
      policy[field] = false;
    };
    await code(
      test.converter.convert(firstId, source, signal(), test.now + 105_000),
      "aci_pdf_policy",
    );
    deepStrictEqual(test.calls, ["policy"]);
    deepStrictEqual((await test.converter.receipt(firstId))?.phase, "cleaned");
  });
}

Deno.test("ACI worker policy mismatches, nonzero exits and malformed results clean remote state without returning instructions", async () => {
  for (
    const fault of [
      "identity",
      "public-ip",
      "volumes",
      "restart",
      "image",
      "exit",
      "bundle",
    ] as const
  ) {
    const test = setup();
    test.resourceChange = (resource) => {
      if (fault === "identity") resource.identities.push(firstId);
      if (fault === "public-ip") resource.publicIp = "203.0.113.1";
      if (fault === "volumes") {
        resource.volumes.push("source-containing-volume");
      }
      if (fault === "restart") resource.restartPolicy = "Always";
      if (fault === "image") resource.image = "mutable:latest";
    };
    if (fault === "exit") test.exitCode = 1;
    if (fault === "bundle") test.resultBytes = new Uint8Array([0]);
    await rejects(
      test.converter.convert(firstId, source, signal(), test.now + 105_000),
    );
    deepStrictEqual(
      (await test.converter.receipt(firstId))?.outcome,
      "unknown",
    );
    deepStrictEqual([test.group, test.blob], [false, false]);
    deepStrictEqual(await test.store.get(admissionKey), null);
  }
});

Deno.test("lost create replies cannot release admission on a resource 404 while creation remains unsettled", async () => {
  const test = setup();
  test.onCreate = () => {
    test.group = false;
    test.creationSettled = false;
    throw new Error("Synthetic lost create reply");
  };
  await code(
    test.converter.convert(firstId, source, signal(), test.now + 105_000),
    "aci_pdf_cleanup_pending",
  );
  const receipt = await test.converter.receipt(firstId);
  deepStrictEqual(receipt?.creationOperation, "create-operation");
  deepStrictEqual(receipt?.phase, "cleanup");
  ok(await test.store.get(admissionKey));
  await code(
    test.converter.convert(secondId, source, signal(), test.now + 105_000),
    "aci_pdf_busy",
  );
  test.group = true;
  test.creationSettled = true;
  deepStrictEqual((await test.converter.recover(firstId)).phase, "cleaned");
  deepStrictEqual(test.group, false);
  deepStrictEqual(await test.store.get(admissionKey), null);
  deepStrictEqual(test.calls.filter((call) => call === "aci-create").length, 1);
});

Deno.test("uncertain group deletion or lingering Blob namespaces preserve admission until separately confirmed", async () => {
  for (const fault of ["deletion", "blob"] as const) {
    const test = setup();
    if (fault === "deletion") test.deletionSettled = false;
    else test.blobAbsent = false;
    await code(
      test.converter.convert(firstId, source, signal(), test.now + 105_000),
      "aci_pdf_cleanup_pending",
    );
    ok(await test.store.get(admissionKey));
    test.deletionSettled = true;
    test.blobAbsent = true;
    deepStrictEqual((await test.converter.recover(firstId)).phase, "cleaned");
    deepStrictEqual(
      test.calls.filter((call) => call === "blob-delete").length,
      1,
    );
  }
});

Deno.test("caller cancellation still retires Blob input and the ACI group with an independent cleanup signal", async () => {
  const test = setup();
  const caller = new AbortController();
  test.onCreate = () => {
    caller.abort(new Error("Synthetic caller cancellation"));
    return Promise.resolve();
  };
  await rejects(
    test.converter.convert(firstId, source, caller.signal, test.now + 105_000),
  );
  deepStrictEqual((await test.converter.receipt(firstId))?.phase, "cleaned");
  deepStrictEqual([test.group, test.blob], [false, false]);
  ok(!test.calls.includes("read"));
});

Deno.test("ACI work never borrows the Blob retirement or service publication reserves", async () => {
  const test = setup();
  test.onPolicy = () => {
    test.advance(55_000);
    return Promise.resolve();
  };
  await code(
    test.converter.convert(firstId, source, signal(), test.now + 105_000),
    "aci_pdf_deadline",
  );
  deepStrictEqual(test.calls, ["policy"]);
  const short = setup();
  await code(
    short.converter.convert(firstId, source, signal(), short.now + 50_000),
    "aci_pdf_deadline",
  );
  deepStrictEqual(short.calls, []);
  await code(
    short.converter.convert(firstId, source, signal(), short.now + 105_001),
    "aci_pdf_deadline",
  );
  const slowCleanup = setup();
  slowCleanup.onCreate = () => {
    slowCleanup.advance(54_000);
    return Promise.resolve();
  };
  slowCleanup.onDelete = () => {
    slowCleanup.advance(42_000);
    return Promise.resolve();
  };
  await code(
    slowCleanup.converter.convert(
      firstId,
      source,
      signal(),
      slowCleanup.now + 105_000,
    ),
    "aci_pdf_cleanup_pending",
  );
  ok(await slowCleanup.store.get(admissionKey));
  deepStrictEqual(slowCleanup.calls.includes("blob-absent"), false);
  deepStrictEqual(
    (await slowCleanup.converter.recover(firstId)).phase,
    "cleaned",
  );
});

Deno.test("unowned resource observations and corrupt recovery state cannot authorize deletion or release admission", async () => {
  const unowned = setup();
  const reconcile = unowned.transport.reconcile;
  unowned.transport.reconcile = async (...args) => ({
    ...await reconcile(...args),
    attemptId: secondId,
  });
  await code(
    unowned.converter.convert(firstId, source, signal(), unowned.now + 105_000),
    "aci_pdf_cleanup_pending",
  );
  deepStrictEqual(unowned.calls.includes("aci-delete"), false);
  ok(await unowned.store.get(admissionKey));
  const beforeWrongScope = [...unowned.calls];
  const changedAccount = new AciPdfConverter(
    unowned.store,
    new PdfBlobHandoff(
      unowned.scratch,
      "otherscratch",
      profile.endpointIp,
      () => unowned.now,
    ),
    unowned.transport,
    { ...profile, account: "otherscratch" },
    () => unowned.now,
  );
  await code(changedAccount.recover(firstId), "aci_pdf_state");
  deepStrictEqual(unowned.calls, beforeWrongScope);
  const stored = await unowned.store.get(admissionKey);
  const receipt: AciPdfReceipt = JSON.parse(
    new TextDecoder().decode(stored!.bytes),
  );
  receipt.creationOperation =
    "https://management.azure.com/operations/unsafe?sig=private";
  await unowned.store.put(admissionKey, encode(receipt), "application/json", {
    ifMatch: stored!.etag,
  });
  const before = [...unowned.calls];
  await code(unowned.converter.recover(firstId), "aci_pdf_state");
  deepStrictEqual(unowned.calls, before);
});

Deno.test("operation callbacks reject credential-bearing or cross-subscription identifiers before persisting them", async () => {
  for (
    const operationId of [
      "https://management.azure.com/operations/unsafe?sig=private",
      "create-operation?sig=private",
      `/subscriptions/${secondId}/providers/Microsoft.ContainerInstance/locations/eastus/operations/create-operation`,
    ]
  ) {
    const test = setup();
    const create = test.transport.create;
    test.transport.create = (request, record, parentSignal) =>
      create(request, () => record(operationId), parentSignal);
    await code(
      test.converter.convert(firstId, source, signal(), test.now + 105_000),
      "aci_pdf_state",
    );
    const saved = await test.store.get(
      `state/preparation/aci-attempts/${firstId}.json`,
    );
    ok(saved);
    const text = new TextDecoder().decode(saved.bytes);
    deepStrictEqual(text.includes(operationId), false);
    deepStrictEqual(JSON.parse(text).creationOperation, null);
    deepStrictEqual((await test.converter.receipt(firstId))?.phase, "cleaned");
  }
});

Deno.test("duplicate conversion never overwrites a cleaned receipt even with identical injected timestamps", async () => {
  const test = setup();
  await test.converter.convert(firstId, source, signal(), test.now + 105_000);
  const previous = await test.converter.receipt(firstId);
  test.advance(-30_000);
  await code(
    test.converter.convert(firstId, source, signal(), test.now + 105_000),
    "aci_pdf_attempt_exists",
  );
  deepStrictEqual(await test.converter.receipt(firstId), previous);
  deepStrictEqual(await test.store.get(admissionKey), null);
  deepStrictEqual(test.calls.filter((call) => call === "aci-create").length, 1);
});

Deno.test("uncertain initial admission writes leave recovery state but cannot create Blob or ACI resources", async () => {
  class UncertainStore extends MemoryStore {
    override async put(...args: Parameters<MemoryStore["put"]>) {
      const etag = await super.put(...args);
      if (args[0] === admissionKey && "ifNoneMatch" in args[3]) {
        throw new StorageUncertain("put", args[0]);
      }
      return etag;
    }
  }
  const test = setup(new UncertainStore());
  await rejects(
    test.converter.convert(firstId, source, signal(), test.now + 105_000),
  );
  deepStrictEqual(test.calls, []);
  await code(test.converter.recover(firstId), "aci_pdf_in_progress");
  test.advance(55_000);
  deepStrictEqual((await test.converter.recover(firstId)).phase, "cleaned");
  deepStrictEqual(test.calls, []);
});

Deno.test("shared PDF service publishes only after verified ACI/Blob cleanup and replays without conversion", async () => {
  const test = setup();
  const projects = new Projects(test.store, () => new Date(test.now));
  const imports = new PdfImports(
    test.store,
    projects,
    test.converter,
    undefined,
    () => test.now,
  );
  const result = await imports.start(
    firstId,
    source,
    "Synthetic.pdf",
    signal(),
  );
  deepStrictEqual(result.attempt.status, "published");
  deepStrictEqual(result.attempt.cleanup, "cleaned");
  deepStrictEqual((await projects.sourceText(result.project.id)).text, "Mix.");
  deepStrictEqual(
    (await projects.workingInstructions(result.project.id)).originalSections,
    [],
  );
  const replay = await imports.start(
    firstId,
    source,
    "Synthetic.pdf",
    signal(),
  );
  deepStrictEqual(replay.project.id, result.project.id);
  deepStrictEqual(replay.replayed, true);
  deepStrictEqual(test.calls.filter((call) => call === "aci-create").length, 1);
  const failed = setup();
  failed.blobAbsent = false;
  const failedProjects = new Projects(failed.store, () => new Date(failed.now));
  const failedImports = new PdfImports(
    failed.store,
    failedProjects,
    failed.converter,
    undefined,
    () => failed.now,
  );
  await rejects(
    failedImports.start(firstId, source, "Synthetic.pdf", signal()),
  );
  deepStrictEqual(await failedProjects.list(), []);
  ok(await failed.store.get("state/preparation/import-admission.json"));
});

Deno.test("shared API accepts the ACI converter seam without enabling live conversion by default", async () => {
  const test = setup();
  const config = readConfig({
    ASSISTANT_API_TOKEN: "synthetic-service-token-000000000000000000000",
    ENTRA_TENANT_ID: firstId,
    ENTRA_OWNER_OID: firstId,
    ENTRA_SPA_CLIENT_ID: firstId,
    ENTRA_API_AUDIENCE: firstId,
    ENTRA_SCOPE: "access_as_user",
    STORAGE_MODE: "memory",
    ALLOW_INSECURE_LOCAL_DEV: "true",
  });
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const token = await new SignJWT({
    tid: firstId,
    oid: firstId,
    scp: config.scope,
    ver: "2.0",
  }).setProtectedHeader({ alg: "RS256" })
    .setIssuer(`https://login.microsoftonline.com/${firstId}/v2.0`)
    .setAudience(config.audience).setExpirationTime("5m").sign(privateKey);
  const auth = new Auth(config, () => Promise.resolve(publicKey));
  const app = createApp(config, test.store, {
    auth,
    pdfPreparation: {
      converter: {
        convert: (id, input, parentSignal, deadline) => {
          test.advance(deadline - 105_000 - test.now);
          return test.converter.convert(id, input, parentSignal, deadline);
        },
        receipt: (...args) => test.converter.receipt(...args),
        recover: (...args) => test.converter.recover(...args),
      },
    },
  });
  const upload = () => {
    const form = new FormData();
    form.set(
      "file",
      new File([source], "Synthetic.pdf", { type: "application/pdf" }),
    );
    form.set("importId", firstId);
    return new Request("https://assistant.invalid/v1/projects/from-pdf", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    });
  };
  const response = await app(upload());
  deepStrictEqual(response.status, 201);
  const saved = await response.json();
  deepStrictEqual(saved.attempt.status, "published");
  const section = await app(
    new Request(
      `https://assistant.invalid/v1/projects/${saved.project.id}/working-instructions?sectionId=page-1&expectedRevision=${saved.project.revision}`,
      { headers: { authorization: `Bearer ${token}` } },
    ),
  );
  deepStrictEqual(section.status, 200);
  deepStrictEqual(
    (await section.json()).originalSections[0].originalMarkdown,
    "Mix.",
  );
  const normal = createApp(config, new MemoryStore(), { auth });
  const disabled = await normal(upload());
  deepStrictEqual(disabled.status, 503);
  deepStrictEqual(
    (await disabled.json()).error.code,
    "pdf_preparation_unavailable",
  );
});

Deno.test("Azure ARM transport and durable controller complete a synthetic conversion without exposing grant contents in receipts", async () => {
  const test = setup();
  const groupId =
    `${profile.resourceGroupId}/providers/Microsoft.ContainerInstance/containerGroups/rrpdf-${firstId}`;
  const operationPath =
    `/subscriptions/${firstId}/providers/Microsoft.ContainerInstance/locations/eastus/operations/create-test`;
  const deletePath = operationPath.replace("create-test", "delete-test");
  let present = false;
  const methods: string[] = [];
  const transport = new AzureAciPdfTransport({
    profile,
    location: "eastus",
    now: () => test.now,
    credential: {
      getToken: () =>
        Promise.resolve({
          token: "synthetic-arm-token",
          expiresOnTimestamp: test.now + 60_000,
        }),
    },
    verifyPolicy: (...args) => test.transport.verifyPolicy(...args),
    pause: (ms) => {
      test.advance(ms);
      return Promise.resolve();
    },
    fetch: async (input, init) => {
      if (
        String(input) ===
          `https://management.azure.com${operationPath}?api-version=2025-09-01`
      ) {
        return Response.json({ status: "Succeeded" });
      }
      if (
        String(input) ===
          `https://management.azure.com${deletePath}?api-version=2025-09-01`
      ) {
        return new Response(null, { status: 204 });
      }
      deepStrictEqual(
        String(input),
        `https://management.azure.com${groupId}?api-version=2025-09-01`,
      );
      methods.push(init!.method!);
      if (init!.method === "PUT") {
        const active = await test.store.get(admissionKey);
        const saved: AciPdfReceipt = JSON.parse(
          new TextDecoder().decode(active!.bytes),
        );
        ok(saved.creationStarted && saved.blob);
        ok(String(init!.body).includes('"secureValue"'));
        present = true;
      } else if (init!.method === "DELETE") {
        present = false;
        return new Response(null, {
          status: 202,
          headers: {
            location:
              `https://management.azure.com${deletePath}?api-version=2025-09-01`,
          },
        });
      } else if (!present) {
        return new Response(null, { status: 404 });
      }
      return Response.json({
        id: groupId,
        location: "eastus",
        tags: {
          rrpdf: "1",
          attemptid: firstId,
          expiresat: new Date(test.now + 50_000).toISOString(),
        },
        properties: {
          osType: "Linux",
          restartPolicy: "Never",
          provisioningState: "Succeeded",
          subnetIds: [{ id: profile.subnetId }],
          containers: [{
            name: "converter",
            properties: {
              image: profile.image,
              environmentVariables: [{ name: "PDF_BLOB_CONFIG" }],
              resources: { requests: { cpu: 1, memoryInGB: 2 } },
              instanceView: {
                currentState: { state: "Terminated", exitCode: 0 },
              },
            },
          }],
        },
      }, {
        status: init!.method === "PUT" ? 201 : 200,
        headers: init!.method === "PUT"
          ? {
            "azure-asyncoperation":
              `https://management.azure.com${operationPath}?api-version=2025-09-01`,
          }
          : {},
      });
    },
  });
  const converter = new AciPdfConverter(
    test.store,
    test.handoff,
    transport,
    profile,
    () => test.now,
    (ms) => {
      test.advance(ms);
      return Promise.resolve();
    },
  );
  const result = await converter.convert(
    firstId,
    source,
    signal(),
    test.now + 105_000,
  );
  deepStrictEqual(result.manifest.source.sha256, sha256(source));
  deepStrictEqual(methods, [
    "GET",
    "PUT",
    "GET",
    "GET",
    "GET",
    "GET",
    "DELETE",
    "GET",
  ]);
  deepStrictEqual(present, false);
  deepStrictEqual(await test.store.get(admissionKey), null);
  const saved = await converter.receipt(firstId);
  deepStrictEqual(saved?.phase, "cleaned");
  deepStrictEqual([saved?.creationOperation, saved?.deletionOperation], [
    `arm-async:${operationPath}`,
    `arm-location:${deletePath}`,
  ]);
  deepStrictEqual(JSON.stringify(saved).includes("sig="), false);
});

Deno.test("unsafe profiles, mutable images and mismatched private endpoint handoffs fail before any request", () => {
  const test = setup();
  for (
    const changes of [
      { image: "example.azurecr.io/pdf:latest" },
      { account: "otherscratch" },
      { endpointIp: "192.8.1.4" },
      { endpointIp: "172.2.1.4" },
      { endpointIp: "10.243.1.004" },
      { endpointIp: "10.243.1.5" },
      {
        resourceGroupId: `/subscriptions/${firstId}/resourceGroups/production`,
      },
    ]
  ) {
    throws(() =>
      new AciPdfConverter(test.store, test.handoff, test.transport, {
        ...profile,
        ...changes,
      })
    );
  }
  deepStrictEqual(test.calls, []);
});
