import type { CandidateExecutionConfigValidationResult } from "./validate-candidate-execution-config.js";
import type {
  CandidateConfigDocumentParser,
  CandidateExecutionConfigChange,
} from "./validate-candidate-execution-config.js";
import { validateCandidateExecutionConfig } from "./validate-candidate-execution-config.js";
import {
  detectMechanicalChecks,
  repositoryNativeResolutionPacks,
} from "./detect-mechanical-checks.js";
import type {
  BuiltinPackRegistry,
  CandidateExecutionConfigChangeSource,
  ChangeProvider,
  CheckPackLoader,
  LocalExecutableResolver,
  MechanicalChecksConfigLoader,
  RepositoryCheckDetector,
  TrustedEvidenceConfigLoader,
  TrustedExecutionConfigProvenanceBuilder,
  TrustedExecutionConfigRef,
  TrustedExecutionConfigSource,
  WorkingTreeHeadSource,
} from "./ports.js";
import {
  resolveMechanicalCheckPlan,
  type MechanicalCheckPlan,
  type ResolutionOverride,
  type ResolutionPack,
} from "../domain/mechanical-check-plan.js";
import { DomainError } from "../domain/errors.js";
import type { JsonValue } from "../domain/snapshot-hash.js";
import {
  ChangeSetSchema,
  CheckDefinitionSchema,
  CheckPackSchema,
  EvidenceConfigSchema,
  MechanicalSourceReferenceSchema,
  ReviewRequestSchema,
  type CheckMode,
  type CheckPack,
  type CheckPackReference,
  type EvidenceConfig,
  type MechanicalChecksConfig,
  type PackSource,
} from "../protocol/index.js";

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isUnknownRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (isUnknownArray(value)) {
    return value.map((entry) => toJsonValue(entry));
  }
  if (isUnknownRecord(value)) {
    const result: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) {
        throw new DomainError(
          "INVALID_CHECK_PACK",
          "Mechanical Check Pack hash input contains an undefined value.",
        );
      }
      result[key] = toJsonValue(entry);
    }
    return result;
  }
  throw new DomainError(
    "INVALID_CHECK_PACK",
    "Mechanical Check Pack hash input is not JSON-compatible.",
  );
}

function packReferenceIdentity(reference: CheckPackReference): string {
  return reference.source === "builtin"
    ? `builtin:${reference.id}`
    : `path:${reference.path}`;
}

class InspectingTrustedExecutionConfigSource implements TrustedExecutionConfigSource {
  readonly #source: TrustedExecutionConfigSource;
  readonly #contents = new Map<string, Uint8Array | undefined>();

  public constructor(source: TrustedExecutionConfigSource) {
    this.#source = source;
  }

  public resolve(
    input: Parameters<TrustedExecutionConfigSource["resolve"]>[0],
    signal: AbortSignal,
  ): Promise<TrustedExecutionConfigRef> {
    return this.#source.resolve(input, signal);
  }

  public async read(
    reference: TrustedExecutionConfigRef,
    repositoryRelativePath: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | undefined> {
    if (this.#contents.has(repositoryRelativePath)) {
      const cached = this.#contents.get(repositoryRelativePath);
      return cached === undefined ? undefined : new Uint8Array(cached);
    }
    const value = await this.#source.read(
      reference,
      repositoryRelativePath,
      signal,
    );
    const copy = value === undefined ? undefined : new Uint8Array(value);
    this.#contents.set(repositoryRelativePath, copy);
    return copy === undefined ? undefined : new Uint8Array(copy);
  }

  public entries(): readonly (readonly [string, Uint8Array])[] {
    const entries: (readonly [string, Uint8Array])[] = [];
    for (const [path, bytes] of [...this.#contents.entries()].sort(
      ([left], [right]) => compareText(left, right),
    )) {
      if (bytes !== undefined) {
        entries.push(Object.freeze([path, new Uint8Array(bytes)]));
      }
    }
    return Object.freeze(entries);
  }
}

export interface LoadedInspectionPack {
  readonly reference: CheckPackReference;
  readonly pack: CheckPack;
}

