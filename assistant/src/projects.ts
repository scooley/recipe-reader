import {
  activateAddition,
  type ActiveAddition,
  type OriginalReference,
  parseAddition,
  parseReference,
  sha256,
} from "./documents.ts";
import {
  type AdditionHeader,
  additionHeader,
  instructionIdentity,
  type InstructionReceipt,
  parseInstructionChange,
} from "./instruction-changes.ts";
import { workingInstructions as buildWorkingInstructions } from "./working-instructions.ts";
import {
  HttpError,
  requireRevision,
  requireText,
  StorageConflict,
  StorageUncertain,
} from "./errors.ts";
import {
  MAX_OBJECT_BYTES,
  type ObjectStore,
  type StorageOptions,
} from "./storage.ts";
import type { PatternReviewResult, PatternReviewStop } from "./preparation.ts";
import {
  assertImportSettled,
  assertSourceWrite,
  registerSourceWrite,
  sealSourceArtifacts,
  type SourceFence,
  type SourceWrite,
  writeSourceArtifact,
} from "./operations.ts";

export interface Progress {
  id: string;
  location: string;
  report: string;
  reportedAt: string;
}

export interface FollowUp {
  id: string;
  description: string;
  appliedAt?: string;
  report?: string;
}

export interface Modification {
  id: string;
  location: string;
  change: string;
  consequences: string[];
  followUps: FollowUp[];
  reportedAt: string;
}

export interface Source {
  kind: "pdf" | "web";
  label: string;
  url?: string;
  digest: string;
  pdfDigest?: string;
  checkedAt: string;
  textPath: string;
  pdfPath?: string;
  available: boolean;
  referencePath?: string;
  reviewPath?: string;
  manifestPath?: string;
  preparation?: {
    status: PatternReviewResult["status"];
    coverageBasis: "model-reported-not-independently-verified";
    reviewedPages: number[];
    unreviewedPages: number[];
    findingCount: number;
    stopReason: PatternReviewStop;
  };
}

export interface SourcePayload {
  key: string;
  bytes: Uint8Array;
  type: string;
}

export interface Project {
  schema: 2;
  id: string;
  title: string;
  status: "preparing" | "open" | "completed" | "deleting";
  revision: number;
  createdAt: string;
  updatedAt: string;
  progress: Progress[];
  modifications: Modification[];
  sourceFence: SourceFence;
  source?: Source;
  preparationAttemptId?: string;
  additions?: AdditionHeader[];
  instructionReceipts?: InstructionReceipt[];
}

export interface PublicProject {
  id: string;
  title: string;
  status: "open" | "completed";
  revision: number;
  createdAt: string;
  updatedAt: string;
  progress: Progress | null;
  progressHistory: Progress[];
  modifications: Modification[];
  source: {
    kind: "pdf" | "web";
    label: string;
    checkedAt: string;
    available: boolean;
    preparation?: Source["preparation"];
  } | null;
  instructionOutcome?: {
    operationId: string;
    resultingRevision: number;
    modificationIds: string[];
    additionId?: string;
  };
}

