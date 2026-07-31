import {
  validatedParserObservation,
  type MechanicalCheckParser,
} from "./mechanical-check-parser.js";
import type {
  EvidenceCommandRunner,
  MechanicalCheckParserRegistry,
} from "./ports.js";
import type { MechanicalCheckPlan } from "../domain/mechanical-check-plan.js";
import {
  classifyExecutedCheck,
  classifyUnexecutedCheck,
  computeMechanicalGate,
} from "../domain/mechanical-check-result.js";
import {
  EvidenceCommandSchema,
  EvidenceConfigSchema,
  EvidenceSchema,
  MechanicalDiagnosticSchema,
  MechanicalExecutionObservationSchema,
  NonEmptyStringSchema,
  ResolvedCheckPlanEntrySchema,
  TrustedExecutionConfigProvenanceSchema,
  type Evidence,
  type EvidenceCommand,
  type EvidenceCommandDefinition,
  type EvidenceConfig,
  type MechanicalCheckResult,
  type MechanicalDiagnostic,
  type MechanicalExecutionObservation,
  type MechanicalGate,
  type MechanicalSourceReference,
  type ResolvedCheckPlanEntry,
} from "../protocol/index.js";

export interface RunPreflightChecksInput {
  readonly reviewId: string;
  readonly plan: MechanicalCheckPlan;
  readonly trustedEvidenceConfig: EvidenceConfig;
  readonly repositoryRoot: string;
}

export interface RunPreflightChecksDependencies {
  readonly commandRunner: EvidenceCommandRunner;
  readonly parserRegistry: MechanicalCheckParserRegistry;
}

export interface MechanicalPreflightOutput {
  readonly results: readonly MechanicalCheckResult[];
  readonly evidence: readonly Evidence[];
  readonly gate: MechanicalGate;
}

export class InvalidMechanicalPreflightError extends Error {
  public readonly reason: string;
  public readonly details: Readonly<Record<string, string>>;

  public constructor(
    reason: string,
    details: Readonly<Record<string, string>> = {},
  ) {
    super("Mechanical Check preflight input is invalid");
    this.name = "InvalidMechanicalPreflightError";
    this.reason = reason;
    this.details = Object.freeze({ ...details });
  }
}

interface PreparedCheck {
  readonly entry: ResolvedCheckPlanEntry;
  readonly command: EvidenceCommand | undefined;
  readonly parser: MechanicalCheckParser;
}

interface ValidatedCheck {
  readonly entry: ResolvedCheckPlanEntry;
  readonly command: EvidenceCommand | undefined;
}

const REQUIRED_PROVENANCE_FIELDS = Object.freeze([
  "applicability",
  "checkId",
  "commandId",
  "displayName",
  "language",
  "mode",
  "parser",
  "required",
  "roles",
]);

const OPTIONAL_PROVENANCE_FIELDS = Object.freeze([
  "capability",
  "description",
  "replaces",
] as const);

const MODE_RANK: Readonly<Record<ResolvedCheckPlanEntry["mode"], number>> =
  Object.freeze({ off: 0, advisory: 1, blocking: 2 });

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function comparePlanEntries(
  left: ResolvedCheckPlanEntry,
  right: ResolvedCheckPlanEntry,
): number {
  return (
    MODE_RANK[left.mode] - MODE_RANK[right.mode] ||
    compareText(left.checkId, right.checkId) ||
    compareText(left.commandId, right.commandId)
  );
}

function trustedSource(
  source: MechanicalSourceReference,
  trustedHashes: ReadonlyMap<string, string>,
): boolean {
  if (source.source === "BUILTIN" || source.source === "REPOSITORY_NATIVE") {
    return true;
  }
  return (
    source.sourcePath !== undefined &&
    trustedHashes.get(source.sourcePath) === source.contentHash
  );
}

function hasTrustedProvenance(
  entry: ResolvedCheckPlanEntry,
  trustedHashes: ReadonlyMap<string, string>,
): boolean {
  if (!trustedSource(entry.provenance.winningSource, trustedHashes)) {
    return false;
  }
  for (const field of REQUIRED_PROVENANCE_FIELDS) {
    const source = entry.provenance.fieldSources[field];
    if (source === undefined || !trustedSource(source, trustedHashes)) {
      return false;
    }
  }
  for (const field of OPTIONAL_PROVENANCE_FIELDS) {
    const source = entry.provenance.fieldSources[field];
    if (
      entry[field] !== undefined &&
      (source === undefined || !trustedSource(source, trustedHashes))
    ) {
      return false;
    }
  }
  for (const source of Object.values(entry.provenance.fieldSources)) {
    if (!trustedSource(source, trustedHashes)) {
      return false;
    }
  }
  return true;
}

