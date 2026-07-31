import type {
  BuiltinPackRegistry,
  CheckConfigurationFileResult,
  CheckConfigurationWriter,
  CommandTemplateProvider,
} from "./ports.js";
import { DomainError } from "../domain/errors.js";
import {
  EvidenceCommandDefinitionSchema,
  NonEmptyStringSchema,
  StableCheckIdentifierSchema,
  type EvidenceCommandDefinition,
} from "../protocol/index.js";

export const MECHANICAL_CHECKS_EXECUTION_WARNING_CODE =
  "MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE" as const;

export const MECHANICAL_CHECKS_EXECUTION_WARNING_MESSAGE =
  "Mechanical Checks execute candidate repository code on this machine. The controlled command runner is not an OS sandbox. Disable Mechanical Checks or use external isolation for untrusted code.";

export interface InitializeCheckPackInput {
  readonly repositoryRoot: unknown;
  readonly packId: unknown;
}

export interface InitializeCheckPackDependencies {
  readonly builtinPackRegistry: BuiltinPackRegistry;
  readonly commandTemplateProvider: CommandTemplateProvider;
  readonly configurationWriter: CheckConfigurationWriter;
}

export interface InitializeCheckPackResult {
  readonly packId: string;
  readonly activation: "PENDING_TRUSTED_BASELINE";
  readonly files: readonly CheckConfigurationFileResult[];
  readonly warning: {
    readonly code: typeof MECHANICAL_CHECKS_EXECUTION_WARNING_CODE;
    readonly message: string;
  };
}

function invalidInitialization(
  reason: string,
  details: Readonly<Record<string, string>> = {},
): DomainError {
  return new DomainError(
    "INVALID_CHECK_PACK",
    "The Mechanical Check Pack cannot be initialized.",
    { reason, ...details },
  );
}

function selectedTemplates(
  commandIds: readonly string[],
  provider: CommandTemplateProvider,
): readonly EvidenceCommandDefinition[] {
  const commands: EvidenceCommandDefinition[] = [];
  for (const commandId of [...new Set(commandIds)].sort()) {
    const template = provider.get(commandId);
    const parsed = EvidenceCommandDefinitionSchema.safeParse(template);
    if (!parsed.success || parsed.data.id !== commandId) {
      throw invalidInitialization("UNKNOWN_COMMAND_TEMPLATE", { commandId });
    }
    commands.push(parsed.data);
  }
  return Object.freeze(commands);
}

export async function initializeCheckPack(
  input: InitializeCheckPackInput,
  dependencies: InitializeCheckPackDependencies,
): Promise<InitializeCheckPackResult> {
  const repositoryRoot = NonEmptyStringSchema.safeParse(input.repositoryRoot);
  const packId = StableCheckIdentifierSchema.safeParse(input.packId);
  if (!repositoryRoot.success || !packId.success) {
    throw invalidInitialization("INVALID_INPUT");
  }
  const pack = dependencies.builtinPackRegistry.get(packId.data);
  if (pack === undefined) {
    throw invalidInitialization("UNKNOWN_BUILTIN_PACK", {
      packId: packId.data,
    });
  }
  const commands = selectedTemplates(
    pack.checks.map((check) => check.commandId),
    dependencies.commandTemplateProvider,
  );
  const written = await dependencies.configurationWriter.write({
    repositoryRoot: repositoryRoot.data,
    packId: pack.packId,
    commands,
  });
  return Object.freeze({
    packId: pack.packId,
    activation: "PENDING_TRUSTED_BASELINE",
    files: written.files,
    warning: Object.freeze({
      code: MECHANICAL_CHECKS_EXECUTION_WARNING_CODE,
      message: MECHANICAL_CHECKS_EXECUTION_WARNING_MESSAGE,
    }),
  });
}