export interface CheckedSource {
  kind: "pdf" | "web";
  label: string;
  url?: string;
  text: string;
  pdf?: Uint8Array;
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string =>
  new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const recordPath = (id: string): string => `projects/${id}/project.md`;
const sourcePrefix = (id: string): string => `projects/${id}/sources/`;
const activePath = "state/active-project.json";
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function assertId(id: string): void {
  if (!uuidPattern.test(id)) {
    throw new HttpError(400, "invalid_input", "Invalid project ID");
  }
}

function modification(
  input: Record<string, unknown>,
  timestamp: string,
  id = crypto.randomUUID(),
): Modification {
  const strings = (value: unknown, field: string): string[] => {
    if (!Array.isArray(value) || value.length > 20) {
      throw new HttpError(
        400,
        "invalid_input",
        `${field} must be an array of up to 20 items`,
      );
    }
    return value.map((item) => requireText(item, field, 500));
  };
  return {
    id,
    location: requireText(input.location, "location", 200),
    change: requireText(input.change, "change", 2000),
    consequences: strings(input.consequences, "consequences"),
    followUps: strings(input.pendingFollowUps, "pendingFollowUps").map(
      (description) => ({ id: crypto.randomUUID(), description }),
    ),
    reportedAt: timestamp,
  };
}

function publicProject(project: Project): PublicProject {
  if (project.status === "preparing") {
    throw new HttpError(404, "not_found", "Project is not published");
  }
  return {
    id: project.id,
    title: project.title,
    status: project.status === "deleting" ? "completed" : project.status,
    revision: project.revision,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    progress: project.progress.at(-1) ?? null,
    progressHistory: project.progress,
    modifications: project.modifications,
    source: project.source
      ? {
        kind: project.source.kind,
        label: project.source.label,
        checkedAt: project.source.checkedAt,
        available: project.source.available,
        ...(project.source.preparation
          ? { preparation: project.source.preparation }
          : {}),
      }
      : null,
  };
}

function markdown(project: Project): Uint8Array {
  const progress =
    project.progress.map((entry) =>
      `- ${entry.reportedAt} (${entry.location}): ${entry.report}`
    ).join("\n") || "_No progress reported._";
  const changes = project.modifications.map((entry) => {
    const consequences = entry.consequences.map((item) => `  - ${item}`).join(
      "\n",
    );
    const followUps = entry.followUps.map((item) =>
      `  - ${item.appliedAt ? "Applied" : "Pending"}: ${item.description}${
        item.report ? ` (${item.report})` : ""
      }`
    ).join("\n");
    return `- ${entry.reportedAt} (${entry.location}): ${entry.change}\n${consequences}\n${followUps}`;
  }).join("\n") || "_No modifications reported._";
  const bytes = encode(
    `---\n${JSON.stringify(project)}\n---\n\n# ${project.title}\n\n` +
      `## Progress\n${progress}\n\n## Modifications\n${changes}\n`,
  );
  const reserve =
    (project.additions ?? []).filter((item) => item.active).length * 4096;
  if (bytes.length + reserve > MAX_OBJECT_BYTES) {
    throw new HttpError(
      409,
      "project_capacity",
      "Project record capacity is exhausted; active-addition deactivation space is reserved",
    );
  }
  return bytes;
}

function validFence(
  value: unknown,
  projectId: string,
): value is SourceFence {
  if (
    !value || typeof value !== "object" || !("open" in value) ||
    typeof value.open !== "boolean" || !("writes" in value) ||
    !Array.isArray(value.writes) || value.writes.length > 1001
  ) return false;
  const keys = new Set<string>();
  const ids = new Set<string>();
  return value.writes.every((write: unknown) => {
    if (
      !write || typeof write !== "object" || !("id" in write) ||
      typeof write.id !== "string" || !uuidPattern.test(write.id) ||
      ids.has(write.id) || !("expectedRevision" in write) ||
      !Number.isSafeInteger(write.expectedRevision) ||
      Number(write.expectedRevision) < 1 || !("deadline" in write) ||
      typeof write.deadline !== "string" ||
      !Number.isFinite(Date.parse(write.deadline)) ||
      !("publication" in write) ||
      !["pending", "published", "failed"].includes(
        String(write.publication),
      ) || !("cleanup" in write) ||
      !["pending", "cleaned"].includes(String(write.cleanup)) ||
      ("sandboxCleanup" in write &&
        !["pending", "cleaned"].includes(String(write.sandboxCleanup))) ||
      !("artifacts" in write) || !Array.isArray(write.artifacts) ||
      !write.artifacts.length || write.artifacts.length > 200
    ) return false;
    ids.add(write.id);
    return write.artifacts.every((artifact: unknown) => {
      if (
        !artifact || typeof artifact !== "object" || !("key" in artifact) ||
        typeof artifact.key !== "string" ||
        !artifact.key.startsWith(
          `${sourcePrefix(projectId)}${write.id}/`,
        ) || artifact.key.includes("..") || keys.has(artifact.key) ||
        !("sha256" in artifact) || typeof artifact.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(artifact.sha256) || !("size" in artifact) ||
        !Number.isSafeInteger(artifact.size) || Number(artifact.size) < 1 ||
        Number(artifact.size) > 26 * 1024 * 1024
      ) return false;
      keys.add(artifact.key);
      return true;
    });
  });
}

function parseRecord(bytes: Uint8Array): Project {
  try {
    const match = decode(bytes).match(/^---\n([^\n]+)\n---\n/);
    if (!match) throw new Error("Missing record header");
    const project: unknown = JSON.parse(match[1]);
    if (
      !project || typeof project !== "object" || !("schema" in project) ||
      project.schema !== 2 || !("id" in project) ||
      typeof project.id !== "string" ||
      !("revision" in project) || !Number.isSafeInteger(project.revision) ||
      !("status" in project) ||
      !["preparing", "open", "completed", "deleting"].includes(
        String(project.status),
      ) ||
      !("progress" in project) || !Array.isArray(project.progress) ||
      !("modifications" in project) || !Array.isArray(project.modifications) ||
      !("sourceFence" in project) ||
      !validFence(project.sourceFence, String(project.id))
    ) {
      throw new Error("Invalid record header");
    }
    const result = project as Project;
    const additions = result.additions === undefined ? [] : result.additions;
    const receipts = result.instructionReceipts === undefined
      ? []
      : result.instructionReceipts;
    if (
      !Array.isArray(additions) || additions.length > 1000 ||
      new Set(additions.map((item) => item.id)).size !== additions.length ||
      additions.some((item) =>
        !item || typeof item !== "object" ||
        Object.keys(item).some((key) =>
          ![
            "id",
            "category",
            "sectionIds",
            "projectWide",
            "active",
            "createdAt",
            "modificationId",
          ].includes(key)
        ) ||
        !uuidPattern.test(item.id) || !uuidPattern.test(item.modificationId) ||
        !["correction", "adaptation"].includes(item.category) ||
        typeof item.active !== "boolean" ||
        typeof item.projectWide !== "boolean" ||
        !Array.isArray(item.sectionIds) || item.sectionIds.length > 10 ||
        item.sectionIds.some((id) => typeof id !== "string") ||
        typeof item.createdAt !== "string" ||
        !Number.isFinite(Date.parse(item.createdAt))
      ) ||
      !Array.isArray(receipts) || receipts.length > 3001 ||
      new Set(receipts.map((item) => item.id)).size !== receipts.length ||
      receipts.some((item) =>
        !item || typeof item !== "object" ||
        Object.keys(item).some((key) =>
          ![
            "id",
            "expectedRevision",
            "fingerprint",
            "status",
            "modificationIds",
            "additionId",
            "resultingRevision",
          ].includes(key)
        ) ||
        !uuidPattern.test(item.id) ||
        !Number.isSafeInteger(item.expectedRevision) ||
        item.expectedRevision < 1 || !/^[a-f0-9]{64}$/.test(item.fingerprint) ||
        !["pending", "published", "failed"].includes(item.status) ||
        !Array.isArray(item.modificationIds) ||
        item.modificationIds.length > 100 ||
        item.modificationIds.some((id) => !uuidPattern.test(id)) ||
        (item.additionId !== undefined && !uuidPattern.test(item.additionId)) ||
        (item.status === "published" &&
          (!Number.isSafeInteger(item.resultingRevision) ||
            item.resultingRevision !== item.expectedRevision + 1 ||
            !item.modificationIds.length))
      ) ||
      (result.status === "open" && (
        additions.some((header) =>
          !receipts.some((receipt) =>
            receipt.status === "published" && receipt.additionId === header.id
          )
        ) ||
        receipts.some((receipt) =>
          receipt.status === "published" && receipt.additionId !== undefined &&
          !additions.some((header) => header.id === receipt.additionId)
        )
      ))
    ) throw new Error("Invalid instruction metadata");
    return result;
  } catch {
    throw new HttpError(
      503,
      "invalid_record",
      "Stored project record is invalid",
    );
  }
}

export class Projects {
  constructor(
    private readonly store: ObjectStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async load(
    id: string,
    options?: StorageOptions,
  ): Promise<{ project: Project; etag: string }> {
    assertId(id);
    const saved = await this.store.get(recordPath(id), options);
    if (!saved) throw new HttpError(404, "not_found", "Project not found");
    const project = parseRecord(saved.bytes);
    if (project.id !== id) {
      throw new HttpError(
        503,
        "invalid_record",
        "Stored project ID does not match",
      );
    }
    return { project, etag: saved.etag };
  }

  private checkRevision(project: Project, revision: unknown): void {
    if (requireRevision(revision) !== project.revision) {
      throw new HttpError(409, "revision_conflict", "Project has changed", {
        currentRevision: project.revision,
      });
    }
  }

  private async save(
    project: Project,
    etag: string,
    options?: StorageOptions,
  ): Promise<PublicProject> {
    const updated: Project = {
      ...project,
      revision: project.revision + 1,
      updatedAt: this.now().toISOString(),
    };
    try {
      await this.store.put(
        recordPath(project.id),
        markdown(updated),
        "text/markdown",
        {
          ifMatch: etag,
        },
        options,
      );
    } catch (error) {
      if (!(error instanceof StorageConflict)) throw error;
      const current = await this.load(project.id);
      throw new HttpError(409, "revision_conflict", "Project has changed", {
        currentRevision: current.project.revision,
      });
    }
    return publicProject(updated);
  }

  async create(titleInput: unknown): Promise<PublicProject> {
    const title = requireText(titleInput, "title", 120);
    if (/[\r\n]/.test(title)) {
      throw new HttpError(
        400,
        "invalid_input",
        "The title must be on one line",
      );
    }
    const timestamp = this.now().toISOString();
    const project: Project = {
      schema: 2,
      id: crypto.randomUUID(),
      title,
      status: "open",
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      progress: [],
      modifications: [],
      sourceFence: { open: true, writes: [] },
    };
    await this.store.put(
      recordPath(project.id),
      markdown(project),
      "text/markdown",
      {
        ifNoneMatch: true,
      },
    );
    return publicProject(project);
  }

  async list(): Promise<PublicProject[]> {
    const paths = await this.store.listProjectRecords();
    if (paths.length > 1000) {
      throw new HttpError(
        503,
        "too_many_projects",
        "Project listing exceeds the trial limit",
      );
    }
    const projects: PublicProject[] = [];
    for (const path of paths) {
      const saved = await this.store.get(path);
      if (!saved) continue;
      const project = parseRecord(saved.bytes);
      if (project.status !== "deleting" && project.status !== "preparing") {
        projects.push(publicProject(project));
      }
    }
    return projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async detail(id: string): Promise<PublicProject> {
    const { project } = await this.load(id);
    if (project.status === "deleting") {
      throw new HttpError(404, "not_found", "Project not found");
    }
    return publicProject(project);
  }

  private async active(): Promise<
    { id: string; etag: string } | null
  > {
    const saved = await this.store.get(activePath);
    if (!saved) return null;
    try {
      const parsed: unknown = JSON.parse(decode(saved.bytes));
      if (
        !parsed || typeof parsed !== "object" || !("id" in parsed) ||
        typeof parsed.id !== "string"
      ) throw new Error("Invalid pointer");
      assertId(parsed.id);
      return { id: parsed.id, etag: saved.etag };
    } catch {
      throw new HttpError(
        503,
        "invalid_record",
        "Active-project pointer is invalid",
      );
    }
  }

  async state(): Promise<{ activeProject: PublicProject | null }> {
    const pointer = await this.active();
    if (!pointer) return { activeProject: null };
    const { project } = await this.load(pointer.id);
    if (project.status !== "open") {
      throw new HttpError(
        503,
        "inconsistent_state",
        "Active project is unavailable",
      );
    }
    return { activeProject: publicProject(project) };
  }

  async requireActive(id: string): Promise<void> {
    assertId(id);
    if ((await this.active())?.id !== id) {
      throw new HttpError(
        409,
        "not_selected",
        "Select this project before using voice tools",
      );
    }
  }

  async select(id: string): Promise<{ activeProject: PublicProject }> {
    const { project } = await this.load(id);
    if (project.status !== "open") {
      throw new HttpError(
        409,
        "project_closed",
        "Cannot select a completed project",
      );
    }
    const current = await this.active();
    try {
      await this.store.put(
        activePath,
        encode(JSON.stringify({ id })),
        "application/json",
        current ? { ifMatch: current.etag } : { ifNoneMatch: true },
      );
    } catch (error) {
      if (error instanceof StorageConflict) {
        throw new HttpError(
          409,
          "selection_conflict",
          "Active project changed; retry selection",
        );
      }
      throw error;
    }
    return { activeProject: publicProject(project) };
  }

  private async clearIfActive(id: string): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await this.active();
      if (!current || current.id !== id) return;
      try {
        await this.store.remove(activePath, current.etag);
        return;
      } catch (error) {
        if (!(error instanceof StorageConflict)) throw error;
      }
    }
    throw new StorageConflict("Active-project pointer changed repeatedly");
  }

