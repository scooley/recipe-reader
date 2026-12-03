import { deepStrictEqual, ok, rejects } from "node:assert/strict";
import { sha256 } from "../src/documents.ts";
import { HttpError, StorageConflict, StorageUncertain } from "../src/errors.ts";
import {
  SandboxConverter,
  type SandboxInspection,
  type SandboxInventory,
  type SandboxReceipt,
  type SandboxRequest,
  type SandboxTransport,
  SandboxTransportError,
} from "../src/sandbox.ts";
import { MemoryStore } from "../src/storage.ts";
import { PdfImports } from "../src/operations.ts";
import { Projects } from "../src/projects.ts";
import { createApp } from "../src/server.ts";
import { readConfig } from "../src/config.ts";
import { Auth } from "../src/auth.ts";
import { ModelBudget } from "../src/model-budget.ts";
import {
  type PatternReviewRequest,
  reviewTextTokenBound,
} from "../src/assistance.ts";
import { generateKeyPair, SignJWT } from "jose";

const admissionKey = "state/preparation/admission.json";
const firstId = "00000000-0000-4000-8000-000000000001";
const secondId = "00000000-0000-4000-8000-000000000002";
const source = new TextEncoder().encode("%PDF-1.7 synthetic generic input");
const image = { id: "approved-image", digest: `sha256:${"a".repeat(64)}` };
const encode = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));

function artifacts(): Map<string, Uint8Array> {
  const png = Uint8Array.fromBase64(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAC0lEQVR4nGNgQAYAAA4AAamRc7EAAAAASUVORK5CYII=",
  );
  const page = encode({
    page: 1,
    markdown: "Mix.",
    lines: [{ id: "p1-l1", text: "Mix.", bbox: [0, 0, 1, 1] }],
    links: [],
    textStatus: "extracted",
  });
  return new Map([
    ["pages/1.json", page],
    ["pages/1.png", png],
    [
      "manifest.json",
      encode({
        schema: 1,
        mode: "pymupdf-heuristic",
        versions: { pymupdf: "2.1", pymupdf4llm: "2.1" },
        source: { size: source.length, sha256: sha256(source) },
        textCharacters: 4,
        rawCharacters: 4,
        artifactBytes: page.length + png.length,
        pages: [{
          page: 1,
          widthPoints: 1.5,
          heightPoints: 1.5,
          extraction: {
            path: "pages/1.json",
            size: page.length,
            sha256: sha256(page),
          },
          image: {
            path: "pages/1.png",
            size: png.length,
            sha256: sha256(png),
            width: 2,
            height: 2,
            dpi: 96,
          },
        }],
      }),
    ],
  ]);
}

class FakeTransport implements SandboxTransport {
  readonly calls: string[] = [];
  readonly files = artifacts();
  readonly sandboxes = new Map<string, string>();
  readonly snapshots = new Map<
    string,
    { attemptId: string; sandboxId: string }
  >();
  readonly created = Promise.withResolvers<void>();
  request!: SandboxRequest;
  settled = true;
  complete = true;
  omitAbsences = false;
  failDelete = false;
  lateSnapshot = false;
  exitCode = 0;
  onCreate?: () => Promise<void>;
  onInspect?: () => Promise<void>;
  onWrite?: (bytes: Uint8Array) => Promise<void>;
  alterInspection?: (value: SandboxInspection) => void;

  async create(
    request: SandboxRequest,
    recordOperation: (id: string) => Promise<void>,
    signal: AbortSignal,
  ): Promise<{ id: string }> {
    signal.throwIfAborted();
    this.calls.push("create");
    this.request = structuredClone(request);
    await recordOperation("poller-1");
    await this.onCreate?.();
    this.sandboxes.set("sandbox-1", request.labels["recipe-reader-attempt"]);
    this.settled = true;
    this.created.resolve();
    return { id: "sandbox-1" };
  }

  async inspect(id: string, signal: AbortSignal): Promise<SandboxInspection> {
    signal.throwIfAborted();
    this.calls.push("inspect");
    await this.onInspect?.();
    const result: SandboxInspection = {
      id,
      attemptId: this.sandboxes.get(id)!,
      running: true,
      image: { ...image },
      cpuCores: 0.25,
      memoryMiB: 512,
      environment: {},
      identities: [],
      ports: [],
      volumes: [],
      connections: [],
      egress: {
        defaultAction: "Deny",
        trafficInspection: "Full",
        hostRules: [],
        rules: [],
        proxyBypassed: false,
        effective: true,
      },
      controllerLoss: {
        terminationVerified: true,
        sourceDeletionVerified: true,
        includesSnapshots: true,
        deadline: this.request.deadline,
      },
    };
    this.alterInspection?.(result);
    return result;
  }

  async writeSource(
    id: string,
    bytes: Uint8Array,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    ok(this.sandboxes.has(id));
    this.calls.push("write");
    deepStrictEqual(bytes, source);
    await this.onWrite?.(bytes);
  }

  executeConverter(
    id: string,
    signal: AbortSignal,
  ): Promise<{ exitCode: number }> {
    signal.throwIfAborted();
    ok(this.sandboxes.has(id));
    this.calls.push("execute");
    return Promise.resolve({ exitCode: this.exitCode });
  }

  readArtifact(
    id: string,
    path: string,
    maximumBytes: number,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    signal.throwIfAborted();
    ok(this.sandboxes.has(id));
    this.calls.push(`read:${path}`);
    const bytes = this.files.get(path);
    ok(bytes && bytes.length <= maximumBytes);
    return Promise.resolve(bytes);
  }

