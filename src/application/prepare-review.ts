import {
  resolveMechanicalCheckPlan,
  type MechanicalCheckPlan,
  type MechanicalCheckResolutionInput,
  type ResolutionOverride,
  type ResolutionPack,
} from "../domain/mechanical-check-plan.js";
import { summarizeMechanicalCheckExecution } from "../domain/mechanical-check-result.js";
import { DomainError } from "../domain/errors.js";
import {
  computeSnapshotHash,
  type JsonValue,
} from "../domain/snapshot-hash.js";
import {
  ChangeSetSchema,
  CheckDefinitionSchema,
  CodeIntelligenceSnapshotSchema,
  MechanicalCheckSnapshotSchema,
  MechanicalSourceReferenceSchema,
  PolicyBundleSchema,
  ReviewBundleSchema,
  ReviewBundleV1_1Schema,
  ReviewRequestSchema,
  ReviewWarningSchema,
  TrustedExecutionConfigProvenanceSchema,
  type CheckPack,
  type CheckPackReference,
  type ChangedFile,
  type ChangedSymbol,
  type ChangeSet,
  type CodeIntelligenceSnapshot,
  type EvidenceConfig,
  type ImpactedSymbol,
  type MechanicalCheckSnapshot,
  type MechanicalChecksConfig,
  type PolicyBundle,
  type ReviewPolicy,
  type ReviewRequest,
  type ReviewWarning,
  type StoredReviewBundle,
} from "../protocol/index.js";
import {
  repositoryNativeResolutionPacks,
  type DetectMechanicalChecksInput,
  type MechanicalCheckDetectionResult,
} from "./detect-mechanical-checks.js";
import type {
  BuiltinPackRegistry,
  ChangeProvider,
  CheckPackLoader,
  Clock,
  CodeIntelligenceProviderSelector,
  MechanicalChecksConfigLoader,
  PolicyLoader,
  PolicyMatcher,
  ReviewScopeInput,
  ReviewSnapshotVerifier,
  ReviewStore,
  TrustedEvidenceConfigLoader,
  TrustedExecutionConfigRef,
  TrustedExecutionConfigSource,
} from "./ports.js";
import type {
  MechanicalPreflightOutput,
  RunPreflightChecksInput,
} from "./run-preflight-checks.js";
import type { CandidateExecutionConfigValidationResult } from "./validate-candidate-execution-config.js";

const TOOL_VERSION = "0.1.0";
const FORBIDDEN_AUTHOR_CONTEXT_KEYS: ReadonlySet<string> = new Set([
  "transcript",
  "authorReasoning",
  "chainOfThought",
  "authorSelfAssessment",
  "authorIdentity",
]);

export interface PrepareReviewMechanicalDependencies {
  readonly trustedExecutionConfigSource: TrustedExecutionConfigSource;
  readonly checksConfigLoader: MechanicalChecksConfigLoader;
  readonly trustedEvidenceConfigLoader: TrustedEvidenceConfigLoader;
  readonly checkPackLoader: CheckPackLoader;
  readonly builtinPackRegistry: BuiltinPackRegistry;
  readonly validateCandidateConfig: (
    input: ReviewScopeInput,
    signal: AbortSignal,
  ) => Promise<CandidateExecutionConfigValidationResult>;
  readonly detectChecks: (
    input: DetectMechanicalChecksInput,
  ) => Promise<MechanicalCheckDetectionResult>;
  readonly resolvePlan: (
    input: MechanicalCheckResolutionInput,
  ) => MechanicalCheckPlan;
  readonly runPreflight: (
    input: RunPreflightChecksInput,
    signal: AbortSignal,
  ) => Promise<MechanicalPreflightOutput>;
  readonly snapshotVerifier: ReviewSnapshotVerifier;
}

export interface PrepareReviewDependencies {
  readonly changeProvider: ChangeProvider;
  readonly providerSelector: CodeIntelligenceProviderSelector;
  readonly policyLoader: PolicyLoader;
  readonly policyMatcher: PolicyMatcher;
  readonly reviewStore: Pick<ReviewStore<StoredReviewBundle>, "createBundle">;
  readonly mechanicalChecks: PrepareReviewMechanicalDependencies;
  readonly snapshotHasher: (input: JsonValue) => Promise<string>;
  readonly reviewIdFactory: () => string;
  readonly clock: Clock;
}