  private async requireSettledPreparation(project: Project): Promise<void> {
    if (project.status !== "open" || !project.source?.referencePath) return;
    if (!project.preparationAttemptId) {
      throw new HttpError(
        503,
        "invalid_record",
        "Project import identity is missing",
      );
    }
    await assertImportSettled(
      this.store,
      project.id,
      project.preparationAttemptId,
    );
  }

  async reportProgress(
    id: string,
    revision: unknown,
    locationInput: unknown,
    reportInput: unknown,
  ): Promise<PublicProject> {
    const { project, etag } = await this.load(id);
    this.checkRevision(project, revision);
    if (project.status !== "open") {
      throw new HttpError(409, "project_closed", "Project is not open");
    }
    const entry: Progress = {
      id: crypto.randomUUID(),
      location: requireText(locationInput, "location", 200),
      report: requireText(reportInput, "report", 2000),
      reportedAt: this.now().toISOString(),
    };
    return await this.save({
      ...project,
      progress: [...project.progress, entry],
    }, etag);
  }

  async reportModification(
    id: string,
    revision: unknown,
    input: Record<string, unknown>,
    channel: "page" | "voice" = "voice",
  ): Promise<PublicProject> {
    const { project, etag } = await this.load(id);
    if (input.instructionChange !== undefined) {
      return await this.changeInstructions(
        project,
        etag,
        revision,
        input,
        channel,
      );
    }
    this.checkRevision(project, revision);
    if (project.status !== "open") {
      throw new HttpError(409, "project_closed", "Project is not open");
    }
    const entry = modification(input, this.now().toISOString());
    return await this.save({
      ...project,
      modifications: [...project.modifications, entry],
    }, etag);
  }

  private instructionOutcome(
    project: Project,
    receipt: InstructionReceipt,
  ): PublicProject {
    if (
      receipt.status !== "published" || receipt.resultingRevision === undefined
    ) {
      throw new HttpError(
        409,
        "instruction_change_pending",
        "Instruction change has no confirmed outcome",
      );
    }
    return {
      ...publicProject(project),
      instructionOutcome: {
        operationId: receipt.id,
        resultingRevision: receipt.resultingRevision,
        modificationIds: receipt.modificationIds,
        ...(receipt.additionId ? { additionId: receipt.additionId } : {}),
      },
    };
  }