  reconcile(
    receipt: Readonly<SandboxReceipt>,
    signal: AbortSignal,
  ): Promise<SandboxInventory> {
    signal.throwIfAborted();
    this.calls.push("reconcile");
    return Promise.resolve({
      complete: this.complete,
      settled: this.settled,
      sandboxes: [...this.sandboxes].map(([id, attemptId]) => ({
        id,
        attemptId,
      })),
      snapshots: [...this.snapshots].map(([id, owner]) => ({ id, ...owner })),
      absentSandboxIds: this.omitAbsences
        ? []
        : receipt.sandboxIds.filter((id) => !this.sandboxes.has(id)),
      absentSnapshotIds: this.omitAbsences
        ? []
        : receipt.snapshotIds.filter((id) => !this.snapshots.has(id)),
    });
  }

  deleteSandbox(id: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.calls.push(`delete:${id}`);
    if (this.failDelete) {
      return Promise.reject(new SandboxTransportError("uncertain"));
    }
    const attemptId = this.sandboxes.get(id)!;
    this.sandboxes.delete(id);
    if (this.lateSnapshot) {
      this.snapshots.set("snapshot-late", { sandboxId: id, attemptId });
      this.lateSnapshot = false;
    }
    return Promise.resolve();
  }

  deleteSnapshot(id: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.calls.push(`delete:${id}`);
    this.snapshots.delete(id);
    return Promise.resolve();
  }
}

function setup(store = new MemoryStore()) {
  const transport = new FakeTransport();
  let time = Date.parse("2026-11-27T07:00:00.000Z");
  const converter = new SandboxConverter(
    store,
    transport,
    image,
    () => new Date(time),
  );
  return {
    store,
    transport,
    converter,
    advance: (milliseconds: number) => time += milliseconds,
  };
}

async function code(
  promise: Promise<unknown>,
  expected: string,
): Promise<void> {
  await rejects(
    promise,
    (error: unknown) => error instanceof HttpError && error.code === expected,
  );
}

Deno.test("sandbox conversion persists ownership before I/O, validates artifacts and confirms deletion before returning", async () => {
  const { converter, transport, store } = setup();
  transport.onCreate = async () => {
    const record = await converter.receipt(firstId);
    deepStrictEqual([record?.phase, record?.operationId], [
      "creating",
      "poller-1",
    ]);
    ok(await store.get(`state/preparation/attempts/${firstId}.json`));
  };
  transport.onInspect = async () => {
    deepStrictEqual((await converter.receipt(firstId))?.sandboxIds, [
      "sandbox-1",
    ]);
  };
  const result = await converter.convert(
    firstId,
    source,
    new AbortController().signal,
  );
  deepStrictEqual(result.pages[0].evidence.markdown, "Mix.");
  deepStrictEqual(transport.calls, [
    "create",
    "inspect",
    "write",
    "execute",
    "read:manifest.json",
    "read:pages/1.json",
    "read:pages/1.png",
    "reconcile",
    "delete:sandbox-1",
    "reconcile",
  ]);
  deepStrictEqual(await store.get(admissionKey), null);
  const receipt = await converter.receipt(firstId);
  deepStrictEqual([receipt?.phase, receipt?.outcome], ["cleaned", "converted"]);
  const saved = new TextDecoder().decode(
    (await store.get(`state/preparation/attempts/${firstId}.json`))!.bytes,
  );
  ok(
    !saved.includes("Mix.") && !saved.includes("%PDF") &&
      !saved.includes("synthetic generic input"),
  );
});

for (
  const [name, change] of Object.entries<(value: SandboxInspection) => void>({
    owner: (v) => v.attemptId = secondId,
    image: (v) => v.image.digest = `sha256:${"b".repeat(64)}`,
    identity: (v) => v.identities.push("unexpected-identity"),
    environment: (v) => v.environment.UNEXPECTED = "synthetic",
    ports: (v) => v.ports.push(8080),
    volumes: (v) => v.volumes.push("shared-volume"),
    connections: (v) => v.connections.push("upstream"),
    egress: (v) => v.egress.defaultAction = "Allow",
    rule: (v) => v.egress.rules.push({ action: "Allow" }),
    bypass: (v) => v.egress.proxyBypassed = true,
    propagation: (v) => v.egress.effective = false,
    controllerLoss: (v) => v.controllerLoss.terminationVerified = false,
    snapshots: (v) => v.controllerLoss.includesSnapshots = false,
    missingEgress: (v) => Reflect.deleteProperty(v, "egress"),
    missingRuntimeIdentity: (v) => Reflect.deleteProperty(v, "identities"),
  })
) {
  Deno.test(`sandbox rejects unverified ${name} before transferring input`, async () => {
    const { converter, transport, store } = setup();
    transport.alterInspection = change;
    await code(
      converter.convert(firstId, source, new AbortController().signal),
      "sandbox_policy",
    );
    ok(!transport.calls.includes("write"));
    deepStrictEqual(transport.sandboxes.size, 0);
    deepStrictEqual(await store.get(admissionKey), null);
  });
}

