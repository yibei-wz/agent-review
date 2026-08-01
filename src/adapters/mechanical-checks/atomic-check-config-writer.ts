import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { parse, stringify } from "yaml";

import type {
  CheckConfigurationBatchWriteInput,
  CheckConfigurationBatchWriter,
  CheckConfigurationFileResult,
  CheckConfigurationWriteInput,
  CheckConfigurationWriteResult,
  CheckConfigurationWriter,
} from "../../application/ports.js";
import { DomainError } from "../../domain/errors.js";
import {
  EvidenceCommandDefinitionSchema,
  EvidenceConfigSchema,
  MechanicalChecksConfigSchema,
  NonEmptyStringSchema,
  StableCheckIdentifierSchema,
  type EvidenceCommandDefinition,
  type EvidenceConfig,
  type MechanicalChecksConfig,
} from "../../protocol/index.js";

const CONFIG_DIRECTORY = ".agent-review";
const EVIDENCE_CONFIG_FILE = "config.yaml";
const CHECKS_CONFIG_FILE = "checks.yaml";

type StoredFile =
  | { readonly exists: false }
  | { readonly exists: true; readonly contents: string };

interface Publication {
  readonly targetPath: string;
  readonly contents: string;
  readonly existed: boolean;
}

interface PreparedPublication extends Publication {
  readonly temporaryPath: string;
  readonly backupPath: string | undefined;
}

interface PreparedConfigurationWrite {
  readonly directory: { readonly path: string; readonly exists: boolean };
  readonly files: readonly CheckConfigurationFileResult[];
  readonly publications: readonly Publication[];
}

function fileSystemCode(error: unknown): string | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return undefined;
}

function invalidPath(): DomainError {
  return new DomainError(
    "INVALID_REVIEW_PATH",
    "The repository configuration path is unsafe.",
  );
}

function invalidConfiguration(
  reason: string,
  details: Readonly<Record<string, string>> = {},
): DomainError {
  return new DomainError(
    "INVALID_MECHANICAL_CHECK_CONFIG",
    "The Mechanical Check configuration cannot be published.",
    { reason, ...details },
  );
}

function storageFailure(): DomainError {
  return new DomainError(
    "REVIEW_STORAGE_ERROR",
    "The Mechanical Check configuration could not be published atomically.",
  );
}

async function canonicalRepositoryRoot(
  repositoryRoot: unknown,
): Promise<string> {
  const parsed = NonEmptyStringSchema.safeParse(repositoryRoot);
  if (!parsed.success) {
    throw invalidPath();
  }
  try {
    const canonical = await realpath(parsed.data);
    const metadata = await stat(canonical);
    if (!metadata.isDirectory()) {
      throw invalidPath();
    }
    return canonical;
  } catch (error: unknown) {
    if (error instanceof DomainError) {
      throw error;
    }
    throw invalidPath();
  }
}

async function safeConfigurationDirectory(
  repositoryRoot: string,
): Promise<{ readonly path: string; readonly exists: boolean }> {
  const path = join(repositoryRoot, CONFIG_DIRECTORY);
  try {
    const metadata = await lstat(path);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw invalidPath();
    }
    return { path, exists: true };
  } catch (error: unknown) {
    if (error instanceof DomainError) {
      throw error;
    }
    if (fileSystemCode(error) === "ENOENT") {
      return { path, exists: false };
    }
    throw storageFailure();
  }
}

async function readSafeFile(path: string): Promise<StoredFile> {
  try {
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw invalidPath();
    }
    return { exists: true, contents: await readFile(path, "utf8") };
  } catch (error: unknown) {
    if (error instanceof DomainError) {
      throw error;
    }
    if (fileSystemCode(error) === "ENOENT") {
      return { exists: false };
    }
    throw storageFailure();
  }
}

function parseYaml(contents: string, reason: string): unknown {
  try {
    return parse(contents);
  } catch {
    throw invalidConfiguration(reason);
  }
}

function evidenceConfig(stored: StoredFile): EvidenceConfig {
  if (!stored.exists) {
    return EvidenceConfigSchema.parse({
      schemaVersion: "1.0",
      evidenceCommands: [],
    });
  }
  const parsed = EvidenceConfigSchema.safeParse(
    parseYaml(stored.contents, "INVALID_EVIDENCE_CONFIG_YAML"),
  );
  if (!parsed.success) {
    throw invalidConfiguration("INVALID_EVIDENCE_CONFIG");
  }
  const ids = new Set<string>();
  for (const command of parsed.data.evidenceCommands) {
    if (ids.has(command.id)) {
      throw invalidConfiguration("DUPLICATE_COMMAND_ID", {
        commandId: command.id,
      });
    }
    ids.add(command.id);
  }
  return parsed.data;
}

