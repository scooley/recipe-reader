import { type ConvertedPdf, readConvertedPdf } from "./converter.ts";
import { sha256 } from "./documents.ts";
import { HttpError, StorageConflict, StorageUncertain } from "./errors.ts";
import type { ObjectStore } from "./storage.ts";

const admissionKey = "state/preparation/admission.json";
const ownerLabel = "recipe-reader-attempt";
const parentMs = 105_000;
const cleanupMs = 10_000;
const maxResources = 1000;
const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface SandboxImage {
  id: string;
  digest: string;
}

export interface SandboxReceipt {
  schema: 1;
  attemptId: string;
  source: { sha256: string; size: number };
  image: SandboxImage;
  startedAt: string;
  workDeadline: string;
  deadline: string;
  phase: "registered" | "creating" | "working" | "cleanup" | "cleaned";
  creationStarted: boolean;
  operationId: string | null;
  sandboxIds: string[];
  snapshotIds: string[];
  outcome: "unknown" | "converted";
}

export interface SandboxRequest {
  image: SandboxImage;
  labels: Record<string, string>;
  cpuCores: 0.25;
  memoryMiB: 512;
  deadline: string;
  egress: "deny-all";
}

// These are verified observations, not defaults filled in for missing SDK fields.
export interface SandboxInspection {
  id: string;
  attemptId: string;
  running: boolean;
  image: SandboxImage;
  cpuCores: number;
  memoryMiB: number;
  environment: Record<string, string>;
  identities: unknown[];
  ports: unknown[];
  volumes: unknown[];
  connections: unknown[];
  egress: {
    defaultAction: string;
    trafficInspection: string;
    hostRules: unknown[];
    rules: unknown[];
    proxyBypassed: boolean;
    effective: boolean;
  };
  controllerLoss: {
    terminationVerified: boolean;
    sourceDeletionVerified: boolean;
    includesSnapshots: boolean;
    deadline: string;
  };
}

export interface SandboxInventory {
  complete: boolean;
  // All issued operations and automatic snapshot work are terminal: no late resources.
  settled: boolean;
  sandboxes: { id: string; attemptId: string }[];
  snapshots: { id: string; attemptId: string; sandboxId: string }[];
  absentSandboxIds: string[];
  absentSnapshotIds: string[];
}

export class SandboxTransportError extends Error {
  constructor(readonly outcome: "rejected" | "uncertain") {
    super("Sandbox transport did not confirm the requested operation");
  }
}

// No Azure implementation is enabled. Adapters must bound streams, honor cancellation,
// normalize upstream errors, and establish authoritative reconciliation observations.
export interface SandboxTransport {
  create(
    request: SandboxRequest,
    recordOperation: (operationId: string) => Promise<void>,
    signal: AbortSignal,
  ): Promise<{ id: string }>;
  inspect(id: string, signal: AbortSignal): Promise<SandboxInspection>;
  writeSource(
    id: string,
    bytes: Uint8Array,
    signal: AbortSignal,
  ): Promise<void>;
  executeConverter(
    id: string,
    signal: AbortSignal,
  ): Promise<{ exitCode: number }>;
  readArtifact(
    id: string,
    path: string,
    maximumBytes: number,
    signal: AbortSignal,
  ): Promise<Uint8Array>;
  reconcile(
    receipt: Readonly<SandboxReceipt>,
    signal: AbortSignal,
  ): Promise<SandboxInventory>;
  deleteSandbox(id: string, signal: AbortSignal): Promise<void>;
  deleteSnapshot(id: string, signal: AbortSignal): Promise<void>;
}

interface Handle {
  receipt: SandboxReceipt;
  etag: string;
}

const failureMessages = {
  sandbox_busy: "Another preparation or its cleanup is still pending",
  sandbox_attempt_exists:
    "This attempt is already registered; inspect its receipt instead of repeating conversion",
  sandbox_deadline:
    "Sandbox work deadline expired or the request was cancelled",
  sandbox_policy: "Required sandbox isolation could not be verified",
  sandbox_state: "Sandbox recovery metadata is invalid or inconsistent",
  sandbox_cleanup_pending:
    "Sandbox cleanup or admission release is unconfirmed; inspect the retained receipt",
  sandbox_in_progress:
    "The attempt is still active; recovery cannot interrupt it",
  sandbox_worker_failed: "The converter did not report successful completion",
  sandbox_transport: "Sandbox operation failed or its outcome is uncertain",
};

function failure(code: keyof typeof failureMessages, status = 503): HttpError {
  return new HttpError(status, code, failureMessages[code]);
}