Deno.test("uncertain deletion keeps shared admission blocked until another coordinator confirms cleanup", async () => {
  const { converter, transport, store } = setup();
  transport.failDelete = true;
  await code(
    converter.convert(firstId, source, new AbortController().signal),
    "sandbox_cleanup_pending",
  );
  await code(
    converter.convert(secondId, source, new AbortController().signal),
    "sandbox_busy",
  );
  transport.failDelete = false;
  const recovered = new SandboxConverter(store, transport, image);
  deepStrictEqual((await recovered.recover(firstId)).phase, "cleaned");
  const calls = transport.calls.length;
  await recovered.recover(firstId);
  deepStrictEqual(transport.calls.length, calls);
  deepStrictEqual(await store.get(admissionKey), null);
});

Deno.test("a cancelled create cannot release admission based on an empty resource listing", async () => {
  const { converter, transport, store } = setup();
  const cancellation = new AbortController();
  const resume = Promise.withResolvers<void>();
  transport.onCreate = () => {
    transport.settled = false;
    cancellation.abort();
    return resume.promise;
  };
  await code(
    converter.convert(firstId, source, cancellation.signal),
    "sandbox_cleanup_pending",
  );
  deepStrictEqual((await converter.receipt(firstId))?.operationId, "poller-1");
  await code(
    converter.convert(secondId, source, new AbortController().signal),
    "sandbox_busy",
  );
  resume.resolve();
  await transport.created.promise;
  deepStrictEqual((await converter.recover(firstId)).phase, "cleaned");
  ok(!transport.calls.includes("write"));
  deepStrictEqual(await store.get(admissionKey), null);
});

Deno.test("a snapshot appearing during deletion is recorded and blocks admission until explicitly deleted", async () => {
  const { converter, transport } = setup();
  transport.lateSnapshot = true;
  await code(
    converter.convert(firstId, source, new AbortController().signal),
    "sandbox_cleanup_pending",
  );
  deepStrictEqual((await converter.receipt(firstId))?.snapshotIds, [
    "snapshot-late",
  ]);
  deepStrictEqual((await converter.recover(firstId)).phase, "cleaned");
  ok(transport.calls.includes("delete:snapshot-late"));
});

Deno.test("resource absence and inventory completeness must be explicit, not inferred", async () => {
  for (const field of ["omitAbsences", "complete"] as const) {
    const { converter, transport } = setup();
    transport[field] = field === "omitAbsences";
    await code(
      converter.convert(firstId, source, new AbortController().signal),
      "sandbox_cleanup_pending",
    );
    transport.omitAbsences = false;
    transport.complete = true;
    await converter.recover(firstId);
  }
});

Deno.test("recovery never deletes resources belonging to another attempt", async () => {
  const { converter, transport } = setup();
  transport.onInspect = () => {
    transport.snapshots.set("foreign-snapshot", {
      attemptId: secondId,
      sandboxId: "sandbox-1",
    });
    return Promise.resolve();
  };
  await code(
    converter.convert(firstId, source, new AbortController().signal),
    "sandbox_cleanup_pending",
  );
  ok(!transport.calls.some((item) => item.startsWith("delete:")));
  deepStrictEqual(transport.snapshots.size, 1);
});

Deno.test("deadline exhaustion skips input and active attempts cannot be recovered prematurely", async () => {
  const { converter, transport, advance } = setup();
  transport.onInspect = async () => {
    await code(converter.recover(firstId), "sandbox_in_progress");
    advance(96_000);
  };
  await code(
    converter.convert(firstId, source, new AbortController().signal),
    "sandbox_deadline",
  );
  ok(!transport.calls.includes("write"));
  deepStrictEqual((await converter.receipt(firstId))?.phase, "cleaned");
});

Deno.test("concurrent coordinators cannot create twice or repeat a completed attempt", async () => {
  const { converter, transport, store } = setup();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  transport.onCreate = () => {
    entered.resolve();
    return resume.promise;
  };
  const running = converter.convert(
    firstId,
    source,
    new AbortController().signal,
  );
  await entered.promise;
  const other = new SandboxConverter(store, transport, image);
  await code(
    other.convert(secondId, source, new AbortController().signal),
    "sandbox_busy",
  );
  resume.resolve();
  await running;
  const original = await converter.receipt(firstId);
  await code(
    converter.convert(firstId, source, new AbortController().signal),
    "sandbox_attempt_exists",
  );
  deepStrictEqual(await converter.receipt(firstId), original);
  deepStrictEqual(
    transport.calls.filter((item) => item === "create").length,
    1,
  );
});

Deno.test("failed artifact validation and nonzero converter exit still clean up without publishing a result", async () => {
  for (const failWorker of [false, true]) {
    const { converter, transport, store } = setup();
    if (failWorker) transport.exitCode = 1;
    else transport.files.set("manifest.json", encode({ schema: "invalid" }));
    await code(
      converter.convert(firstId, source, new AbortController().signal),
      failWorker ? "sandbox_worker_failed" : "invalid_conversion",
    );
    deepStrictEqual(await store.get(admissionKey), null);
    deepStrictEqual((await converter.receipt(firstId))?.outcome, "unknown");
  }
});

Deno.test("an uncertain receipt write cannot cause unregistered sandbox creation", async () => {
  class UncertainStore extends MemoryStore {
    override async put(
      ...args: Parameters<MemoryStore["put"]>
    ): Promise<string> {
      const etag = await super.put(...args);
      if (
        args[0].startsWith("state/preparation/attempts/") &&
        JSON.parse(new TextDecoder().decode(args[1])).phase === "registered"
      ) throw new StorageUncertain("put", args[0]);
      return etag;
    }
  }
  const { converter, transport, store } = setup(new UncertainStore());
  await rejects(
    converter.convert(firstId, source, new AbortController().signal),
    StorageUncertain,
  );
  deepStrictEqual(transport.calls, []);
  deepStrictEqual(await store.get(admissionKey), null);
});

