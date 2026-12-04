import type { ConvertedPdf } from "./converter.ts";
import { sha256 } from "./documents.ts";
import { HttpError, StorageConflict } from "./errors.ts";
import { type PdfConverter, withPdfAbort as bounded } from "./pdf-converter.ts";
import {
  BLOB_RETIREMENT_MS,
  type PdfBlobGrant,
  PdfBlobHandoff,
  type PdfBlobReceipt,
  validatePdfBlobReceipt,
} from "./pdf-handoff.ts";
import type { ObjectStore } from "./storage.ts";
import { setTimeout as sleep } from "node:timers/promises";

const admissionKey = "state/preparation/aci-admission.json";
const receiptPrefix = "state/preparation/aci-attempts/";
const parentMs = 105_000;
const publicationMs = 10_000;
const cleanupMs = BLOB_RETIREMENT_MS + 10_000;
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export interface AciPdfProfile {
  account: string;
  image: string;
  subnetId: string;
  endpointIp: string;
  resourceGroupId: string;
}

export interface AciPdfPolicy {
  // Observations must come from verified platform/network/image evidence.
  image: string;
  account: string;
  subnetId: string;
  endpointIp: string;
  noInternet: boolean;
  noUnrelatedPrivateTraffic: boolean;
  platformDnsBlocked: boolean;
  metadataBlocked: boolean;
  tlsVerified: boolean;
  imageRunsAsNonRoot: boolean;
  independentCleanupEnabled: boolean;
}

export interface AciPdfResource {
  groupId: string;
  attemptId: string;
  image: string;
  subnetId: string;
  cpuCores: number;
  memoryMiB: number;
  restartPolicy: string;
  identities: unknown[];
  ports: unknown[];
  volumes: unknown[];
  publicIp: string | null;
  diagnosticsEnabled: boolean;
  environmentNames: string[];
}

export interface AciPdfReconciliation {
  groupId: string;
  attemptId: string;
  creationSettled: boolean;
  deletionSettled: boolean;
  // A single resource 404 cannot establish that no late creation will occur.
  absent: boolean;
}

export interface AciPdfTransport {
  verifyPolicy(
    profile: Readonly<AciPdfProfile>,
    signal: AbortSignal,
  ): Promise<AciPdfPolicy>;
  create(
    request: {
      groupId: string;
      attemptId: string;
      profile: Readonly<AciPdfProfile>;
      expiresAt: string;
      grant: PdfBlobGrant;
      cpuCores: 1;
      memoryMiB: 2048;
      restartPolicy: "Never";
    },
    recordOperation: (operationId: string) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void>;
  inspect(groupId: string, signal: AbortSignal): Promise<AciPdfResource>;
  waitForExit(
    groupId: string,
    signal: AbortSignal,
  ): Promise<{ exitCode: number }>;
  reconcile(
    receipt: Readonly<AciPdfReceipt>,
    signal: AbortSignal,
  ): Promise<AciPdfReconciliation>;
  delete(
    groupId: string,
    attemptId: string,
    recordOperation: (operationId: string) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void>;
}

export interface AciPdfReceipt {
  schema: 1;
  attemptId: string;
  profile: AciPdfProfile;
  source: { sha256: string; size: number };
  startedAt: string;
  workDeadline: string;
  cleanupDeadline: string;
  deadline: string;
  phase: "registered" | "working" | "cleanup" | "cleaned";
  blob: PdfBlobReceipt | null;
  blobRetiringAt: number | null;
  creationStarted: boolean;
  creationOperation: string | null;
  deletionStarted: boolean;
  deletionOperation: string | null;
  outcome: "unknown" | "converted";
}

interface Handle {
  value: AciPdfReceipt;
  etag: string;
}

function failure(
  code:
    | "aci_pdf_state"
    | "aci_pdf_policy"
    | "aci_pdf_cleanup_pending"
    | "aci_pdf_deadline",
  status = 503,
): HttpError {
  return new HttpError(
    status,
    code,
    {
      aci_pdf_state: "ACI PDF recovery metadata is invalid or inconsistent",
      aci_pdf_policy: "Required ACI PDF isolation could not be verified",
      aci_pdf_cleanup_pending:
        "ACI PDF cleanup is unconfirmed; retain and reconcile the same attempt",
      aci_pdf_deadline:
        "ACI PDF work deadline expired or the request was cancelled",
    }[code],
  );
}

function groupId(
  receipt: Pick<AciPdfReceipt, "profile" | "attemptId">,
): string {
  return `${receipt.profile.resourceGroupId}/providers/Microsoft.ContainerInstance/containerGroups/rrpdf-${receipt.attemptId}`;
}

function receiptKey(id: string): string {
  if (!idPattern.test(id)) throw failure("aci_pdf_state");
  return `${receiptPrefix}${id}.json`;
}

export function validAciPdfProfile(profile: AciPdfProfile): boolean {
  const parts = profile?.endpointIp?.split(".").map(Number) ?? [];
  const privateIp = parts.length === 4 &&
    parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) &&
    parts.join(".") === profile.endpointIp &&
    (parts[0] === 10 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168));
  return !!profile &&
    Object.keys(profile).sort().join(",") ===
      "account,endpointIp,image,resourceGroupId,subnetId" &&
    /^[a-z0-9]{3,24}$/.test(profile.account) &&
    /^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(profile.image) &&
    /^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/rr-pdf-[a-zA-Z0-9-]{1,60}$/
      .test(profile.resourceGroupId) &&
    idPattern.test(profile.resourceGroupId.split("/")[2]) &&
    /^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[a-zA-Z0-9_-]+\/providers\/Microsoft.Network\/virtualNetworks\/[a-zA-Z0-9_-]+\/subnets\/[a-zA-Z0-9_-]+$/
      .test(profile.subnetId) &&
    idPattern.test(profile.subnetId.split("/")[2]) &&
    privateIp;
}

const bytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));

function validOperation(id: unknown, profile: AciPdfProfile): boolean {
  if (id === null) return true;
  if (typeof id !== "string") return false;
  if (/^[a-zA-Z0-9._:-]{1,256}$/.test(id)) return true;
  const path = id.replace(/^arm-(?:async|location):/, "");
  const subscription = profile.resourceGroupId.split("/")[2];
  return path.startsWith(
    `/subscriptions/${subscription}/providers/Microsoft.ContainerInstance/locations/`,
  ) &&
    /^\/subscriptions\/[a-f0-9-]{36}\/providers\/Microsoft.ContainerInstance\/locations\/[a-z0-9]+\/operations\/[a-zA-Z0-9._:-]{1,256}$/
      .test(path);
}

function decode(input: Uint8Array): AciPdfReceipt {
  try {
    if (input.length > 16 * 1024) throw failure("aci_pdf_state");
    const value: AciPdfReceipt = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(input),
    );
    if (
      !value || value.schema !== 1 || !idPattern.test(value.attemptId) ||
      Object.keys(value).sort().join(",") !==
        "attemptId,blob,blobRetiringAt,cleanupDeadline,creationOperation,creationStarted,deadline,deletionOperation,deletionStarted,outcome,phase,profile,schema,source,startedAt,workDeadline" ||
      !validAciPdfProfile(value.profile) || !value.source ||
      Object.keys(value.source).sort().join(",") !== "sha256,size" ||
      !/^[a-f0-9]{64}$/.test(value.source.sha256) ||
      !Number.isSafeInteger(value.source.size) || value.source.size < 8 ||
      value.source.size > 25 * 1024 * 1024 ||
      !["registered", "working", "cleanup", "cleaned"].includes(value.phase) ||
      !["unknown", "converted"].includes(value.outcome) ||
      typeof value.creationStarted !== "boolean" ||
      typeof value.deletionStarted !== "boolean" ||
      [value.creationOperation, value.deletionOperation].some((id) =>
        !validOperation(id, value.profile)
      ) ||
      [
        value.startedAt,
        value.workDeadline,
        value.cleanupDeadline,
        value.deadline,
      ].some((time) =>
        typeof time !== "string" || !Number.isFinite(Date.parse(time)) ||
        new Date(time).toISOString() !== time
      ) ||
      Date.parse(value.deadline) - Date.parse(value.startedAt) > parentMs ||
      Date.parse(value.cleanupDeadline) !==
        Date.parse(value.deadline) - publicationMs ||
      Date.parse(value.workDeadline) !==
        Date.parse(value.cleanupDeadline) - cleanupMs ||
      Date.parse(value.workDeadline) <= Date.parse(value.startedAt) ||
      (value.blobRetiringAt !== null &&
        (!Number.isSafeInteger(value.blobRetiringAt) ||
          value.blobRetiringAt < Date.parse(value.startedAt))) ||
      (value.creationStarted && !value.blob) ||
      (value.creationOperation !== null && !value.creationStarted) ||
      (value.deletionOperation !== null && !value.deletionStarted) ||
      (value.deletionStarted && !value.creationStarted) ||
      (value.blobRetiringAt !== null && !value.blob) ||
      (value.outcome === "converted" && !value.creationStarted)
    ) throw failure("aci_pdf_state");
    if (value.blob) {
      validatePdfBlobReceipt(value.blob);
      if (
        Object.keys(value.blob).sort().join(",") !==
          "attemptId,container,createdAt,expiresAt,schema,sourceSha256,sourceSize" ||
        value.blob.attemptId !== value.attemptId ||
        value.blob.sourceSha256 !== value.source.sha256 ||
        value.blob.sourceSize !== value.source.size ||
        Date.parse(value.blob.expiresAt) > Date.parse(value.workDeadline)
      ) throw failure("aci_pdf_state");
    }
    return value;
  } catch (error) {
    if (
      error instanceof SyntaxError || error instanceof TypeError ||
      error instanceof HttpError
    ) throw failure("aci_pdf_state");
    throw error;
  }
}

