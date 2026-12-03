import {
  HttpError,
  requireText,
  StorageConflict,
  StorageUncertain,
} from "./errors.ts";
import { sha256 } from "./documents.ts";
import type { PatternReviewTransport } from "./assistance.ts";
import type { ModelBudget, ModelCallId } from "./model-budget.ts";
import { reviewPdf } from "./preparation.ts";
import type { Projects, SourcePayload } from "./projects.ts";
import type { SandboxConverter } from "./sandbox.ts";
import type { ObjectStore, StorageOptions } from "./storage.ts";

export interface RegisteredArtifact {
  key: string;
  sha256: string;
  size: number;
}

export interface SourceWrite {
  id: string;
  expectedRevision: number;
  deadline: string;
  artifacts: RegisteredArtifact[];
  publication: "pending" | "published" | "failed";
  cleanup: "pending" | "cleaned";
  sandboxCleanup?: "pending" | "cleaned";
}

export interface SourceFence {
  open: boolean;
  writes: SourceWrite[];
}

export function registerSourceWrite(
  fence: SourceFence,
  write: SourceWrite,
): SourceFence {
  if (!fence.open) {
    throw new HttpError(409, "project_closed", "Source access is closed");
  }
  if (fence.writes.length >= 1001) {
    throw new HttpError(
      409,
      "source_operation_limit",
      "Project source-operation limit reached",
    );
  }
  if (
    fence.writes.some((item) =>
      item.id === write.id ||
      item.artifacts.some((artifact) =>
        write.artifacts.some((next) => next.key === artifact.key)
      )
    )
  ) {
    throw new HttpError(
      409,
      "source_operation_conflict",
      "Source operation or artifact is already registered",
    );
  }
  return { ...fence, writes: [...fence.writes, write] };
}

export function assertSourceWrite(
  fence: SourceFence,
  id: string,
  now: Date,
): SourceWrite {
  const write = fence.writes.find((item) => item.id === id);
  if (!fence.open) {
    throw new HttpError(409, "project_closed", "Source access is closed");
  }
  if (
    !write || write.publication !== "pending" || write.cleanup === "cleaned" ||
    Date.parse(write.deadline) <= now.getTime()
  ) {
    throw new HttpError(
      409,
      "source_operation_expired",
      "Source operation is unavailable or expired",
    );
  }
  return write;
}

export async function writeSourceArtifact(
  store: ObjectStore,
  artifact: RegisteredArtifact,
  bytes: Uint8Array,
  contentType: string,
  verifyFence: () => Promise<void>,
  options?: StorageOptions,
): Promise<void> {
  if (artifact.size !== bytes.length || sha256(bytes) !== artifact.sha256) {
    throw new HttpError(
      422,
      "artifact_mismatch",
      "Artifact does not match its registration",
    );
  }
  const placeholder = await store.put(
    artifact.key,
    new Uint8Array(),
    contentType,
    { ifNoneMatch: true },
    options,
  );
  await verifyFence();
  await store.put(
    artifact.key,
    bytes,
    contentType,
    { ifMatch: placeholder },
    options,
  );
  const verified = await store.get(artifact.key, options);
  if (
    !verified || verified.bytes.length !== artifact.size ||
    sha256(verified.bytes) !== artifact.sha256
  ) {
    throw new HttpError(
      502,
      "artifact_mismatch",
      "Stored artifact could not be verified",
    );
  }
}

export async function sealSourceArtifacts(
  store: ObjectStore,
  keys: string[],
  options?: StorageOptions,
): Promise<void> {
  for (const key of new Set(keys)) {
    let sealed: string | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await store.stat(key, options);
      try {
        sealed = await store.put(
          key,
          new Uint8Array(),
          "application/octet-stream",
          current ? { ifMatch: current.etag } : { ifNoneMatch: true },
          options,
        );
        break;
      } catch (error) {
        if (!(error instanceof StorageConflict)) throw error;
      }
    }
    if (!sealed) {
      throw new StorageConflict(
        "Source artifact changed repeatedly during sealing",
      );
    }
    await store.remove(key, sealed, options);
  }
}

const importPrefix = "state/import-attempts/";
const importAdmission = "state/preparation/import-admission.json";
const importIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const jsonBytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));