function commandDefinitions(
  config: EvidenceConfig,
): ReadonlyMap<string, EvidenceCommandDefinition> {
  const commands = new Map<string, EvidenceCommandDefinition>();
  for (const command of config.evidenceCommands) {
    if (commands.has(command.id)) {
      throw new InvalidMechanicalPreflightError("AMBIGUOUS_TRUSTED_COMMAND", {
        commandId: command.id,
      });
    }
    commands.set(command.id, command);
  }
  return commands;
}

function trustedContentHashes(
  plan: MechanicalCheckPlan,
): ReadonlyMap<string, string> {
  const provenance = TrustedExecutionConfigProvenanceSchema.safeParse(
    plan.trustedExecutionConfig,
  );
  if (!provenance.success) {
    throw new InvalidMechanicalPreflightError("INVALID_TRUSTED_PLAN");
  }
  const hashes = new Map<string, string>();
  for (const item of provenance.data.contentHashes) {
    const existing = hashes.get(item.path);
    if (existing !== undefined && existing !== item.contentHash) {
      throw new InvalidMechanicalPreflightError(
        "CONFLICTING_TRUSTED_CONTENT_HASH",
        { path: item.path },
      );
    }
    hashes.set(item.path, item.contentHash);
  }
  return hashes;
}

function prepareChecks(
  input: RunPreflightChecksInput,
  registry: MechanicalCheckParserRegistry,
): readonly PreparedCheck[] {
  const reviewId = NonEmptyStringSchema.safeParse(input.reviewId);
  const repositoryRoot = NonEmptyStringSchema.safeParse(input.repositoryRoot);
  const config = EvidenceConfigSchema.safeParse(input.trustedEvidenceConfig);
  const entries = ResolvedCheckPlanEntrySchema.array()
    .readonly()
    .safeParse(input.plan.entries);
  if (!reviewId.success || !repositoryRoot.success || !config.success) {
    throw new InvalidMechanicalPreflightError("INVALID_PREFLIGHT_INPUT");
  }
  if (!entries.success) {
    throw new InvalidMechanicalPreflightError("INVALID_TRUSTED_PLAN");
  }

  const hashes = trustedContentHashes(input.plan);
  const commands = commandDefinitions(config.data);
  const seenChecks = new Set<string>();
  const validated: ValidatedCheck[] = [];
  for (const entry of [...entries.data].sort(comparePlanEntries)) {
    if (seenChecks.has(entry.checkId)) {
      throw new InvalidMechanicalPreflightError("DUPLICATE_PLAN_CHECK", {
        checkId: entry.checkId,
      });
    }
    seenChecks.add(entry.checkId);
    if (!hasTrustedProvenance(entry, hashes)) {
      throw new InvalidMechanicalPreflightError("UNTRUSTED_PLAN_PROVENANCE", {
        checkId: entry.checkId,
      });
    }
    const definition = commands.get(entry.commandId);
    if (definition === undefined) {
      if (entry.commandAvailable) {
        throw new InvalidMechanicalPreflightError("UNKNOWN_TRUSTED_COMMAND", {
          checkId: entry.checkId,
          commandId: entry.commandId,
        });
      }
      validated.push(Object.freeze({ entry, command: undefined }));
      continue;
    }
    validated.push(
      Object.freeze({
        entry,
        command: EvidenceCommandSchema.parse({
          ...definition,
          reviewId: reviewId.data,
        }),
      }),
    );
  }

  const prepared: PreparedCheck[] = [];
  for (const check of validated) {
    const { entry } = check;
    const parser = registry.get(entry.parser.id);
    if (parser?.id !== entry.parser.id) {
      throw new InvalidMechanicalPreflightError("UNKNOWN_PARSER", {
        checkId: entry.checkId,
        parserId: entry.parser.id,
      });
    }
    prepared.push(
      Object.freeze({
        entry,
        command: check.command,
        parser,
      }),
    );
  }
  return Object.freeze(prepared);
}

function validatedRunnerEvidence(
  value: Evidence,
  command: EvidenceCommand,
): Evidence {
  const evidence = EvidenceSchema.safeParse(value);
  if (
    !evidence.success ||
    evidence.data.reviewId !== command.reviewId ||
    evidence.data.commandId !== command.id
  ) {
    throw new InvalidMechanicalPreflightError("INVALID_RUNNER_EVIDENCE", {
      commandId: command.id,
    });
  }
  return evidence.data;
}