function resourceId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 &&
    /^[a-z0-9][a-z0-9._:-]*$/i.test(value);
}

function ids(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= maxResources &&
    value.every(resourceId) && new Set(value).size === value.length;
}

function timestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

function validImage(image: SandboxImage): boolean {
  return fields(image, ["id", "digest"]) && resourceId(image.id) &&
    /^sha256:[a-f0-9]{64}$/.test(image.digest);
}

function fields(value: unknown, keys: string[]): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key));
}

function decode(bytes: Uint8Array): SandboxReceipt {
  if (bytes.length > 2 * 1024 * 1024) throw failure("sandbox_state");
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) {
      throw error;
    }
    throw failure("sandbox_state");
  }
  if (
    !fields(value, [
      "schema",
      "attemptId",
      "source",
      "image",
      "startedAt",
      "workDeadline",
      "deadline",
      "phase",
      "creationStarted",
      "operationId",
      "sandboxIds",
      "snapshotIds",
      "outcome",
    ])
  ) throw failure("sandbox_state");
  const record = value as SandboxReceipt;
  if (
    record.schema !== 1 || !idPattern.test(record.attemptId) ||
    !fields(record.source, ["sha256", "size"]) ||
    !/^[a-f0-9]{64}$/.test(record.source.sha256) ||
    !Number.isSafeInteger(record.source.size) || record.source.size < 8 ||
    record.source.size > 25 * 1024 * 1024 ||
    !validImage(record.image) || !timestamp(record.startedAt) ||
    !timestamp(record.workDeadline) || !timestamp(record.deadline) ||
    Date.parse(record.deadline) - Date.parse(record.startedAt) > parentMs ||
    Date.parse(record.deadline) - Date.parse(record.startedAt) <= cleanupMs ||
    Date.parse(record.workDeadline) !==
      Date.parse(record.deadline) - cleanupMs ||
    !["registered", "creating", "working", "cleanup", "cleaned"].includes(
      record.phase,
    ) ||
    typeof record.creationStarted !== "boolean" ||
    (record.phase === "registered" && record.creationStarted) ||
    (["creating", "working"].includes(record.phase) &&
      !record.creationStarted) ||
    (record.operationId !== null && !resourceId(record.operationId)) ||
    !ids(record.sandboxIds) || !ids(record.snapshotIds) ||
    record.sandboxIds.length + record.snapshotIds.length > maxResources ||
    (!record.creationStarted &&
      (record.operationId !== null || record.sandboxIds.length > 0 ||
        record.snapshotIds.length > 0 || record.outcome !== "unknown")) ||
    (["registered", "creating"].includes(record.phase) &&
      (record.sandboxIds.length > 0 || record.snapshotIds.length > 0 ||
        record.outcome !== "unknown")) ||
    (record.phase === "registered" && record.operationId !== null) ||
    (record.phase === "working" && record.sandboxIds.length !== 1) ||
    !["unknown", "converted"].includes(record.outcome)
  ) throw failure("sandbox_state");
  return record;
}

function encode(receipt: SandboxReceipt): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(receipt));
}

function receiptKey(id: string): string {
  if (!idPattern.test(id)) {
    throw new HttpError(
      400,
      "invalid_attempt",
      "Expected a server-generated attempt UUID",
    );
  }
  return `state/preparation/attempts/${id}.json`;
}

function bounded<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(failure("sandbox_deadline", 504));
  return new Promise<T>((resolve, reject) => {
    const stop = () => {
      signal.removeEventListener("abort", stop);
      reject(failure("sandbox_deadline", 504));
    };
    signal.addEventListener("abort", stop, { once: true });
    Promise.resolve().then(() => {
      if (signal.aborted) throw failure("sandbox_deadline", 504);
      return action();
    }).then((result) => {
      signal.removeEventListener("abort", stop);
      resolve(result);
    }, (error) => {
      signal.removeEventListener("abort", stop);
      reject(
        error instanceof SandboxTransportError
          ? failure("sandbox_transport", 502)
          : error,
      );
    });
  });
}

