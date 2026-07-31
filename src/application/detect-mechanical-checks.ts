import type {
  LocalExecutableResolver,
  RepositoryCheckDetector,
  RepositoryDetection,
  RepositoryMarkerFact,
  RepositoryNativeCapabilityCandidate,
} from "./ports.js";
import type { ResolutionPack } from "../domain/mechanical-check-plan.js";
import {
  CheckDefinitionSchema,
  CheckPackSchema,
  EvidenceConfigSchema,
  LanguageIdentifierSchema,
  MechanicalRepositoryPathSchema,
  MechanicalSourceReferenceSchema,
  StableCheckIdentifierSchema,
  type CheckPack,
  type CheckDefinition,
  type EvidenceCommandDefinition,
} from "../protocol/index.js";

export interface DetectMechanicalChecksInput {
  readonly repositoryRoot: unknown;
  readonly changedPaths: readonly unknown[];
  readonly trustedChecks: readonly unknown[];
  readonly trustedEvidenceConfig: unknown;
}

export interface DetectMechanicalChecksDependencies {
  readonly detector: RepositoryCheckDetector;
  readonly executableResolver: LocalExecutableResolver;
}

export type MechanicalCommandAvailability =
  "COMMAND_NOT_ALLOWLISTED" | "EXECUTABLE_NOT_FOUND" | "AVAILABLE";

export interface TrustedMechanicalCheckDetection {
  readonly definitionSource: "TRUSTED_EXECUTION_CONFIG";
  readonly checkId: string;
  readonly commandId: string;
  readonly applicabilitySource: "CANDIDATE_APPLICABILITY";
  readonly applicable: boolean;
  readonly availabilitySource: "TRUSTED_EXECUTION_CONFIG";
  readonly availability: MechanicalCommandAvailability;
  readonly commandAllowlisted: boolean;
  readonly executableAvailable: boolean;
  readonly commandAvailable: boolean;
}

export interface MechanicalCheckDetectionState {
  readonly applicabilitySource: "CANDIDATE_APPLICABILITY";
  readonly applicable: boolean;
  readonly availabilitySource: "TRUSTED_EXECUTION_CONFIG";
  readonly commandAvailable: boolean;
}

export interface MechanicalCheckDetectionResult {
  readonly detection: RepositoryDetection;
  readonly checks: readonly TrustedMechanicalCheckDetection[];
  readonly states: Readonly<Record<string, MechanicalCheckDetectionState>>;
}

export class InvalidMechanicalCheckDetectionInputError extends Error {
  public readonly reason: string;

  public constructor(reason: string) {
    super("Mechanical Check detection input is invalid.");
    this.name = "InvalidMechanicalCheckDetectionInputError";
    this.reason = reason;
  }
}

const GENERIC_FALLBACKS_BY_NATIVE_CAPABILITY: Readonly<
  Record<string, readonly string[]>
> = Object.freeze({
  "java-archunit": Object.freeze(["generic-static-analysis"]),
  "java-checkstyle": Object.freeze(["generic-lint"]),
  "java-pmd": Object.freeze(["generic-static-analysis"]),
  "java-spotbugs": Object.freeze(["generic-static-analysis"]),
  "java-test": Object.freeze(["generic-test"]),
  "typescript-eslint": Object.freeze(["generic-lint"]),
  "typescript-test": Object.freeze(["generic-test"]),
  "typescript-typecheck": Object.freeze([
    "generic-build",
    "generic-static-analysis",
  ]),
});

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function escapeRegularExpressionCharacter(character: string): string {
  return /[\\^$.*+?()[\]{}|]/u.test(character) ? `\\${character}` : character;
}

function globPattern(glob: string): RegExp {
  const segments = glob.split("/");
  let source = "^";
  for (const [index, segment] of segments.entries()) {
    if (segment === "**") {
      source += index === segments.length - 1 ? ".*" : "(?:[^/]+/)*";
      continue;
    }
    for (const character of segment) {
      source +=
        character === "*"
          ? "[^/]*"
          : character === "?"
            ? "[^/]"
            : escapeRegularExpressionCharacter(character);
    }
    if (index < segments.length - 1) {
      source += "/";
    }
  }
  return new RegExp(`${source}$`, "u");
}

function matchesAnyPath(
  globs: readonly string[],
  paths: readonly string[],
): boolean {
  const patterns = globs.map(globPattern);
  return paths.some((path) => patterns.some((pattern) => pattern.test(path)));
}

function normalizeStringSet(
  values: readonly string[],
  validate: (value: string) => boolean,
  reason: string,
): readonly string[] {
  for (const value of values) {
    if (!validate(value)) {
      throw new InvalidMechanicalCheckDetectionInputError(reason);
    }
  }
  return Object.freeze([...new Set(values)].sort(compareText));
}

