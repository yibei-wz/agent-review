import type { CandidateExecutionConfigValidationResult } from "./validate-candidate-execution-config.js";
import type {
  MechanicalCheckPlan,
  ResolutionOverride,
  ResolutionPack,
} from "../domain/mechanical-check-plan.js";
import { DomainError } from "../domain/errors.js";
import {
  StableCheckIdentifierSchema,
  type MechanicalSourceReference,
  type ResolvedCheckPlanEntry,
} from "../protocol/index.js";

export interface ExplainMechanicalCheckInput {
  readonly checkId: unknown;
  readonly plan: MechanicalCheckPlan;
  readonly packs: readonly ResolutionPack[];
  readonly overrides: readonly ResolutionOverride[];
  readonly candidateConfigValidation: CandidateExecutionConfigValidationResult;
}

export interface MechanicalCheckOverlayLayer {
  readonly kind: "PACK" | "OVERRIDE";
  readonly source: MechanicalSourceReference;
}

export interface MechanicalCheckWinningField {
  readonly field: string;
  readonly source: MechanicalSourceReference;
}

export interface ExplainMechanicalCheckResult {
  readonly trustedCommit: string;
  readonly resolved: ResolvedCheckPlanEntry;
  readonly overlayChain: readonly MechanicalCheckOverlayLayer[];
  readonly winningFields: readonly MechanicalCheckWinningField[];
  readonly candidateConfigValidation: CandidateExecutionConfigValidationResult;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sourceRank(source: MechanicalSourceReference["source"]): number {
  switch (source) {
    case "BUILTIN":
      return 0;
    case "REPOSITORY_NATIVE":
      return 1;
    case "TEAM":
      return 2;
  }
}

function compareLayers(
  left: MechanicalCheckOverlayLayer,
  right: MechanicalCheckOverlayLayer,
): number {
  return (
    sourceRank(left.source.source) - sourceRank(right.source.source) ||
    (left.kind === right.kind ? 0 : left.kind === "PACK" ? -1 : 1) ||
    compareText(left.source.packId, right.source.packId) ||
    compareText(left.source.sourcePath ?? "", right.source.sourcePath ?? "")
  );
}

export function explainMechanicalCheck(
  input: ExplainMechanicalCheckInput,
): ExplainMechanicalCheckResult {
  const checkId = StableCheckIdentifierSchema.safeParse(input.checkId);
  if (!checkId.success) {
    throw new DomainError(
      "INVALID_MECHANICAL_CHECK_CONFIG",
      "The Mechanical Check identifier is invalid.",
      { reason: "INVALID_CHECK_ID" },
    );
  }
  const resolved = input.plan.entries.find(
    (entry) => entry.checkId === checkId.data,
  );
  if (resolved === undefined) {
    throw new DomainError(
      "INVALID_MECHANICAL_CHECK_CONFIG",
      "The Mechanical Check is not present in the trusted Plan.",
      { reason: "UNKNOWN_CHECK_ID" },
    );
  }

  const overlayChain: MechanicalCheckOverlayLayer[] = [];
  for (const pack of input.packs) {
    if (pack.pack.checks.some((check) => check.checkId === checkId.data)) {
      overlayChain.push(Object.freeze({ kind: "PACK", source: pack.source }));
    }
  }
  for (const resolutionOverride of input.overrides) {
    if (resolutionOverride.override.checkId === checkId.data) {
      overlayChain.push(
        Object.freeze({
          kind: "OVERRIDE",
          source: resolutionOverride.source,
        }),
      );
    }
  }

  const winningFields = Object.entries(resolved.provenance.fieldSources)
    .sort(([left], [right]) => compareText(left, right))
    .map(([field, source]) => Object.freeze({ field, source }));

  return Object.freeze({
    trustedCommit: input.plan.trustedExecutionConfig.commit,
    resolved,
    overlayChain: Object.freeze(overlayChain.sort(compareLayers)),
    winningFields: Object.freeze(winningFields),
    candidateConfigValidation: input.candidateConfigValidation,
  });
}
