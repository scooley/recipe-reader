import {
  type ActiveAddition,
  type InstructionAddition,
  type OriginalReference,
  overlaps,
  parseAddition,
  sha256,
} from "./documents.ts";
import { HttpError, requireObject, requireText } from "./errors.ts";

export interface AdditionHeader {
  id: string;
  category: InstructionAddition["category"];
  sectionIds: string[];
  projectWide: boolean;
  active: boolean;
  createdAt: string;
  modificationId: string;
}

export interface InstructionReceipt {
  id: string;
  expectedRevision: number;
  fingerprint: string;
  status: "pending" | "published" | "failed";
  modificationIds: string[];
  additionId?: string;
  resultingRevision?: number;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const item = requireObject(value);
    return `{${
      Object.keys(item).sort().map((key) =>
        `${JSON.stringify(key)}:${canonical(item[key])}`
      ).join(",")
    }}`;
  }
  return JSON.stringify(value);
}

export function instructionIdentity(
  projectId: string,
  revision: number,
  input: Record<string, unknown>,
  channel: "page" | "voice",
) {
  const fingerprint = sha256(canonical({ input, channel }));
  const hash = sha256(
    `${projectId}:${revision}:instruction-change:${fingerprint}`,
  );
  return {
    id: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${
      hash.slice(17, 20)
    }-${hash.slice(20, 32)}`,
    fingerprint,
  };
}

export function additionHeader(
  record: InstructionAddition,
  active = true,
): AdditionHeader {
  return {
    id: record.id,
    category: record.category,
    sectionIds: [
      ...new Set(
        record.targets.flatMap((target) =>
          target.kind === "project" ? [] : [target.sectionId]
        ),
      ),
    ],
    projectWide: record.targets.some((target) => target.kind === "project"),
    active,
    createdAt: record.createdAt,
    modificationId: record.modificationId,
  };
}

export function parseInstructionChange(
  value: unknown,
  reference: OriginalReference,
  existing: ActiveAddition[],
  ids: { additionId: string; modificationId: string },
  channel: "page" | "voice",
  createdAt: string,
):
  | { kind: "add"; record: InstructionAddition }
  | { kind: "deactivate"; additionIds: string[]; clarification: string } {
  const change = requireObject(value);
  const fields = change.kind === "add"
    ? [
      "kind",
      "category",
      "targets",
      "text",
      "sizeId",
      "supersedes",
      "resolvesIssueIds",
      "clarification",
    ]
    : ["kind", "additionIds", "clarification"];
  if (Object.keys(change).some((key) => !fields.includes(key))) {
    throw new HttpError(
      400,
      "invalid_input",
      "Unknown instruction-change field",
    );
  }
  if (change.kind === "deactivate") {
    if (
      !Array.isArray(change.additionIds) || !change.additionIds.length ||
      change.additionIds.length > 100 ||
      change.additionIds.some((id) =>
        typeof id !== "string" ||
        !existing.some((item) => item.record.id === id && item.active)
      ) || new Set(change.additionIds).size !== change.additionIds.length
    ) {
      throw new HttpError(
        422,
        "invalid_document",
        "Identify 1-100 distinct active additions to deactivate",
      );
    }
    return {
      kind: "deactivate",
      additionIds: change.additionIds,
      clarification: requireText(
        change.clarification,
        "scope and intent summary",
        200,
      ),
    };
  }
  if (change.kind !== "add") {
    throw new HttpError(
      400,
      "invalid_input",
      "Unknown instruction-change kind",
    );
  }
  const record = parseAddition(
    {
      id: ids.additionId,
      modificationId: ids.modificationId,
      category: change.category,
      targets: change.targets,
      text: change.text,
      ...(change.sizeId === undefined ? {} : { sizeId: change.sizeId }),
      supersedes: change.supersedes,
      resolvesIssueIds: change.resolvesIssueIds,
      attribution: {
        actor: "owner",
        channel,
        clarification: change.clarification,
      },
      createdAt,
    },
    reference,
    existing.map((item) => item.record),
  );
  const conflicts = existing.filter((item) =>
    item.active && !record.supersedes.includes(item.record.id) &&
    record.targets.some((target) =>
      item.record.targets.some((other) => overlaps(target, other))
    )
  );
  if (conflicts.length) {
    throw new HttpError(
      409,
      "instruction_conflict",
      "Overlapping changes require clarification and explicit supersession or narrower targets",
      { additionIds: conflicts.map((item) => item.record.id) },
    );
  }
  return { kind: "add", record };
}