function checksConfig(stored: StoredFile): MechanicalChecksConfig {
  if (!stored.exists) {
    return MechanicalChecksConfigSchema.parse({
      schemaVersion: "1.0",
      enabled: false,
      packs: [],
      overrides: [],
    });
  }
  const parsed = MechanicalChecksConfigSchema.safeParse(
    parseYaml(stored.contents, "INVALID_CHECKS_CONFIG_YAML"),
  );
  if (!parsed.success) {
    throw invalidConfiguration("INVALID_CHECKS_CONFIG");
  }
  return parsed.data;
}

function commandIdentity(command: EvidenceCommandDefinition): string {
  return JSON.stringify(command);
}

function mergeEvidenceConfig(
  current: EvidenceConfig,
  inputs: readonly unknown[],
): { readonly changed: boolean; readonly config: EvidenceConfig } {
  const commands = new Map(
    current.evidenceCommands.map((command) => [command.id, command]),
  );
  let changed = false;
  for (const input of inputs) {
    const parsed = EvidenceCommandDefinitionSchema.safeParse(input);
    if (!parsed.success) {
      throw invalidConfiguration("INVALID_COMMAND_TEMPLATE");
    }
    const existing = commands.get(parsed.data.id);
    if (
      existing !== undefined &&
      commandIdentity(existing) !== commandIdentity(parsed.data)
    ) {
      throw invalidConfiguration("COMMAND_ID_CONFLICT", {
        commandId: parsed.data.id,
      });
    }
    if (existing === undefined) {
      commands.set(parsed.data.id, parsed.data);
      changed = true;
    }
  }
  return {
    changed,
    config: EvidenceConfigSchema.parse({
      schemaVersion: current.schemaVersion,
      evidenceCommands: [...commands.values()],
    }),
  };
}

function mergeChecksConfig(
  current: MechanicalChecksConfig,
  packIds: readonly string[],
): { readonly changed: boolean; readonly config: MechanicalChecksConfig } {
  const configured = new Set(
    current.packs
      .filter((reference) => reference.source === "builtin")
      .map((reference) => reference.id),
  );
  const missing = packIds.filter((packId) => !configured.has(packId));
  const changed = !current.enabled || missing.length > 0;
  return {
    changed,
    config: MechanicalChecksConfigSchema.parse({
      ...current,
      enabled: true,
      packs: [
        ...current.packs,
        ...missing.map((id) => ({ source: "builtin" as const, id })),
      ],
    }),
  };
}

function yaml(value: EvidenceConfig | MechanicalChecksConfig): string {
  return stringify(value, { lineWidth: 0 });
}

function siblingPath(targetPath: string, suffix: "backup" | "tmp"): string {
  return join(
    dirname(targetPath),
    `.${basename(targetPath)}.${randomUUID()}.${suffix}`,
  );
}