  private async failInstructionChange(
    id: string,
    operationId: string,
    fingerprint: string,
    error: unknown,
    ownsRegistration = true,
  ): Promise<PublicProject> {
    const options = { signal: AbortSignal.timeout(10_000) };
    for (let attempt = 0; attempt < 3; attempt++) {
      let current: Awaited<ReturnType<Projects["load"]>>;
      try {
        current = await this.load(id, options);
      } catch {
        throw new HttpError(
          502,
          "instruction_save_uncertain",
          "Could not reconcile the instruction change; retry the identical request",
          { operationId },
        );
      }
      const receipt = current.project.instructionReceipts?.find((item) =>
        item.id === operationId
      );
      if (receipt && receipt.fingerprint !== fingerprint) {
        throw new HttpError(
          409,
          "instruction_retry_conflict",
          "This original revision has a different instruction-change request",
          { operationId },
        );
      }
      if (receipt?.status === "published") {
        return this.instructionOutcome(current.project, receipt);
      }
      if (!receipt) {
        if (error instanceof HttpError) throw error;
        if (error instanceof StorageConflict) {
          throw new HttpError(
            409,
            "revision_conflict",
            "Project changed before instruction publication",
            { currentRevision: current.project.revision },
          );
        }
        throw new HttpError(
          502,
          "instruction_save_uncertain",
          "No confirmed instruction change; reload before retrying the identical request",
          { operationId },
        );
      }
      if (!ownsRegistration && receipt.status === "pending") {
        throw new HttpError(
          409,
          "instruction_change_pending",
          "Instruction change is pending; retry the identical request without starting another writer",
          { operationId },
        );
      }
      if (receipt.status === "pending") {
        try {
          await this.store.put(
            recordPath(id),
            markdown({
              ...current.project,
              instructionReceipts: current.project.instructionReceipts!.map((
                item,
              ) =>
                item.id === operationId ? { ...item, status: "failed" } : item
              ),
              sourceFence: {
                ...current.project.sourceFence,
                writes: current.project.sourceFence.writes.map((item) =>
                  item.id === operationId
                    ? { ...item, publication: "failed" }
                    : item
                ),
              },
            }),
            "text/markdown",
            { ifMatch: current.etag },
            options,
          );
        } catch (failure) {
          if (failure instanceof StorageConflict) continue;
          throw new HttpError(
            502,
            "instruction_save_uncertain",
            "Instruction publication could not be fenced; retry the identical request",
            { operationId },
          );
        }
      }
      const write = current.project.sourceFence.writes.find((item) =>
        item.id === operationId
      );
      if (write && write.cleanup !== "cleaned") {
        try {
          await sealSourceArtifacts(
            this.store,
            write.artifacts.map((item) => item.key),
            options,
          );
          await this.updateSourceWrites(id, [operationId], {
            cleanup: "cleaned",
          }, options);
        } catch {
          throw new HttpError(
            502,
            "instruction_cleanup_pending",
            "Instruction change was not published but staged cleanup is pending; retry the identical request",
            { operationId },
          );
        }
      }
      const latest = (await this.load(id, options)).project;
      if (latest.status !== "open" || !latest.sourceFence.open) {
        throw new HttpError(409, "project_closed", "Source access is closed");
      }
      this.checkRevision(latest, receipt.expectedRevision);
      if (error instanceof HttpError) throw error;
      throw new HttpError(
        502,
        "instruction_change_failed",
        "Instruction change failed; staged content was sealed and was not published",
        { operationId },
      );
    }
    throw new HttpError(
      502,
      "instruction_save_uncertain",
      "Instruction change is still being reconciled; retry the identical request",
      { operationId },
    );
  }

  private async changeInstructions(
    project: Project,
    etag: string,
    revision: unknown,
    input: Record<string, unknown>,
    channel: "page" | "voice",
  ): Promise<PublicProject> {
    const expectedRevision = requireRevision(revision);
    const identity = instructionIdentity(
      project.id,
      expectedRevision,
      input,
      channel,
    );
    const previous = project.instructionReceipts?.find((item) =>
      item.id === identity.id
    );
    if (previous) {
      if (previous.fingerprint !== identity.fingerprint) {
        throw new HttpError(
          409,
          "instruction_retry_conflict",
          "This original revision already has a different instruction-change request",
          { operationId: identity.id },
        );
      }
      if (previous.status === "published") {
        return this.instructionOutcome(project, previous);
      }
      const write = project.sourceFence.writes.find((item) =>
        item.id === identity.id
      );
      if (
        previous.status === "pending" && write &&
        Date.parse(write.deadline) > this.now().getTime()
      ) {
        throw new HttpError(
          409,
          "instruction_change_pending",
          "Instruction change is still pending; do not submit a new request",
          { operationId: identity.id },
        );
      }
      return await this.failInstructionChange(
        project.id,
        identity.id,
        identity.fingerprint,
        new HttpError(
          409,
          "instruction_change_failed",
          "This attempt did not publish; reload and clarify before making a new change",
          { operationId: identity.id },
        ),
      );
    }
    this.checkRevision(project, expectedRevision);
    if (project.status !== "open" || !project.sourceFence.open) {
      throw new HttpError(409, "project_closed", "Source access is closed");
    }
    const reference = await this.preparedReference(project);
    const existing = await this.storedAdditions(project, reference);
    const timestamp = this.now().toISOString();
    const modificationId = crypto.randomUUID();
    const change = parseInstructionChange(
      input.instructionChange,
      reference,
      existing,
      {
        additionId: identity.id,
        modificationId,
      },
      channel,
      timestamp,
    );
    if (channel === "voice") await this.requireActive(project.id);
    if ((project.instructionReceipts?.length ?? 0) >= 3001) {
      throw new HttpError(
        409,
        "instruction_operation_limit",
        "Instruction receipt capacity is exhausted",
      );
    }
    const receipt: InstructionReceipt = {
      ...identity,
      expectedRevision,
      status: "published",
      modificationIds: [],
      resultingRevision: project.revision + 1,
    };
    if (change.kind === "deactivate") {
      if (
        Object.keys(input).some((key) =>
          !["expectedRevision", "instructionChange"].includes(key)
        )
      ) {
        throw new HttpError(
          400,
          "invalid_input",
          "Deactivation uses its scope/intent summary; omit separate modification notes and follow-ups",
        );
      }
      const summaries = change.additionIds.map((id): Modification => ({
        id: crypto.randomUUID(),
        location: "instruction addition",
        change: `Set aside addition ${id}: ${change.clarification}`,
        consequences: [],
        followUps: [],
        reportedAt: timestamp,
      }));
      receipt.modificationIds = summaries.map((item) => item.id);
      const updated: Project = {
        ...project,
        additions: project.additions!.map((item) =>
          change.additionIds.includes(item.id)
            ? { ...item, active: false }
            : item
        ),
        modifications: [...project.modifications, ...summaries],
        instructionReceipts: [...(project.instructionReceipts ?? []), receipt],
      };
      try {
        const saved = await this.save(updated, etag);
        return {
          ...saved,
          instructionOutcome:
            this.instructionOutcome(updated, receipt).instructionOutcome,
        };
      } catch (error) {
        return await this.failInstructionChange(
          project.id,
          identity.id,
          identity.fingerprint,
          error,
        );
      }
    }
    const entry = modification(input, timestamp, modificationId);
    receipt.modificationIds = [entry.id];
    const activated = activateAddition(existing, change.record);
    const bytes = encode(JSON.stringify(change.record));
    const key = `${sourcePrefix(project.id)}${identity.id}/addition.json`;
    const write: SourceWrite = {
      id: identity.id,
      expectedRevision,
      deadline: new Date(this.now().getTime() + 105_000).toISOString(),
      artifacts: [{ key, size: bytes.length, sha256: sha256(bytes) }],
      publication: "pending",
      cleanup: "pending",
    };
    const additionBytes = project.sourceFence.writes.flatMap((item) =>
      item.artifacts
    )
      .filter((item) => item.key.endsWith("/addition.json"))
      .reduce((sum, item) => sum + item.size, bytes.length);
    if (additionBytes > 64 * 1024 * 1024) {
      throw new HttpError(
        409,
        "addition_data_limit",
        "Addition data exceeds the 64 MiB limit",
      );
    }
    receipt.additionId = change.record.id;
    const published: Project = {
      ...project,
      additions: activated.map((item) =>
        additionHeader(item.record, item.active)
      ),
      modifications: [...project.modifications, entry],
      instructionReceipts: [...(project.instructionReceipts ?? []), receipt],
    };
    const registered: Project = {
      ...project,
      instructionReceipts: [...(project.instructionReceipts ?? []), {
        ...receipt,
        status: "pending",
        resultingRevision: undefined,
      }],
      sourceFence: registerSourceWrite(project.sourceFence, write),
    };
    // Reserve capacity for the final commit before writing source content.
    markdown({ ...published, sourceFence: registered.sourceFence });
    const options = { signal: AbortSignal.timeout(95_000) };
    let ownsRegistration = false;
    try {
      await this.store.put(
        recordPath(project.id),
        markdown(registered),
        "text/markdown",
        { ifMatch: etag },
        options,
      );
      ownsRegistration = true;
      const verify = async () => {
        if (channel === "voice") await this.requireActive(project.id);
        const current = await this.load(project.id, options);
        this.checkRevision(current.project, expectedRevision);
        assertSourceWrite(current.project.sourceFence, identity.id, this.now());
        if (
          current.project.status !== "open" ||
          current.project.instructionReceipts?.find((item) =>
              item.id === identity.id
            )?.status !== "pending"
        ) {
          throw new HttpError(
            409,
            "project_closed",
            "Instruction publication is closed",
          );
        }
        return current;
      };
      await writeSourceArtifact(
        this.store,
        write.artifacts[0],
        bytes,
        "application/json",
        async () => {
          await verify();
        },
        options,
      );
      const current = await verify();
      const final: Project = {
        ...published,
        sourceFence: {
          ...current.project.sourceFence,
          writes: current.project.sourceFence.writes.map((item) =>
            item.id === identity.id
              ? { ...item, publication: "published" }
              : item
          ),
        },
        instructionReceipts: current.project.instructionReceipts!.map((item) =>
          item.id === identity.id ? receipt : item
        ),
      };
      const saved = await this.save(final, current.etag, options);
      return {
        ...saved,
        instructionOutcome:
          this.instructionOutcome(final, receipt).instructionOutcome,
      };
    } catch (error) {
      return await this.failInstructionChange(
        project.id,
        identity.id,
        identity.fingerprint,
        error,
        ownsRegistration,
      );
    }
  }

