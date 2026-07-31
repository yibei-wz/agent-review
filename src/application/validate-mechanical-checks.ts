import type {
  BuiltinPackRegistry,
  MechanicalCheckParserRegistry,
} from "./ports.js";
import type {
  CandidateConfigDocumentParser,
  CandidateExecutionConfigChange,
  CandidateExecutionConfigValidationResult,
} from "./validate-candidate-execution-config.js";
import {
  resolveMechanicalCheckPlan,
  type MechanicalCheckPlan,
  type ResolutionOverride,
  type ResolutionPack,
} from "../domain/mechanical-check-plan.js";
import { DomainError } from "../domain/errors.js";
import {
  EvidenceConfigSchema,
  CheckPackSchema,
  MechanicalChecksConfigSchema,
  MechanicalSourceReferenceSchema,
  TrustedExecutionConfigProvenanceSchema,
  type CheckPack,
  type EvidenceConfig,
  type MechanicalChecksConfig,
  type MechanicalCheckSnapshot,
} from "../protocol/index.js";

export interface ValidateMechanicalChecksInput {
  readonly enabled: boolean;
  readonly packs: readonly ResolutionPack[];
  readonly overrides: readonly ResolutionOverride[];
  readonly trustedExecutionConfig: MechanicalCheckSnapshot["trustedExecutionConfig"];
  readonly evidenceConfig: unknown;
  readonly checksConfig: MechanicalChecksConfig | undefined;
  readonly candidateChanges: readonly CandidateExecutionConfigChange[];
  readonly candidateConfigValidation: CandidateExecutionConfigValidationResult;
}

export interface ValidateMechanicalChecksDependencies {
  readonly parserRegistry: MechanicalCheckParserRegistry;
  readonly builtinPackRegistry: BuiltinPackRegistry;
  readonly candidateDocumentParser: CandidateConfigDocumentParser;
}

export interface ValidateMechanicalChecksResult {
  readonly valid: true;
  readonly enabled: boolean;
  readonly trustedCommit: string;
  readonly plan: MechanicalCheckPlan;
  readonly candidateConfigValidation: CandidateExecutionConfigValidationResult;
}

function invalidConfiguration(
  reason: string,
  details: Readonly<Record<string, string>> = {},
): DomainError {
  return new DomainError(
    "INVALID_MECHANICAL_CHECK_CONFIG",
    "The Mechanical Check configuration is invalid.",
    { reason, ...details },
  );
}

function commandIds(config: EvidenceConfig): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const command of config.evidenceCommands) {
    if (ids.has(command.id)) {
      throw invalidConfiguration("DUPLICATE_COMMAND_ID", {
        commandId: command.id,
      });
    }
    ids.add(command.id);
  }
  return ids;
}

function validatePlanInputs(
  packs: readonly ResolutionPack[],
  overrides: readonly ResolutionOverride[],
  evidenceConfig: EvidenceConfig,
  dependencies: ValidateMechanicalChecksDependencies,
): void {
  const allowedCommands = commandIds(evidenceConfig);
  for (const resolutionPack of packs) {
    for (const check of resolutionPack.pack.checks) {
      if (!allowedCommands.has(check.commandId)) {
        throw invalidConfiguration("UNKNOWN_COMMAND_ID", {
          checkId: check.checkId,
          commandId: check.commandId,
        });
      }
      if (dependencies.parserRegistry.get(check.parser.id) === undefined) {
        throw invalidConfiguration("UNKNOWN_PARSER_ID", {
          checkId: check.checkId,
          parserId: check.parser.id,
        });
      }
    }
  }

  for (const resolutionOverride of overrides) {
    const commandId = resolutionOverride.override.commandId;
    if (commandId !== undefined && !allowedCommands.has(commandId)) {
      throw invalidConfiguration("UNKNOWN_COMMAND_ID", {
        checkId: resolutionOverride.override.checkId,
        commandId,
      });
    }
    const parserId = resolutionOverride.override.parser?.id;
    if (
      parserId !== undefined &&
      dependencies.parserRegistry.get(parserId) === undefined
    ) {
      throw invalidConfiguration("UNKNOWN_PARSER_ID", {
        checkId: resolutionOverride.override.checkId,
        parserId,
      });
    }
  }
}

function candidateSource(pack: CheckPack, sourcePath?: string) {
  return MechanicalSourceReferenceSchema.parse({
    source: sourcePath === undefined ? "BUILTIN" : "TEAM",
    packId: pack.packId,
    packVersion: pack.packVersion,
    contentHash: `candidate-validation:${sourcePath ?? pack.packId}`,
    ...(sourcePath === undefined ? {} : { sourcePath }),
  });
}

async function parseCandidateChange(
  change: CandidateExecutionConfigChange,
  dependencies: ValidateMechanicalChecksDependencies,
): Promise<unknown> {
  if (
    change.entryKind !== "file" ||
    (change.status !== "added" && change.status !== "modified")
  ) {
    throw invalidConfiguration("INVALID_CANDIDATE_CHANGE");
  }
  try {
    return await dependencies.candidateDocumentParser.parse(change.contents);
  } catch {
    throw invalidConfiguration("INVALID_CANDIDATE_DOCUMENT");
  }
}