Deno.test("a lost create reply is reconciled by durable ownership, not a second create", async () => {
  const { converter, transport, store } = setup();
  transport.onCreate = () => {
    transport.sandboxes.set("sandbox-lost", firstId);
    return Promise.reject(new SandboxTransportError("uncertain"));
  };
  await code(
    converter.convert(firstId, source, new AbortController().signal),
    "sandbox_transport",
  );
  deepStrictEqual((await converter.receipt(firstId))?.sandboxIds, [
    "sandbox-lost",
  ]);
  ok(transport.calls.includes("delete:sandbox-lost"));
  deepStrictEqual(
    transport.calls.filter((value) => value === "create").length,
    1,
  );
  deepStrictEqual(await store.get(admissionKey), null);
});

Deno.test("a late conditional receipt write cannot overwrite recovered history", async () => {
  class DelayedArchive extends MemoryStore {
    delayed: (() => Promise<string>) | null = null;
    override put(...args: Parameters<MemoryStore["put"]>): Promise<string> {
      if (
        !this.delayed && args[0].startsWith("state/preparation/attempts/") &&
        JSON.parse(new TextDecoder().decode(args[1])).phase === "cleaned"
      ) {
        this.delayed = () => super.put(...args);
        return Promise.reject(new StorageUncertain("put", args[0]));
      }
      return super.put(...args);
    }
  }
  const store = new DelayedArchive();
  const { converter, transport } = setup(store);
  await code(
    converter.convert(firstId, source, new AbortController().signal),
    "sandbox_cleanup_pending",
  );
  ok(await store.get(admissionKey));
  const previousCalls = transport.calls.length;
  await converter.recover(firstId);
  deepStrictEqual(transport.calls.length, previousCalls);
  await rejects(store.delayed!, StorageConflict);
  deepStrictEqual((await converter.receipt(firstId))?.outcome, "converted");
});

Deno.test("replayed attempts with changed input never alter the original receipt", async () => {
  const { converter, transport } = setup();
  await converter.convert(firstId, source, new AbortController().signal);
  const receipt = await converter.receipt(firstId);
  const changed = new TextEncoder().encode(
    "%PDF-1.7 different synthetic input",
  );
  await code(
    converter.convert(firstId, changed, new AbortController().signal),
    "sandbox_attempt_exists",
  );
  deepStrictEqual(await converter.receipt(firstId), receipt);
  deepStrictEqual(
    transport.calls.filter((value) => value === "create").length,
    1,
  );
});

Deno.test("cleanup ignores caller cancellation but retains an unsettled upload for recovery", async () => {
  const { converter, transport } = setup();
  const cancellation = new AbortController();
  const completeUpload = Promise.withResolvers<void>();
  transport.onWrite = () => {
    transport.settled = false;
    cancellation.abort();
    return completeUpload.promise;
  };
  await code(
    converter.convert(firstId, source, cancellation.signal),
    "sandbox_cleanup_pending",
  );
  ok(transport.calls.includes("delete:sandbox-1"));
  ok(!transport.calls.includes("execute"));
  completeUpload.resolve();
  transport.settled = true;
  deepStrictEqual((await converter.recover(firstId)).phase, "cleaned");
});

Deno.test("malformed recovery metadata fails closed without transport side effects", async () => {
  const { converter, store, transport } = setup();
  await store.put(
    admissionKey,
    encode({ schema: 99, attemptId: firstId }),
    "application/json",
    { ifNoneMatch: true },
  );
  await code(converter.recover(firstId), "sandbox_state");
  await code(
    converter.convert(secondId, source, new AbortController().signal),
    "sandbox_busy",
  );
  deepStrictEqual(transport.calls, []);
});

Deno.test("source bytes are pinned before asynchronous sandbox creation", async () => {
  const { converter, transport } = setup();
  const mutable = source.slice();
  transport.onCreate = () => {
    mutable.fill(0);
    return Promise.resolve();
  };
  await converter.convert(firstId, mutable, new AbortController().signal);
  deepStrictEqual(
    (await converter.receipt(firstId))?.source.sha256,
    sha256(source),
  );
});

Deno.test("invalid provider IDs cannot become deletion targets", async () => {
  const { converter, transport } = setup();
  transport.onInspect = () => {
    transport.snapshots.set("../foreign-resource", {
      attemptId: firstId,
      sandboxId: "sandbox-1",
    });
    return Promise.resolve();
  };
  await code(
    converter.convert(firstId, source, new AbortController().signal),
    "sandbox_cleanup_pending",
  );
  ok(!transport.calls.some((item) => item.startsWith("delete:")));
});

Deno.test("recovery releases a never-started duplicate even after an uncertain admission release", async () => {
  class UncertainRelease extends MemoryStore {
    failRelease = false;
    override remove(...args: Parameters<MemoryStore["remove"]>): Promise<void> {
      if (this.failRelease && args[0] === admissionKey) {
        this.failRelease = false;
        return Promise.reject(new StorageUncertain("remove", args[0]));
      }
      return super.remove(...args);
    }
  }
  const store = new UncertainRelease();
  const { converter, transport } = setup(store);
  await converter.convert(firstId, source, new AbortController().signal);
  const original = await converter.receipt(firstId);
  store.failRelease = true;
  await code(
    converter.convert(
      firstId,
      new TextEncoder().encode("%PDF-1.7 changed synthetic input"),
      new AbortController().signal,
    ),
    "sandbox_cleanup_pending",
  );
  await converter.recover(firstId);
  deepStrictEqual(await converter.receipt(firstId), original);
  deepStrictEqual(await store.get(admissionKey), null);
  deepStrictEqual(
    transport.calls.filter((value) => value === "create").length,
    1,
  );
});

