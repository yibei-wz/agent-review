import type { MechanicalCheckParser } from "./mechanical-check-parser.js";
import type { CandidateExecutionConfigChange } from "./validate-candidate-execution-config.js";
import type {
  ChangeSet,
  CheckPack,
  CheckPackReference,
  CodeIntelligenceSnapshot,
  Evidence,
  EvidenceCommand,
  EvidenceCommandDefinition,
  EvidenceConfig,
  Finding,
  MechanicalCheckSnapshot,
  MechanicalChecksConfig,
  PolicyBundle,
  ReviewBundle,
  ReviewPolicy,
  ReviewReport,
  ReviewRequest,
  StoredReviewBundle,
  StoredReviewReport,
} from "../protocol/index.js";

export interface ReviewScopeInput {
  readonly repositoryRoot: string;
  readonly changeSet: ChangeSet;
}

export interface TrustedExecutionConfigRef {
  readonly repositoryRoot: string;
  readonly commit: string;
  readonly baselineRule: MechanicalCheckSnapshot["trustedExecutionConfig"]["baselineRule"];
}

export interface CheckPackSummary {
  readonly packId: string;
  readonly displayName: string;
  readonly packVersion: string;
  readonly languages: readonly string[];
}

export interface TrustedExecutionConfigSource {
  resolve(
    input: ReviewScopeInput,
    signal: AbortSignal,
  ): Promise<TrustedExecutionConfigRef>;
  read(
    reference: TrustedExecutionConfigRef,
    repositoryRelativePath: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | undefined>;
}

export interface WorkingTreeHeadSource {
  resolveWorkingTreeHead(
    repositoryRoot: string,
    signal: AbortSignal,
  ): Promise<TrustedExecutionConfigRef>;
}

export interface CandidateExecutionConfigChangeSource {
  readCandidateExecutionConfigChanges(
    input: ReviewScopeInput,
    signal: AbortSignal,
  ): Promise<readonly CandidateExecutionConfigChange[]>;
}

export interface TrustedConfigContent {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface TrustedExecutionConfigProvenanceBuilder {
  build(
    reference: TrustedExecutionConfigRef,
    contents: readonly TrustedConfigContent[],
  ): Promise<MechanicalCheckSnapshot["trustedExecutionConfig"]>;
}

export interface MechanicalChecksConfigLoader {
  load(
    source: TrustedExecutionConfigSource,
    reference: TrustedExecutionConfigRef,
    signal: AbortSignal,
  ): Promise<MechanicalChecksConfig | undefined>;
}

export interface TrustedEvidenceConfigLoader {
  load(
    source: TrustedExecutionConfigSource,
    reference: TrustedExecutionConfigRef,
    signal: AbortSignal,
  ): Promise<EvidenceConfig>;
}

export interface CheckPackLoader {
  load(
    source: TrustedExecutionConfigSource,
    configReference: TrustedExecutionConfigRef,
    reference: CheckPackReference,
    signal: AbortSignal,
  ): Promise<CheckPack>;
}

export interface BuiltinPackRegistry {
  list(): readonly CheckPackSummary[];
  get(packId: string): CheckPack | undefined;
}

export interface CommandTemplateProvider {
  get(commandId: string): EvidenceCommandDefinition | undefined;
}

export interface CheckConfigurationWriteInput {
  readonly repositoryRoot: string;
  readonly packId: string;
  readonly commands: readonly EvidenceCommandDefinition[];
}

export interface CheckConfigurationFileResult {
  readonly path: ".agent-review/config.yaml" | ".agent-review/checks.yaml";
  readonly status: "created" | "preserved" | "updated";
}

export interface CheckConfigurationWriteResult {
  readonly files: readonly CheckConfigurationFileResult[];
}

export interface CheckConfigurationWriter {
  write(
    input: CheckConfigurationWriteInput,
  ): Promise<CheckConfigurationWriteResult>;
}

export interface CheckConfigurationBatchWriteInput {
  readonly repositoryRoot: string;
  readonly packIds: readonly string[];
  readonly commands: readonly EvidenceCommandDefinition[];
}

export interface CheckConfigurationBatchWriter {
  planAll(
    input: CheckConfigurationBatchWriteInput,
  ): Promise<CheckConfigurationWriteResult>;
  writeAll(
    input: CheckConfigurationBatchWriteInput,
  ): Promise<CheckConfigurationWriteResult>;
}

export interface CodexSetupFileResult {
  readonly path: string;
  readonly status: "created" | "preserved" | "updated";
}

export interface CodexSetupInstallationResult {
  readonly files: readonly CodexSetupFileResult[];
}

export interface CodexSetupInstaller {
  plan(repositoryRoot: string): Promise<CodexSetupInstallationResult>;
  install(repositoryRoot: string): Promise<CodexSetupInstallationResult>;
}

export type MechanicalDetectionFactSource =
  | "TRUSTED_EXECUTION_CONFIG"
  | "CANDIDATE_APPLICABILITY"
  | "CANDIDATE_CONFIG_VALIDATION";

export type RepositoryMarkerKind =
  | "package-json"
  | "tsconfig"
  | "javascript-lockfile"
  | "eslint-config"
  | "maven-pom"
  | "gradle-build"
  | "maven-wrapper"
  | "gradle-wrapper"
  | "checkstyle-config"
  | "pmd-config"
  | "spotbugs-config"
  | "archunit-config";

export interface RepositoryMarkerFact {
  readonly source: "CANDIDATE_APPLICABILITY";
  readonly kind: RepositoryMarkerKind;
  readonly path: string;
}

export interface RepositoryNativeCapabilityCandidate {
  readonly source: "CANDIDATE_APPLICABILITY";
  readonly capability: string;
  readonly language: string;
  readonly markerPaths: readonly string[];
}

export interface RepositoryDetectionInput {
  readonly repositoryRoot: string;
  readonly changedPaths: readonly string[];
}

export interface RepositoryDetection {
  readonly source: "CANDIDATE_APPLICABILITY";
  readonly languages: readonly string[];
  readonly repositoryPaths: readonly string[];
  readonly markers: readonly RepositoryMarkerFact[];
  readonly nativeCapabilities: readonly RepositoryNativeCapabilityCandidate[];
}

export type RepositoryManifestKind =
  | "package-json"
  | "tsconfig-json"
  | "maven-pom"
  | "gradle-build"
  | "javascript-config-marker"
  | "file-marker";

export interface RepositoryManifestFacts {
  readonly path: string;
  readonly kind: RepositoryManifestKind;
  readonly declarations: readonly string[];
}

export interface RepositoryCheckDetector {
  detect(input: RepositoryDetectionInput): Promise<RepositoryDetection>;
}

export interface LocalExecutableResolver {
  resolve(
    executable: string,
    repositoryRoot: string,
  ): Promise<string | undefined>;
}

export interface RepositoryManifestReader {
  readFacts(
    repositoryRoot: string,
    manifestPath: string,
  ): Promise<RepositoryManifestFacts>;
}

export interface ChangeProvider {
  collect(request: ReviewRequest, signal: AbortSignal): Promise<ChangeSet>;
}

export interface ReviewSnapshotVerificationInput {
  readonly request: ReviewRequest;
  readonly changeSet: ChangeSet;
  readonly trustedExecutionConfig: TrustedExecutionConfigRef;
}

export interface ReviewSnapshotVerifier {
  verify(
    input: ReviewSnapshotVerificationInput,
    signal: AbortSignal,
  ): Promise<boolean>;
}

export interface CodeIntelligenceProvider {
  readonly id: string;
  available(repositoryRoot: string, signal: AbortSignal): Promise<boolean>;
  analyze(
    changeSet: ChangeSet,
    signal: AbortSignal,
  ): Promise<CodeIntelligenceSnapshot>;
}

export interface CodeIntelligenceProviderSelector {
  select(
    request: ReviewRequest,
    changeSet: ChangeSet,
    signal: AbortSignal,
  ): Promise<CodeIntelligenceSnapshot>;
}

export interface PolicyLoader {
  load(repositoryRoot: string): Promise<PolicyBundle>;
}

export interface PolicyMatcher {
  match(
    bundle: PolicyBundle,
    changedPaths: readonly string[],
  ): readonly ReviewPolicy[];
}

export interface EvidenceConfigLoader {
  load(repositoryRoot: string): Promise<EvidenceConfig>;
}

export interface EvidenceCommandRunner {
  run(
    command: EvidenceCommand,
    repositoryRoot: string,
    signal: AbortSignal,
  ): Promise<Evidence>;
}

export interface MechanicalCheckParserRegistry {
  get(parserId: string): MechanicalCheckParser | undefined;
}

export interface MechanicalArtifact {
  readonly path: string;
  readonly content: string;
  readonly byteLength: number;
}

export interface MechanicalArtifactReadInput {
  readonly repositoryRoot: string;
  readonly outputFiles: readonly string[];
}

export interface MechanicalArtifactReader {
  read(
    input: MechanicalArtifactReadInput,
    signal: AbortSignal,
  ): Promise<readonly MechanicalArtifact[]>;
}

export interface ReviewStore<
  TBundle extends StoredReviewBundle = ReviewBundle,
> {
  createBundle(bundle: TBundle): Promise<void>;
  getBundle(reviewId: string): Promise<TBundle>;
  saveFindings(reviewId: string, findings: readonly Finding[]): Promise<void>;
  getFindings(reviewId: string): Promise<readonly Finding[]>;
  saveEvidence(reviewId: string, evidence: readonly Evidence[]): Promise<void>;
  getEvidence(reviewId: string): Promise<readonly Evidence[]>;
  saveReport(
    reviewId: string,
    report: TBundle extends ReviewBundle ? ReviewReport : StoredReviewReport,
    markdown: string,
  ): Promise<void>;
  getReport(reviewId: string): Promise<{
    report: TBundle extends ReviewBundle ? ReviewReport : StoredReviewReport;
    markdown: string;
  }>;
}

export interface Clock {
  now(): Date;
}