export interface PrepareReviewResult {
  readonly reviewId: string;
  readonly snapshotHash: string;
  readonly provider: string;
  readonly warnings: readonly ReviewWarning[];
}

function compareStrings(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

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
        throw new Error("Snapshot material contains an undefined value.");
      }
      result[key] = toJsonValue(entry);
    }
    return result;
  }
  throw new Error("Snapshot material contains a non-JSON value.");
}

function assertNoForbiddenAuthorContext(value: unknown): void {
  if (isUnknownArray(value)) {
    for (const entry of value) {
      assertNoForbiddenAuthorContext(entry);
    }
    return;
  }
  if (!isUnknownRecord(value)) {
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_AUTHOR_CONTEXT_KEYS.has(key)) {
      throw new Error(
        `Snapshot material contains forbidden author context: ${key}.`,
      );
    }
    assertNoForbiddenAuthorContext(entry);
  }
}

function compareOptionalLines(
  left: number | undefined,
  right: number | undefined,
): number {
  if (left === right) {
    return 0;
  }
  if (left === undefined) {
    return 1;
  }
  if (right === undefined) {
    return -1;
  }
  return left - right;
}

function compareChangedFiles(left: ChangedFile, right: ChangedFile): number {
  return compareStrings(left.path, right.path);
}

function compareChangedSymbols(
  left: ChangedSymbol,
  right: ChangedSymbol,
): number {
  return (
    compareStrings(left.location.path, right.location.path) ||
    compareOptionalLines(left.location.line, right.location.line) ||
    compareStrings(left.name, right.name) ||
    compareStrings(left.symbolId, right.symbolId)
  );
}

function compareImpactedSymbols(
  left: ImpactedSymbol,
  right: ImpactedSymbol,
): number {
  return (
    compareStrings(left.location.path, right.location.path) ||
    compareStrings(left.name, right.name) ||
    compareStrings(left.symbolId, right.symbolId)
  );
}

function sortedWarningDetails(
  warning: ReviewWarning,
): readonly (readonly [string, string])[] {
  return Object.entries(warning.details ?? {}).toSorted(
    ([leftKey], [rightKey]) => compareStrings(leftKey, rightKey),
  );
}

function compareWarningDetails(
  left: ReviewWarning,
  right: ReviewWarning,
): number {
  const leftEntries = sortedWarningDetails(left);
  const rightEntries = sortedWarningDetails(right);
  const sharedLength = Math.min(leftEntries.length, rightEntries.length);

  for (let index = 0; index < sharedLength; index += 1) {
    const leftEntry = leftEntries[index];
    const rightEntry = rightEntries[index];
    if (leftEntry === undefined || rightEntry === undefined) {
      break;
    }
    const comparison =
      compareStrings(leftEntry[0], rightEntry[0]) ||
      compareStrings(leftEntry[1], rightEntry[1]);
    if (comparison !== 0) {
      return comparison;
    }
  }

  return leftEntries.length - rightEntries.length;
}

function compareWarnings(left: ReviewWarning, right: ReviewWarning): number {
  return (
    compareStrings(left.code, right.code) ||
    compareStrings(left.message, right.message) ||
    compareWarningDetails(left, right)
  );
}

function comparePolicies(left: ReviewPolicy, right: ReviewPolicy): number {
  return compareStrings(left.id, right.id);
}

function normalizeWarnings(
  warnings: readonly ReviewWarning[],
): readonly ReviewWarning[] {
  return warnings.toSorted(compareWarnings);
}

function normalizeChangeSet(changeSet: ChangeSet): ChangeSet {
  return ChangeSetSchema.parse({
    ...changeSet,
    files: changeSet.files.toSorted(compareChangedFiles),
    warnings: normalizeWarnings(changeSet.warnings),
  });
}

