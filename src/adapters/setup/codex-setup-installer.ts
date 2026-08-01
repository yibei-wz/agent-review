import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  lstat as lstatAsync,
  mkdir as mkdirAsync,
  open as openAsync,
  readFile as readFileAsync,
  realpath as realpathAsync,
  rename as renameAsync,
  rm as rmAsync,
  stat as statAsync,
} from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

import { parse as parseToml } from "smol-toml";

import type {
  CodexSetupFileResult,
  CodexSetupInstallationResult,
  CodexSetupInstaller,
} from "../../application/ports.js";
import { DomainError } from "../../domain/errors.js";

const POLICY_CONTENT = 'schemaVersion: "1.0"\nrules: []\n';
const MCP_CONFIG = [
  "[mcp_servers.agent_review]",
  'command = "agent-review"',
  'args = ["--repository", ".", "mcp"]',
  "startup_timeout_sec = 20",
  "tool_timeout_sec = 120",
  "enabled = true",
  "enabled_tools = [",
  '  "prepare_review",',
  '  "get_review_bundle",',
  '  "get_role_context",',
  '  "submit_findings",',
  '  "run_evidence_checks",',
  '  "finalize_review",',
  '  "get_review_report",',
  "]",
  "",
].join("\n");

interface ManagedAsset {
  readonly contents: string;
  readonly mode: number;
  readonly path: string;
  readonly preserveExisting: boolean;
}

interface PlannedAsset extends ManagedAsset {
  readonly status: CodexSetupFileResult["status"];
}

const PACKAGED_ASSET_PATHS = Object.freeze([
  ".agents/skills/review-current-changes/SKILL.md",
  ".codex/agents/product-architecture-reviewer.toml",
  ".codex/agents/product-correctness-reviewer.toml",
  ".codex/agents/product-security-reviewer.toml",
  ".codex/agents/product-test-reviewer.toml",
]);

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
    "The repository setup path is unsafe.",
  );
}

function setupConflict(path: string): DomainError {
  return new DomainError(
    "SETUP_CONFLICT",
    "An existing repository file conflicts with a managed Agent Review setup asset.",
    { path },
  );
}

function storageFailure(): DomainError {
  return new DomainError(
    "REVIEW_STORAGE_ERROR",
    "The repository setup files could not be written.",
  );
}

function decodePackagedAsset(path: string): string {
  const bytes = readFileSync(new URL(`../../../${path}`, import.meta.url));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new DomainError(
      "INVALID_REVIEW_DATA",
      "A packaged Codex setup asset is not valid UTF-8.",
      { path },
    );
  }
}

function packagedAssets(): readonly ManagedAsset[] {
  return PACKAGED_ASSET_PATHS.map((path) => ({
    contents: decodePackagedAsset(path),
    mode: 0o644,
    path,
    preserveExisting: false,
  }));
}