export interface MechanicalChecksInspection {
  readonly config: MechanicalChecksConfig | undefined;
  readonly evidenceConfig: EvidenceConfig;
  readonly loadedPacks: readonly LoadedInspectionPack[];
  readonly packs: readonly ResolutionPack[];
  readonly overrides: readonly ResolutionOverride[];
  readonly plan: MechanicalCheckPlan;
  readonly detection: Awaited<ReturnType<typeof detectMechanicalChecks>>;
  readonly trustedReference: TrustedExecutionConfigRef;
  readonly candidateChanges: readonly CandidateExecutionConfigChange[];
  readonly candidateConfigValidation: CandidateExecutionConfigValidationResult;
}

export interface InspectMechanicalChecksInput {
  readonly repositoryRoot: string;
  readonly includeRepositoryDetection: boolean;
}

export interface InspectMechanicalChecksDependencies {
  readonly changeProvider: ChangeProvider;
  readonly trustedExecutionConfigSource: TrustedExecutionConfigSource;
  readonly workingTreeHeadSource: WorkingTreeHeadSource;
  readonly checksConfigLoader: MechanicalChecksConfigLoader;
  readonly trustedEvidenceConfigLoader: TrustedEvidenceConfigLoader;
  readonly checkPackLoader: CheckPackLoader;
  readonly builtinPackRegistry: BuiltinPackRegistry;
  readonly candidateChangeSource: CandidateExecutionConfigChangeSource;
  readonly candidateDocumentParser: CandidateConfigDocumentParser;
  readonly repositoryDetector: RepositoryCheckDetector;
  readonly executableResolver: LocalExecutableResolver;
  readonly provenanceBuilder: TrustedExecutionConfigProvenanceBuilder;
  readonly snapshotHasher: (input: JsonValue) => Promise<string>;
}

async function collectInspectionChangeSet(
  repositoryRoot: string,
  request: ReturnType<typeof ReviewRequestSchema.parse>,
  dependencies: InspectMechanicalChecksDependencies,
  signal: AbortSignal,
): Promise<{
  readonly changeSet: ReturnType<typeof ChangeSetSchema.parse>;
  readonly trustedReference?: TrustedExecutionConfigRef;
}> {
  try {
    return Object.freeze({
      changeSet: await dependencies.changeProvider.collect(request, signal),
    });
  } catch (error: unknown) {
    if (!(error instanceof DomainError) || error.code !== "EMPTY_CHANGE_SET") {
      throw error;
    }
    const trustedReference =
      await dependencies.workingTreeHeadSource.resolveWorkingTreeHead(
        repositoryRoot,
        signal,
      );
    const workingTreeFingerprint = await dependencies.snapshotHasher({
      baseCommit: trustedReference.commit,
      files: [],
      headCommit: trustedReference.commit,
      scope: { kind: "working-tree" },
    });
    return Object.freeze({
      changeSet: ChangeSetSchema.parse({
        schemaVersion: "1.0",
        scope: { kind: "working-tree" },
        baseCommit: trustedReference.commit,
        headCommit: trustedReference.commit,
        workingTreeFingerprint,
        files: [],
        warnings: [],
      }),
      trustedReference,
    });
  }
}