function normalizeCodeIntelligence(
  snapshot: CodeIntelligenceSnapshot,
): CodeIntelligenceSnapshot {
  return CodeIntelligenceSnapshotSchema.parse({
    ...snapshot,
    changedSymbols: snapshot.changedSymbols.toSorted(compareChangedSymbols),
    impactedSymbols: snapshot.impactedSymbols.toSorted(compareImpactedSymbols),
    warnings: normalizeWarnings(snapshot.warnings),
  });
}

function normalizePolicyBundle(bundle: PolicyBundle): PolicyBundle {
  return PolicyBundleSchema.parse({
    ...bundle,
    rules: bundle.rules.toSorted(comparePolicies),
  });
}

function normalizeApplicablePolicies(
  policies: readonly ReviewPolicy[],
): readonly ReviewPolicy[] {
  return PolicyBundleSchema.parse({
    schemaVersion: "1.0",
    rules: policies.toSorted(comparePolicies),
  }).rules;
}

function repositoryName(repositoryRoot: string): string {
  const normalized = repositoryRoot.replaceAll("\\", "/").replace(/\/+$/u, "");
  const name = normalized.split("/").at(-1);
  return name === undefined || name.length === 0 ? "repository" : name;
}

const CHECKS_CONFIG_PATH = ".agent-review/checks.yaml";

class RecordingTrustedExecutionConfigSource implements TrustedExecutionConfigSource {
  readonly #source: TrustedExecutionConfigSource;
  readonly #contents = new Map<string, Uint8Array | undefined>();

  public constructor(source: TrustedExecutionConfigSource) {
    this.#source = source;
  }

  public resolve(
    input: ReviewScopeInput,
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

  public contents(): readonly {
    readonly path: string;
    readonly bytes: Uint8Array;
  }[] {
    const contents: { path: string; bytes: Uint8Array }[] = [];
    for (const [path, bytes] of [...this.#contents.entries()].sort(
      ([left], [right]) => compareStrings(left, right),
    )) {
      if (bytes !== undefined) {
        contents.push({ path, bytes: new Uint8Array(bytes) });
      }
    }
    return Object.freeze(contents.map((content) => Object.freeze(content)));
  }
}

async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const input = new Uint8Array(bytes.byteLength);
  input.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", input);
  return `sha256:${Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")}`;
}

async function trustedExecutionConfigProvenance(
  reference: TrustedExecutionConfigRef,
  source: RecordingTrustedExecutionConfigSource,
): Promise<MechanicalCheckSnapshot["trustedExecutionConfig"]> {
  const contentHashes = [];
  for (const content of source.contents()) {
    contentHashes.push({
      path: content.path,
      contentHash: await sha256Bytes(content.bytes),
    });
  }
  return TrustedExecutionConfigProvenanceSchema.parse({
    commit: reference.commit,
    baselineRule: reference.baselineRule,
    contentHashes,
  });
}

function contentHashForPath(
  provenance: MechanicalCheckSnapshot["trustedExecutionConfig"],
  path: string,
): string {
  const contentHash = provenance.contentHashes.find(
    (entry) => entry.path === path,
  )?.contentHash;
  if (contentHash === undefined) {
    throw new DomainError(
      "TRUSTED_EXECUTION_CONFIG_ERROR",
      "Trusted execution configuration bytes were not recorded",
      { path, reason: "MISSING_CONTENT_HASH" },
    );
  }
  return contentHash;
}

function candidateWarnings(
  result: CandidateExecutionConfigValidationResult,
): readonly ReviewWarning[] {
  return Object.freeze(
    result.observations.map((observation) =>
      ReviewWarningSchema.parse({
        code: `CANDIDATE_EXECUTION_CONFIG_${observation.status}`,
        message:
          "Candidate execution configuration was validated but not activated.",
        details: {
          layer: observation.layer,
          status: observation.status,
          reasonCodes: observation.reasonCodes.join(","),
          ...(observation.path === undefined ? {} : { path: observation.path }),
        },
      }),
    ),
  );
}

function packReferenceIdentity(reference: CheckPackReference): string {
  return reference.source === "builtin"
    ? `builtin:${reference.id}`
    : `path:${reference.path}`;
}

interface LoadedResolutionPack {
  readonly reference: CheckPackReference;
  readonly pack: CheckPack;
}