export function requireImportId(value: unknown): string {
  if (typeof value !== "string" || !importIdPattern.test(value)) {
    throw new HttpError(
      400,
      "invalid_import_id",
      "Provide a lowercase import UUID and retain it for recovery",
    );
  }
  return value;
}

interface PdfImportReceipt {
  schema: 1;
  id: string;
  projectId: string;
  fingerprint: string;
  startedAt: string;
  deadline: string;
  status: "preparing" | "published" | "failed";
  cleanup: "pending" | "cleaned";
  errorCode: string | null;
  modelCalls: ModelCallId[];
  projectRegistrationStarted: boolean;
}

interface ImportHandle {
  value: PdfImportReceipt;
  etag: string;
}

function parseImport(bytes: Uint8Array): PdfImportReceipt {
  function invalid(): never {
    throw new HttpError(
      503,
      "invalid_import_record",
      "Import recovery metadata is invalid",
    );
  }
  if (bytes.length > 16 * 1024) invalid();
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) {
      throw error;
    }
    invalid();
  }
  if (
    !value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).some((key) =>
      ![
        "schema",
        "id",
        "projectId",
        "fingerprint",
        "startedAt",
        "deadline",
        "status",
        "cleanup",
        "errorCode",
        "modelCalls",
        "projectRegistrationStarted",
      ].includes(key)
    )
  ) invalid();
  const receipt = value as PdfImportReceipt;
  if (
    receipt.schema !== 1 || !importIdPattern.test(receipt.id) ||
    !importIdPattern.test(receipt.projectId) ||
    !/^[a-f0-9]{64}$/.test(receipt.fingerprint) ||
    typeof receipt.startedAt !== "string" ||
    !Number.isFinite(Date.parse(receipt.startedAt)) ||
    typeof receipt.deadline !== "string" ||
    Date.parse(receipt.deadline) - Date.parse(receipt.startedAt) !== 105_000 ||
    !["preparing", "published", "failed"].includes(receipt.status) ||
    !["pending", "cleaned"].includes(receipt.cleanup) ||
    typeof receipt.projectRegistrationStarted !== "boolean" ||
    (receipt.status === "preparing" && receipt.cleanup === "cleaned") ||
    (receipt.errorCode !== null && (typeof receipt.errorCode !== "string" ||
      !/^[a-z_]{1,80}$/.test(receipt.errorCode))) ||
    !Array.isArray(receipt.modelCalls) || receipt.modelCalls.length > 3 ||
    receipt.modelCalls.some((call) =>
      !call || !/^\d{4}-\d{2}$/.test(call.month) ||
      !importIdPattern.test(call.callId)
    ) ||
    new Set(receipt.modelCalls.map((call) => `${call.month}/${call.callId}`))
        .size !== receipt.modelCalls.length
  ) invalid();
  return receipt;
}

function publicImport(receipt: PdfImportReceipt) {
  return {
    id: receipt.id,
    projectId: receipt.status === "published" ? receipt.projectId : null,
    status: receipt.status,
    cleanup: receipt.cleanup,
    startedAt: receipt.startedAt,
    deadline: receipt.deadline,
    errorCode: receipt.errorCode,
  };
}

export async function assertImportSettled(
  store: ObjectStore,
  projectId: string,
  attemptId: string,
): Promise<void> {
  const saved = await store.get(
    `${importPrefix}${requireImportId(attemptId)}.json`,
  );
  const receipt = saved ? parseImport(saved.bytes) : null;
  if (!receipt || receipt.id !== attemptId || receipt.projectId !== projectId) {
    throw new HttpError(
      503,
      "invalid_import_record",
      "Project import receipt is missing or inconsistent",
    );
  }
  if (receipt.status !== "published" || receipt.cleanup !== "cleaned") {
    throw new HttpError(
      409,
      "preparation_cleanup_pending",
      "Reconcile import cleanup before completing or deleting this project",
      { attemptId },
    );
  }
}

export class PdfImports {
  constructor(
    private readonly store: ObjectStore,
    private readonly projects: Projects,
    private readonly converter: SandboxConverter | null,
    private readonly review: {
      budget: ModelBudget | null;
      transport: PatternReviewTransport | null;
    } = {
      budget: null,
      transport: null,
    },
    private readonly clock: () => number = Date.now,
  ) {}

