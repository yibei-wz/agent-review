import { DomainError } from "./errors.js";
import {
  EvidenceSchema,
  MechanicalCheckResultSchema,
  MechanicalExecutionObservationSchema,
  MechanicalGateSchema,
  ResolvedCheckPlanEntrySchema,
  type Evidence,
  type MechanicalCheckResult,
  type MechanicalExecutionObservation,
  type MechanicalGate,
  type ResolvedCheckPlanEntry,
} from "../protocol/index.js";

export type UnexecutedReason =
  | "MODE_OFF"
  | "NOT_APPLICABLE"
  | "COMMAND_NOT_ALLOWLISTED"
  | "EXECUTABLE_NOT_FOUND";

export interface MechanicalCheckExecutionSummary {
  readonly configured: number;
  readonly applicable: number;
  readonly runnable: number;
  readonly executed: number;
  readonly skipped: number;
  readonly unavailable: number;
}

interface ResultClassification {
  readonly status: MechanicalCheckResult["status"];
  readonly reasonCode: string;
  readonly summary: string;
  readonly diagnostics: MechanicalCheckResult["diagnostics"];
}

function invalidResult(
  reason: string,
  entry: ResolvedCheckPlanEntry,
): DomainError {
  return new DomainError(
    "INVALID_MECHANICAL_CHECK_RESULT",
    "The Mechanical Check result cannot be classified from contradictory input",
    { checkId: entry.checkId, reason },
  );
}

function resultFields(entry: ResolvedCheckPlanEntry): {
  readonly checkId: string;
  readonly commandId: string;
  readonly applicable: boolean;
  readonly mode: ResolvedCheckPlanEntry["mode"];
  readonly required: boolean;
  readonly roles: ResolvedCheckPlanEntry["roles"];
  readonly parser: ResolvedCheckPlanEntry["parser"];
  readonly provenance: ResolvedCheckPlanEntry["provenance"];
} {
  return {
    checkId: entry.checkId,
    commandId: entry.commandId,
    applicable: entry.applicable,
    mode: entry.mode,
    required: entry.required,
    roles: entry.roles,
    parser: entry.parser,
    provenance: entry.provenance,
  };
}

function classifyUnavailable(
  entry: ResolvedCheckPlanEntry,
  reason: "COMMAND_NOT_ALLOWLISTED" | "EXECUTABLE_NOT_FOUND",
): ResultClassification {
  if (entry.mode === "off" || !entry.applicable || entry.commandAvailable) {
    throw invalidResult("UNAVAILABLE_STATE_MISMATCH", entry);
  }
  const optional = entry.mode === "advisory" && !entry.required;
  if (optional) {
    return {
      status: "SKIPPED",
      reasonCode: "OPTIONAL_TOOL_UNAVAILABLE",
      summary: `Optional Mechanical Check ${entry.checkId} is unavailable.`,
      diagnostics: [],
    };
  }
  return {
    status: "UNAVAILABLE",
    reasonCode:
      reason === "COMMAND_NOT_ALLOWLISTED"
        ? "REQUIRED_COMMAND_NOT_ALLOWLISTED"
        : "EXECUTABLE_NOT_FOUND",
    summary: `Mechanical Check ${entry.checkId} is unavailable.`,
    diagnostics: [],
  };
}

function unexecutedClassification(
  entry: ResolvedCheckPlanEntry,
  reason: UnexecutedReason,
): ResultClassification {
  switch (reason) {
    case "MODE_OFF":
      if (entry.mode !== "off") {
        throw invalidResult("MODE_OFF_REASON_MISMATCH", entry);
      }
      return {
        status: "SKIPPED",
        reasonCode: "MODE_OFF",
        summary: `Mechanical Check ${entry.checkId} is disabled.`,
        diagnostics: [],
      };
    case "NOT_APPLICABLE":
      if (entry.mode === "off" || entry.applicable) {
        throw invalidResult("NOT_APPLICABLE_REASON_MISMATCH", entry);
      }
      return {
        status: "SKIPPED",
        reasonCode: "NOT_APPLICABLE",
        summary: `Mechanical Check ${entry.checkId} is not applicable.`,
        diagnostics: [],
      };
    case "COMMAND_NOT_ALLOWLISTED":
    case "EXECUTABLE_NOT_FOUND":
      return classifyUnavailable(entry, reason);
  }
}

export function classifyUnexecutedCheck(
  entry: ResolvedCheckPlanEntry,
  reason: UnexecutedReason,
): MechanicalCheckResult {
  const validatedEntry = ResolvedCheckPlanEntrySchema.parse(entry);
  const classification = unexecutedClassification(validatedEntry, reason);
  return MechanicalCheckResultSchema.parse({
    ...resultFields(validatedEntry),
    ...classification,
    evidenceIds: [],
  });
}