  async applyFollowUp(
    id: string,
    followUpId: string,
    revision: unknown,
    reportInput: unknown,
  ): Promise<PublicProject> {
    assertId(followUpId);
    const { project, etag } = await this.load(id);
    this.checkRevision(project, revision);
    if (project.status !== "open") {
      throw new HttpError(409, "project_closed", "Project is not open");
    }
    const report = requireText(reportInput, "report", 1000);
    let found = false;
    const modifications = project.modifications.map((entry) => ({
      ...entry,
      followUps: entry.followUps.map((item) => {
        if (item.id !== followUpId) return item;
        if (item.appliedAt) {
          throw new HttpError(
            409,
            "already_applied",
            "Follow-up is already applied",
          );
        }
        found = true;
        return { ...item, appliedAt: this.now().toISOString(), report };
      }),
    }));
    if (!found) throw new HttpError(404, "not_found", "Follow-up not found");
    return await this.save({ ...project, modifications }, etag);
  }

  async attach(
    id: string,
    revision: unknown,
    checked: CheckedSource,
  ): Promise<PublicProject> {
    const { project, etag } = await this.load(id);
    this.checkRevision(project, revision);
    if (project.status !== "open" || project.source) {
      throw new HttpError(
        409,
        "source_exists",
        "Use a new project for a different source",
      );
    }
    if (!checked.text.trim() || checked.text.length > 100_000) {
      throw new HttpError(
        422,
        "unusable_source",
        "Source text is empty or too large for this trial",
      );
    }

    const operationId = crypto.randomUUID();
    const options = { signal: AbortSignal.timeout(95_000) };
    const path = `${sourcePrefix(id)}${operationId}`;
    const textPath = `${path}/source.txt`;
    const pdfPath = checked.pdf ? `${path}/source.pdf` : undefined;
    const bytes = encode(checked.text);
    const digest = sha256(bytes);
    const pdf = checked.pdf?.slice();
    const payloads = [
      ...(pdf && pdfPath
        ? [{ key: pdfPath, bytes: pdf, type: "application/pdf" }]
        : []),
      { key: textPath, bytes, type: "text/plain; charset=utf-8" },
    ];
    const write: SourceWrite = {
      id: operationId,
      expectedRevision: project.revision,
      deadline: new Date(this.now().getTime() + 105_000).toISOString(),
      artifacts: payloads.map((item) => ({
        key: item.key,
        size: item.bytes.length,
        sha256: sha256(item.bytes),
      })),
      publication: "pending",
      cleanup: "pending",
    };
    const source: Source = {
      kind: checked.kind,
      label: checked.label,
      url: checked.url,
      digest,
      pdfDigest: pdf ? sha256(pdf) : undefined,
      checkedAt: this.now().toISOString(),
      textPath,
      pdfPath,
      available: true,
    };
    try {
      const registered = {
        ...project,
        sourceFence: registerSourceWrite(project.sourceFence, write),
      };
      try {
        await this.store.put(
          recordPath(id),
          markdown(registered),
          "text/markdown",
          { ifMatch: etag },
          options,
        );
      } catch (error) {
        const current = await this.load(id, options);
        if (
          !current.project.sourceFence.writes.some((item) =>
            item.id === operationId
          )
        ) throw error;
      }
      const verifyFence = async (): Promise<void> => {
        const current = (await this.load(id, options)).project;
        this.checkRevision(current, revision);
        assertSourceWrite(current.sourceFence, operationId, this.now());
        if (current.status !== "open" || current.source) {
          throw new HttpError(
            409,
            "source_exists",
            "Project no longer accepts this source",
          );
        }
      };
      for (let index = 0; index < payloads.length; index++) {
        const payload = payloads[index];
        await writeSourceArtifact(
          this.store,
          write.artifacts[index],
          payload.bytes,
          payload.type,
          verifyFence,
          options,
        );
      }
      await verifyFence();
      const current = await this.load(id, options);
      this.checkRevision(current.project, revision);
      assertSourceWrite(current.project.sourceFence, operationId, this.now());
      return await this.save(
        {
          ...current.project,
          source,
          sourceFence: {
            ...current.project.sourceFence,
            writes: current.project.sourceFence.writes.map((item) =>
              item.id === operationId
                ? { ...item, publication: "published" }
                : item
            ),
          },
        },
        current.etag,
        options,
      );
    } catch (error) {
      let current: Project;
      try {
        current = (await this.load(id)).project;
      } catch {
        throw new HttpError(
          502,
          "source_save_uncertain",
          "Could not verify the source save; refresh before retrying. Staged content may remain until project cleanup.",
        );
      }
      if (current.source?.textPath === textPath) {
        if (!current.sourceFence.open || current.status !== "open") {
          throw new HttpError(409, "project_closed", "Source access is closed");
        }
        return publicProject(current);
      }
      if (!current.sourceFence.writes.some((item) => item.id === operationId)) {
        throw error;
      }
      try {
        const cleanupOptions = { signal: AbortSignal.timeout(10_000) };
        await this.updateSourceWrites(id, [operationId], {
          publication: "failed",
        }, cleanupOptions);
        await sealSourceArtifacts(
          this.store,
          write.artifacts.map((item) => item.key),
          cleanupOptions,
        );
        await this.updateSourceWrites(
          id,
          [operationId],
          { cleanup: "cleaned" },
          cleanupOptions,
        );
      } catch {
        throw new HttpError(
          502,
          "partial_source_upload",
          "Source save failed and staged source cleanup also failed",
        );
      }
      if (current.status !== "open" || !current.sourceFence.open) {
        throw new HttpError(409, "project_closed", "Source access is closed");
      }
      this.checkRevision(current, revision);
      if (error instanceof StorageUncertain) {
        throw new HttpError(
          502,
          "source_save_uncertain",
          "Source was not published; reconcile the registered operation before retrying",
          { operationId, sourceContentSealed: true },
        );
      }
      throw error;
    }
  }

