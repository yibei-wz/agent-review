import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { parse } from "yaml";
import { z } from "zod";

import type { PolicyLoader } from "../../application/ports.js";
import { PolicyBundleSchema, type PolicyBundle } from "../../protocol/index.js";

const POLICY_FILE_SEGMENTS = [".agent-review", "policies.yaml"] as const;
const FileSystemErrorSchema = z.object({ code: z.string() });

export class InvalidPolicyFileError extends Error {
  public readonly code = "INVALID_POLICY_FILE" as const;

  public constructor() {
    super("The repository policy file is invalid.");
    this.name = "InvalidPolicyFileError";
  }
}

function emptyPolicyBundle(): PolicyBundle {
  return PolicyBundleSchema.parse({ schemaVersion: "1.0", rules: [] });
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
      throw new InvalidPolicyFileError();
    }
    return canonicalPath;
  } catch (error) {
    if (error instanceof InvalidPolicyFileError) {
      throw error;
    }
    throw new InvalidPolicyFileError();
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
    throw new InvalidPolicyFileError();
  }
}

async function canonicalPolicyFile(
  repositoryRoot: string,
  policyPath: string,
): Promise<string> {
  try {
    const canonicalPath = await realpath(policyPath);
    const metadata = await stat(canonicalPath);
    if (!isContainedPath(repositoryRoot, canonicalPath) || !metadata.isFile()) {
      throw new InvalidPolicyFileError();
    }
    return canonicalPath;
  } catch (error) {
    if (error instanceof InvalidPolicyFileError) {
      throw error;
    }
    throw new InvalidPolicyFileError();
  }
}

function parsePolicyBundle(source: string): PolicyBundle {
  let document: unknown;
  try {
    document = parse(source);
  } catch {
    throw new InvalidPolicyFileError();
  }

  const parsed = PolicyBundleSchema.safeParse(document);
  if (!parsed.success) {
    throw new InvalidPolicyFileError();
  }

  const ruleIds = new Set<string>();
  for (const rule of parsed.data.rules) {
    if (rule.appliesTo.globs.some((glob) => glob.startsWith("!"))) {
      throw new InvalidPolicyFileError();
    }
    if (ruleIds.has(rule.id)) {
      throw new InvalidPolicyFileError();
    }
    ruleIds.add(rule.id);
  }

  return parsed.data;
}

export class YamlPolicyLoader implements PolicyLoader {
  public async load(repositoryRoot: string): Promise<PolicyBundle> {
    const canonicalRepositoryRoot = await canonicalDirectory(repositoryRoot);
    const configurationPath = join(
      canonicalRepositoryRoot,
      POLICY_FILE_SEGMENTS[0],
    );
    if (!(await pathEntryExists(configurationPath))) {
      return emptyPolicyBundle();
    }

    const canonicalConfigurationPath =
      await canonicalDirectory(configurationPath);
    if (!isContainedPath(canonicalRepositoryRoot, canonicalConfigurationPath)) {
      throw new InvalidPolicyFileError();
    }

    const policyPath = join(
      canonicalConfigurationPath,
      POLICY_FILE_SEGMENTS[1],
    );
    if (!(await pathEntryExists(policyPath))) {
      return emptyPolicyBundle();
    }
    const canonicalPath = await canonicalPolicyFile(
      canonicalRepositoryRoot,
      policyPath,
    );

    let source: string;
    try {
      source = await readFile(canonicalPath, "utf8");
    } catch {
      throw new InvalidPolicyFileError();
    }

    return parsePolicyBundle(source);
  }
}