async function validateCandidateModel(
  input: ValidateMechanicalChecksInput,
  trustedEvidenceConfig: EvidenceConfig,
  dependencies: ValidateMechanicalChecksDependencies,
): Promise<void> {
  if (
    input.candidateConfigValidation.observations.some(
      (observation) => observation.status === "INVALID",
    )
  ) {
    throw invalidConfiguration("INVALID_CANDIDATE_CONFIG");
  }
  if (input.candidateChanges.length === 0) {
    return;
  }

  let evidenceConfig = trustedEvidenceConfig;
  let checksConfig = input.checksConfig;
  const teamPacks = new Map<string, CheckPack>();
  for (const resolutionPack of input.packs) {
    const sourcePath = resolutionPack.source.sourcePath;
    if (sourcePath !== undefined) {
      teamPacks.set(sourcePath, resolutionPack.pack);
    }
  }

  for (const change of input.candidateChanges) {
    if (typeof change.path !== "string") {
      throw invalidConfiguration("INVALID_CANDIDATE_PATH");
    }
    if (change.status === "deleted") {
      if (change.path === ".agent-review/config.yaml") {
        evidenceConfig = EvidenceConfigSchema.parse({
          schemaVersion: "1.0",
          evidenceCommands: [],
        });
      } else if (change.path === ".agent-review/checks.yaml") {
        checksConfig = undefined;
      } else {
        teamPacks.delete(change.path);
      }
      continue;
    }
    const document = await parseCandidateChange(change, dependencies);
    if (change.path === ".agent-review/config.yaml") {
      const parsed = EvidenceConfigSchema.safeParse(document);
      if (!parsed.success) {
        throw invalidConfiguration("SCHEMA_VALIDATION_FAILED");
      }
      evidenceConfig = parsed.data;
    } else if (change.path === ".agent-review/checks.yaml") {
      const parsed = MechanicalChecksConfigSchema.safeParse(document);
      if (!parsed.success) {
        throw invalidConfiguration("SCHEMA_VALIDATION_FAILED");
      }
      checksConfig = parsed.data;
    } else {
      const parsed = CheckPackSchema.safeParse(document);
      if (!parsed.success) {
        throw invalidConfiguration("SCHEMA_VALIDATION_FAILED");
      }
      teamPacks.set(change.path, parsed.data);
    }
  }

  if (checksConfig === undefined) {
    return;
  }
  const packs: ResolutionPack[] = [];
  for (const reference of checksConfig.packs) {
    if (reference.source === "builtin") {
      const pack = dependencies.builtinPackRegistry.get(reference.id);
      if (pack?.packId !== reference.id) {
        throw invalidConfiguration("UNKNOWN_BUILTIN_PACK", {
          packId: reference.id,
        });
      }
      packs.push(Object.freeze({ pack, source: candidateSource(pack) }));
    } else {
      const pack = teamPacks.get(reference.path);
      if (pack === undefined) {
        throw invalidConfiguration("UNKNOWN_PACK_PATH", {
          path: reference.path,
        });
      }
      packs.push(
        Object.freeze({
          pack,
          source: candidateSource(pack, reference.path),
        }),
      );
    }
  }
  const overrideSource = MechanicalSourceReferenceSchema.parse({
    source: "TEAM",
    packId: "candidate-overrides",
    packVersion: checksConfig.schemaVersion,
    contentHash: "candidate-validation:.agent-review/checks.yaml",
    sourcePath: ".agent-review/checks.yaml",
  });
  const overrides = checksConfig.overrides.map((override) =>
    Object.freeze({ override, source: overrideSource }),
  );
  validatePlanInputs(packs, overrides, evidenceConfig, dependencies);
  try {
    resolveMechanicalCheckPlan({
      packs,
      overrides,
      states: Object.freeze({}),
      trustedExecutionConfig: input.trustedExecutionConfig,
    });
  } catch (error: unknown) {
    if (error instanceof DomainError) {
      throw invalidConfiguration(error.details["reason"] ?? error.code, {
        ...error.details,
      });
    }
    throw error;
  }
}

export async function validateMechanicalChecks(
  input: ValidateMechanicalChecksInput,
  dependencies: ValidateMechanicalChecksDependencies,
): Promise<ValidateMechanicalChecksResult> {
  const provenance = TrustedExecutionConfigProvenanceSchema.safeParse(
    input.trustedExecutionConfig,
  );
  const evidenceConfig = EvidenceConfigSchema.safeParse(input.evidenceConfig);
  if (!provenance.success || !evidenceConfig.success) {
    throw invalidConfiguration("SCHEMA_VALIDATION_FAILED");
  }

  validatePlanInputs(
    input.packs,
    input.overrides,
    evidenceConfig.data,
    dependencies,
  );

  let plan: MechanicalCheckPlan;
  try {
    plan = resolveMechanicalCheckPlan({
      packs: input.packs,
      overrides: input.overrides,
      states: Object.freeze({}),
      trustedExecutionConfig: provenance.data,
    });
  } catch (error: unknown) {
    if (error instanceof DomainError) {
      throw invalidConfiguration(error.details["reason"] ?? error.code, {
        ...error.details,
      });
    }
    throw error;
  }

  await validateCandidateModel(input, evidenceConfig.data, dependencies);

  return Object.freeze({
    valid: true,
    enabled: input.enabled,
    trustedCommit: provenance.data.commit,
    plan,
    candidateConfigValidation: input.candidateConfigValidation,
  });
}