  async sourceText(id: string): Promise<{ text: string; revision: number }> {
    const { project } = await this.load(id);
    if (
      project.status !== "open" || !project.sourceFence.open ||
      !project.source?.available
    ) {
      throw new HttpError(404, "not_found", "No usable source is attached");
    }
    const stored = await this.store.get(project.source.textPath);
    if (!stored) {
      throw new HttpError(
        503,
        "missing_source",
        "Stored source text is missing",
      );
    }
    if (sha256(stored.bytes) !== project.source.digest) {
      throw new HttpError(
        503,
        "invalid_source",
        "Stored source text failed its integrity check",
      );
    }
    const current = (await this.load(id)).project;
    if (!current.sourceFence.open || current.status !== "open") {
      throw new HttpError(404, "not_found", "Source access is closed");
    }
    this.checkRevision(current, project.revision);
    return { text: decode(stored.bytes), revision: project.revision };
  }

  private async preparedReference(
    project: Project,
  ): Promise<OriginalReference> {
    if (
      project.status !== "open" || !project.sourceFence.open ||
      !project.source?.available
    ) {
      throw new HttpError(404, "not_found", "No usable source is attached");
    }
    const source = project.source;
    if (!source.referencePath) {
      throw new HttpError(
        409,
        "working_instructions_unavailable",
        "This source has no prepared reference; the original-read API is unchanged",
      );
    }
    const artifact = project.sourceFence.writes.filter((write) =>
      write.publication === "published"
    ).flatMap((write) => write.artifacts).find((artifact) =>
      artifact.key === source.referencePath
    );
    if (!artifact) {
      throw new HttpError(
        503,
        "invalid_source",
        "Prepared reference ownership is missing",
      );
    }
    const stored = await this.store.get(artifact.key);
    if (
      !stored || stored.bytes.length !== artifact.size ||
      sha256(stored.bytes) !== artifact.sha256
    ) {
      throw new HttpError(
        503,
        "invalid_source",
        "Prepared reference failed its integrity check",
      );
    }
    let reference: OriginalReference;
    try {
      reference = parseReference(JSON.parse(decode(stored.bytes)));
    } catch (error) {
      if (
        !(error instanceof HttpError) && !(error instanceof SyntaxError) &&
        !(error instanceof TypeError)
      ) throw error;
      throw new HttpError(
        503,
        "invalid_source",
        "Stored prepared reference is invalid",
      );
    }
    if (
      reference.kind !== source.kind ||
      reference.textSha256 !== source.digest ||
      (reference.kind === "pdf" &&
        reference.sourceSha256 !== source.pdfDigest)
    ) {
      throw new HttpError(
        503,
        "invalid_source",
        "Prepared reference does not match the attached source",
      );
    }
    return reference;
  }

  private async storedAdditions(
    project: Project,
    reference: OriginalReference,
  ): Promise<ActiveAddition[]> {
    const result: ActiveAddition[] = [];
    for (const header of project.additions ?? []) {
      const key = `${sourcePrefix(project.id)}${header.id}/addition.json`;
      const write = project.sourceFence.writes.find((item) =>
        item.id === header.id && item.publication === "published"
      );
      const artifact = write?.artifacts.find((item) => item.key === key);
      const stored = artifact ? await this.store.get(key) : null;
      if (
        !artifact || !stored || stored.bytes.length !== artifact.size ||
        sha256(stored.bytes) !== artifact.sha256
      ) {
        throw new HttpError(
          503,
          "invalid_addition",
          "Stored addition failed its ownership or integrity check",
        );
      }
      try {
        const record = parseAddition(
          JSON.parse(decode(stored.bytes)),
          reference,
          result.map((item) => item.record),
        );
        if (
          JSON.stringify(additionHeader(record, header.active)) !==
            JSON.stringify(header) ||
          !project.modifications.some((item) =>
            item.id === record.modificationId
          )
        ) {
          throw new HttpError(
            503,
            "invalid_addition",
            "Addition metadata does not match its immutable record",
          );
        }
        result.push({ record, active: header.active });
      } catch (error) {
        if (
          !(error instanceof HttpError) && !(error instanceof SyntaxError) &&
          !(error instanceof TypeError)
        ) throw error;
        throw new HttpError(
          503,
          "invalid_addition",
          "Stored addition is invalid",
        );
      }
    }
    return result;
  }

  async workingInstructions(
    id: string,
    input: {
      expectedRevision?: unknown;
      sectionIds?: string[];
      notesCursor?: string;
      additionsCursor?: string;
      activeOnly?: boolean;
    } = {},
  ) {
    const { project } = await this.load(id);
    if (
      input.expectedRevision !== undefined || input.sectionIds !== undefined ||
      input.notesCursor !== undefined || input.additionsCursor !== undefined
    ) this.checkRevision(project, input.expectedRevision);
    const reference = await this.preparedReference(project);
    const additions = await this.storedAdditions(project, reference);
    const cursor = input.notesCursor ?? "0";
    const offset = Number(cursor);
    if (
      !/^(0|[1-9]\d*)$/.test(cursor) || !Number.isSafeInteger(offset) ||
      offset % 20 !== 0 ||
      (offset !== 0 && offset >= project.modifications.length)
    ) {
      throw new HttpError(400, "invalid_cursor", "Invalid notes cursor");
    }
    const view = buildWorkingInstructions(
      reference,
      additions,
      input.sectionIds,
    );
    const additionsOffset = Number(input.additionsCursor ?? "0");
    if (
      !/^(0|[1-9]\d*)$/.test(input.additionsCursor ?? "0") ||
      !Number.isSafeInteger(additionsOffset) || additionsOffset % 20 !== 0 ||
      (additionsOffset !== 0 && additionsOffset >= view.activeAdditions.length)
    ) throw new HttpError(400, "invalid_cursor", "Invalid additions cursor");
    const result = {
      projectId: id,
      revision: project.revision,
      mode: input.sectionIds ? "sections" as const : "index" as const,
      ...view,
      activeAdditions: view.activeAdditions.slice(
        additionsOffset,
        additionsOffset + 20,
      ),
      additionsNextCursor: additionsOffset + 20 < view.activeAdditions.length
        ? String(additionsOffset + 20)
        : null,
      additionHeaders: project.additions ?? [],
      defaultSizeId: null,
      progress: project.progress.at(-1) ?? null,
      notes: {
        items: project.modifications.slice(offset, offset + 20),
        nextCursor: offset + 20 < project.modifications.length
          ? String(offset + 20)
          : null,
      },
    };
    if (encode(JSON.stringify(result)).length > 1024 * 1024) {
      throw new HttpError(
        413,
        "working_response_limit",
        "Working instructions exceed the 1 MiB response limit; request a narrower scope",
      );
    }
    if (input.activeOnly) await this.requireActive(id);
    const current = (await this.load(id)).project;
    if (
      current.status !== "open" || !current.sourceFence.open ||
      !current.source?.available
    ) {
      throw new HttpError(404, "not_found", "Source access is closed");
    }
    this.checkRevision(current, project.revision);
    return result;
  }

