import { realpath } from "node:fs/promises";

import { execa } from "execa";

import { BasicCodeIntelligenceProvider } from "./adapters/code-intelligence/basic-provider.js";
import { CrgMcpClient } from "./adapters/code-intelligence/crg-mcp-client.js";
import { CrgCodeIntelligenceProvider } from "./adapters/code-intelligence/crg-provider.js";
import { selectCodeIntelligenceProvider } from "./adapters/code-intelligence/provider-selector.js";
import { SafeCommandRunner } from "./adapters/evidence/safe-command-runner.js";
import { YamlEvidenceConfigLoader } from "./adapters/evidence/yaml-evidence-config-loader.js";
import { LocalGitChangeProvider } from "./adapters/git/local-git-change-provider.js";
import { LocalGitSnapshotVerifier } from "./adapters/git/local-git-snapshot-verifier.js";
import {
  loadPackagedBuiltinPacks,
  StaticBuiltinPackRegistry,
} from "./adapters/mechanical-checks/builtin-pack-registry.js";
import {
  loadPackagedCommandTemplates,
  RepositoryCommandTemplateProvider,
  StaticCommandTemplateProvider,
} from "./adapters/mechanical-checks/command-template-loader.js";
import { AtomicCheckConfigWriter } from "./adapters/mechanical-checks/atomic-check-config-writer.js";
import { FileSystemCodexSetupInstaller } from "./adapters/setup/codex-setup-installer.js";
import {
  buildTrustedExecutionConfigProvenance,
  GitTrustedExecutionConfigSource,
} from "./adapters/mechanical-checks/git-trusted-execution-config-source.js";
import { FileSystemLocalExecutableResolver } from "./adapters/mechanical-checks/local-executable-resolver.js";
import { createMechanicalCheckParserRegistry } from "./adapters/mechanical-checks/parser-registry.js";
import { FileSystemRepositoryCheckDetector } from "./adapters/mechanical-checks/repository-detector.js";
import {
  FileSystemRepositoryManifestReader,
  YamlCandidateConfigDocumentParser,
} from "./adapters/mechanical-checks/repository-manifest-reader.js";
import { TrustedEvidenceConfigLoaderAdapter } from "./adapters/mechanical-checks/trusted-evidence-config-loader.js";
import { YamlCheckPackLoader } from "./adapters/mechanical-checks/yaml-check-pack-loader.js";
import { YamlChecksConfigLoader } from "./adapters/mechanical-checks/yaml-checks-config-loader.js";
import { GlobPolicyMatcher } from "./adapters/policy/glob-policy-matcher.js";
import { YamlPolicyLoader } from "./adapters/policy/yaml-policy-loader.js";
import { FileReviewStore } from "./adapters/storage/file-review-store.js";
import { finalizeReview } from "./application/finalize-review.js";
import { detectMechanicalChecks } from "./application/detect-mechanical-checks.js";
import {
  explainMechanicalCheck,
  type ExplainMechanicalCheckResult,
} from "./application/explain-mechanical-check.js";
import { getReviewReport } from "./application/get-review-report.js";
import { getRoleContext } from "./application/get-role-context.js";
import {
  initializeCheckPack,
  type InitializeCheckPackResult,
} from "./application/initialize-check-pack.js";
import {
  inspectMechanicalChecks,
  listMechanicalChecks,
  type ListMechanicalChecksResult,
  type MechanicalChecksInspection,
} from "./application/list-mechanical-checks.js";
import type { CodeIntelligenceProviderSelector } from "./application/ports.js";
import { prepareReview } from "./application/prepare-review.js";
import { runEvidenceChecks } from "./application/run-evidence-checks.js";
import { runPreflightChecks } from "./application/run-preflight-checks.js";
import {
  runMechanicalChecks,
  type RunMechanicalChecksResult,
} from "./application/run-mechanical-checks.js";
import { submitFindings } from "./application/submit-findings.js";
import {
  setupCodexRepository,
  type SetupCodexRepositoryResult,
} from "./application/setup-codex-repository.js";
import { validateCandidateExecutionConfig } from "./application/validate-candidate-execution-config.js";
import {
  validateMechanicalChecks,
  type ValidateMechanicalChecksResult,
} from "./application/validate-mechanical-checks.js";
import { resolveMechanicalCheckPlan } from "./domain/mechanical-check-plan.js";
import { DomainError } from "./domain/errors.js";
import { createReviewId } from "./domain/ids.js";
import { computeSnapshotHash } from "./domain/snapshot-hash.js";
import type { ReviewMcpApplication } from "./mcp/tools.js";
import type { ReviewRequest } from "./protocol/index.js";
import { buildReviewReport } from "./report/report-builder.js";
import { renderMarkdownReport } from "./report/markdown-renderer.js";