Deno.test("an inconsistent creation fence cannot discard known resource recovery pointers", async () => {
  const { converter, transport, store } = setup();
  transport.failDelete = true;
  await code(
    converter.convert(firstId, source, new AbortController().signal),
    "sandbox_cleanup_pending",
  );
  const current = (await store.get(admissionKey))!;
  const receipt = JSON.parse(new TextDecoder().decode(current.bytes));
  receipt.creationStarted = false;
  await store.put(admissionKey, encode(receipt), "application/json", {
    ifMatch: current.etag,
  });
  const calls = transport.calls.length;
  await code(converter.recover(firstId), "sandbox_state");
  deepStrictEqual(transport.calls.length, calls);
  ok(await store.get(admissionKey));
});

function serviceSetup(store = new MemoryStore()) {
  const transport = new FakeTransport();
  const projects = new Projects(store);
  const converter = new SandboxConverter(store, transport, image);
  const imports = new PdfImports(store, projects, converter);
  return { store, transport, projects, converter, imports };
}

Deno.test("sandbox conversion shares the service deadline instead of starting another 105-second window", async () => {
  const { converter, transport, advance } = setup();
  const deadline = Date.parse("2026-11-27T07:00:20.000Z");
  transport.onInspect = () => {
    advance(11_000);
    return Promise.resolve();
  };
  await code(
    converter.convert(firstId, source, new AbortController().signal, deadline),
    "sandbox_deadline",
  );
  deepStrictEqual(transport.request.deadline, new Date(deadline).toISOString());
  ok(!transport.calls.includes("write"));
  deepStrictEqual((await converter.receipt(firstId))?.phase, "cleaned");
});

Deno.test("PDF import registers a hidden source fence before transfer and publishes exact evidence only after sandbox cleanup", async () => {
  const { store, transport, projects, imports } = serviceSetup();
  const notes = await projects.create("Existing notes");
  await projects.select(notes.id);
  const originalPage = transport.files.get("pages/1.json")!;
  const extraction = new TextEncoder().encode(
    `\n${new TextDecoder().decode(originalPage)}\n`,
  );
  transport.files.set("pages/1.json", extraction);
  const manifest = JSON.parse(
    new TextDecoder().decode(transport.files.get("manifest.json")),
  );
  manifest.pages[0].extraction = {
    path: "pages/1.json",
    size: extraction.length,
    sha256: sha256(extraction),
  };
  manifest.artifactBytes += extraction.length - originalPage.length;
  transport.files.set("manifest.json", encode(manifest));
  transport.onWrite = async () => {
    deepStrictEqual((await projects.list()).map((item) => item.id), [notes.id]);
    const records = await store.listProjectRecords();
    const key = records.find((item) => !item.includes(notes.id))!;
    const root = JSON.parse(
      new TextDecoder().decode((await store.get(key))!.bytes).split("\n")[1],
    );
    deepStrictEqual(root.status, "preparing");
    deepStrictEqual(root.sourceFence.writes[0].sandboxCleanup, "pending");
    deepStrictEqual(
      root.sourceFence.writes[0].artifacts[0].sha256,
      sha256(source),
    );
    await code(projects.detail(root.id), "not_found");
    await code(projects.complete(root.id, 1), "preparation_pending");
  };
  const result = await imports.start(
    firstId,
    source,
    "Synthetic pattern.pdf",
    new AbortController().signal,
  );
  deepStrictEqual(result.attempt.status, "published");
  deepStrictEqual(result.attempt.cleanup, "cleaned");
  deepStrictEqual(result.project.source?.preparation?.status, "not-reviewed");
  deepStrictEqual(result.project.source?.preparation?.unreviewedPages, [1]);
  deepStrictEqual((await projects.state()).activeProject?.id, notes.id);
  deepStrictEqual(transport.sandboxes.size, 0);
  const prefix = `projects/${result.project.id}/sources/${firstId}/`;
  deepStrictEqual(
    (await store.get(`${prefix}pages/1.json`))?.bytes,
    extraction,
  );
  const savedReview = JSON.parse(
    new TextDecoder().decode((await store.get(`${prefix}review.json`))!.bytes),
  );
  deepStrictEqual(savedReview.review.stopReason, "disabled");
  deepStrictEqual(savedReview.reference.coverage.unreviewedLineIds, ["p1-l1"]);
  deepStrictEqual((await projects.sourceText(result.project.id)).text, "Mix.");
  const replay = await imports.start(
    firstId,
    source,
    "Synthetic pattern.pdf",
    new AbortController().signal,
  );
  deepStrictEqual([replay.replayed, replay.project.id], [
    true,
    result.project.id,
  ]);
  deepStrictEqual(
    transport.calls.filter((item) => item === "create").length,
    1,
  );
  await code(
    imports.start(
      firstId,
      source,
      "Different.pdf",
      new AbortController().signal,
    ),
    "import_identity_conflict",
  );
  await imports.cleanup(firstId);
  ok(await store.get(`${prefix}reference.json`));
  await projects.complete(result.project.id, result.project.revision);
  deepStrictEqual(await store.list(prefix), []);
  await code(projects.sourcePage(result.project.id, 1), "not_found");
  ok(await store.get(`state/import-attempts/${firstId}.json`));
});