  async beginPreparation(
    id: string,
    title: string,
    write: SourceWrite,
    options: StorageOptions,
  ): Promise<void> {
    assertId(id);
    const timestamp = this.now().toISOString();
    const project: Project = {
      schema: 2,
      id,
      title: requireText(title, "title", 120),
      status: "preparing",
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      progress: [],
      modifications: [],
      sourceFence: registerSourceWrite({ open: true, writes: [] }, write),
      preparationAttemptId: write.id,
    };
    parseRecord(markdown(project));
    await this.store.put(recordPath(id), markdown(project), "text/markdown", {
      ifNoneMatch: true,
    }, options);
  }

  async preparationProject(
    id: string,
    attemptId: string,
    options?: StorageOptions,
  ): Promise<PublicProject | null> {
    const saved = await this.store.get(recordPath(id), options);
    if (!saved) return null;
    const project = parseRecord(saved.bytes);
    if (project.id !== id) {
      throw new HttpError(
        503,
        "invalid_record",
        "Stored project ID does not match",
      );
    }
    const write = project.sourceFence.writes.find((item) =>
      item.id === attemptId
    );
    return write?.publication === "published" &&
        project.source?.referencePath ===
          `${sourcePrefix(id)}${attemptId}/reference.json`
      ? publicProject(project)
      : null;
  }

  async publishPreparation(
    id: string,
    attemptId: string,
    source: Source,
    payloads: SourcePayload[],
    options: StorageOptions,
  ): Promise<PublicProject> {
    const prefix = `${sourcePrefix(id)}${attemptId}/`;
    if (
      !payloads.length || payloads.length > 200 ||
      payloads.some((item) =>
        !item.key.startsWith(prefix) || item.key.includes("..") ||
        !item.bytes.length
      ) || new Set(payloads.map((item) => item.key)).size !== payloads.length ||
      [
        source.textPath,
        source.pdfPath,
        source.referencePath,
        source.reviewPath,
        source.manifestPath,
      ].some((key) => !payloads.some((item) => item.key === key))
    ) {
      throw new HttpError(
        422,
        "invalid_preparation",
        "Preparation artifact set is incomplete",
      );
    }
    const initial = await this.load(id, options);
    const write = assertSourceWrite(
      initial.project.sourceFence,
      attemptId,
      this.now(),
    );
    if (initial.project.status !== "preparing" || initial.project.source) {
      throw new HttpError(
        409,
        "source_exists",
        "Preparation is no longer unpublished",
      );
    }
    const artifacts = payloads.map((item) => ({
      key: item.key,
      size: item.bytes.length,
      sha256: sha256(item.bytes),
    }));
    if (
      write.artifacts.some((item) =>
        !artifacts.some((next) =>
          item.key === next.key && item.sha256 === next.sha256 &&
          item.size === next.size
        )
      )
    ) {
      throw new HttpError(
        422,
        "artifact_mismatch",
        "Registered source changed during preparation",
      );
    }
    const registered: Project = {
      ...initial.project,
      sourceFence: {
        ...initial.project.sourceFence,
        writes: initial.project.sourceFence.writes.map((item) =>
          item.id === attemptId
            ? { ...item, artifacts, sandboxCleanup: "cleaned" as const }
            : item
        ),
      },
    };
    parseRecord(markdown(registered));
    await this.store.put(
      recordPath(id),
      markdown(registered),
      "text/markdown",
      {
        ifMatch: initial.etag,
      },
      options,
    );
    const verify = async () => {
      const current = await this.load(id, options);
      assertSourceWrite(current.project.sourceFence, attemptId, this.now());
      if (current.project.status !== "preparing" || current.project.source) {
        throw new HttpError(
          409,
          "source_exists",
          "Preparation is no longer unpublished",
        );
      }
      return current;
    };
    for (let index = 0; index < payloads.length; index++) {
      const payload = payloads[index];
      await writeSourceArtifact(
        this.store,
        artifacts[index],
        payload.bytes,
        payload.type,
        async () => {
          await verify();
        },
        options,
      );
    }
    const current = await verify();
    return await this.save(
      {
        ...current.project,
        status: "open",
        source,
        sourceFence: {
          ...current.project.sourceFence,
          writes: current.project.sourceFence.writes.map((item) =>
            item.id === attemptId
              ? { ...item, publication: "published" as const }
              : item
          ),
        },
      },
      current.etag,
      options,
    );
  }

  async discardPreparation(
    id: string,
    attemptId: string,
    options: StorageOptions,
  ): Promise<PublicProject | null> {
    for (let pass = 0; pass < 3; pass++) {
      const published = await this.preparationProject(id, attemptId, options);
      if (published) return published;
      const saved = await this.store.get(recordPath(id), options);
      if (!saved) {
        const timestamp = this.now().toISOString();
        try {
          await this.store.put(
            recordPath(id),
            markdown({
              schema: 2,
              id,
              title: "Discarded preparation",
              status: "deleting",
              revision: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
              progress: [],
              modifications: [],
              sourceFence: { open: false, writes: [] },
              preparationAttemptId: attemptId,
            }),
            "text/markdown",
            { ifNoneMatch: true },
            options,
          );
        } catch (error) {
          if (error instanceof StorageConflict) continue;
          throw error;
        }
        return null;
      }
      const project = parseRecord(saved.bytes);
      if (
        project.id === id && project.status === "deleting" &&
        project.preparationAttemptId === attemptId &&
        !project.sourceFence.open &&
        project.sourceFence.writes.length === 0 && !project.source
      ) return null;
      if (
        project.id !== id || project.status !== "preparing" ||
        project.sourceFence.writes.length !== 1 ||
        project.sourceFence.writes[0].id !== attemptId
      ) {
        throw new HttpError(
          503,
          "invalid_record",
          "Preparation ownership is inconsistent",
        );
      }
      try {
        await this.store.put(
          recordPath(id),
          markdown({
            ...project,
            sourceFence: {
              open: false,
              writes: project.sourceFence.writes.map((item) => ({
                ...item,
                publication: "failed",
                sandboxCleanup: "cleaned",
              })),
            },
          }),
          "text/markdown",
          { ifMatch: saved.etag },
          options,
        );
      } catch (error) {
        if (error instanceof StorageConflict) continue;
        throw error;
      }
      await this.removeSources(id, options);
      const current = await this.load(id, options);
      await this.store.remove(recordPath(id), current.etag, options);
      return null;
    }
    throw new StorageConflict("Preparation changed repeatedly during cleanup");
  }