function markerIdentity(marker: RepositoryMarkerFact): string {
  return `${marker.kind}:${marker.path}`;
}

function capabilityIdentity(
  capability: RepositoryNativeCapabilityCandidate,
): string {
  return JSON.stringify({
    capability: capability.capability,
    language: capability.language,
    markerPaths: capability.markerPaths,
  });
}

function normalizeDetection(input: RepositoryDetection): RepositoryDetection {
  const languages = normalizeStringSet(
    input.languages,
    (value) => LanguageIdentifierSchema.safeParse(value).success,
    "INVALID_DETECTED_LANGUAGE",
  );
  const repositoryPaths = normalizeStringSet(
    input.repositoryPaths,
    (value) => MechanicalRepositoryPathSchema.safeParse(value).success,
    "INVALID_DETECTED_PATH",
  );
  const markers = new Map<string, RepositoryMarkerFact>();
  for (const marker of input.markers) {
    if (!MechanicalRepositoryPathSchema.safeParse(marker.path).success) {
      throw new InvalidMechanicalCheckDetectionInputError(
        "INVALID_MARKER_FACT",
      );
    }
    markers.set(markerIdentity(marker), marker);
  }
  const normalizedMarkers = [...markers.values()].sort(
    (left, right) =>
      compareText(left.kind, right.kind) || compareText(left.path, right.path),
  );

  const capabilities = new Map<string, RepositoryNativeCapabilityCandidate>();
  for (const candidate of input.nativeCapabilities) {
    if (
      !StableCheckIdentifierSchema.safeParse(candidate.capability).success ||
      !LanguageIdentifierSchema.safeParse(candidate.language).success
    ) {
      throw new InvalidMechanicalCheckDetectionInputError(
        "INVALID_NATIVE_CAPABILITY",
      );
    }
    const markerPaths = normalizeStringSet(
      candidate.markerPaths,
      (value) => MechanicalRepositoryPathSchema.safeParse(value).success,
      "INVALID_NATIVE_CAPABILITY_PATH",
    );
    const normalized = Object.freeze({ ...candidate, markerPaths });
    capabilities.set(capabilityIdentity(normalized), normalized);
  }
  const normalizedCapabilities = [...capabilities.values()].sort(
    (left, right) =>
      compareText(left.capability, right.capability) ||
      compareText(left.language, right.language) ||
      compareText(capabilityIdentity(left), capabilityIdentity(right)),
  );

  return Object.freeze({
    source: "CANDIDATE_APPLICABILITY",
    languages,
    repositoryPaths,
    markers: Object.freeze(normalizedMarkers),
    nativeCapabilities: Object.freeze(normalizedCapabilities),
  });
}

export function repositoryNativeResolutionPacks(
  packs: readonly ResolutionPack[],
  detection: RepositoryDetection,
): readonly ResolutionPack[] {
  const capabilities = new Set(
    detection.nativeCapabilities.map(
      (candidate) => `${candidate.language}:${candidate.capability}`,
    ),
  );
  const definedCheckIds = new Set(
    packs.flatMap(({ pack }) => pack.checks.map((check) => check.checkId)),
  );
  const nativePacks: ResolutionPack[] = [];
  for (const input of packs) {
    if (input.source.source !== "BUILTIN") {
      continue;
    }
    const checks: CheckPack["checks"][number][] = [];
    for (const check of input.pack.checks) {
      if (
        check.capability === undefined ||
        !capabilities.has(`${check.language}:${check.capability}`)
      ) {
        continue;
      }
      const replacements = [
        ...new Set([
          ...(check.replaces ?? []),
          ...(GENERIC_FALLBACKS_BY_NATIVE_CAPABILITY[check.capability] ?? []),
        ]),
      ]
        .filter((checkId) => definedCheckIds.has(checkId))
        .sort(compareText);
      checks.push(
        CheckDefinitionSchema.parse({
          ...check,
          ...(replacements.length === 0 ? {} : { replaces: replacements }),
        }),
      );
    }
    if (checks.length === 0) {
      continue;
    }
    nativePacks.push(
      Object.freeze({
        pack: CheckPackSchema.parse({ ...input.pack, checks }),
        source: MechanicalSourceReferenceSchema.parse({
          ...input.source,
          source: "REPOSITORY_NATIVE",
        }),
      }),
    );
  }
  return Object.freeze(nativePacks);
}

