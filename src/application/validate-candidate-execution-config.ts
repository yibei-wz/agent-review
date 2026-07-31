import {
  CheckPackSchema,
  EvidenceConfigSchema,
  MechanicalChecksConfigSchema,
  MechanicalRepositoryPathSchema,
} from "../protocol/index.js";

const LOCAL_PACK_PATH_PATTERN =
  /^\.agent-review\/check-packs\/[A-Za-z0-9][A-Za-z0-9._-]*\.yaml$/u;
const REMOTE_REFERENCE_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u;
const SAFE_COMMAND_SEGMENT_PATTERN = /^[A-Za-z0-9._+-]+$/u;

export type CandidateExecutionConfigLayer =
  "EVIDENCE_CONFIG" | "CHECKS_CONFIG" | "CHECK_PACK" | "UNKNOWN";

export type CandidateExecutionConfigValidationStatus =
  "VALID" | "INVALID" | "REMOVED";

export interface CandidateExecutionConfigChange {
  readonly path: unknown;
  readonly status: unknown;
  readonly entryKind: unknown;
  readonly contents?: unknown;
}

export interface CandidateExecutionConfigValidationInput {
  readonly changes: readonly CandidateExecutionConfigChange[];
}

export interface CandidateConfigDocumentParser {
  parse(contents: unknown): Promise<unknown>;
}

export interface CandidateExecutionConfigValidationDependencies {
  readonly documentParser: CandidateConfigDocumentParser;
}

export interface CandidateExecutionConfigValidationObservation {
  readonly source: "CANDIDATE_CONFIG_VALIDATION";
  readonly layer: CandidateExecutionConfigLayer;
  readonly path?: string;
  readonly status: CandidateExecutionConfigValidationStatus;
  readonly reasonCodes: readonly string[];
}

export interface CandidateExecutionConfigValidationResult {
  readonly observations: readonly CandidateExecutionConfigValidationObservation[];
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function candidateLayer(
  path: string,
): CandidateExecutionConfigLayer | undefined {
  if (path === ".agent-review/config.yaml") {
    return "EVIDENCE_CONFIG";
  }
  if (path === ".agent-review/checks.yaml") {
    return "CHECKS_CONFIG";
  }
  if (LOCAL_PACK_PATH_PATTERN.test(path)) {
    return "CHECK_PACK";
  }
  return undefined;
}

function resemblesCandidateConfig(path: string): boolean {
  return path.includes(".agent-review/") || path.startsWith(".agent-review");
}

function unsafeCommand(command: string): boolean {
  if (
    command.length === 0 ||
    command.startsWith("/") ||
    /^[A-Za-z]:[\\/]/u.test(command) ||
    command.includes("\\") ||
    command.includes("\0") ||
    REMOTE_REFERENCE_PATTERN.test(command)
  ) {
    return true;
  }
  const normalized = command.startsWith("./") ? command.slice(2) : command;
  const segments = normalized.split("/");
  return (
    segments.length === 0 ||
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        !SAFE_COMMAND_SEGMENT_PATTERN.test(segment),
    )
  );
}

function uniqueReasons(reasons: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(reasons)].sort(compareText));
}

function validateEvidenceConfig(document: unknown): readonly string[] {
  const parsed = EvidenceConfigSchema.safeParse(document);
  if (!parsed.success) {
    return Object.freeze(["SCHEMA_VALIDATION_FAILED"]);
  }
  const reasons: string[] = [];
  const commandIds = new Set<string>();
  for (const command of parsed.data.evidenceCommands) {
    if (commandIds.has(command.id)) {
      reasons.push("DUPLICATE_COMMAND_ID");
    }
    commandIds.add(command.id);
    if (unsafeCommand(command.command)) {
      reasons.push("UNSAFE_COMMAND");
    }
  }
  return uniqueReasons(reasons);
}

function validateChecksConfig(document: unknown): readonly string[] {
  const parsed = MechanicalChecksConfigSchema.safeParse(document);
  if (!parsed.success) {
    return Object.freeze(["SCHEMA_VALIDATION_FAILED"]);
  }
  const reasons: string[] = [];
  const packReferences = new Set<string>();
  for (const reference of parsed.data.packs) {
    const identity =
      reference.source === "builtin"
        ? `builtin:${reference.id}`
        : `path:${reference.path}`;
    if (packReferences.has(identity)) {
      reasons.push("DUPLICATE_PACK_REFERENCE");
    }
    packReferences.add(identity);
    if (
      reference.source === "path" &&
      !LOCAL_PACK_PATH_PATTERN.test(reference.path)
    ) {
      reasons.push("INVALID_PACK_PATH");
    }
  }
  const overrideTargets = new Set<string>();
  for (const override of parsed.data.overrides) {
    if (overrideTargets.has(override.checkId)) {
      reasons.push("DUPLICATE_OVERRIDE_TARGET");
    }
    overrideTargets.add(override.checkId);
  }
  return uniqueReasons(reasons);
}