function executedClassification(
  evidence: Evidence,
  observation: MechanicalExecutionObservation,
): ResultClassification {
  switch (evidence.status) {
    case "ERROR":
      return {
        status: "ERROR",
        reasonCode: "SAFE_EXECUTION_ERROR",
        summary: evidence.summary,
        diagnostics: [],
      };
    case "TIMEOUT":
      return {
        status: "TIMEOUT",
        reasonCode: "COMMAND_TIMEOUT",
        summary: evidence.summary,
        diagnostics: [],
      };
    case "FAIL":
      if (observation.status === "ERROR") {
        return observation;
      }
      if (observation.status === "FAIL") {
        return observation;
      }
      return {
        status: "FAIL",
        reasonCode: "NON_ZERO_EXIT",
        summary: evidence.summary,
        diagnostics: [],
      };
    case "PASS":
      return observation;
  }
}

export function classifyExecutedCheck(
  entry: ResolvedCheckPlanEntry,
  evidence: Evidence,
  observation: MechanicalExecutionObservation,
): MechanicalCheckResult {
  const validatedEntry = ResolvedCheckPlanEntrySchema.parse(entry);
  const validatedEvidence = EvidenceSchema.parse(evidence);
  const validatedObservation =
    MechanicalExecutionObservationSchema.parse(observation);
  if (
    validatedEntry.mode === "off" ||
    !validatedEntry.applicable ||
    !validatedEntry.commandAvailable
  ) {
    throw invalidResult("EXECUTED_STATE_MISMATCH", validatedEntry);
  }
  if (validatedEvidence.commandId !== validatedEntry.commandId) {
    throw invalidResult("EVIDENCE_COMMAND_MISMATCH", validatedEntry);
  }
  const classification = executedClassification(
    validatedEvidence,
    validatedObservation,
  );
  return MechanicalCheckResultSchema.parse({
    ...resultFields(validatedEntry),
    ...classification,
    evidenceIds: [validatedEvidence.evidenceId],
  });
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function blocksGate(result: MechanicalCheckResult): boolean {
  if (!result.applicable || result.mode === "off") {
    return false;
  }
  if (
    result.mode === "blocking" &&
    (result.status === "FAIL" ||
      result.status === "UNAVAILABLE" ||
      result.status === "TIMEOUT" ||
      result.status === "ERROR")
  ) {
    return true;
  }
  return (
    result.required &&
    (result.status === "UNAVAILABLE" ||
      result.status === "TIMEOUT" ||
      result.status === "ERROR")
  );
}

export function computeMechanicalGate(
  results: readonly MechanicalCheckResult[],
  enabled: boolean,
): MechanicalGate {
  const validatedResults = results.map((result) =>
    MechanicalCheckResultSchema.parse(result),
  );
  if (!enabled) {
    return MechanicalGateSchema.parse({
      status: "NOT_RUN",
      blockingCheckIds: [],
      summary: "Mechanical Checks were not enabled.",
    });
  }
  const blockingCheckIds = [
    ...new Set(
      validatedResults
        .filter((result) => blocksGate(result))
        .map((result) => result.checkId),
    ),
  ].sort(compareText);
  if (
    blockingCheckIds.length === 0 &&
    validatedResults.every((result) => result.evidenceIds.length === 0)
  ) {
    return MechanicalGateSchema.parse({
      status: "NOT_RUN",
      blockingCheckIds,
      summary: "Mechanical Checks were enabled, but no check executed.",
    });
  }
  if (blockingCheckIds.length === 0) {
    return MechanicalGateSchema.parse({
      status: "CLEAR",
      blockingCheckIds,
      summary: "No blocking Mechanical Check result.",
    });
  }
  const count = blockingCheckIds.length;
  return MechanicalGateSchema.parse({
    status: "BLOCKED",
    blockingCheckIds,
    summary: `${String(count)} Mechanical Check${count === 1 ? "" : "s"} ${count === 1 ? "blocks" : "block"} completion.`,
  });
}

export function summarizeMechanicalCheckExecution(
  plan: readonly ResolvedCheckPlanEntry[],
  results: readonly MechanicalCheckResult[],
): MechanicalCheckExecutionSummary {
  const validatedPlan = plan.map((entry) =>
    ResolvedCheckPlanEntrySchema.parse(entry),
  );
  const validatedResults = results.map((result) =>
    MechanicalCheckResultSchema.parse(result),
  );
  return Object.freeze({
    configured: validatedPlan.length,
    applicable: validatedPlan.filter((entry) => entry.applicable).length,
    runnable: validatedPlan.filter(
      (entry) =>
        entry.mode !== "off" && entry.applicable && entry.commandAvailable,
    ).length,
    executed: validatedResults.filter((result) => result.evidenceIds.length > 0)
      .length,
    skipped: validatedResults.filter((result) => result.status === "SKIPPED")
      .length,
    unavailable: validatedPlan.filter((entry) => !entry.commandAvailable)
      .length,
  });
}