  async sourcePage(id: string, page: number): Promise<Uint8Array> {
    const { project } = await this.load(id);
    if (
      !Number.isSafeInteger(page) || page < 1 || page > 50 ||
      project.status !== "open" || !project.sourceFence.open ||
      !project.source?.available || !project.source.manifestPath
    ) {
      throw new HttpError(404, "not_found", "Source page is unavailable");
    }
    const write = project.sourceFence.writes.find((item) =>
      item.publication === "published" &&
      item.artifacts.some((artifact) =>
        artifact.key === project.source?.manifestPath
      )
    );
    const artifact = write?.artifacts.find((item) =>
      item.key === `${sourcePrefix(id)}${write.id}/pages/${page}.png`
    );
    if (!artifact || artifact.size > 8 * 1024 * 1024) {
      throw new HttpError(404, "not_found", "Source page is unavailable");
    }
    const stored = await this.store.get(artifact.key);
    if (
      !stored || stored.bytes.length !== artifact.size ||
      sha256(stored.bytes) !== artifact.sha256
    ) {
      throw new HttpError(
        503,
        "invalid_source",
        "Source page failed its integrity check",
      );
    }
    await this.requireActive(id);
    const current = (await this.load(id)).project;
    if (
      current.status !== "open" || !current.sourceFence.open ||
      !current.source?.available
    ) {
      throw new HttpError(404, "not_found", "Source access is closed");
    }
    this.checkRevision(current, project.revision);
    return stored.bytes;
  }

  async requireAttachable(id: string, revision: unknown): Promise<void> {
    const { project } = await this.load(id);
    this.checkRevision(project, revision);
    if (project.status !== "open" || project.source) {
      throw new HttpError(
        409,
        "source_exists",
        "Use a new project for a different source",
      );
    }
  }

  private async removeSources(
    id: string,
    storageOptions?: StorageOptions,
  ): Promise<void> {
    const { project } = await this.load(id, storageOptions);
    if (project.sourceFence.open) {
      throw new Error("Source fence must be closed before cleanup");
    }
    const keys = project.sourceFence.writes.flatMap((write) =>
      write.artifacts.map((artifact) => artifact.key)
    );
    const options = storageOptions ?? { signal: AbortSignal.timeout(10_000) };
    await sealSourceArtifacts(this.store, keys, options);
    const current = (await this.load(id, options)).project;
    const settled = current.sourceFence.writes.filter((write) =>
      write.publication !== "pending"
    );
    await this.updateSourceWrites(id, settled.map((write) => write.id), {
      cleanup: "cleaned",
    }, options);
    if (
      current.sourceFence.writes.some((write) =>
        write.publication === "pending" || write.sandboxCleanup === "pending"
      )
    ) {
      throw new HttpError(
        502,
        "source_cleanup_pending",
        "Source content is sealed but an in-flight writer still needs reconciliation",
      );
    }
  }

  private async updateSourceWrites(
    id: string,
    operationIds: string[],
    update: Partial<Pick<SourceWrite, "publication" | "cleanup">>,
    options?: StorageOptions,
  ): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await this.load(id, options);
      const writes = current.project.sourceFence.writes.filter((item) =>
        operationIds.includes(item.id)
      );
      if (
        writes.every((write) =>
          Object.entries(update).every(([key, value]) =>
            write[key as keyof SourceWrite] === value
          )
        )
      ) return;
      const project = {
        ...current.project,
        sourceFence: {
          ...current.project.sourceFence,
          writes: current.project.sourceFence.writes.map((item) =>
            operationIds.includes(item.id) ? { ...item, ...update } : item
          ),
        },
      };
      try {
        await this.store.put(
          recordPath(id),
          markdown(project),
          "text/markdown",
          { ifMatch: current.etag },
          options,
        );
        return;
      } catch (error) {
        if (!(error instanceof StorageConflict)) {
          const latest = (await this.load(id, options)).project.sourceFence
            .writes.filter((
              item,
            ) => operationIds.includes(item.id));
          if (
            latest.length === writes.length &&
            latest.every((write) =>
              Object.entries(update).every(([key, value]) =>
                write[key as keyof SourceWrite] === value
              )
            )
          ) return;
          throw error;
        }
      }
    }
    throw new StorageConflict("Source-operation status changed repeatedly");
  }

  async complete(id: string, revision: unknown): Promise<PublicProject> {
    const { project, etag } = await this.load(id);
    this.checkRevision(project, revision);
    await this.requireSettledPreparation(project);
    if (project.status === "preparing") {
      throw new HttpError(
        409,
        "preparation_pending",
        "Use import-attempt cleanup before publication",
      );
    }
    if (project.status === "deleting") {
      throw new HttpError(409, "project_deleting", "Project is being deleted");
    }
    const result = project.status === "completed"
      ? publicProject(project)
      : await this.save({
        ...project,
        status: "completed",
        additions: undefined,
        sourceFence: { ...project.sourceFence, open: false },
        source: project.source
          ? { ...project.source, available: false }
          : undefined,
      }, etag);
    let sourceDeleted = false;
    try {
      await this.removeSources(id);
      sourceDeleted = true;
      await this.clearIfActive(id);
    } catch {
      throw new HttpError(
        502,
        "partial_completion",
        "Completion was saved, but source cleanup or active selection failed; retry completion",
        { saved: true, sourceDeleted, currentRevision: result.revision },
      );
    }
    return result;
  }

  async delete(
    id: string,
    revision: unknown,
    confirmTitle: unknown,
  ): Promise<{ deleted: true }> {
    const { project, etag } = await this.load(id);
    this.checkRevision(project, revision);
    if (project.status === "preparing") {
      throw new HttpError(
        409,
        "preparation_pending",
        "Use import-attempt cleanup before publication",
      );
    }
    if (confirmTitle !== project.title) {
      throw new HttpError(
        400,
        "title_mismatch",
        "Type the exact project title to delete it",
      );
    }
    await this.requireSettledPreparation(project);
    if (project.status !== "deleting") {
      try {
        await this.store.put(
          recordPath(id),
          markdown({
            ...project,
            status: "deleting",
            additions: undefined,
            sourceFence: { ...project.sourceFence, open: false },
            revision: project.revision + 1,
            updatedAt: this.now().toISOString(),
          }),
          "text/markdown",
          { ifMatch: etag },
        );
      } catch (error) {
        if (!(error instanceof StorageConflict)) throw error;
        const latest = await this.load(id);
        throw new HttpError(409, "revision_conflict", "Project has changed", {
          currentRevision: latest.project.revision,
        });
      }
    }
    try {
      await this.removeSources(id);
      await this.clearIfActive(id);
      const latest = await this.load(id);
      await this.store.remove(recordPath(id), latest.etag);
    } catch {
      throw new HttpError(
        502,
        "partial_deletion",
        "Project deletion started but did not finish; retry with the current revision",
        {
          deleted: false,
          currentRevision: project.status === "deleting"
            ? project.revision
            : project.revision + 1,
        },
      );
    }
    return { deleted: true };
  }
}