Deno.test("service preparation admission spans review/publication and active attempts cannot be cleaned or repeated", async () => {
  const { transport, imports, projects, store } = serviceSetup();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  transport.onWrite = async () => {
    entered.resolve();
    await resume.promise;
  };
  const pending = imports.start(
    firstId,
    source,
    "Synthetic.pdf",
    new AbortController().signal,
  );
  await entered.promise;
  try {
    deepStrictEqual(await projects.list(), []);
    await code(
      imports.start(
        secondId,
        source,
        "Synthetic.pdf",
        new AbortController().signal,
      ),
      "preparation_busy",
    );
    await code(
      imports.start(
        firstId,
        source,
        "Synthetic.pdf",
        new AbortController().signal,
      ),
      "import_attempt_exists",
    );
    await code(imports.cleanup(firstId), "import_in_progress");
    deepStrictEqual((await imports.get(firstId)).status, "preparing");
    ok(await store.get("state/preparation/import-admission.json"));
  } finally {
    resume.resolve();
  }
  await pending;
  deepStrictEqual(
    await store.get("state/preparation/import-admission.json"),
    null,
  );
});

Deno.test("failed isolation, worker, and artifact validation leave no visible project or source content", async () => {
  for (const reason of ["policy", "worker", "artifact"]) {
    const { transport, imports, projects, store } = serviceSetup();
    if (reason === "policy") {
      transport.alterInspection = (value) => {
        value.identities = ["unexpected"];
      };
    }
    if (reason === "worker") transport.exitCode = 1;
    if (reason === "artifact") {
      transport.files.set("pages/1.json", encode({ invented: true }));
    }
    await code(
      imports.start(
        firstId,
        source,
        "Synthetic.pdf",
        new AbortController().signal,
      ),
      reason === "policy"
        ? "sandbox_policy"
        : reason === "worker"
        ? "sandbox_worker_failed"
        : "invalid_conversion",
    );
    deepStrictEqual(await projects.list(), []);
    deepStrictEqual(await store.list("projects/"), []);
    deepStrictEqual((await imports.get(firstId)).cleanup, "cleaned");
    deepStrictEqual(
      await store.get("state/preparation/import-admission.json"),
      null,
    );
    if (reason === "policy") ok(!transport.calls.includes("write"));
    const calls = transport.calls.length;
    await code(
      imports.start(
        firstId,
        source,
        "Synthetic.pdf",
        new AbortController().signal,
      ),
      "import_attempt_exists",
    );
    deepStrictEqual(transport.calls.length, calls);
  }
});

Deno.test("uncertain external deletion keeps admission and recovery pointers until cleanup is verified", async () => {
  const { transport, imports, projects, store } = serviceSetup();
  transport.failDelete = true;
  await code(
    imports.start(
      firstId,
      source,
      "Synthetic.pdf",
      new AbortController().signal,
    ),
    "import_cleanup_pending",
  );
  deepStrictEqual(await projects.list(), []);
  deepStrictEqual((await imports.get(firstId)).cleanup, "pending");
  ok(await store.get("state/preparation/import-admission.json"));
  await code(
    imports.start(
      secondId,
      source,
      "Synthetic.pdf",
      new AbortController().signal,
    ),
    "preparation_busy",
  );
  transport.failDelete = false;
  deepStrictEqual((await imports.cleanup(firstId)).attempt.cleanup, "cleaned");
  deepStrictEqual(await store.list("projects/"), []);
  deepStrictEqual(await store.get(admissionKey), null);
  deepStrictEqual(
    await store.get("state/preparation/import-admission.json"),
    null,
  );
  deepStrictEqual(
    transport.calls.filter((item) => item === "create").length,
    1,
  );
});

Deno.test("a lost project-publication reply is reconciled without deleting published evidence or repeating work", async () => {
  class LostPublication extends MemoryStore {
    lost = false;
    override async put(
      ...args: Parameters<MemoryStore["put"]>
    ): Promise<string> {
      const etag = await super.put(...args);
      if (!this.lost && args[0].endsWith("/project.md")) {
        const project = JSON.parse(
          new TextDecoder().decode(args[1]).split("\n")[1],
        );
        if (project.source?.referencePath) {
          this.lost = true;
          throw new StorageUncertain("put", args[0]);
        }
      }
      return etag;
    }
  }
  const { imports, projects, store, transport } = serviceSetup(
    new LostPublication(),
  );
  const result = await imports.start(
    firstId,
    source,
    "Synthetic.pdf",
    new AbortController().signal,
  );
  deepStrictEqual(result.attempt.status, "published");
  deepStrictEqual((await projects.list()).length, 1);
  ok(
    await store.get(
      `projects/${result.project.id}/sources/${firstId}/reference.json`,
    ),
  );
  deepStrictEqual(
    transport.calls.filter((item) => item === "create").length,
    1,
  );
});