async function loadResolutionPacks(
  config: MechanicalChecksConfig,
  source: RecordingTrustedExecutionConfigSource,
  trustedReference: TrustedExecutionConfigRef,
  dependencies: PrepareReviewMechanicalDependencies,
  signal: AbortSignal,
): Promise<readonly LoadedResolutionPack[]> {
  const loaded: LoadedResolutionPack[] = [];
  for (const reference of config.packs.toSorted((left, right) =>
    compareStrings(packReferenceIdentity(left), packReferenceIdentity(right)),
  )) {
    signal.throwIfAborted();
    if (reference.source === "builtin") {
      const pack = dependencies.builtinPackRegistry.get(reference.id);
      if (pack === undefined) {
        throw new DomainError(
          "INVALID_CHECK_PACK",
          "The trusted Mechanical Check Pack is invalid",
          { reason: "UNKNOWN_BUILTIN_PACK", packId: reference.id },
        );
      }
      loaded.push(Object.freeze({ reference, pack }));
      continue;
    }
    loaded.push(
      Object.freeze({
        reference,
        pack: await dependencies.checkPackLoader.load(
          source,
          trustedReference,
          reference,
          signal,
        ),
      }),
    );
  }
  return Object.freeze(loaded);
}

async function resolutionPacks(
  loaded: readonly LoadedResolutionPack[],
  trustedProvenance: MechanicalCheckSnapshot["trustedExecutionConfig"],
): Promise<readonly ResolutionPack[]> {
  const packs: ResolutionPack[] = [];
  for (const item of loaded) {
    const source = MechanicalSourceReferenceSchema.parse(
      item.reference.source === "builtin"
        ? {
            source: "BUILTIN",
            packId: item.pack.packId,
            packVersion: item.pack.packVersion,
            contentHash: await computeSnapshotHash(toJsonValue(item.pack)),
          }
        : {
            source: "TEAM",
            packId: item.pack.packId,
            packVersion: item.pack.packVersion,
            contentHash: contentHashForPath(
              trustedProvenance,
              item.reference.path,
            ),
            sourcePath: item.reference.path,
          },
    );
    packs.push(Object.freeze({ pack: item.pack, source }));
  }
  return Object.freeze(packs);
}

function resolutionOverrides(
  config: MechanicalChecksConfig,
  trustedProvenance: MechanicalCheckSnapshot["trustedExecutionConfig"],
): readonly ResolutionOverride[] {
  if (config.overrides.length === 0) {
    return Object.freeze([]);
  }
  const source = MechanicalSourceReferenceSchema.parse({
    source: "TEAM",
    packId: "team-overrides",
    packVersion: config.schemaVersion,
    contentHash: contentHashForPath(trustedProvenance, CHECKS_CONFIG_PATH),
    sourcePath: CHECKS_CONFIG_PATH,
  });
  return Object.freeze(
    config.overrides.map((override) => Object.freeze({ override, source })),
  );
}

function detectionDefinition(
  entry: MechanicalCheckPlan["entries"][number],
): CheckPack["checks"][number] {
  return CheckDefinitionSchema.parse({
    checkId: entry.checkId,
    displayName: entry.displayName,
    ...(entry.description === undefined
      ? {}
      : { description: entry.description }),
    ...(entry.capability === undefined ? {} : { capability: entry.capability }),
    language: entry.language,
    applicability: entry.applicability,
    commandId: entry.commandId,
    mode: entry.mode,
    required: entry.required,
    roles: entry.roles,
    parser: entry.parser,
    ...(entry.replaces === undefined ? {} : { replaces: entry.replaces }),
  });
}