function validationReasons(
  layer: CandidateExecutionConfigLayer,
  document: unknown,
): readonly string[] {
  switch (layer) {
    case "EVIDENCE_CONFIG":
      return validateEvidenceConfig(document);
    case "CHECKS_CONFIG":
      return validateChecksConfig(document);
    case "CHECK_PACK":
      return CheckPackSchema.safeParse(document).success
        ? Object.freeze([])
        : Object.freeze(["SCHEMA_VALIDATION_FAILED"]);
    case "UNKNOWN":
      return Object.freeze(["INVALID_CANDIDATE_PATH"]);
  }
}

function parseFailureReason(error: unknown): string {
  if (
    error instanceof Error &&
    "reason" in error &&
    (error.reason === "INVALID_BYTES" ||
      error.reason === "INVALID_UTF8" ||
      error.reason === "INVALID_YAML")
  ) {
    return error.reason;
  }
  return "INVALID_YAML";
}

function observation(
  layer: CandidateExecutionConfigLayer,
  status: CandidateExecutionConfigValidationStatus,
  reasonCodes: readonly string[],
  path?: string,
): CandidateExecutionConfigValidationObservation {
  return Object.freeze({
    source: "CANDIDATE_CONFIG_VALIDATION",
    layer,
    ...(path === undefined ? {} : { path }),
    status,
    reasonCodes: uniqueReasons(reasonCodes),
  });
}

function observationIdentity(
  value: CandidateExecutionConfigValidationObservation,
): string {
  return JSON.stringify({
    path: value.path ?? "",
    layer: value.layer,
    status: value.status,
    reasonCodes: value.reasonCodes,
  });
}

function layerRank(layer: CandidateExecutionConfigLayer): number {
  switch (layer) {
    case "EVIDENCE_CONFIG":
      return 0;
    case "CHECK_PACK":
      return 1;
    case "CHECKS_CONFIG":
      return 2;
    case "UNKNOWN":
      return 3;
  }
}

export async function validateCandidateExecutionConfig(
  input: CandidateExecutionConfigValidationInput,
  dependencies: CandidateExecutionConfigValidationDependencies,
): Promise<CandidateExecutionConfigValidationResult> {
  const observations: CandidateExecutionConfigValidationObservation[] = [];
  for (const change of input.changes) {
    if (typeof change.path !== "string") {
      observations.push(
        observation("UNKNOWN", "INVALID", ["INVALID_CANDIDATE_PATH"]),
      );
      continue;
    }
    const parsedPath = MechanicalRepositoryPathSchema.safeParse(change.path);
    const layer = parsedPath.success
      ? candidateLayer(parsedPath.data)
      : undefined;
    if (layer === undefined) {
      if (resemblesCandidateConfig(change.path)) {
        observations.push(
          observation("UNKNOWN", "INVALID", ["INVALID_CANDIDATE_PATH"]),
        );
      }
      continue;
    }
    const path = parsedPath.data;
    if (change.entryKind === "symlink") {
      observations.push(
        observation(layer, "INVALID", ["SYMLINK_CANDIDATE_CONFIG"], path),
      );
      continue;
    }
    if (change.entryKind !== "file") {
      observations.push(
        observation(layer, "INVALID", ["INVALID_ENTRY_KIND"], path),
      );
      continue;
    }
    if (change.status === "deleted") {
      observations.push(observation(layer, "REMOVED", [], path));
      continue;
    }
    if (change.status !== "added" && change.status !== "modified") {
      observations.push(
        observation(layer, "INVALID", ["INVALID_CHANGE_STATUS"], path),
      );
      continue;
    }

    let document: unknown;
    try {
      document = await dependencies.documentParser.parse(change.contents);
    } catch (error) {
      observations.push(
        observation(layer, "INVALID", [parseFailureReason(error)], path),
      );
      continue;
    }
    const reasons = validationReasons(layer, document);
    observations.push(
      observation(
        layer,
        reasons.length === 0 ? "VALID" : "INVALID",
        reasons,
        path,
      ),
    );
  }

  observations.sort(
    (left, right) =>
      layerRank(left.layer) - layerRank(right.layer) ||
      compareText(observationIdentity(left), observationIdentity(right)),
  );
  return Object.freeze({ observations: Object.freeze(observations) });
}