async function canonicalRepositoryRoot(path: string): Promise<string> {
  try {
    const canonical = await realpathAsync(path);
    const metadata = await statAsync(canonical);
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

function containedPath(repositoryRoot: string, repositoryPath: string): string {
  const target = join(repositoryRoot, ...repositoryPath.split("/"));
  const relativePath = relative(repositoryRoot, target);
  if (
    relativePath.length === 0 ||
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`)
  ) {
    throw invalidPath();
  }
  return target;
}

async function existingMetadata(
  path: string,
): Promise<Awaited<ReturnType<typeof lstatAsync>> | undefined> {
  try {
    return await lstatAsync(path);
  } catch (error: unknown) {
    if (fileSystemCode(error) === "ENOENT") {
      return undefined;
    }
    throw storageFailure();
  }
}

async function assertSafeParentDirectories(
  repositoryRoot: string,
  targetPath: string,
): Promise<void> {
  const relativeDirectory = relative(repositoryRoot, dirname(targetPath));
  let current = repositoryRoot;
  for (const part of relativeDirectory.split(sep).filter(Boolean)) {
    current = join(current, part);
    const metadata = await existingMetadata(current);
    if (
      metadata !== undefined &&
      (!metadata.isDirectory() || metadata.isSymbolicLink())
    ) {
      throw invalidPath();
    }
  }
}

async function safeExistingFile(path: string): Promise<string | undefined> {
  const metadata = await existingMetadata(path);
  if (metadata === undefined) {
    return undefined;
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw invalidPath();
  }
  const bytes = await readFileAsync(path);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw setupConflict(path);
  }
}

function appendMcpConfig(existing: string): string {
  if (existing.length === 0) {
    return MCP_CONFIG;
  }
  const separator = existing.endsWith("\n\n")
    ? ""
    : existing.endsWith("\n")
      ? "\n"
      : "\n\n";
  return `${existing}${separator}${MCP_CONFIG}`;
}

function isUnknownRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function containsAgentReviewMcpConfig(source: string, path: string): boolean {
  let document: unknown;
  try {
    document = parseToml(source);
  } catch {
    throw setupConflict(path);
  }
  if (!isUnknownRecord(document)) {
    throw setupConflict(path);
  }
  const mcpServers = document["mcp_servers"];
  return (
    isUnknownRecord(mcpServers) && Object.hasOwn(mcpServers, "agent_review")
  );
}

async function planAsset(
  repositoryRoot: string,
  asset: ManagedAsset,
): Promise<PlannedAsset> {
  const targetPath = containedPath(repositoryRoot, asset.path);
  await assertSafeParentDirectories(repositoryRoot, targetPath);
  const existing = await safeExistingFile(targetPath);
  if (existing === undefined) {
    return { ...asset, status: "created" };
  }
  if (asset.preserveExisting || existing === asset.contents) {
    return { ...asset, status: "preserved" };
  }
  throw setupConflict(asset.path);
}

async function planMcpConfig(repositoryRoot: string): Promise<PlannedAsset> {
  const path = ".codex/config.toml";
  const targetPath = containedPath(repositoryRoot, path);
  await assertSafeParentDirectories(repositoryRoot, targetPath);
  const existing = await safeExistingFile(targetPath);
  if (existing === undefined) {
    return {
      contents: MCP_CONFIG,
      mode: 0o600,
      path,
      preserveExisting: false,
      status: "created",
    };
  }
  const containsRegistration = containsAgentReviewMcpConfig(existing, path);
  if (containsRegistration && existing.includes(MCP_CONFIG.trimEnd())) {
    return {
      contents: existing,
      mode: 0o600,
      path,
      preserveExisting: false,
      status: "preserved",
    };
  }
  if (containsRegistration) {
    throw setupConflict(path);
  }
  return {
    contents: appendMcpConfig(existing),
    mode: 0o600,
    path,
    preserveExisting: false,
    status: "updated",
  };
}

async function prepare(
  repositoryRoot: string,
): Promise<readonly PlannedAsset[]> {
  const canonicalRoot = await canonicalRepositoryRoot(repositoryRoot);
  const assets: readonly ManagedAsset[] = [
    {
      contents: POLICY_CONTENT,
      mode: 0o600,
      path: ".agent-review/policies.yaml",
      preserveExisting: true,
    },
    ...packagedAssets(),
  ];
  const planned: PlannedAsset[] = [];
  for (const asset of assets) {
    planned.push(await planAsset(canonicalRoot, asset));
  }
  planned.push(await planMcpConfig(canonicalRoot));
  return Object.freeze(planned);
}

async function ensureDirectory(
  repositoryRoot: string,
  targetPath: string,
): Promise<void> {
  const relativeDirectory = relative(repositoryRoot, dirname(targetPath));
  let current = repositoryRoot;
  for (const part of relativeDirectory.split(sep).filter(Boolean)) {
    current = join(current, part);
    const metadata = await existingMetadata(current);
    if (metadata === undefined) {
      try {
        await mkdirAsync(current, { mode: 0o700 });
      } catch {
        throw storageFailure();
      }
      continue;
    }
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw invalidPath();
    }
  }
}

async function writeNewFile(
  targetPath: string,
  contents: string,
  mode: number,
): Promise<void> {
  let handle: Awaited<ReturnType<typeof openAsync>>;
  try {
    handle = await openAsync(targetPath, "wx", mode);
  } catch {
    throw storageFailure();
  }
  try {
    await handle.writeFile(contents, "utf8");
    await handle.sync();
  } catch {
    throw storageFailure();
  } finally {
    await handle.close();
  }
}

async function replaceFileAtomically(
  targetPath: string,
  contents: string,
  mode: number,
): Promise<void> {
  const temporaryPath = join(
    dirname(targetPath),
    `.${randomUUID()}.agent-review-setup.tmp`,
  );
  const backupPath = join(
    dirname(targetPath),
    `.${randomUUID()}.agent-review-setup.backup`,
  );
  await writeNewFile(temporaryPath, contents, mode);
  try {
    await renameAsync(targetPath, backupPath);
    try {
      await renameAsync(temporaryPath, targetPath);
      await rmAsync(backupPath, { force: true });
    } catch {
      await renameAsync(backupPath, targetPath);
      throw storageFailure();
    }
  } catch (error: unknown) {
    await rmAsync(temporaryPath, { force: true });
    if (error instanceof DomainError) {
      throw error;
    }
    throw storageFailure();
  }
}

function publicResult(
  assets: readonly PlannedAsset[],
): CodexSetupInstallationResult {
  return Object.freeze({
    files: Object.freeze(
      assets.map(({ path, status }) => Object.freeze({ path, status })),
    ),
  });
}

export class FileSystemCodexSetupInstaller implements CodexSetupInstaller {
  public async plan(
    repositoryRoot: string,
  ): Promise<CodexSetupInstallationResult> {
    return publicResult(await prepare(repositoryRoot));
  }

  public async install(
    repositoryRoot: string,
  ): Promise<CodexSetupInstallationResult> {
    const canonicalRoot = await canonicalRepositoryRoot(repositoryRoot);
    const assets = await prepare(canonicalRoot);
    for (const asset of assets) {
      if (asset.status === "preserved") {
        continue;
      }
      const targetPath = containedPath(canonicalRoot, asset.path);
      await ensureDirectory(canonicalRoot, targetPath);
      if (asset.status === "created") {
        await writeNewFile(targetPath, asset.contents, asset.mode);
      } else {
        await replaceFileAtomically(targetPath, asset.contents, asset.mode);
      }
    }
    return publicResult(assets);
  }
}