export interface DoctorCheck {
  readonly id:
    | "node-version"
    | "git-available"
    | "git-repository"
    | "crg-installed"
    | "crg-mcp"
    | "config"
    | "policy";
  readonly ok: boolean;
  readonly summary: string;
}

export interface DoctorResult {
  readonly checks: readonly DoctorCheck[];
  readonly ok: boolean;
}

export interface AgentReviewApplication extends ReviewMcpApplication {
  readonly doctor: (signal: AbortSignal) => Promise<DoctorResult>;
  readonly listMechanicalChecks: (
    signal: AbortSignal,
  ) => Promise<ListMechanicalChecksResult>;
  readonly detectMechanicalChecks: (
    signal: AbortSignal,
  ) => Promise<MechanicalChecksDetectionResult>;
  readonly explainMechanicalCheck: (
    checkId: string,
    signal: AbortSignal,
  ) => Promise<ExplainMechanicalCheckResult>;
  readonly validateMechanicalChecks: (
    signal: AbortSignal,
  ) => Promise<ValidateMechanicalChecksResult>;
  readonly runMechanicalChecks: (
    signal: AbortSignal,
  ) => Promise<RunMechanicalChecksResult>;
  readonly initializeCheckPack: (
    packId: string,
  ) => Promise<InitializeCheckPackResult>;
  readonly setupCodexRepository: (
    apply: boolean,
  ) => Promise<SetupCodexRepositoryResult>;
  readonly reportPath: (reviewId: string) => string;
}

export interface MechanicalChecksDetectionResult {
  readonly trustedCommit: string;
  readonly detection: Awaited<
    ReturnType<typeof detectMechanicalChecks>
  >["detection"];
  readonly checks: Awaited<ReturnType<typeof detectMechanicalChecks>>["checks"];
  readonly states: Awaited<ReturnType<typeof detectMechanicalChecks>>["states"];
  readonly summary: Awaited<
    ReturnType<typeof detectMechanicalChecks>
  >["summary"];
  readonly candidateConfigValidation: Awaited<
    ReturnType<typeof validateCandidateExecutionConfig>
  >;
}

const PROCESS_CHECK_TIMEOUT_MS = 5_000;
const PROCESS_CHECK_OUTPUT_LIMIT_BYTES = 64 * 1024;