Deno.test("a late staged content write cannot restore a discarded import", async () => {
  class LateArtifact extends MemoryStore {
    delayed?: () => Promise<string>;
    override put(...args: Parameters<MemoryStore["put"]>): Promise<string> {
      if (
        !this.delayed && args[0].endsWith("/reference.json") && args[1].length
      ) {
        this.delayed = () => super.put(...args);
        return Promise.reject(new StorageUncertain("put", args[0]));
      }
      return super.put(...args);
    }
  }
  const store = new LateArtifact();
  const { imports, projects } = serviceSetup(store);
  await code(
    imports.start(
      firstId,
      source,
      "Synthetic.pdf",
      new AbortController().signal,
    ),
    "import_save_uncertain",
  );
  ok(store.delayed);
  await rejects(store.delayed, StorageConflict);
  deepStrictEqual(await projects.list(), []);
  deepStrictEqual(await store.list("projects/"), []);
});

Deno.test("published imports retain explicit cleanup uncertainty and never delete referenced evidence during recovery", async () => {
  class PendingRelease extends MemoryStore {
    failRelease = true;
    override remove(...args: Parameters<MemoryStore["remove"]>): Promise<void> {
      if (
        this.failRelease &&
        args[0] === "state/preparation/import-admission.json"
      ) {
        return Promise.reject(new StorageUncertain("remove", args[0]));
      }
      return super.remove(...args);
    }
  }
  const store = new PendingRelease();
  const { imports, projects, transport } = serviceSetup(store);
  await code(
    imports.start(
      firstId,
      source,
      "Synthetic.pdf",
      new AbortController().signal,
    ),
    "import_cleanup_pending",
  );
  const status = await imports.get(firstId);
  deepStrictEqual([status.status, status.cleanup], ["published", "pending"]);
  const project = (await projects.list())[0];
  await code(
    projects.complete(project.id, project.revision),
    "preparation_cleanup_pending",
  );
  await code(
    projects.delete(project.id, project.revision, project.title),
    "preparation_cleanup_pending",
  );
  store.failRelease = false;
  await imports.cleanup(firstId);
  ok(
    await store.get(`projects/${project.id}/sources/${firstId}/reference.json`),
  );
  deepStrictEqual(
    (await imports.start(
      firstId,
      source,
      "Synthetic.pdf",
      new AbortController().signal,
    )).replayed,
    true,
  );
  deepStrictEqual(
    transport.calls.filter((item) => item === "create").length,
    1,
  );
});

Deno.test("model call identity is persisted under its import before a simulated review dispatch", async () => {
  const { converter, store, projects } = serviceSetup();
  let calls = 0;
  const imports: PdfImports = new PdfImports(store, projects, converter, {
    budget: new ModelBudget(store, {
      inputMicrosPerMillion: 1,
      outputMicrosPerMillion: 1,
    }),
    transport: {
      inputTokenUpperBound: (request: PatternReviewRequest) =>
        reviewTextTokenBound(request) + 10,
      review: async () => {
        calls++;
        ok(await store.get("state/preparation/import-admission.json"));
        await code(
          imports.start(
            secondId,
            source,
            "Synthetic.pdf",
            new AbortController().signal,
          ),
          "preparation_busy",
        );
        const receipt = JSON.parse(
          new TextDecoder().decode(
            (await store.get(`state/import-attempts/${firstId}.json`))!.bytes,
          ),
        );
        deepStrictEqual(receipt.modelCalls.length, 1);
        deepStrictEqual((await converter.receipt(firstId))?.phase, "cleaned");
        return {
          finish: "stop",
          usage: { inputTokens: 1, outputTokens: 1 },
          output: {
            reviewedPages: [1],
            reviewedLineIds: ["p1-l1"],
            findings: [{
              category: "reading_order",
              origin: "uncertain",
              observation: "Simulated potential ordering gap.",
              readerImpact:
                "Following this instruction out of sequence could mix sections.",
              evidence: [{
                kind: "passage",
                page: 1,
                lineId: "p1-l1",
                start: 0,
                end: 4,
                quote: "Mix.",
              }],
            }],
          },
        };
      },
    },
  });
  const result = await imports.start(
    firstId,
    source,
    "Synthetic.pdf",
    new AbortController().signal,
  );
  deepStrictEqual(calls, 1);
  const saved = await store.get(
    `projects/${result.project.id}/sources/${firstId}/review.json`,
  );
  const review = JSON.parse(new TextDecoder().decode(saved!.bytes));
  deepStrictEqual(review.status, "reviewed");
  deepStrictEqual(review.findings[0].converterTriage, "required");
  deepStrictEqual(review.reference.issues.length, 1);
  deepStrictEqual(result.project.source?.preparation?.findingCount, 1);
});