export function verifyAciPdfPolicy(
  policy: AciPdfPolicy,
  profile: AciPdfProfile,
): void {
  if (
    !policy || policy.image !== profile.image ||
    policy.account !== profile.account ||
    policy.subnetId !== profile.subnetId ||
    policy.endpointIp !== profile.endpointIp ||
    [
      policy.noInternet,
      policy.noUnrelatedPrivateTraffic,
      policy.platformDnsBlocked,
      policy.metadataBlocked,
      policy.tlsVerified,
      policy.imageRunsAsNonRoot,
      policy.independentCleanupEnabled,
    ].some((value) => value !== true)
  ) throw failure("aci_pdf_policy", 502);
}

function verifyResource(value: AciPdfResource, receipt: AciPdfReceipt): void {
  if (
    !value || value.groupId !== groupId(receipt) ||
    value.attemptId !== receipt.attemptId ||
    value.image !== receipt.profile.image ||
    value.subnetId !== receipt.profile.subnetId ||
    value.cpuCores !== 1 || value.memoryMiB !== 2048 ||
    value.restartPolicy !== "Never" || value.publicIp !== null ||
    value.diagnosticsEnabled !== false ||
    ![value.identities, value.ports, value.volumes].every((items) =>
      Array.isArray(items) && !items.length
    ) ||
    !Array.isArray(value.environmentNames) ||
    value.environmentNames.length !== 1 ||
    value.environmentNames[0] !== "PDF_BLOB_CONFIG"
  ) throw failure("aci_pdf_policy", 502);
}

function verifyReconciliation(
  value: AciPdfReconciliation,
  receipt: AciPdfReceipt,
): void {
  if (
    !value || value.groupId !== groupId(receipt) ||
    value.attemptId !== receipt.attemptId ||
    [value.creationSettled, value.deletionSettled, value.absent].some((item) =>
      typeof item !== "boolean"
    )
  ) throw failure("aci_pdf_cleanup_pending");
}

