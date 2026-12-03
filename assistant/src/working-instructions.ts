import {
  type ActiveAddition,
  type InstructionAddition,
  type OriginalReference,
  type OriginalTarget,
  overlaps,
  unresolvedIssues,
} from "./documents.ts";
import { HttpError } from "./errors.ts";

export interface WorkingBlock {
  target: OriginalTarget | { kind: "addition"; additionId: string };
  issueIds: string[];
  dependencySectionIds: string[];
}

export function workingInstructions(
  reference: OriginalReference,
  additions: ActiveAddition[],
  sectionIds?: string[],
) {
  if (
    sectionIds !== undefined &&
    (!sectionIds.length || sectionIds.length > 4 ||
      new Set(sectionIds).size !== sectionIds.length ||
      sectionIds.some((id) =>
        !reference.sections.some((section) => section.id === id)
      ))
  ) {
    throw new HttpError(
      400,
      "invalid_sections",
      "Request 1-4 distinct existing section IDs",
    );
  }
  const issues = unresolvedIssues(reference, additions);
  const unresolvedIds = new Set(issues.map((issue) => issue.id));
  const blockedTargets: WorkingBlock[] = issues.flatMap((issue) =>
    issue.targets.map((target) => ({
      target,
      issueIds: [issue.id],
      dependencySectionIds: [],
    }))
  );
  const dependencies = (id: string, found = new Set<string>()): Set<string> => {
    for (
      const dependency of reference.sections.find((section) =>
        section.id === id
      )!
        .dependsOn
    ) {
      if (found.has(dependency)) continue;
      found.add(dependency);
      dependencies(dependency, found);
    }
    return found;
  };
  for (const section of reference.sections) {
    const affectedDependencies = [...dependencies(section.id)].filter((id) =>
      issues.some((issue) =>
        issue.targets.some((target) =>
          overlaps(target, { kind: "section", sectionId: id })
        )
      )
    );
    if (!affectedDependencies.length) continue;
    blockedTargets.push({
      target: { kind: "section", sectionId: section.id },
      issueIds: issues.filter((issue) =>
        affectedDependencies.some((id) =>
          issue.targets.some((target) =>
            overlaps(target, { kind: "section", sectionId: id })
          )
        )
      ).map((issue) => issue.id),
      dependencySectionIds: affectedDependencies,
    });
  }
  const originalBlocks = [...blockedTargets];
  const activeAdditions = additions.filter((item) => item.active).map((item) =>
    item.record
  );
  for (const addition of activeAdditions) {
    const blocks = originalBlocks.filter((block) => {
      const originalTarget = block.target;
      return originalTarget.kind !== "addition" &&
        addition.targets.some((target) => overlaps(target, originalTarget));
    });
    if (!blocks.length) continue;
    blockedTargets.push({
      target: { kind: "addition", additionId: addition.id },
      issueIds: [...new Set(blocks.flatMap((block) => block.issueIds))],
      dependencySectionIds: [
        ...new Set(blocks.flatMap((block) => block.dependencySectionIds)),
      ],
    });
  }
  const selectedSections = sectionIds
    ? reference.sections.filter((section) => sectionIds.includes(section.id))
    : [];
  const applicableAdditions: InstructionAddition[] = activeAdditions.filter(
    (addition) =>
      !sectionIds ||
      addition.targets.some((target) =>
        target.kind === "project" || sectionIds.includes(target.sectionId)
      ),
  );
  return {
    sections: reference.sections.map((section) => ({
      id: section.id,
      title: section.title,
      dependsOn: section.dependsOn,
      blocked: originalBlocks.some((block) =>
        block.target.kind !== "addition" &&
        overlaps(block.target, { kind: "section", sectionId: section.id })
      ),
    })),
    originalSections: selectedSections.map((section) => ({
      ...section,
      originalMarkdown: section.lines.map((line) => line.text).join("\n"),
    })),
    activeAdditions: applicableAdditions,
    blockedTargets,
    unresolvedIssues: issues,
    resolvedIssueIds: reference.issues.filter((issue) =>
      !unresolvedIds.has(issue.id)
    ).map((issue) => issue.id),
    sizes: reference.sizes,
    coverage: reference.coverage,
  };
}