Deno.test("owner-only import/recovery/images use the integrated service while the default live path stays unavailable", async () => {
  const config = readConfig({
    ASSISTANT_API_TOKEN: "synthetic-service-token-000000000000000000000",
    ENTRA_TENANT_ID: "11111111-1111-4111-8111-111111111111",
    ENTRA_OWNER_OID: "22222222-2222-4222-8222-222222222222",
    ENTRA_SPA_CLIENT_ID: "33333333-3333-4333-8333-333333333333",
    ENTRA_API_AUDIENCE: "44444444-4444-4444-8444-444444444444",
    ENTRA_SCOPE: "access_as_user",
    STORAGE_MODE: "memory",
    ALLOW_INSECURE_LOCAL_DEV: "true",
  });
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const token = await new SignJWT({
    tid: config.tenantId,
    oid: config.ownerOid,
    scp: config.scope,
    ver: "2.0",
  })
    .setProtectedHeader({ alg: "RS256" }).setIssuer(
      `https://login.microsoftonline.com/${config.tenantId}/v2.0`,
    )
    .setAudience(config.audience).setExpirationTime("5m").sign(privateKey);
  const auth = new Auth(config, () => Promise.resolve(publicKey));
  const store = new MemoryStore();
  const transport = new FakeTransport();
  const app = createApp(config, store, {
    auth,
    pdfPreparation: { transport, image },
  });
  const request = (
    path: string,
    method = "GET",
    body?: FormData,
    bearer = token,
  ) =>
    new Request(`https://assistant.invalid${path}`, {
      method,
      headers: { authorization: `Bearer ${bearer}` },
      body,
    });
  const form = () => {
    const body = new FormData();
    body.set("importId", firstId);
    body.set(
      "file",
      new File([new Uint8Array(source)], "Synthetic.pdf", {
        type: "application/pdf",
      }),
    );
    return body;
  };
  deepStrictEqual(
    (await app(new Request("https://assistant.invalid/readyz"))).status,
    200,
  );
  deepStrictEqual(transport.calls, []);
  deepStrictEqual(
    (await app(request("/v1/projects/from-pdf", "POST", form(), config.token)))
      .status,
    403,
  );
  deepStrictEqual(
    (await createApp(config, store, { auth })(
      request("/v1/projects/from-pdf", "POST", form()),
    )).status,
    503,
  );
  const response = await app(request("/v1/projects/from-pdf", "POST", form()));
  deepStrictEqual(response.status, 201);
  const result = await response.json();
  const page = `/v1/projects/${result.project.id}/source-pages/1`;
  deepStrictEqual((await app(request(page))).status, 409);
  await new Projects(store).select(result.project.id);
  deepStrictEqual(
    (await app(request(page, "GET", undefined, config.token))).status,
    403,
  );
  const imageResponse = await app(request(page));
  deepStrictEqual(imageResponse.headers.get("content-type"), "image/png");
  deepStrictEqual(imageResponse.headers.get("cache-control"), "no-store");
  deepStrictEqual(
    new Uint8Array(await imageResponse.arrayBuffer()),
    transport.files.get("pages/1.png"),
  );
  deepStrictEqual(
    (await app(request("/v1/projects/from-pdf", "POST", form()))).status,
    200,
  );
  deepStrictEqual(
    (await app(
      request(`/v1/import-attempts/${firstId}`, "GET", undefined, config.token),
    )).status,
    403,
  );
  deepStrictEqual(
    (await (await app(request("/v1/import-attempts"))).json()).attempts.length,
    1,
  );
  deepStrictEqual(
    (await app(request(`/v1/import-attempts/${firstId}/cleanup`, "POST")))
      .status,
    200,
  );
});

Deno.test("sandbox transport buffers cannot change pinned source or already-validated extraction bytes", async () => {
  const { converter, transport } = setup();
  const extraction = transport.files.get("pages/1.json")!.slice();
  transport.onWrite = (bytes) => {
    bytes.fill(0);
    return Promise.resolve();
  };
  const read = transport.readArtifact.bind(transport);
  transport.readArtifact = (...args) => {
    if (args[1].endsWith(".png")) transport.files.get("pages/1.json")!.fill(0);
    return read(...args);
  };
  const result = await converter.convert(
    firstId,
    source,
    new AbortController().signal,
  );
  deepStrictEqual(result.manifest.source.sha256, sha256(source));
  deepStrictEqual(result.pages[0].extraction, extraction);
});

Deno.test("request cancellation stops conversion but still fences and removes unpublished service artifacts", async () => {
  const { imports, transport, projects, store } = serviceSetup();
  const cancellation = new AbortController();
  transport.onWrite = () => {
    cancellation.abort();
    return Promise.resolve();
  };
  await code(
    imports.start(firstId, source, "Synthetic.pdf", cancellation.signal),
    "sandbox_deadline",
  );
  ok(!transport.calls.includes("execute"));
  deepStrictEqual(await projects.list(), []);
  deepStrictEqual(await store.list("projects/"), []);
  deepStrictEqual((await imports.get(firstId)).cleanup, "cleaned");
});

Deno.test("a late hidden-root creation is fenced by a content-free tombstone, not reported as cleaned while it can reappear", async () => {
  class LateRoot extends MemoryStore {
    delayed?: () => Promise<string>;
    override put(...args: Parameters<MemoryStore["put"]>): Promise<string> {
      if (
        !this.delayed && args[0].endsWith("/project.md") &&
        JSON.parse(new TextDecoder().decode(args[1]).split("\n")[1]).status ===
          "preparing"
      ) {
        this.delayed = () => super.put(...args);
        return Promise.reject(new StorageUncertain("put", args[0]));
      }
      return super.put(...args);
    }
  }
  const store = new LateRoot();
  const { imports, transport, projects } = serviceSetup(store);
  await code(
    imports.start(
      firstId,
      source,
      "Synthetic private title.pdf",
      new AbortController().signal,
    ),
    "import_save_uncertain",
  );
  ok(store.delayed);
  await rejects(store.delayed, StorageConflict);
  deepStrictEqual(await projects.list(), []);
  deepStrictEqual(transport.calls, []);
  for (const key of await store.list("projects/")) {
    ok(key.endsWith("/project.md"));
    const body = new TextDecoder().decode((await store.get(key))!.bytes);
    ok(!body.includes("Synthetic private title"));
  }
  deepStrictEqual((await imports.cleanup(firstId)).attempt.cleanup, "cleaned");
});