export async function inspectMechanicalChecks(
  input: InspectMechanicalChecksInput,
  dependencies: InspectMechanicalChecksDependencies,
  signal: AbortSignal,
): Promise<MechanicalChecksInspection> {
  signal.throwIfAborted();
  const request = ReviewRequestSchema.parse({
    schemaVersion: "1.0",
    repositoryRoot: input.repositoryRoot,
    scope: { kind: "working-tree" },
    provider: "basic",
    acceptanceCriteria: [],
    issueReferences: [],
  });
  const collected = await collectInspectionChangeSet(
    input.repositoryRoot,
    request,
    dependencies,
    signal,
  );
  const trustedSource = new InspectingTrustedExecutionConfigSource(
    dependencies.trustedExecutionConfigSource,
  );
  const trustedReference =
    collected.trustedReference ??
    (await trustedSource.resolve(
      { repositoryRoot: input.repositoryRoot, changeSet: collected.changeSet },
      signal,
    ));
  const config = await dependencies.checksConfigLoader.load(
    trustedSource,
    trustedReference,
    signal,
  );
  const candidateChanges =
    await dependencies.candidateChangeSource.readCandidateExecutionConfigChanges(
      { repositoryRoot: input.repositoryRoot, changeSet: collected.changeSet },
      signal,
    );
  const candidateConfigValidation = await validateCandidateExecutionConfig(
    { changes: candidateChanges },
    { documentParser: dependencies.candidateDocumentParser },
  );
  const evidenceConfig =
    config === undefined
      ? EvidenceConfigSchema.parse({
          schemaVersion: "1.0",
          evidenceCommands: [],
        })
      : await dependencies.trustedEvidenceConfigLoader.load(
          trustedSource,
          trustedReference,
          signal,
        );
  const loadedPacks: LoadedInspectionPack[] = [];
  for (const reference of [...(config?.packs ?? [])].sort((left, right) =>
    compareText(packReferenceIdentity(left), packReferenceIdentity(right)),
  )) {
    signal.throwIfAborted();
    if (reference.source === "builtin") {
      const pack = dependencies.builtinPackRegistry.get(reference.id);
      if (pack?.packId !== reference.id) {
        throw new DomainError(
          "INVALID_CHECK_PACK",
          "The trusted built-in Mechanical Check Pack is unknown.",
          { reason: "UNKNOWN_BUILTIN_PACK", packId: reference.id },
        );
      }
      loadedPacks.push(Object.freeze({ reference, pack }));
    } else {
      loadedPacks.push(
        Object.freeze({
          reference,
          pack: await dependencies.checkPackLoader.load(
            trustedSource,
            trustedReference,
            reference,
            signal,
          ),
        }),
      );
    }
  }
  const trustedExecutionConfig = await dependencies.provenanceBuilder.build(
    trustedReference,
    trustedSource.entries().map(([path, bytes]) => ({ path, bytes })),
  );
  const contentHashByPath = new Map(
    trustedExecutionConfig.contentHashes.map((entry) => [
      entry.path,
      entry.contentHash,
    ]),
  );
  const packs: ResolutionPack[] = [];
  for (const loaded of loadedPacks) {
    const source =
      loaded.reference.source === "builtin"
        ? MechanicalSourceReferenceSchema.parse({
            source: "BUILTIN",
            packId: loaded.pack.packId,
            packVersion: loaded.pack.packVersion,
            contentHash: await dependencies.snapshotHasher(
              toJsonValue(loaded.pack),
            ),
          })
        : MechanicalSourceReferenceSchema.parse({
            source: "TEAM",
            packId: loaded.pack.packId,
            packVersion: loaded.pack.packVersion,
            contentHash:
              contentHashByPath.get(loaded.reference.path) ??
              (() => {
                throw new DomainError(
                  "TRUSTED_EXECUTION_CONFIG_ERROR",
                  "Trusted Pack bytes were not recorded.",
                  { path: loaded.reference.path },
                );
              })(),
            sourcePath: loaded.reference.path,
          });
    packs.push(Object.freeze({ pack: loaded.pack, source }));
  }
  const overrides: ResolutionOverride[] = [];
  if (config !== undefined && config.overrides.length > 0) {
    const checksContentHash = contentHashByPath.get(
      ".agent-review/checks.yaml",
    );
    if (checksContentHash === undefined) {
      throw new DomainError(
        "TRUSTED_EXECUTION_CONFIG_ERROR",
        "Trusted checks configuration bytes were not recorded.",
        { path: ".agent-review/checks.yaml" },
      );
    }
    const source = MechanicalSourceReferenceSchema.parse({
      source: "TEAM",
      packId: "team-overrides",
      packVersion: config.schemaVersion,
      contentHash: checksContentHash,
      sourcePath: ".agent-review/checks.yaml",
    });
    overrides.push(
      ...config.overrides.map((override) =>
        Object.freeze({ override, source }),
      ),
    );
  }
  const provisionalPlan = resolveMechanicalCheckPlan({
    packs,
    overrides,
    states: Object.freeze({}),
    trustedExecutionConfig,
  });
  const detection: Awaited<ReturnType<typeof detectMechanicalChecks>> =
    input.includeRepositoryDetection
      ? await detectMechanicalChecks(
          {
            repositoryRoot: input.repositoryRoot,
            changedPaths: collected.changeSet.files.map((file) => file.path),
            trustedChecks: provisionalPlan.entries.map((entry) =>
              CheckDefinitionSchema.parse({
                checkId: entry.checkId,
                displayName: entry.displayName,
                ...(entry.description === undefined
                  ? {}
                  : { description: entry.description }),
                ...(entry.capability === undefined
                  ? {}
                  : { capability: entry.capability }),
                language: entry.language,
                applicability: entry.applicability,
                commandId: entry.commandId,
                mode: entry.mode,
                required: entry.required,
                roles: entry.roles,
                parser: entry.parser,
                ...(entry.replaces === undefined
                  ? {}
                  : { replaces: entry.replaces }),
              }),
            ),
            trustedEvidenceConfig: evidenceConfig,
          },
          {
            detector: dependencies.repositoryDetector,
            executableResolver: dependencies.executableResolver,
          },
        )
      : Object.freeze({
          detection: Object.freeze({
            source: "CANDIDATE_APPLICABILITY",
            languages: Object.freeze([]),
            repositoryPaths: Object.freeze([]),
            markers: Object.freeze([]),
            nativeCapabilities: Object.freeze([]),
          }),
          checks: Object.freeze([]),
          states: Object.freeze({}),
          summary: Object.freeze({
            configured: 0,
            applicable: 0,
            runnable: 0,
            unavailable: 0,
          }),
        });
  const nativePacks = repositoryNativeResolutionPacks(
    packs,
    detection.detection,
  );
  const plan = resolveMechanicalCheckPlan({
    packs: [...packs, ...nativePacks],
    overrides,
    states: detection.states,
    trustedExecutionConfig,
  });
  return Object.freeze({
    config,
    evidenceConfig,
    loadedPacks: Object.freeze(loadedPacks),
    packs: Object.freeze([...packs, ...nativePacks]),
    overrides: Object.freeze(overrides),
    plan,
    detection,
    trustedReference,
    candidateChanges,
    candidateConfigValidation,
  });
}