async function executableSucceeds(
  command: string,
  args: readonly string[],
  repositoryRoot: string,
  signal: AbortSignal,
): Promise<boolean> {
  signal.throwIfAborted();
  try {
    const result = await execa(command, [...args], {
      cancelSignal: signal,
      cwd: repositoryRoot,
      maxBuffer: PROCESS_CHECK_OUTPUT_LIMIT_BYTES,
      reject: false,
      shell: false,
      timeout: PROCESS_CHECK_TIMEOUT_MS,
    });
    if (result.isCanceled && signal.aborted) {
      signal.throwIfAborted();
    }
    return !result.failed && !result.isMaxBuffer;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

async function configurationLoads(
  operation: () => Promise<unknown>,
): Promise<boolean> {
  try {
    await operation();
    return true;
  } catch {
    return false;
  }
}

function nodeVersionSupported(): boolean {
  const major = Number.parseInt(process.versions.node.split(".")[0] ?? "", 10);
  return Number.isSafeInteger(major) && major >= 24 && major < 27;
}

function check(
  id: DoctorCheck["id"],
  ok: boolean,
  success: string,
  failure: string,
): DoctorCheck {
  return Object.freeze({ id, ok, summary: ok ? success : failure });
}

async function assertConfiguredRepository(
  configuredRoot: string,
  requestedRoot: string,
): Promise<void> {
  try {
    const [configured, requested] = await Promise.all([
      realpath(configuredRoot),
      realpath(requestedRoot),
    ]);
    if (configured !== requested) {
      throw new DomainError(
        "INVALID_REVIEW_PATH",
        "The review request targets a different repository.",
      );
    }
  } catch (error: unknown) {
    if (error instanceof DomainError) {
      throw error;
    }
    throw new DomainError(
      "INVALID_REVIEW_PATH",
      "The configured repository path is invalid.",
    );
  }
}

export interface AgentReviewApplicationOptions {
  readonly builtinPacks?: readonly unknown[];
  readonly commandTemplates?: readonly unknown[];
}

export function createAgentReviewApplication(
  repositoryRoot: string,
  options: AgentReviewApplicationOptions = {},
): AgentReviewApplication {
  const store = new FileReviewStore(repositoryRoot);
  const changeProvider = new LocalGitChangeProvider();
  const basicProvider = new BasicCodeIntelligenceProvider();
  const crgClient = new CrgMcpClient();
  const crgProvider = new CrgCodeIntelligenceProvider(
    repositoryRoot,
    crgClient,
  );
  const policyLoader = new YamlPolicyLoader();
  const policyMatcher = new GlobPolicyMatcher();
  const evidenceConfigLoader = new YamlEvidenceConfigLoader();
  const evidenceCommandRunner = new SafeCommandRunner();
  const trustedExecutionConfigSource = new GitTrustedExecutionConfigSource();
  const checksConfigLoader = new YamlChecksConfigLoader();
  const trustedEvidenceConfigLoader = new TrustedEvidenceConfigLoaderAdapter();
  const checkPackLoader = new YamlCheckPackLoader();
  const builtinPackRegistry = new StaticBuiltinPackRegistry(
    options.builtinPacks ?? loadPackagedBuiltinPacks(),
  );
  const manifestReader = new FileSystemRepositoryManifestReader();
  const repositoryDetector = new FileSystemRepositoryCheckDetector(
    manifestReader,
  );
  const executableResolver = new FileSystemLocalExecutableResolver();
  const parserRegistry = createMechanicalCheckParserRegistry({
    repositoryRoot,
    environment: process.env,
  });
  const candidateDocumentParser = new YamlCandidateConfigDocumentParser();
  const snapshotVerifier = new LocalGitSnapshotVerifier(changeProvider);
  const checkConfigurationWriter = new AtomicCheckConfigWriter();
  const codexSetupInstaller = new FileSystemCodexSetupInstaller();
  const packagedCommandTemplateProvider =
    options.commandTemplates === undefined
      ? new RepositoryCommandTemplateProvider(
          loadPackagedCommandTemplates(),
          repositoryRoot,
        )
      : new StaticCommandTemplateProvider(options.commandTemplates);
  const providerSelector: CodeIntelligenceProviderSelector = {
    select(request, changeSet, signal) {
      return selectCodeIntelligenceProvider(
        {
          requestedProvider: request.provider,
          repositoryRoot: request.repositoryRoot,
          changeSet,
          basicProvider,
          crgProvider,
        },
        signal,
      );
    },
  };

  function inspectForCli(
    signal: AbortSignal,
    includeRepositoryDetection: boolean,
  ): Promise<MechanicalChecksInspection> {
    return inspectMechanicalChecks(
      { repositoryRoot, includeRepositoryDetection },
      {
        changeProvider,
        trustedExecutionConfigSource,
        workingTreeHeadSource: trustedExecutionConfigSource,
        checksConfigLoader,
        trustedEvidenceConfigLoader,
        checkPackLoader,
        builtinPackRegistry,
        candidateChangeSource: snapshotVerifier,
        candidateDocumentParser,
        repositoryDetector,
        executableResolver,
        provenanceBuilder: {
          build: buildTrustedExecutionConfigProvenance,
        },
        snapshotHasher: computeSnapshotHash,
      },
      signal,
    );
  }

  async function prepare(
    request: ReviewRequest,
    signal: AbortSignal,
  ): ReturnType<ReviewMcpApplication["prepareReview"]> {
    await assertConfiguredRepository(repositoryRoot, request.repositoryRoot);
    return prepareReview(
      request,
      {
        changeProvider,
        providerSelector,
        policyLoader,
        policyMatcher,
        reviewStore: store,
        mechanicalChecks: {
          trustedExecutionConfigSource,
          checksConfigLoader,
          trustedEvidenceConfigLoader,
          checkPackLoader,
          builtinPackRegistry,
          async validateCandidateConfig(input, candidateSignal) {
            return validateCandidateExecutionConfig(
              {
                changes:
                  await snapshotVerifier.readCandidateExecutionConfigChanges(
                    input,
                    candidateSignal,
                  ),
              },
              { documentParser: candidateDocumentParser },
            );
          },
          detectChecks: (input) =>
            detectMechanicalChecks(input, {
              detector: repositoryDetector,
              executableResolver,
            }),
          resolvePlan: resolveMechanicalCheckPlan,
          runPreflight: (input, preflightSignal) =>
            runPreflightChecks(
              input,
              { commandRunner: evidenceCommandRunner, parserRegistry },
              preflightSignal,
            ),
          snapshotVerifier,
        },
        snapshotHasher: computeSnapshotHash,
        reviewIdFactory: createReviewId,
        clock: { now: () => new Date() },
      },
      signal,
    );
  }

  async function doctor(signal: AbortSignal): Promise<DoctorResult> {
    const gitAvailable = await executableSucceeds(
      "git",
      ["--version"],
      repositoryRoot,
      signal,
    );
    const gitRepository =
      gitAvailable &&
      (await executableSucceeds(
        "git",
        ["rev-parse", "--is-inside-work-tree"],
        repositoryRoot,
        signal,
      ));
    const crgInstalled = await executableSucceeds(
      "code-review-graph",
      ["--version"],
      repositoryRoot,
      signal,
    );
    const crgMcp =
      crgInstalled && (await crgClient.available(repositoryRoot, signal));
    const configValid = await configurationLoads(() =>
      evidenceConfigLoader.load(repositoryRoot),
    );
    const policyValid = await configurationLoads(() =>
      policyLoader.load(repositoryRoot),
    );
    const checks = Object.freeze([
      check(
        "node-version",
        nodeVersionSupported(),
        `Node ${process.versions.node} is supported.`,
        `Node ${process.versions.node} is outside the supported range.`,
      ),
      check(
        "git-available",
        gitAvailable,
        "Git is available.",
        "Git is unavailable.",
      ),
      check(
        "git-repository",
        gitRepository,
        "The selected directory is a Git repository.",
        "The selected directory is not a Git repository.",
      ),
      check(
        "crg-installed",
        crgInstalled,
        "CRG is installed.",
        "CRG is not installed.",
      ),
      check(
        "crg-mcp",
        crgMcp,
        "CRG MCP is available.",
        "CRG MCP is unavailable.",
      ),
      check(
        "config",
        configValid,
        "Evidence configuration is valid.",
        "Evidence configuration is invalid.",
      ),
      check(
        "policy",
        policyValid,
        "Review policies are valid.",
        "Review policies are invalid.",
      ),
    ]);
    return Object.freeze({ checks, ok: checks.every((item) => item.ok) });
  }

  async function listChecks(
    signal: AbortSignal,
  ): Promise<ListMechanicalChecksResult> {
    const inspection = await inspectForCli(signal, false);
    const configuredBuiltinIds = new Set(
      (inspection.config?.packs ?? [])
        .filter((reference) => reference.source === "builtin")
        .map((reference) => reference.id),
    );
    const packs = [];
    for (const summary of builtinPackRegistry.list()) {
      const pack = builtinPackRegistry.get(summary.packId);
      if (pack !== undefined) {
        packs.push({
          pack,
          source: "BUILTIN" as const,
          configured: configuredBuiltinIds.has(pack.packId),
        });
      }
    }
    for (const loaded of inspection.loadedPacks) {
      if (loaded.reference.source === "path") {
        packs.push({
          pack: loaded.pack,
          source: "TEAM" as const,
          configured: true,
        });
      }
    }
    return listMechanicalChecks({
      enabled: inspection.config?.enabled === true,
      trustedCommit: inspection.trustedReference.commit,
      packs,
      candidateConfigValidation: inspection.candidateConfigValidation,
    });
  }

  async function detectChecksForCli(
    signal: AbortSignal,
  ): Promise<MechanicalChecksDetectionResult> {
    const inspection = await inspectForCli(signal, true);
    return Object.freeze({
      trustedCommit: inspection.trustedReference.commit,
      ...inspection.detection,
      candidateConfigValidation: inspection.candidateConfigValidation,
    });
  }

  async function explainCheck(
    checkId: string,
    signal: AbortSignal,
  ): Promise<ExplainMechanicalCheckResult> {
    const inspection = await inspectForCli(signal, true);
    return explainMechanicalCheck({
      checkId,
      plan: inspection.plan,
      packs: inspection.packs,
      overrides: inspection.overrides,
      candidateConfigValidation: inspection.candidateConfigValidation,
    });
  }

  async function validateChecks(
    signal: AbortSignal,
  ): Promise<ValidateMechanicalChecksResult> {
    let inspection: MechanicalChecksInspection;
    try {
      inspection = await inspectForCli(signal, false);
    } catch (error: unknown) {
      if (
        error instanceof DomainError &&
        error.code === "MECHANICAL_CHECK_PLAN_CONFLICT"
      ) {
        throw new DomainError(
          "INVALID_MECHANICAL_CHECK_CONFIG",
          "The Mechanical Check configuration is invalid.",
          error.details,
        );
      }
      throw error;
    }
    return validateMechanicalChecks(
      {
        enabled: inspection.config?.enabled === true,
        packs: inspection.packs,
        overrides: inspection.overrides,
        trustedExecutionConfig: inspection.plan.trustedExecutionConfig,
        evidenceConfig: inspection.evidenceConfig,
        checksConfig: inspection.config,
        candidateChanges: inspection.candidateChanges,
        candidateConfigValidation: inspection.candidateConfigValidation,
      },
      {
        parserRegistry,
        builtinPackRegistry,
        candidateDocumentParser,
      },
    );
  }

  const application: AgentReviewApplication = {
    prepareReview: prepare,
    getReviewBundle: (reviewId) => store.getBundle(reviewId),
    getRoleContext: (reviewId, role) => getRoleContext(reviewId, role, store),
    submitFindings: (input) => submitFindings(input, store),
    runEvidenceChecks: (input, signal) =>
      runEvidenceChecks(
        input,
        {
          configLoader: evidenceConfigLoader,
          commandRunner: evidenceCommandRunner,
          repositoryRoot,
          store,
        },
        signal,
      ),
    finalizeReview: (reviewId) =>
      finalizeReview(reviewId, {
        store,
        buildReport: (bundle, findings, evidence) =>
          buildReviewReport(bundle, findings, evidence, process.env),
        renderMarkdown: renderMarkdownReport,
      }),
    getReviewReport: (reviewId) => getReviewReport(reviewId, store),
    listMechanicalChecks: listChecks,
    detectMechanicalChecks: detectChecksForCli,
    explainMechanicalCheck: explainCheck,
    validateMechanicalChecks: validateChecks,
    runMechanicalChecks: (signal) =>
      runMechanicalChecks(
        { repositoryRoot },
        {
          prepareReview: prepare,
          getReviewBundle: (reviewId) => store.getBundle(reviewId),
          finalizeReview: (reviewId) =>
            finalizeReview(reviewId, {
              store,
              buildReport: (bundle, findings, evidence) =>
                buildReviewReport(bundle, findings, evidence, process.env),
              renderMarkdown: renderMarkdownReport,
            }),
          reportPath: (reviewId) =>
            `.agent-review/reviews/${reviewId}/report.md`,
        },
        signal,
      ),
    initializeCheckPack: (packId) =>
      initializeCheckPack(
        { repositoryRoot, packId },
        {
          builtinPackRegistry,
          commandTemplateProvider: packagedCommandTemplateProvider,
          configurationWriter: checkConfigurationWriter,
        },
      ),
    setupCodexRepository: (apply) =>
      setupCodexRepository(
        { repositoryRoot, apply },
        {
          builtinPackRegistry,
          commandTemplateProvider: packagedCommandTemplateProvider,
          configurationWriter: checkConfigurationWriter,
          detector: repositoryDetector,
          installer: codexSetupInstaller,
        },
      ),
    doctor,
    reportPath: (reviewId) => `.agent-review/reviews/${reviewId}/report.md`,
  };
  return Object.freeze(application);
}