export class AciPdfConverter implements PdfConverter {
  private readonly profile: AciPdfProfile;
  constructor(
    private readonly store: ObjectStore,
    private readonly handoff: PdfBlobHandoff,
    private readonly transport: AciPdfTransport,
    profile: AciPdfProfile,
    private readonly clock: () => number = Date.now,
    private readonly pause: (ms: number, signal: AbortSignal) => Promise<void> =
      async (ms, signal) => {
        await sleep(ms, undefined, { signal });
      },
  ) {
    if (
      !validAciPdfProfile(profile) ||
      profile.endpointIp !== handoff.endpointIp ||
      profile.account !== handoff.account
    ) {
      throw new Error(
        "A pinned ACI PDF image and matching dedicated network/resource scope are required",
      );
    }
    this.profile = { ...profile };
  }

  private async active(signal: AbortSignal): Promise<Handle | null> {
    const saved = await bounded(
      signal,
      () => this.store.get(admissionKey, { signal }),
    );
    return saved ? { value: decode(saved.bytes), etag: saved.etag } : null;
  }

  private async save(
    handle: Handle,
    value: AciPdfReceipt,
    signal: AbortSignal,
  ): Promise<void> {
    decode(bytes(value));
    const etag = await bounded(
      signal,
      () =>
        this.store.put(admissionKey, bytes(value), "application/json", {
          ifMatch: handle.etag,
        }, { signal }),
    );
    handle.value = value;
    handle.etag = etag;
  }

  async receipt(
    attemptId: string,
    signal = AbortSignal.timeout(10_000),
  ): Promise<AciPdfReceipt | null> {
    const key = receiptKey(attemptId);
    const active = await this.active(signal);
    if (active?.value.attemptId === attemptId) {
      return structuredClone(active.value);
    }
    const stored = await bounded(signal, () => this.store.get(key, { signal }));
    const result = stored ? decode(stored.bytes) : null;
    if (result && result.attemptId !== attemptId) {
      throw failure("aci_pdf_state");
    }
    return result;
  }

