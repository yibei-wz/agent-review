import type {
  BuiltinPackRegistry,
  CheckConfigurationBatchWriter,
  CodexSetupFileResult,
  CodexSetupInstaller,
  CommandTemplateProvider,
  RepositoryCheckDetector,
} from "./ports.js";
import {
  MECHANICAL_CHECKS_EXECUTION_WARNING_CODE,
  MECHANICAL_CHECKS_EXECUTION_WARNING_MESSAGE,
} from "./initialize-check-pack.js";
import { DomainError } from "../domain/errors.js";
import {
  EvidenceCommandDefinitionSchema,
  NonEmptyStringSchema,
  type EvidenceCommandDefinition,
} from "../protocol/index.js";

export interface SetupCodexRepositoryInput {
  readonly apply: boolean;
  readonly repositoryRoot: unknown;
}

export interface SetupCodexRepositoryDependencies {
  readonly builtinPackRegistry: BuiltinPackRegistry;
  readonly commandTemplateProvider: CommandTemplateProvider;
  readonly configurationWriter: CheckConfigurationBatchWriter;
  readonly detector: RepositoryCheckDetector;
  readonly installer: CodexSetupInstaller;
}

export interface SetupCodexRepositoryResult {
  readonly activation: "PENDING_TRUSTED_BASELINE";
  readonly applied: boolean;
  readonly checks: "auto";
  readonly detectedLanguages: readonly string[];
  readonly files: readonly CodexSetupFileResult[];
  readonly host: "codex";
  readonly selectedPacks: readonly string[];
  readonly warning: {
    readonly code: typeof MECHANICAL_CHECKS_EXECUTION_WARNING_CODE;
    readonly message: string;
  };
}

function invalidSetup(
  reason: string,
  details: Readonly<Record<string, string>> = {},
): DomainError {
  return new DomainError(
    "INVALID_CHECK_PACK",
    "The repository setup plan is invalid.",
    { reason, ...details },
  );
}

function selectedPackIds(languages: readonly string[]): readonly string[] {
  const detected = new Set(languages);
  const selected = new Set(["generic-core"]);
  if (detected.has("javascript") || detected.has("typescript")) {
    selected.add("typescript-core");
  }
  if (detected.has("java")) {
    selected.add("java-core");
  }
  return Object.freeze([...selected].sort());
}

function selectedCommands(
  packIds: readonly string[],
  registry: BuiltinPackRegistry,
  provider: CommandTemplateProvider,
): readonly EvidenceCommandDefinition[] {
  const commands = new Map<string, EvidenceCommandDefinition>();
  for (const packId of packIds) {
    const pack = registry.get(packId);
    if (pack === undefined) {
      throw invalidSetup("UNKNOWN_BUILTIN_PACK", { packId });
    }
    for (const commandId of pack.checks.map((check) => check.commandId)) {
      const parsed = EvidenceCommandDefinitionSchema.safeParse(
        provider.get(commandId),
      );
      if (!parsed.success || parsed.data.id !== commandId) {
        throw invalidSetup("UNKNOWN_COMMAND_TEMPLATE", { commandId });
      }
      const existing = commands.get(commandId);
      if (
        existing !== undefined &&
        JSON.stringify(existing) !== JSON.stringify(parsed.data)
      ) {
        throw invalidSetup("COMMAND_TEMPLATE_CONFLICT", { commandId });
      }
      commands.set(commandId, parsed.data);
    }
  }
  return Object.freeze(
    [...commands.values()].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    ),
  );
}

export async function setupCodexRepository(
  input: SetupCodexRepositoryInput,
  dependencies: SetupCodexRepositoryDependencies,
): Promise<SetupCodexRepositoryResult> {
  const repositoryRoot = NonEmptyStringSchema.safeParse(input.repositoryRoot);
  if (!repositoryRoot.success) {
    throw invalidSetup("INVALID_REPOSITORY_ROOT");
  }
  const detection = await dependencies.detector.detect({
    repositoryRoot: repositoryRoot.data,
    changedPaths: [],
  });
  const packIds = selectedPackIds(detection.languages);
  const commands = selectedCommands(
    packIds,
    dependencies.builtinPackRegistry,
    dependencies.commandTemplateProvider,
  );

  const mechanicalInput = {
    repositoryRoot: repositoryRoot.data,
    packIds,
    commands,
  } as const;
  const [mechanicalPlan, installationPlan] = await Promise.all([
    dependencies.configurationWriter.planAll(mechanicalInput),
    dependencies.installer.plan(repositoryRoot.data),
  ]);
  let files: readonly CodexSetupFileResult[] = Object.freeze([
    ...mechanicalPlan.files,
    ...installationPlan.files,
  ]);
  if (input.apply) {
    const mechanical =
      await dependencies.configurationWriter.writeAll(mechanicalInput);
    const integration = await dependencies.installer.install(
      repositoryRoot.data,
    );
    files = Object.freeze([...mechanical.files, ...integration.files]);
  }

  return Object.freeze({
    activation: "PENDING_TRUSTED_BASELINE",
    applied: input.apply,
    checks: "auto",
    detectedLanguages: detection.languages,
    files,
    host: "codex",
    selectedPacks: packIds,
    warning: Object.freeze({
      code: MECHANICAL_CHECKS_EXECUTION_WARNING_CODE,
      message: MECHANICAL_CHECKS_EXECUTION_WARNING_MESSAGE,
    }),
  });
}
