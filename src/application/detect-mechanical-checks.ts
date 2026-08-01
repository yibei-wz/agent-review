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

export type MechanicalInapplicabilityReason =
  | {
      readonly code: "LANGUAGE_NOT_DETECTED";
      readonly language: string;
    }
  | {
      readonly code:
        "CHANGED_PATHS_NOT_MATCHED" | "REPOSITORY_PATHS_NOT_MATCHED";
      readonly globs: readonly string[];
    }
  | {
      readonly code: "REQUIRED_FILES_MISSING";
      readonly paths: readonly string[];
    };

export type MechanicalNonRunnableReason =
  | MechanicalInapplicabilityReason
  | { readonly code: "MODE_OFF" }
  | {
      readonly code: "COMMAND_NOT_ALLOWLISTED" | "EXECUTABLE_NOT_FOUND";
      readonly commandId: string;
    };

export interface TrustedMechanicalCheckDetection {
  readonly definitionSource: "TRUSTED_EXECUTION_CONFIG";
  readonly checkId: string;
  readonly commandId: string;
  readonly mode: CheckDefinition["mode"];
  readonly applicabilitySource: "CANDIDATE_APPLICABILITY";
  readonly applicable: boolean;
  readonly availabilitySource: "TRUSTED_EXECUTION_CONFIG";
  readonly availability: MechanicalCommandAvailability;
  readonly commandAllowlisted: boolean;
  readonly executableAvailable: boolean;
  readonly commandAvailable: boolean;
  readonly runnable: boolean;
  readonly inapplicabilityReasons: readonly MechanicalInapplicabilityReason[];
  readonly nonRunnableReasons: readonly MechanicalNonRunnableReason[];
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
  readonly summary: {
    readonly configured: number;
    readonly applicable: number;
    readonly runnable: number;
    readonly unavailable: number;
  };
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

function checkApplicability(
  check: CheckDefinition,
  detection: RepositoryDetection,
  changedPaths: readonly string[],
): {
  readonly applicable: boolean;
  readonly reasons: readonly MechanicalInapplicabilityReason[];
} {
  const reasons: MechanicalInapplicabilityReason[] = [];
  if (!detection.languages.includes(check.language)) {
    reasons.push(
      Object.freeze({
        code: "LANGUAGE_NOT_DETECTED",
        language: check.language,
      }),
    );
  }
  const candidatePaths =
    check.applicability.scope === "changed-files"
      ? changedPaths
      : detection.repositoryPaths;
  if (!matchesAnyPath(check.applicability.globs, candidatePaths)) {
    reasons.push(
      Object.freeze({
        code:
          check.applicability.scope === "changed-files"
            ? "CHANGED_PATHS_NOT_MATCHED"
            : "REPOSITORY_PATHS_NOT_MATCHED",
        globs: Object.freeze([...check.applicability.globs]),
      }),
    );
  }
  const missingRequiredFiles = (check.applicability.requiresFiles ?? [])
    .filter(
      (requiredPath) =>
        !matchesAnyPath([requiredPath], detection.repositoryPaths),
    )
    .sort(compareText);
  if (missingRequiredFiles.length > 0) {
    reasons.push(
      Object.freeze({
        code: "REQUIRED_FILES_MISSING",
        paths: Object.freeze(missingRequiredFiles),
      }),
    );
  }
  return Object.freeze({
    applicable: reasons.length === 0,
    reasons: Object.freeze(reasons),
  });
}

function detectionSummary(
  checks: readonly TrustedMechanicalCheckDetection[],
): MechanicalCheckDetectionResult["summary"] {
  return Object.freeze({
    configured: checks.length,
    applicable: checks.filter((check) => check.applicable).length,
    runnable: checks.filter((check) => check.runnable).length,
    unavailable: checks.filter((check) => check.availability !== "AVAILABLE")
      .length,
  });
}

function commandAvailabilityReason(
  availability: MechanicalCommandAvailability,
  commandId: string,
): MechanicalNonRunnableReason | undefined {
  return availability === "AVAILABLE"
    ? undefined
    : Object.freeze({ code: availability, commandId });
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
    const applicability = checkApplicability(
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
    const runnable =
      check.mode !== "off" && applicability.applicable && commandAvailable;
    const availabilityReason = commandAvailabilityReason(
      availability,
      check.commandId,
    );
    const nonRunnableReasons: MechanicalNonRunnableReason[] = [
      ...(check.mode === "off"
        ? [Object.freeze({ code: "MODE_OFF" as const })]
        : []),
      ...applicability.reasons,
      ...(availabilityReason === undefined ? [] : [availabilityReason]),
    ];
    checks.push(
      Object.freeze({
        definitionSource: "TRUSTED_EXECUTION_CONFIG",
        checkId: check.checkId,
        commandId: check.commandId,
        mode: check.mode,
        applicabilitySource: "CANDIDATE_APPLICABILITY",
        applicable: applicability.applicable,
        availabilitySource: "TRUSTED_EXECUTION_CONFIG",
        availability,
        commandAllowlisted: command !== undefined,
        executableAvailable,
        commandAvailable,
        runnable,
        inapplicabilityReasons: applicability.reasons,
        nonRunnableReasons: Object.freeze(nonRunnableReasons),
      }),
    );
    states[check.checkId] = Object.freeze({
      applicabilitySource: "CANDIDATE_APPLICABILITY",
      applicable: applicability.applicable,
      availabilitySource: "TRUSTED_EXECUTION_CONFIG",
      commandAvailable,
    });
  }

  return Object.freeze({
    detection,
    checks: Object.freeze(checks),
    states: Object.freeze(states),
    summary: detectionSummary(checks),
  });
}