function empty(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

function verifyInspection(
  value: SandboxInspection,
  receipt: SandboxReceipt,
  id: string,
): void {
  if (
    !value || value.id !== id || value.attemptId !== receipt.attemptId ||
    value.running !== true ||
    value.image?.id !== receipt.image.id ||
    value.image?.digest !== receipt.image.digest ||
    value.cpuCores !== 0.25 || value.memoryMiB !== 512 ||
    !value.environment || typeof value.environment !== "object" ||
    Array.isArray(value.environment) ||
    Object.keys(value.environment).length !== 0 ||
    ![value.identities, value.ports, value.volumes, value.connections].every(
      empty,
    ) ||
    value.egress?.defaultAction !== "Deny" ||
    value.egress?.trafficInspection !== "Full" ||
    !empty(value.egress?.hostRules) || !empty(value.egress?.rules) ||
    value.egress?.proxyBypassed !== false || value.egress?.effective !== true ||
    value.controllerLoss?.terminationVerified !== true ||
    value.controllerLoss?.sourceDeletionVerified !== true ||
    value.controllerLoss?.includesSnapshots !== true ||
    !timestamp(value.controllerLoss?.deadline) ||
    Date.parse(value.controllerLoss.deadline) > Date.parse(receipt.deadline) ||
    Date.parse(value.controllerLoss.deadline) < Date.parse(receipt.workDeadline)
  ) throw failure("sandbox_policy", 502);
}

function verifyInventory(
  value: SandboxInventory,
  receipt: SandboxReceipt,
): void {
  if (
    !value || value.complete !== true || typeof value.settled !== "boolean" ||
    !Array.isArray(value.sandboxes) || !Array.isArray(value.snapshots) ||
    value.sandboxes.length + value.snapshots.length > maxResources ||
    !ids(value.absentSandboxIds) || !ids(value.absentSnapshotIds)
  ) throw failure("sandbox_cleanup_pending");
  const sandboxIds = value.sandboxes.map((item) => item?.id);
  const snapshotIds = value.snapshots.map((item) => item?.id);
  const parents = new Set([...receipt.sandboxIds, ...sandboxIds]);
  if (
    !ids(sandboxIds) || !ids(snapshotIds) ||
    value.sandboxes.some((item) => item.attemptId !== receipt.attemptId) ||
    value.snapshots.some((item) =>
      item.attemptId !== receipt.attemptId || !parents.has(item.sandboxId)
    ) ||
    sandboxIds.some((id) => value.absentSandboxIds.includes(id)) ||
    snapshotIds.some((id) => value.absentSnapshotIds.includes(id)) ||
    receipt.sandboxIds.some((id) =>
      !sandboxIds.includes(id) && !value.absentSandboxIds.includes(id)
    ) ||
    receipt.snapshotIds.some((id) =>
      !snapshotIds.includes(id) && !value.absentSnapshotIds.includes(id)
    )
  ) throw failure("sandbox_cleanup_pending");
}

export class SandboxConverter {
  constructor(
    private readonly store: ObjectStore,
    private readonly transport: SandboxTransport,
    private readonly image: SandboxImage,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (!validImage(image)) {
      throw new Error("An approved immutable converter image is required");
    }
    this.image = { ...image };
  }

  private async active(signal: AbortSignal): Promise<Handle | null> {
    const value = await bounded(
      signal,
      () => this.store.get(admissionKey, { signal }),
    );
    return value ? { receipt: decode(value.bytes), etag: value.etag } : null;
  }

  private async save(
    handle: Handle,
    receipt: SandboxReceipt,
    signal: AbortSignal,
  ): Promise<void> {
    const etag = await bounded(
      signal,
      () =>
        this.store.put(admissionKey, encode(receipt), "application/json", {
          ifMatch: handle.etag,
        }, { signal }),
    );
    handle.receipt = receipt;
    handle.etag = etag;
  }

  private async checkWork(handle: Handle, signal: AbortSignal): Promise<void> {
    if (this.now().getTime() >= Date.parse(handle.receipt.workDeadline)) {
      throw failure("sandbox_deadline", 504);
    }
    const active = await this.active(signal);
    if (
      this.now().getTime() >= Date.parse(handle.receipt.workDeadline)
    ) throw failure("sandbox_deadline", 504);
    if (
      !active || active.etag !== handle.etag ||
      !["creating", "working"].includes(active.receipt.phase)
    ) throw failure("sandbox_state");
  }

  async receipt(
    attemptId: string,
    signal = AbortSignal.timeout(cleanupMs),
  ): Promise<SandboxReceipt | null> {
    const key = receiptKey(attemptId);
    const active = await this.active(signal);
    if (active?.receipt.attemptId === attemptId) return active.receipt;
    const stored = await bounded(signal, () => this.store.get(key, { signal }));
    const receipt = stored ? decode(stored.bytes) : null;
    if (receipt && receipt.attemptId !== attemptId) {
      throw failure("sandbox_state");
    }
    return receipt;
  }

  async convert(
    attemptId: string,
    source: Uint8Array,
    signal: AbortSignal,
    deadline = this.now().getTime() + parentMs,
  ): Promise<ConvertedPdf> {
    const key = receiptKey(attemptId);
    if (
      source.length < 8 || source.length > 25 * 1024 * 1024 ||
      new TextDecoder().decode(source.subarray(0, 5)) !== "%PDF-"
    ) {
      throw new HttpError(
        415,
        "invalid_pdf",
        "Expected PDF bytes no larger than 25 MiB",
      );
    }
    const input = source.slice();
    const start = this.now().getTime();
    if (!Number.isSafeInteger(deadline) || deadline > start + parentMs) {
      throw failure("sandbox_deadline", 504);
    }
    const receipt: SandboxReceipt = {
      schema: 1,
      attemptId,
      source: { sha256: sha256(input), size: input.length },
      image: { ...this.image },
      startedAt: new Date(start).toISOString(),
      workDeadline: new Date(deadline - cleanupMs).toISOString(),
      deadline: new Date(deadline).toISOString(),
      phase: "registered",
      creationStarted: false,
      operationId: null,
      sandboxIds: [],
      snapshotIds: [],
      outcome: "unknown",
    };
    const remaining = Date.parse(receipt.workDeadline) - this.now().getTime();
    if (remaining <= 0) throw failure("sandbox_deadline", 504);
    const workSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(remaining),
    ]);
    let etag: string;
    try {
      etag = await bounded(
        workSignal,
        () =>
          this.store.put(admissionKey, encode(receipt), "application/json", {
            ifNoneMatch: true,
          }, { signal: workSignal }),
      );
    } catch (error) {
      if (!(error instanceof StorageConflict)) throw error;
      throw failure("sandbox_busy", 429);
    }
    const handle = { receipt, etag };
    try {
      try {
        await bounded(
          workSignal,
          () =>
            this.store.put(key, encode(receipt), "application/json", {
              ifNoneMatch: true,
            }, { signal: workSignal }),
        );
      } catch (error) {
        if (!(error instanceof StorageConflict)) throw error;
        throw failure("sandbox_attempt_exists", 409);
      }
      await this.save(
        handle,
        { ...handle.receipt, phase: "creating", creationStarted: true },
        workSignal,
      );
      await this.checkWork(handle, workSignal);
      const created = await bounded(workSignal, () =>
        this.transport.create({
          image: { ...this.image },
          labels: { [ownerLabel]: attemptId },
          cpuCores: 0.25,
          memoryMiB: 512,
          deadline: receipt.deadline,
          egress: "deny-all",
        }, async (operationId) => {
          if (
            !resourceId(operationId) ||
            (handle.receipt.operationId !== null &&
              handle.receipt.operationId !== operationId)
          ) throw failure("sandbox_state");
          await this.save(
            handle,
            { ...handle.receipt, operationId },
            workSignal,
          );
        }, workSignal));
      if (!resourceId(created.id)) throw failure("sandbox_state");
      await this.save(handle, {
        ...handle.receipt,
        phase: "working",
        sandboxIds: [created.id],
      }, workSignal);
      await this.checkWork(handle, workSignal);
      const inspection = await bounded(
        workSignal,
        () => this.transport.inspect(created.id, workSignal),
      );
      verifyInspection(inspection, handle.receipt, created.id);
      await this.checkWork(handle, workSignal);
      await bounded(
        workSignal,
        () => this.transport.writeSource(created.id, input.slice(), workSignal),
      );
      await this.checkWork(handle, workSignal);
      const execution = await bounded(
        workSignal,
        () => this.transport.executeConverter(created.id, workSignal),
      );
      if (!execution || execution.exitCode !== 0) {
        throw failure("sandbox_worker_failed", 502);
      }
      const converted = await readConvertedPdf(
        input,
        async (path, maximumBytes, readSignal) => {
          await this.checkWork(handle, readSignal);
          return await bounded(readSignal, () =>
            this.transport.readArtifact(
              created.id,
              path,
              maximumBytes,
              readSignal,
            ));
        },
        workSignal,
      );
      await this.checkWork(handle, workSignal);
      await this.save(
        handle,
        { ...handle.receipt, outcome: "converted" },
        workSignal,
      );
      return converted;
    } finally {
      await this.cleanup(attemptId, false, receipt.deadline);
    }
  }

  async recover(
    attemptId: string,
    signal?: AbortSignal,
  ): Promise<SandboxReceipt> {
    receiptKey(attemptId);
    return await this.cleanup(attemptId, true, undefined, signal);
  }

  private async cleanup(
    attemptId: string,
    recovery: boolean,
    deadline?: string,
    parentSignal?: AbortSignal,
  ): Promise<SandboxReceipt> {
    const remaining = deadline
      ? Math.min(cleanupMs, Date.parse(deadline) - this.now().getTime())
      : cleanupMs;
    if (remaining <= 0) throw failure("sandbox_cleanup_pending");
    const timeout = AbortSignal.timeout(remaining);
    const signal = parentSignal
      ? AbortSignal.any([parentSignal, timeout])
      : timeout;
    try {
      const handle = await this.active(signal);
      if (!handle || handle.receipt.attemptId !== attemptId) {
        const stored = await bounded(
          signal,
          () => this.store.get(receiptKey(attemptId), { signal }),
        );
        const receipt = stored ? decode(stored.bytes) : null;
        if (receipt && receipt.attemptId !== attemptId) {
          throw failure("sandbox_state");
        }
        if (receipt?.phase === "cleaned") return receipt;
        throw failure("sandbox_cleanup_pending");
      }
      if (
        recovery && !["cleanup", "cleaned"].includes(handle.receipt.phase) &&
        this.now().getTime() < Date.parse(handle.receipt.workDeadline)
      ) throw failure("sandbox_in_progress", 409);
      const unstarted = !handle.receipt.creationStarted;
      if (handle.receipt.phase !== "cleaned") {
        await this.save(
          handle,
          { ...handle.receipt, phase: "cleanup" },
          signal,
        );
        if (!unstarted) {
          for (let pass = 0; pass < 2; pass++) {
            const inventory = await bounded(
              signal,
              () =>
                this.transport.reconcile(
                  structuredClone(handle.receipt),
                  signal,
                ),
            );
            verifyInventory(inventory, handle.receipt);
            const sandboxIds = [
              ...new Set([
                ...handle.receipt.sandboxIds,
                ...inventory.sandboxes.map((item) => item.id),
              ]),
            ];
            const snapshotIds = [
              ...new Set([
                ...handle.receipt.snapshotIds,
                ...inventory.snapshots.map((item) => item.id),
              ]),
            ];
            if (sandboxIds.length + snapshotIds.length > maxResources) {
              throw failure("sandbox_cleanup_pending");
            }
            await this.save(handle, {
              ...handle.receipt,
              sandboxIds,
              snapshotIds,
            }, signal);
            if (pass === 1) {
              if (
                !inventory.settled || inventory.sandboxes.length ||
                inventory.snapshots.length
              ) throw failure("sandbox_cleanup_pending");
            } else {
              for (const resource of inventory.sandboxes) {
                await bounded(
                  signal,
                  () => this.transport.deleteSandbox(resource.id, signal),
                );
              }
              for (const resource of inventory.snapshots) {
                await bounded(
                  signal,
                  () => this.transport.deleteSnapshot(resource.id, signal),
                );
              }
            }
          }
        }
        await this.save(
          handle,
          { ...handle.receipt, phase: "cleaned" },
          signal,
        );
      }
      const key = receiptKey(attemptId);
      const previous = await bounded(
        signal,
        () => this.store.get(key, { signal }),
      );
      const old = previous ? decode(previous.bytes) : null;
      if (old && old.attemptId !== attemptId) throw failure("sandbox_state");
      if (
        !old || (old.phase !== "cleaned" &&
          old.attemptId === handle.receipt.attemptId &&
          old.source.sha256 === handle.receipt.source.sha256 &&
          old.source.size === handle.receipt.source.size &&
          old.image.id === handle.receipt.image.id &&
          old.image.digest === handle.receipt.image.digest &&
          old.startedAt === handle.receipt.startedAt)
      ) {
        await bounded(
          signal,
          () =>
            this.store.put(
              key,
              encode(handle.receipt),
              "application/json",
              previous ? { ifMatch: previous.etag } : { ifNoneMatch: true },
              { signal },
            ),
        );
      } else if (
        !unstarted &&
        (old.phase !== "cleaned" ||
          JSON.stringify(old) !== JSON.stringify(handle.receipt))
      ) {
        throw failure("sandbox_state");
      }
      await bounded(
        signal,
        () => this.store.remove(admissionKey, handle.etag, { signal }),
      );
      return handle.receipt;
    } catch (error) {
      if (
        error instanceof SandboxTransportError ||
        error instanceof StorageConflict || error instanceof StorageUncertain ||
        (error instanceof HttpError &&
          ["sandbox_deadline", "sandbox_transport"].includes(error.code))
      ) {
        throw failure("sandbox_cleanup_pending");
      }
      throw error;
    }
  }
}