function compareLocations(
  left: MechanicalDiagnostic["locations"][number],
  right: MechanicalDiagnostic["locations"][number],
): number {
  return (
    compareText(left.path, right.path) ||
    left.line - right.line ||
    (left.endLine ?? 0) - (right.endLine ?? 0)
  );
}

function normalizeDiagnostic(
  diagnostic: MechanicalDiagnostic,
): MechanicalDiagnostic {
  return MechanicalDiagnosticSchema.parse({
    ...diagnostic,
    locations: [...diagnostic.locations].sort(compareLocations),
  });
}

function diagnosticIdentity(diagnostic: MechanicalDiagnostic): string {
  return JSON.stringify({
    checkId: diagnostic.checkId,
    commandId: diagnostic.commandId,
    fingerprint: diagnostic.fingerprint,
    locations: diagnostic.locations,
    message: diagnostic.message,
    ruleId: diagnostic.ruleId ?? "",
    sourceEvidenceId: diagnostic.sourceEvidenceId,
  });
}

function normalizedObservation(
  output: unknown,
  entry: ResolvedCheckPlanEntry,
  evidence: Evidence,
): MechanicalExecutionObservation | undefined {
  const parsed = validatedParserObservation(output);
  if (parsed === undefined) {
    return undefined;
  }
  const diagnostics: MechanicalDiagnostic[] = [];
  for (const value of parsed.diagnostics) {
    const diagnostic = normalizeDiagnostic(value);
    if (
      diagnostic.checkId !== entry.checkId ||
      diagnostic.commandId !== entry.commandId ||
      diagnostic.sourceEvidenceId !== evidence.evidenceId
    ) {
      return undefined;
    }
    diagnostics.push(diagnostic);
  }
  diagnostics.sort((left, right) =>
    compareText(diagnosticIdentity(left), diagnosticIdentity(right)),
  );
  return MechanicalExecutionObservationSchema.parse({
    ...parsed,
    diagnostics,
  });
}

function parserErrorObservation(
  entry: ResolvedCheckPlanEntry,
  reasonCode: "PARSER_INVALID_OUTPUT" | "PARSER_OUTPUT_MISSING",
): MechanicalExecutionObservation {
  return MechanicalExecutionObservationSchema.parse({
    status: "ERROR",
    reasonCode,
    summary: `Mechanical Check ${entry.checkId} parser did not produce a valid observation.`,
    diagnostics: [],
  });
}

async function parseObservation(
  prepared: PreparedCheck,
  evidence: Evidence,
  signal: AbortSignal,
): Promise<MechanicalExecutionObservation> {
  try {
    const output = await prepared.parser.parse(
      { entry: prepared.entry, evidence },
      signal,
    );
    signal.throwIfAborted();
    return (
      normalizedObservation(output, prepared.entry, evidence) ??
      parserErrorObservation(prepared.entry, "PARSER_INVALID_OUTPUT")
    );
  } catch {
    signal.throwIfAborted();
    return parserErrorObservation(prepared.entry, "PARSER_OUTPUT_MISSING");
  }
}

export async function runPreflightChecks(
  input: RunPreflightChecksInput,
  dependencies: RunPreflightChecksDependencies,
  signal: AbortSignal,
): Promise<MechanicalPreflightOutput> {
  signal.throwIfAborted();
  const preparedChecks = prepareChecks(input, dependencies.parserRegistry);
  const results: MechanicalCheckResult[] = [];
  const completedEvidence: Evidence[] = [];

  for (const prepared of preparedChecks) {
    signal.throwIfAborted();
    const { entry } = prepared;
    if (entry.mode === "off") {
      results.push(classifyUnexecutedCheck(entry, "MODE_OFF"));
      continue;
    }
    if (!entry.applicable) {
      results.push(classifyUnexecutedCheck(entry, "NOT_APPLICABLE"));
      continue;
    }
    if (prepared.command === undefined) {
      results.push(classifyUnexecutedCheck(entry, "COMMAND_NOT_ALLOWLISTED"));
      continue;
    }
    if (!entry.commandAvailable) {
      results.push(classifyUnexecutedCheck(entry, "EXECUTABLE_NOT_FOUND"));
      continue;
    }

    const evidence = validatedRunnerEvidence(
      await dependencies.commandRunner.run(
        prepared.command,
        input.repositoryRoot,
        signal,
      ),
      prepared.command,
    );
    completedEvidence.push(evidence);
    const observation = await parseObservation(prepared, evidence, signal);
    results.push(classifyExecutedCheck(entry, evidence, observation));
  }

  signal.throwIfAborted();
  return Object.freeze({
    results: Object.freeze(results),
    evidence: Object.freeze(completedEvidence),
    gate: computeMechanicalGate(results, true),
  });
}