function checkApplicable(
  check: CheckDefinition,
  detection: RepositoryDetection,
  changedPaths: readonly string[],
): boolean {
  if (!detection.languages.includes(check.language)) {
    return false;
  }
  const candidatePaths =
    check.applicability.scope === "changed-files"
      ? changedPaths
      : detection.repositoryPaths;
  if (!matchesAnyPath(check.applicability.globs, candidatePaths)) {
    return false;
  }
  return (check.applicability.requiresFiles ?? []).every((requiredPath) =>
    matchesAnyPath([requiredPath], detection.repositoryPaths),
  );
}

function validatedInput(input: DetectMechanicalChecksInput): {
  readonly repositoryRoot: string;
  readonly changedPaths: readonly string[];
  readonly checks: readonly CheckDefinition[];
  readonly commands: ReadonlyMap<string, EvidenceCommandDefinition>;
} {
  if (
    typeof input.repositoryRoot !== "string" ||
    input.repositoryRoot.length === 0
  ) {
    throw new InvalidMechanicalCheckDetectionInputError(
      "INVALID_REPOSITORY_ROOT",
    );
  }
  const changedPaths: string[] = [];
  for (const path of input.changedPaths) {
    const parsed = MechanicalRepositoryPathSchema.safeParse(path);
    if (!parsed.success) {
      throw new InvalidMechanicalCheckDetectionInputError(
        "INVALID_CHANGED_PATH",
      );
    }
    changedPaths.push(parsed.data);
  }

  const checksById = new Map<string, CheckDefinition>();
  for (const value of input.trustedChecks) {
    const parsed = CheckDefinitionSchema.safeParse(value);
    if (!parsed.success || checksById.has(parsed.data.checkId)) {
      throw new InvalidMechanicalCheckDetectionInputError(
        "INVALID_TRUSTED_CHECKS",
      );
    }
    checksById.set(parsed.data.checkId, parsed.data);
  }

  const evidenceConfig = EvidenceConfigSchema.safeParse(
    input.trustedEvidenceConfig,
  );
  if (!evidenceConfig.success) {
    throw new InvalidMechanicalCheckDetectionInputError(
      "INVALID_TRUSTED_EVIDENCE_CONFIG",
    );
  }
  const commands = new Map<string, EvidenceCommandDefinition>();
  for (const command of evidenceConfig.data.evidenceCommands) {
    if (commands.has(command.id)) {
      throw new InvalidMechanicalCheckDetectionInputError(
        "AMBIGUOUS_TRUSTED_COMMAND",
      );
    }
    commands.set(command.id, command);
  }

  return Object.freeze({
    repositoryRoot: input.repositoryRoot,
    changedPaths: Object.freeze([...new Set(changedPaths)].sort(compareText)),
    checks: Object.freeze(
      [...checksById.values()].sort((left, right) =>
        compareText(left.checkId, right.checkId),
      ),
    ),
    commands,
  });
}

export async function detectMechanicalChecks(
  input: DetectMechanicalChecksInput,
  dependencies: DetectMechanicalChecksDependencies,
): Promise<MechanicalCheckDetectionResult> {
  const validated = validatedInput(input);
  const detection = normalizeDetection(
    await dependencies.detector.detect({
      repositoryRoot: validated.repositoryRoot,
      changedPaths: validated.changedPaths,
    }),
  );
  const checks: TrustedMechanicalCheckDetection[] = [];
  const states: Record<string, MechanicalCheckDetectionState> = {};

  for (const check of validated.checks) {
    const applicable = checkApplicable(
      check,
      detection,
      validated.changedPaths,
    );
    const command = validated.commands.get(check.commandId);
    let availability: MechanicalCommandAvailability;
    let executableAvailable = false;
    if (command === undefined) {
      availability = "COMMAND_NOT_ALLOWLISTED";
    } else {
      executableAvailable =
        (await dependencies.executableResolver.resolve(
          command.command,
          validated.repositoryRoot,
        )) !== undefined;
      availability = executableAvailable ? "AVAILABLE" : "EXECUTABLE_NOT_FOUND";
    }
    const commandAvailable = command !== undefined && executableAvailable;
    checks.push(
      Object.freeze({
        definitionSource: "TRUSTED_EXECUTION_CONFIG",
        checkId: check.checkId,
        commandId: check.commandId,
        applicabilitySource: "CANDIDATE_APPLICABILITY",
        applicable,
        availabilitySource: "TRUSTED_EXECUTION_CONFIG",
        availability,
        commandAllowlisted: command !== undefined,
        executableAvailable,
        commandAvailable,
      }),
    );
    states[check.checkId] = Object.freeze({
      applicabilitySource: "CANDIDATE_APPLICABILITY",
      applicable,
      availabilitySource: "TRUSTED_EXECUTION_CONFIG",
      commandAvailable,
    });
  }

  return Object.freeze({
    detection,
    checks: Object.freeze(checks),
    states: Object.freeze(states),
  });
}