export async function prepareReview(
  request: ReviewRequest,
  dependencies: PrepareReviewDependencies,
  signal: AbortSignal,
): Promise<PrepareReviewResult> {
  signal.throwIfAborted();
  const parsedRequest = ReviewRequestSchema.parse(request);
  const collectedChanges = await dependencies.changeProvider.collect(
    parsedRequest,
    signal,
  );
  const changeSet = normalizeChangeSet(collectedChanges);

  signal.throwIfAborted();
  const trustedSource = new RecordingTrustedExecutionConfigSource(
    dependencies.mechanicalChecks.trustedExecutionConfigSource,
  );
  const trustedReference = await trustedSource.resolve(
    { repositoryRoot: parsedRequest.repositoryRoot, changeSet },
    signal,
  );
  const checksConfig =
    await dependencies.mechanicalChecks.checksConfigLoader.load(
      trustedSource,
      trustedReference,
      signal,
    );
  const checksEnabled = checksConfig?.enabled === true;
  let trustedEvidenceConfig: EvidenceConfig | undefined;
  let loadedPacks: readonly LoadedResolutionPack[] = Object.freeze([]);
  let trustedProvenance:
    MechanicalCheckSnapshot["trustedExecutionConfig"] | undefined;
  if (checksEnabled) {
    trustedEvidenceConfig =
      await dependencies.mechanicalChecks.trustedEvidenceConfigLoader.load(
        trustedSource,
        trustedReference,
        signal,
      );
    loadedPacks = await loadResolutionPacks(
      checksConfig,
      trustedSource,
      trustedReference,
      dependencies.mechanicalChecks,
      signal,
    );
    trustedProvenance = await trustedExecutionConfigProvenance(
      trustedReference,
      trustedSource,
    );
  }

  signal.throwIfAborted();
  const candidateValidation =
    await dependencies.mechanicalChecks.validateCandidateConfig(
      { repositoryRoot: parsedRequest.repositoryRoot, changeSet },
      signal,
    );
  const candidateConfigWarnings = candidateWarnings(candidateValidation);

  signal.throwIfAborted();
  const selectedIntelligence = await dependencies.providerSelector.select(
    parsedRequest,
    changeSet,
    signal,
  );
  const codeIntelligence = normalizeCodeIntelligence(selectedIntelligence);

  signal.throwIfAborted();
  const loadedPolicies = await dependencies.policyLoader.load(
    parsedRequest.repositoryRoot,
  );
  const policyBundle = normalizePolicyBundle(loadedPolicies);
  signal.throwIfAborted();
  const matchedPolicies = dependencies.policyMatcher.match(
    policyBundle,
    changeSet.files.map((file) => file.path),
  );
  const applicablePolicies = normalizeApplicablePolicies(matchedPolicies);

  const policyContentHash = await computeSnapshotHash(policyBundle);
  signal.throwIfAborted();
  const warnings = normalizeWarnings([
    ...changeSet.warnings,
    ...codeIntelligence.warnings,
    ...candidateConfigWarnings,
  ]);
  const repository = {
    vcs: "git" as const,
    name: repositoryName(parsedRequest.repositoryRoot),
    ...(changeSet.baseCommit === undefined
      ? {}
      : { baseCommit: changeSet.baseCommit }),
    ...(changeSet.headCommit === undefined
      ? {}
      : { headCommit: changeSet.headCommit }),
  };
  const requestContext = {
    ...(parsedRequest.requirement === undefined
      ? {}
      : { requirement: parsedRequest.requirement }),
    acceptanceCriteria: parsedRequest.acceptanceCriteria,
    ...(parsedRequest.changeDescription === undefined
      ? {}
      : { changeDescription: parsedRequest.changeDescription }),
    issueReferences: parsedRequest.issueReferences,
  };
  const provenance = {
    changeProvider: "git",
    codeIntelligenceProvider: codeIntelligence.provider,
    ...(codeIntelligence.providerVersion === undefined
      ? {}
      : {
          codeIntelligenceProviderVersion: codeIntelligence.providerVersion,
        }),
    ...(codeIntelligence.graphRevision === undefined
      ? {}
      : { codeIntelligenceRevision: codeIntelligence.graphRevision }),
    policyContentHash,
    toolVersion: TOOL_VERSION,
  };
  const reviewId = dependencies.reviewIdFactory();
  let mechanicalChecks: MechanicalCheckSnapshot | undefined;
  let preflightEvidence: StoredReviewBundle["preflightEvidence"] =
    Object.freeze([]);
  if (
    checksEnabled &&
    trustedEvidenceConfig !== undefined &&
    trustedProvenance !== undefined
  ) {
    const packs = await resolutionPacks(loadedPacks, trustedProvenance);
    const overrides = resolutionOverrides(checksConfig, trustedProvenance);
    const provisionalPlan = resolveMechanicalCheckPlan({
      packs,
      overrides,
      states: Object.freeze({}),
      trustedExecutionConfig: trustedProvenance,
    });
    const detection = await dependencies.mechanicalChecks.detectChecks({
      repositoryRoot: parsedRequest.repositoryRoot,
      changedPaths: changeSet.files.map((file) => file.path),
      trustedChecks: provisionalPlan.entries.map(detectionDefinition),
      trustedEvidenceConfig,
    });
    const nativePacks = repositoryNativeResolutionPacks(
      packs,
      detection.detection,
    );
    const plan = dependencies.mechanicalChecks.resolvePlan({
      packs: [...packs, ...nativePacks],
      overrides,
      states: detection.states,
      trustedExecutionConfig: trustedProvenance,
    });
    const preflight = await dependencies.mechanicalChecks.runPreflight(
      {
        reviewId,
        plan,
        trustedEvidenceConfig,
        repositoryRoot: parsedRequest.repositoryRoot,
      },
      signal,
    );
    signal.throwIfAborted();
    preflightEvidence = preflight.evidence;
    const executionSummary = summarizeMechanicalCheckExecution(
      plan.entries,
      preflight.results,
    );
    const mechanicalWarnings =
      executionSummary.executed === 0
        ? [
            ReviewWarningSchema.parse({
              code: "NO_EXECUTED_MECHANICAL_CHECKS",
              message:
                "Mechanical Checks were enabled, but no check executed; inspect applicability and command availability.",
              details: Object.fromEntries(
                Object.entries(executionSummary).map(([key, value]) => [
                  key,
                  String(value),
                ]),
              ),
            }),
          ]
        : [];
    mechanicalChecks = MechanicalCheckSnapshotSchema.parse({
      schemaVersion: "1.0",
      plan: plan.entries,
      results: preflight.results,
      gate: preflight.gate,
      trustedExecutionConfig: plan.trustedExecutionConfig,
      candidateConfigWarnings,
      warnings: mechanicalWarnings,
    });
  }

  signal.throwIfAborted();
  const snapshotMatches =
    await dependencies.mechanicalChecks.snapshotVerifier.verify(
      {
        request: parsedRequest,
        changeSet,
        trustedExecutionConfig: trustedReference,
      },
      signal,
    );
  if (!snapshotMatches) {
    throw new DomainError(
      "WORKSPACE_CHANGED_DURING_PREFLIGHT",
      "The reviewed workspace changed during Mechanical Check preflight.",
    );
  }

  const snapshotMaterial =
    mechanicalChecks === undefined
      ? {
          schemaVersion: "1.0" as const,
          repository,
          requestContext,
          changeSet,
          codeIntelligence,
          applicablePolicies,
          preflightEvidence: [],
          warnings,
          provenance,
        }
      : {
          schemaVersion: "1.1" as const,
          repository,
          requestContext,
          changeSet,
          codeIntelligence,
          applicablePolicies,
          preflightEvidence,
          warnings,
          provenance,
          mechanicalChecks,
        };
  assertNoForbiddenAuthorContext(snapshotMaterial);
  const snapshotHash = await dependencies.snapshotHasher(
    toJsonValue(snapshotMaterial),
  );
  signal.throwIfAborted();

  const bundle: StoredReviewBundle =
    mechanicalChecks === undefined
      ? ReviewBundleSchema.parse({
          ...snapshotMaterial,
          reviewId,
          createdAt: dependencies.clock.now().toISOString(),
          snapshotHash,
        })
      : ReviewBundleV1_1Schema.parse({
          ...snapshotMaterial,
          reviewId,
          createdAt: dependencies.clock.now().toISOString(),
          snapshotHash,
        });
  await dependencies.reviewStore.createBundle(bundle);

  return Object.freeze({
    reviewId: bundle.reviewId,
    snapshotHash: bundle.snapshotHash,
    provider: bundle.codeIntelligence.provider,
    warnings: bundle.warnings,
  });
}