  private async load(
    id: string,
    signal: AbortSignal,
  ): Promise<ImportHandle | null> {
    const saved = await this.store.get(
      `${importPrefix}${requireImportId(id)}.json`,
      { signal },
    );
    if (!saved) return null;
    const value = parseImport(saved.bytes);
    if (value.id !== id) {
      throw new HttpError(
        503,
        "invalid_import_record",
        "Import ID does not match",
      );
    }
    return { value, etag: saved.etag };
  }

  private async save(
    handle: ImportHandle,
    value: PdfImportReceipt,
    signal: AbortSignal,
  ): Promise<void> {
    const etag = await this.store.put(
      `${importPrefix}${value.id}.json`,
      jsonBytes(value),
      "application/json",
      { ifMatch: handle.etag },
      { signal },
    );
    handle.value = value;
    handle.etag = etag;
  }

  private async release(
    receipt: PdfImportReceipt,
    signal: AbortSignal,
  ): Promise<void> {
    const saved = await this.store.get(importAdmission, { signal });
    if (!saved) return;
    let value: unknown;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(saved.bytes),
      );
    } catch (error) {
      if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) {
        throw error;
      }
      throw new HttpError(
        503,
        "invalid_import_record",
        "Preparation admission is invalid",
      );
    }
    if (
      !value || typeof value !== "object" || !("id" in value) ||
      typeof value.id !== "string" || !importIdPattern.test(value.id)
    ) {
      throw new HttpError(
        503,
        "invalid_import_record",
        "Preparation admission is invalid",
      );
    }
    if (value.id === receipt.id) {
      await this.store.remove(importAdmission, saved.etag, { signal });
    }
  }

  async get(id: string) {
    const signal = AbortSignal.timeout(10_000);
    const handle = await this.load(id, signal);
    if (!handle) {
      throw new HttpError(404, "not_found", "Import attempt not found");
    }
    const published = await this.projects.preparationProject(
      handle.value.projectId,
      id,
      { signal },
    );
    return publicImport(
      published ? { ...handle.value, status: "published" } : handle.value,
    );
  }

  async list(after?: string) {
    if (after !== undefined) requireImportId(after);
    const signal = AbortSignal.timeout(10_000);
    const keys = (await this.store.list(importPrefix, { signal })).sort();
    if (
      keys.some((key) =>
        !/^state\/import-attempts\/[0-9a-f-]{36}\.json$/.test(key)
      )
    ) {
      throw new HttpError(
        503,
        "invalid_import_record",
        "Import listing contains an invalid key",
      );
    }
    const remaining = keys.filter((key) =>
      !after || key > `${importPrefix}${after}.json`
    );
    const selected = remaining.slice(0, 20);
    const attempts = [];
    for (const key of selected) {
      const id = key.slice(importPrefix.length, -5);
      const handle = await this.load(id, signal);
      if (!handle) {
        throw new HttpError(
          503,
          "invalid_import_record",
          "Listed import receipt is missing",
        );
      }
      const published = await this.projects.preparationProject(
        handle.value.projectId,
        id,
        { signal },
      );
      attempts.push(
        publicImport(
          published ? { ...handle.value, status: "published" } : handle.value,
        ),
      );
    }
    return {
      attempts,
      nextCursor: remaining.length > selected.length
        ? selected.at(-1)!.slice(importPrefix.length, -5)
        : null,
    };
  }

  async start(
    idInput: unknown,
    bytes: Uint8Array,
    labelInput: unknown,
    signal: AbortSignal,
  ) {
    const id = requireImportId(idInput);
    const label = requireText(labelInput, "filename", 200);
    if (
      /[\r\n]/.test(label) || bytes.length < 8 ||
      bytes.length > 25 * 1024 * 1024 ||
      new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-"
    ) {
      throw new HttpError(
        415,
        "invalid_pdf",
        "Expected a PDF up to 25 MiB with a one-line filename",
      );
    }
    const input = bytes.slice();
    const fingerprint = sha256(
      JSON.stringify({ sha256: sha256(input), size: input.length, label }),
    );
    const startedAt = this.clock();
    const deadline = startedAt + 105_000;
    const workSignal = AbortSignal.any([signal, AbortSignal.timeout(95_000)]);
    const previous = await this.load(id, workSignal);
    if (previous) return await this.replay(previous, fingerprint, workSignal);
    if (!this.converter) {
      throw new HttpError(
        503,
        "pdf_preparation_unavailable",
        "Verified sandbox PDF preparation is not configured",
      );
    }
    const receipt: PdfImportReceipt = {
      schema: 1,
      id,
      projectId: crypto.randomUUID(),
      fingerprint,
      startedAt: new Date(startedAt).toISOString(),
      deadline: new Date(deadline).toISOString(),
      status: "preparing",
      cleanup: "pending",
      errorCode: null,
      modelCalls: [],
      projectRegistrationStarted: false,
    };
    let etag: string;
    try {
      etag = await this.store.put(
        `${importPrefix}${id}.json`,
        jsonBytes(receipt),
        "application/json",
        { ifNoneMatch: true },
        { signal: workSignal },
      );
    } catch (error) {
      if (!(error instanceof StorageConflict)) throw error;
      const current = await this.load(id, workSignal);
      if (!current) throw error;
      return await this.replay(current, fingerprint, workSignal);
    }
    const handle = { value: receipt, etag };
    try {
      try {
        await this.store.put(
          importAdmission,
          jsonBytes({ id }),
          "application/json",
          { ifNoneMatch: true },
          { signal: workSignal },
        );
      } catch (error) {
        if (error instanceof StorageConflict) {
          throw new HttpError(
            429,
            "preparation_busy",
            "Another preparation or its cleanup is pending",
          );
        }
        throw error;
      }
      const root = `projects/${receipt.projectId}/sources/${id}/`;
      const sourceKey = `${root}source.pdf`;
      const stamp = new Date(startedAt);
      const suffix = `${
        String(stamp.getUTCMonth() + 1).padStart(2, "0")
      }${stamp.getUTCFullYear()}`;
      const title = `${label.replace(/\.pdf$/i, "").slice(0, 112)} ${suffix}`;
      await this.save(handle, {
        ...handle.value,
        projectRegistrationStarted: true,
      }, workSignal);
      await this.projects.beginPreparation(receipt.projectId, title, {
        id,
        expectedRevision: 1,
        deadline: new Date(deadline - 10_000).toISOString(),
        artifacts: [{
          key: sourceKey,
          size: input.length,
          sha256: sha256(input),
        }],
        publication: "pending",
        cleanup: "pending",
        sandboxCleanup: "pending",
      }, { signal: workSignal });
      const converted = await this.converter.convert(
        id,
        input,
        workSignal,
        deadline,
      );
      const reviewed = await reviewPdf(converted, {
        ...this.review,
        deadline,
        signal: workSignal,
        clock: this.clock,
        recordCall: async (call) => {
          await this.save(handle, {
            ...handle.value,
            modelCalls: [...handle.value.modelCalls, call],
          }, workSignal);
        },
      });
      workSignal.throwIfAborted();
      const text = reviewed.reference.sections.flatMap((section) =>
        section.lines.map((line) => line.text)
      ).join("\n");
      if (text.length > 100_000) {
        throw new HttpError(
          422,
          "source_text_limit",
          "Complete source text exceeds 100,000 characters",
        );
      }
      const payloads: SourcePayload[] = [
        { key: sourceKey, bytes: input, type: "application/pdf" },
        {
          key: `${root}source.txt`,
          bytes: new TextEncoder().encode(text),
          type: "text/plain; charset=utf-8",
        },
        {
          key: `${root}reference.json`,
          bytes: jsonBytes(reviewed.reference),
          type: "application/json",
        },
        {
          key: `${root}review.json`,
          bytes: jsonBytes(reviewed),
          type: "application/json",
        },
        {
          key: `${root}manifest.json`,
          bytes: jsonBytes(converted.manifest),
          type: "application/json",
        },
        ...converted.pages.flatMap((page) => [
          {
            key: `${root}pages/${page.evidence.page}.json`,
            bytes: page.extraction,
            type: "application/json",
          },
          {
            key: `${root}pages/${page.evidence.page}.png`,
            bytes: page.image,
            type: "image/png",
          },
        ]),
      ];
      const project = await this.projects.publishPreparation(
        receipt.projectId,
        id,
        {
          kind: "pdf",
          label,
          digest: sha256(payloads[1].bytes),
          pdfDigest: sha256(input),
          textPath: payloads[1].key,
          pdfPath: sourceKey,
          referencePath: `${root}reference.json`,
          reviewPath: `${root}review.json`,
          manifestPath: `${root}manifest.json`,
          checkedAt: new Date(this.clock()).toISOString(),
          available: true,
          preparation: {
            status: reviewed.status,
            coverageBasis: reviewed.review.coverageBasis,
            reviewedPages: reviewed.review.reviewedPages,
            unreviewedPages: reviewed.review.unreviewedPages,
            findingCount: reviewed.findings.length,
            stopReason: reviewed.review.stopReason,
          },
        },
        payloads,
        { signal: workSignal },
      );
      await this.save(
        handle,
        { ...handle.value, status: "published" },
        workSignal,
      );
      const result = await this.cleanup(id, true);
      return { ...result, project, replayed: false };
    } catch (error) {
      const failure = error instanceof StorageUncertain
        ? new HttpError(
          502,
          "import_save_uncertain",
          "Import storage outcome required reconciliation; inspect this attempt before submitting again",
          { attemptId: id },
        )
        : error instanceof DOMException &&
            ["AbortError", "TimeoutError"].includes(error.name)
        ? new HttpError(
          504,
          "preparation_deadline",
          "Preparation deadline expired or the request was cancelled",
          { attemptId: id },
        )
        : error;
      const cleanupSignal = AbortSignal.timeout(
        Math.max(1, Math.min(10_000, deadline - this.clock())),
      );
      try {
        const fresh = await this.load(id, cleanupSignal);
        if (!fresh) {
          throw new HttpError(
            503,
            "invalid_import_record",
            "Import receipt is missing",
          );
        }
        const published = await this.projects.preparationProject(
          receipt.projectId,
          id,
          { signal: cleanupSignal },
        );
        await this.save(fresh, {
          ...fresh.value,
          status: published ? "published" : "failed",
          errorCode: published
            ? null
            : failure instanceof HttpError
            ? failure.code
            : "import_failed",
        }, cleanupSignal);
        const result = await this.cleanup(id, true, cleanupSignal);
        if (published) {
          return { ...result, project: published, replayed: false };
        }
      } catch {
        throw new HttpError(
          502,
          "import_cleanup_pending",
          "Import outcome or cleanup is unconfirmed; inspect this attempt before retrying",
          { attemptId: id },
        );
      }
      throw failure;
    }
  }

  private async replay(
    handle: ImportHandle,
    fingerprint: string,
    signal: AbortSignal,
  ) {
    if (handle.value.fingerprint !== fingerprint) {
      throw new HttpError(
        409,
        "import_identity_conflict",
        "This import UUID belongs to a different source",
      );
    }
    const project = await this.projects.preparationProject(
      handle.value.projectId,
      handle.value.id,
      { signal },
    );
    if (project) {
      return {
        attempt: await this.get(handle.value.id),
        project,
        replayed: true,
      };
    }
    throw new HttpError(
      409,
      "import_attempt_exists",
      "This attempt will not repeat conversion or model work; inspect its recovery status",
      {
        attemptId: handle.value.id,
      },
    );
  }

  async cleanup(
    id: string,
    ownRequest = false,
    signal = AbortSignal.timeout(10_000),
  ) {
    const handle = await this.load(id, signal);
    if (!handle) {
      throw new HttpError(404, "not_found", "Import attempt not found");
    }
    if (
      !ownRequest && handle.value.status === "preparing" &&
      this.clock() < Date.parse(handle.value.deadline)
    ) {
      throw new HttpError(
        409,
        "import_in_progress",
        "Cleanup cannot interrupt an unexpired preparation",
      );
    }
    if (handle.value.cleanup !== "cleaned") {
      if (!this.converter) {
        throw new HttpError(
          503,
          "pdf_preparation_unavailable",
          "Sandbox cleanup transport is not configured",
        );
      }
      const external = await this.converter.receipt(id, signal);
      if (external && external.phase !== "cleaned") {
        await this.converter.recover(id, signal);
      }
      const published = handle.value.projectRegistrationStarted
        ? await this.projects.discardPreparation(handle.value.projectId, id, {
          signal,
        })
        : null;
      await this.save(handle, {
        ...handle.value,
        status: published ? "published" : "failed",
      }, signal);
    }
    await this.release(handle.value, signal);
    await this.save(handle, { ...handle.value, cleanup: "cleaned" }, signal);
    return { attempt: publicImport(handle.value) };
  }
}
