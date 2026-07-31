import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { parse } from "yaml";
import { z } from "zod";

import type { EvidenceConfigLoader } from "../../application/ports.js";
import {
  EvidenceConfigSchema,
  type EvidenceConfig,
} from "../../protocol/index.js";

const CONFIG_FILE_SEGMENTS = [".agent-review", "config.yaml"] as const;
const FileSystemErrorSchema = z.object({ code: z.string() });

export class InvalidEvidenceConfigError extends Error {
  public readonly code = "INVALID_EVIDENCE_CONFIG" as const;

  public constructor() {
    super("The repository evidence configuration is invalid.");
    this.name = "InvalidEvidenceConfigError";
  }
}

function emptyConfig(): EvidenceConfig {
  return EvidenceConfigSchema.parse({
    schemaVersion: "1.0",
    evidenceCommands: [],
  });
}

function isMissingFileError(error: unknown): boolean {
  const parsed = FileSystemErrorSchema.safeParse(error);
  return parsed.success && parsed.data.code === "ENOENT";
}

function isContainedPath(repositoryRoot: string, candidate: string): boolean {
  const repositoryRelativePath = relative(repositoryRoot, candidate);
  return (
    repositoryRelativePath.length > 0 &&
    !isAbsolute(repositoryRelativePath) &&
    repositoryRelativePath !== ".." &&
    !repositoryRelativePath.startsWith(`..${sep}`)
  );
}

async function canonicalDirectory(path: string): Promise<string> {
  try {
    const canonicalPath = await realpath(path);
    const metadata = await stat(canonicalPath);
    if (!metadata.isDirectory()) {
      throw new InvalidEvidenceConfigError();
    }
    return canonicalPath;
  } catch (error) {
    if (error instanceof InvalidEvidenceConfigError) {
      throw error;
    }
    throw new InvalidEvidenceConfigError();
  }
}

async function pathEntryExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissingFileError(error)) {
      return false;
    }
    throw new InvalidEvidenceConfigError();
  }
}

async function canonicalConfigFile(
  repositoryRoot: string,
  configPath: string,
): Promise<string> {
  try {
    const canonicalPath = await realpath(configPath);
    const metadata = await stat(canonicalPath);
    if (!isContainedPath(repositoryRoot, canonicalPath) || !metadata.isFile()) {
      throw new InvalidEvidenceConfigError();
    }
    return canonicalPath;
  } catch (error) {
    if (error instanceof InvalidEvidenceConfigError) {
      throw error;
    }
    throw new InvalidEvidenceConfigError();
  }
}

function parseEvidenceConfig(source: string): EvidenceConfig {
  let document: unknown;
  try {
    document = parse(source);
  } catch {
    throw new InvalidEvidenceConfigError();
  }

  const parsed = EvidenceConfigSchema.safeParse(document);
  if (!parsed.success) {
    throw new InvalidEvidenceConfigError();
  }

  const commandIds = new Set<string>();
  for (const command of parsed.data.evidenceCommands) {
    if (commandIds.has(command.id)) {
      throw new InvalidEvidenceConfigError();
    }
    commandIds.add(command.id);
  }

  return parsed.data;
}

export class YamlEvidenceConfigLoader implements EvidenceConfigLoader {
  public async load(repositoryRoot: string): Promise<EvidenceConfig> {
    const canonicalRepositoryRoot = await canonicalDirectory(repositoryRoot);
    const configurationPath = join(
      canonicalRepositoryRoot,
      CONFIG_FILE_SEGMENTS[0],
    );
    if (!(await pathEntryExists(configurationPath))) {
      return emptyConfig();
    }

    const canonicalConfigurationPath =
      await canonicalDirectory(configurationPath);
    if (!isContainedPath(canonicalRepositoryRoot, canonicalConfigurationPath)) {
      throw new InvalidEvidenceConfigError();
    }

    const configPath = join(
      canonicalConfigurationPath,
      CONFIG_FILE_SEGMENTS[1],
    );
    if (!(await pathEntryExists(configPath))) {
      return emptyConfig();
    }

    const canonicalPath = await canonicalConfigFile(
      canonicalRepositoryRoot,
      configPath,
    );

    let source: string;
    try {
      source = await readFile(canonicalPath, "utf8");
    } catch {
      throw new InvalidEvidenceConfigError();
    }

    return parseEvidenceConfig(source);
  }
}