async function writeTemporaryFile(
  path: string,
  contents: string,
): Promise<void> {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(contents, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function removeIfPresent(path: string): Promise<void> {
  await rm(path, { force: true });
}

async function preparePublications(
  publications: readonly Publication[],
): Promise<readonly PreparedPublication[]> {
  const prepared: PreparedPublication[] = [];
  try {
    for (const publication of publications) {
      const temporaryPath = siblingPath(publication.targetPath, "tmp");
      await writeTemporaryFile(temporaryPath, publication.contents);
      prepared.push({
        ...publication,
        temporaryPath,
        backupPath: publication.existed
          ? siblingPath(publication.targetPath, "backup")
          : undefined,
      });
    }
    return prepared;
  } catch {
    await Promise.all(
      prepared.map((publication) => removeIfPresent(publication.temporaryPath)),
    );
    throw storageFailure();
  }
}

async function restorePublications(
  prepared: readonly PreparedPublication[],
  publishedTargets: ReadonlySet<string>,
): Promise<void> {
  for (const publication of [...prepared].reverse()) {
    if (publishedTargets.has(publication.targetPath)) {
      await removeIfPresent(publication.targetPath);
    }
    if (publication.backupPath !== undefined) {
      try {
        await rename(publication.backupPath, publication.targetPath);
      } catch (error: unknown) {
        if (fileSystemCode(error) !== "ENOENT") {
          throw error;
        }
      }
    }
    await removeIfPresent(publication.temporaryPath);
  }
}

async function publishAll(publications: readonly Publication[]): Promise<void> {
  if (publications.length === 0) {
    return;
  }
  const prepared = await preparePublications(publications);
  const publishedTargets = new Set<string>();
  try {
    for (const publication of prepared) {
      if (publication.backupPath !== undefined) {
        await rename(publication.targetPath, publication.backupPath);
      }
    }
    for (const publication of prepared) {
      await rename(publication.temporaryPath, publication.targetPath);
      publishedTargets.add(publication.targetPath);
    }
    await Promise.all(
      prepared.flatMap((publication) =>
        publication.backupPath === undefined
          ? []
          : [removeIfPresent(publication.backupPath)],
      ),
    );
  } catch {
    try {
      await restorePublications(prepared, publishedTargets);
    } catch {
      throw storageFailure();
    }
    throw storageFailure();
  }
}

function fileResult(
  path: CheckConfigurationFileResult["path"],
  exists: boolean,
  changed: boolean,
): CheckConfigurationFileResult {
  return Object.freeze({
    path,
    status: !changed ? "preserved" : exists ? "updated" : "created",
  });
}

async function prepareConfigurationWrite(
  input: CheckConfigurationBatchWriteInput,
): Promise<PreparedConfigurationWrite> {
  const packIds = [...new Set(input.packIds)];
  if (
    packIds.length === 0 ||
    packIds.some(
      (packId) => !StableCheckIdentifierSchema.safeParse(packId).success,
    )
  ) {
    throw invalidConfiguration("INVALID_PACK_ID");
  }
  const repositoryRoot = await canonicalRepositoryRoot(input.repositoryRoot);
  const directory = await safeConfigurationDirectory(repositoryRoot);
  const configPath = join(directory.path, EVIDENCE_CONFIG_FILE);
  const checksPath = join(directory.path, CHECKS_CONFIG_FILE);
  const [storedEvidence, storedChecks] = await Promise.all([
    readSafeFile(configPath),
    readSafeFile(checksPath),
  ]);
  const mergedEvidence = mergeEvidenceConfig(
    evidenceConfig(storedEvidence),
    input.commands,
  );
  const mergedChecks = mergeChecksConfig(checksConfig(storedChecks), packIds);
  return Object.freeze({
    directory,
    files: Object.freeze([
      fileResult(
        ".agent-review/config.yaml",
        storedEvidence.exists,
        mergedEvidence.changed,
      ),
      fileResult(
        ".agent-review/checks.yaml",
        storedChecks.exists,
        mergedChecks.changed,
      ),
    ]),
    publications: Object.freeze([
      ...(mergedEvidence.changed
        ? [
            {
              targetPath: configPath,
              contents: yaml(mergedEvidence.config),
              existed: storedEvidence.exists,
            },
          ]
        : []),
      ...(mergedChecks.changed
        ? [
            {
              targetPath: checksPath,
              contents: yaml(mergedChecks.config),
              existed: storedChecks.exists,
            },
          ]
        : []),
    ]),
  });
}

export class AtomicCheckConfigWriter
  implements CheckConfigurationWriter, CheckConfigurationBatchWriter
{
  public async write(
    input: CheckConfigurationWriteInput,
  ): Promise<CheckConfigurationWriteResult> {
    return this.writeAll({
      repositoryRoot: input.repositoryRoot,
      packIds: [input.packId],
      commands: input.commands,
    });
  }

  public async planAll(
    input: CheckConfigurationBatchWriteInput,
  ): Promise<CheckConfigurationWriteResult> {
    const prepared = await prepareConfigurationWrite(input);
    return Object.freeze({ files: prepared.files });
  }

  public async writeAll(
    input: CheckConfigurationBatchWriteInput,
  ): Promise<CheckConfigurationWriteResult> {
    const prepared = await prepareConfigurationWrite(input);

    let directoryCreated = false;
    if (!prepared.directory.exists) {
      try {
        await mkdir(prepared.directory.path, { mode: 0o700 });
        directoryCreated = true;
      } catch {
        throw storageFailure();
      }
    }
    try {
      await publishAll(prepared.publications);
    } catch (error: unknown) {
      if (directoryCreated) {
        try {
          await rmdir(prepared.directory.path);
        } catch {
          throw storageFailure();
        }
      }
      throw error;
    }

    return Object.freeze({
      files: prepared.files,
    });
  }
}