  async convert(
    attemptId: string,
    source: Uint8Array,
    signal: AbortSignal,
    deadline: number,
  ): Promise<ConvertedPdf> {
    const key = receiptKey(attemptId);
    const input = source.slice();
    const start = this.clock();
    const workDeadline = deadline - publicationMs - cleanupMs;
    if (
      !Number.isSafeInteger(deadline) || deadline > start + parentMs ||
      workDeadline <= start
    ) throw failure("aci_pdf_deadline", 504);
    if (
      input.length < 8 || input.length > 25 * 1024 * 1024 ||
      new TextDecoder().decode(input.subarray(0, 5)) !== "%PDF-"
    ) {
      throw new HttpError(
        415,
        "invalid_pdf",
        "Expected PDF bytes no larger than 25 MiB",
      );
    }
    const workSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(workDeadline - start),
    ]);
    const value: AciPdfReceipt = {
      schema: 1,
      attemptId,
      profile: { ...this.profile },
      source: { sha256: sha256(input), size: input.length },
      startedAt: new Date(start).toISOString(),
      workDeadline: new Date(workDeadline).toISOString(),
      cleanupDeadline: new Date(deadline - publicationMs).toISOString(),
      deadline: new Date(deadline).toISOString(),
      phase: "registered",
      blob: null,
      blobRetiringAt: null,
      creationStarted: false,
      creationOperation: null,
      deletionStarted: false,
      deletionOperation: null,
      outcome: "unknown",
    };
    decode(bytes(value));
    let handle: Handle;
    try {
      const etag = await bounded(
        workSignal,
        () =>
          this.store.put(admissionKey, bytes(value), "application/json", {
            ifNoneMatch: true,
          }, { signal: workSignal }),
      );
      handle = { value, etag };
    } catch (error) {
      if (error instanceof StorageConflict) {
        throw new HttpError(
          429,
          "aci_pdf_busy",
          "Another ACI PDF preparation or its cleanup is pending",
        );
      }
      throw error;
    }
    try {
      try {
        await bounded(
          workSignal,
          () =>
            this.store.put(key, bytes(value), "application/json", {
              ifNoneMatch: true,
            }, { signal: workSignal }),
        );
      } catch (error) {
        if (error instanceof StorageConflict) {
          throw new HttpError(
            409,
            "aci_pdf_attempt_exists",
            "This ACI attempt will not be repeated; inspect its receipt",
          );
        }
        throw error;
      }
      const active = async () => {
        workSignal.throwIfAborted();
        if (this.clock() >= workDeadline) {
          throw failure("aci_pdf_deadline", 504);
        }
        const current = await this.active(workSignal);
        if (
          !current || current.etag !== handle.etag ||
          current.value.phase === "cleanup"
        ) throw failure("aci_pdf_state");
      };
      await active();
      verifyAciPdfPolicy(
        await bounded(
          workSignal,
          () => this.transport.verifyPolicy({ ...this.profile }, workSignal),
        ),
        this.profile,
      );
      await active();
      const { grant } = await bounded(
        workSignal,
        () =>
          this.handoff.prepare(attemptId, input, workDeadline, async (blob) => {
            await active();
            await this.save(
              handle,
              { ...handle.value, blob: { ...blob } },
              workSignal,
            );
          }, workSignal),
      );
      await active();
      await this.save(handle, {
        ...handle.value,
        phase: "working",
        creationStarted: true,
      }, workSignal);
      await bounded(workSignal, () =>
        this.transport.create({
          groupId: groupId(handle.value),
          attemptId,
          profile: { ...this.profile },
          expiresAt: handle.value.blob!.expiresAt,
          grant,
          cpuCores: 1,
          memoryMiB: 2048,
          restartPolicy: "Never",
        }, async (creationOperation) => {
          await active();
          await this.save(
            handle,
            { ...handle.value, creationOperation },
            workSignal,
          );
        }, workSignal));
      await active();
      verifyResource(
        await bounded(
          workSignal,
          () => this.transport.inspect(groupId(handle.value), workSignal),
        ),
        handle.value,
      );
      const exit = await bounded(
        workSignal,
        () => this.transport.waitForExit(groupId(handle.value), workSignal),
      );
      if (exit.exitCode !== 0) {
        throw new HttpError(
          422,
          "pdf_worker_failed",
          "ACI PDF worker did not report successful completion",
        );
      }
      await active();
      const converted = await bounded(
        workSignal,
        () => this.handoff.read(handle.value.blob!, input, workSignal),
      );
      await active();
      await this.save(
        handle,
        { ...handle.value, outcome: "converted" },
        workSignal,
      );
      return converted;
    } finally {
      // Caller cancellation cannot cancel source retirement.
      await this.cleanup(attemptId, false, deadline - publicationMs);
    }
  }

  async recover(
    attemptId: string,
    signal?: AbortSignal,
  ): Promise<AciPdfReceipt> {
    receiptKey(attemptId);
    return await this.cleanup(attemptId, true, undefined, signal);
  }

  private async cleanup(
    attemptId: string,
    recovery: boolean,
    deadline?: number,
    parentSignal?: AbortSignal,
  ): Promise<AciPdfReceipt> {
    const remaining = deadline === undefined
      ? cleanupMs
      : Math.min(cleanupMs, deadline - this.clock());
    if (remaining <= 0) throw failure("aci_pdf_cleanup_pending");
    const signal = parentSignal
      ? AbortSignal.any([parentSignal, AbortSignal.timeout(remaining)])
      : AbortSignal.timeout(remaining);
    try {
      const handle = await this.active(signal);
      if (!handle || handle.value.attemptId !== attemptId) {
        const old = await bounded(
          signal,
          () => this.store.get(receiptKey(attemptId), { signal }),
        );
        const receipt = old ? decode(old.bytes) : null;
        if (receipt?.attemptId === attemptId && receipt.phase === "cleaned") {
          return receipt;
        }
        throw failure("aci_pdf_cleanup_pending");
      }
      if (
        !([
          "account",
          "endpointIp",
          "image",
          "resourceGroupId",
          "subnetId",
        ] as const)
          .every((key) => handle.value.profile[key] === this.profile[key])
      ) {
        throw failure("aci_pdf_state");
      }
      if (
        recovery && !["cleanup", "cleaned"].includes(handle.value.phase) &&
        this.clock() < Date.parse(handle.value.workDeadline)
      ) {
        throw new HttpError(
          409,
          "aci_pdf_in_progress",
          "Recovery cannot interrupt an unexpired ACI PDF request",
        );
      }
      if (handle.value.phase !== "cleaned") {
        await this.save(handle, { ...handle.value, phase: "cleanup" }, signal);
        const blob = handle.value.blob;
        if (blob && handle.value.blobRetiringAt === null) {
          await bounded(
            signal,
            () =>
              this.handoff.retire(blob, null, async (observedAt) => {
                await this.save(handle, {
                  ...handle.value,
                  blobRetiringAt: observedAt,
                }, signal);
              }, signal),
          );
        }
        if (handle.value.creationStarted) {
          const before = await bounded(
            signal,
            () =>
              this.transport.reconcile(structuredClone(handle.value), signal),
          );
          verifyReconciliation(before, handle.value);
          if (!before.absent) {
            await this.save(
              handle,
              { ...handle.value, deletionStarted: true },
              signal,
            );
            await bounded(
              signal,
              () =>
                this.transport.delete(
                  groupId(handle.value),
                  attemptId,
                  async (deletionOperation) => {
                    await this.save(handle, {
                      ...handle.value,
                      deletionOperation,
                    }, signal);
                  },
                  signal,
                ),
            );
          }
          const after = await bounded(
            signal,
            () =>
              this.transport.reconcile(structuredClone(handle.value), signal),
          );
          verifyReconciliation(after, handle.value);
          if (
            !after.creationSettled || !after.deletionSettled || !after.absent
          ) throw failure("aci_pdf_cleanup_pending");
        }
        if (blob) {
          if (handle.value.blobRetiringAt === null) {
            throw failure("aci_pdf_cleanup_pending");
          }
          const wait = BLOB_RETIREMENT_MS -
            (this.clock() - handle.value.blobRetiringAt);
          if (
            deadline !== undefined &&
            this.clock() + Math.max(0, wait) >= deadline
          ) {
            throw failure("aci_pdf_cleanup_pending");
          }
          if (wait > 0) await bounded(signal, () => this.pause(wait, signal));
          if (
            await bounded(signal, () =>
              this.handoff.retire(
                blob,
                handle.value.blobRetiringAt,
                () => {
                  throw failure("aci_pdf_state");
                },
                signal,
              )) !== "retired"
          ) throw failure("aci_pdf_cleanup_pending");
        }
        await this.save(handle, { ...handle.value, phase: "cleaned" }, signal);
      }
      const key = receiptKey(attemptId);
      const old = await bounded(signal, () => this.store.get(key, { signal }));
      if (old) {
        const previous = decode(old.bytes);
        if (
          previous.phase === "cleaned" ||
          previous.attemptId !== attemptId ||
          previous.startedAt !== handle.value.startedAt ||
          previous.source.sha256 !== handle.value.source.sha256 ||
          JSON.stringify(previous.profile) !==
            JSON.stringify(handle.value.profile)
        ) {
          // A duplicate invocation owns no remote resources and must not overwrite old recovery history.
          if (handle.value.blob || handle.value.creationStarted) {
            if (JSON.stringify(previous) !== JSON.stringify(handle.value)) {
              throw failure("aci_pdf_state");
            }
          }
          await bounded(
            signal,
            () => this.store.remove(admissionKey, handle.etag, { signal }),
          );
          return previous;
        }
      }
      await bounded(
        signal,
        () =>
          this.store.put(
            key,
            bytes(handle.value),
            "application/json",
            old ? { ifMatch: old.etag } : { ifNoneMatch: true },
            { signal },
          ),
      );
      await bounded(
        signal,
        () => this.store.remove(admissionKey, handle.etag, { signal }),
      );
      return handle.value;
    } catch (error) {
      if (
        error instanceof HttpError &&
        ["aci_pdf_in_progress", "aci_pdf_state"].includes(error.code)
      ) throw error;
      throw failure("aci_pdf_cleanup_pending");
    }
  }
}