export interface ListMechanicalCheckPackInput {
  readonly pack: CheckPack;
  readonly source: PackSource;
  readonly configured: boolean;
}

export interface ListMechanicalChecksInput {
  readonly enabled: boolean;
  readonly trustedCommit: string;
  readonly packs: readonly ListMechanicalCheckPackInput[];
  readonly candidateConfigValidation: CandidateExecutionConfigValidationResult;
}

export interface ListedMechanicalCheckPack {
  readonly packId: string;
  readonly displayName: string;
  readonly source: PackSource;
  readonly packVersion: string;
  readonly languages: readonly string[];
  readonly configured: boolean;
  readonly defaultModes: readonly CheckMode[];
}

export interface ListMechanicalChecksResult {
  readonly enabled: boolean;
  readonly trustedCommit: string;
  readonly packs: readonly ListedMechanicalCheckPack[];
  readonly candidateConfigValidation: CandidateExecutionConfigValidationResult;
}

const MODE_RANK: Readonly<Record<CheckMode, number>> = Object.freeze({
  off: 0,
  advisory: 1,
  blocking: 2,
});

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function listMechanicalChecks(
  input: ListMechanicalChecksInput,
): ListMechanicalChecksResult {
  const packs = input.packs
    .map((item) => {
      const pack = CheckPackSchema.parse(item.pack);
      return Object.freeze({
        packId: pack.packId,
        displayName: pack.displayName,
        source: item.source,
        packVersion: pack.packVersion,
        languages: Object.freeze([...pack.languages].sort(compareText)),
        configured: item.configured,
        defaultModes: Object.freeze(
          [...new Set(pack.checks.map((check) => check.mode))].sort(
            (left, right) => MODE_RANK[left] - MODE_RANK[right],
          ),
        ),
      });
    })
    .sort(
      (left, right) =>
        compareText(left.packId, right.packId) ||
        compareText(left.source, right.source),
    );
  return Object.freeze({
    enabled: input.enabled,
    trustedCommit: input.trustedCommit,
    packs: Object.freeze(packs),
    candidateConfigValidation: input.candidateConfigValidation,
  });
}
