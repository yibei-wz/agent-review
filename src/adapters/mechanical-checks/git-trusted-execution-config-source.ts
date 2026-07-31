import { realpath } from "node:fs/promises";

import { execa } from "execa";

import type {
  ReviewScopeInput,
  TrustedExecutionConfigRef,
  TrustedExecutionConfigSource,
  WorkingTreeHeadSource,
} from "../../application/ports.js";
import { DomainError } from "../../domain/errors.js";
import {
  ChangeSetSchema,
  MechanicalRepositoryPathSchema,
  TrustedExecutionConfigProvenanceSchema,
  type MechanicalCheckSnapshot,
} from "../../protocol/index.js";
import { parseGitObjectId } from "../git/git-diff-parser.js";
import { GIT_METADATA_OUTPUT_LIMIT_BYTES } from "../git/git-process.js";

const GIT_TIMEOUT_MS = 30_000;
const TRUSTED_PACK_PATH_PATTERN =
  /^\.agent-review\/check-packs\/[A-Za-z0-9][A-Za-z0-9._-]*\.yaml$/u;
const TRUSTED_FIXED_PATHS: ReadonlySet<string> = new Set([
  ".agent-review/checks.yaml",
  ".agent-review/config.yaml",
]);
const GIT_TREE_ENTRY_PATTERN =
  /^(?<mode>[0-9]{6}) (?<type>blob|tree) (?<objectId>[0-9a-f]{40}|[0-9a-f]{64})\t(?<path>[^\0]+)\0$/u;
const TRUSTED_GIT_ENVIRONMENT = Object.freeze({
  GIT_ALLOW_PROTOCOL: "",
  GIT_NO_LAZY_FETCH: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_TERMINAL_PROMPT: "0",
});
type TrustedExecutionConfigProvenance =
  MechanicalCheckSnapshot["trustedExecutionConfig"];

export interface TrustedConfigContent {
  readonly path: string;
  readonly bytes: Uint8Array;
}

function sourceError(reason: string): DomainError {
  return new DomainError(
    "TRUSTED_EXECUTION_CONFIG_ERROR",
    "The trusted Git execution-configuration source could not be resolved or read",
    { reason },
  );
}

interface TrustedGitTextResult {
  readonly exitCode: number | null;
  readonly isMaxBuffer: boolean;
  readonly stdout: string;
}

async function runTrustedTextGit(
  repositoryRoot: string,
  arguments_: readonly string[],
  signal: AbortSignal,
): Promise<TrustedGitTextResult> {
  signal.throwIfAborted();
  const cancelSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(GIT_TIMEOUT_MS),
  ]);
  try {
    const result = await execa("git", ["--no-replace-objects", ...arguments_], {
      cancelSignal,
      cwd: repositoryRoot,
      encoding: "utf8",
      env: TRUSTED_GIT_ENVIRONMENT,
      maxBuffer: GIT_METADATA_OUTPUT_LIMIT_BYTES,
      reject: false,
      shell: false,
    });
    if (result.isCanceled) {
      if (signal.aborted) {
        signal.throwIfAborted();
      }
      throw sourceError("GIT_OPERATION_CANCELED");
    }
    return Object.freeze({
      exitCode: result.exitCode ?? null,
      isMaxBuffer: result.isMaxBuffer,
      stdout: result.stdout,
    });
  } catch (error) {
    if (signal.aborted) {
      signal.throwIfAborted();
    }
    if (error instanceof DomainError) {
      throw error;
    }
    throw sourceError("GIT_OPERATION_FAILED");
  }
}

function isAllowedTrustedPath(path: string): boolean {
  return (
    MechanicalRepositoryPathSchema.safeParse(path).success &&
    (TRUSTED_FIXED_PATHS.has(path) || TRUSTED_PACK_PATH_PATTERN.test(path))
  );
}

function requiredCommit(input: ReviewScopeInput): {
  readonly commit: string;
  readonly baselineRule: TrustedExecutionConfigRef["baselineRule"];
} {
  const parsed = ChangeSetSchema.safeParse(input.changeSet);
  if (!parsed.success) {
    throw sourceError("INVALID_CHANGE_SET");
  }

  switch (parsed.data.scope.kind) {
    case "branch":
      if (parsed.data.baseCommit === undefined) {
        throw sourceError("AMBIGUOUS_BRANCH_BASE");
      }
      return {
        commit: parsed.data.baseCommit,
        baselineRule: "branch-base",
      };
    case "commit":
      if (parsed.data.baseCommit === undefined) {
        throw sourceError("AMBIGUOUS_COMMIT_PARENT");
      }
      return {
        commit: parsed.data.baseCommit,
        baselineRule: "commit-parent",
      };
    case "working-tree":
      if (parsed.data.headCommit === undefined) {
        throw sourceError("AMBIGUOUS_WORKING_TREE_HEAD");
      }
      return {
        commit: parsed.data.headCommit,
        baselineRule: "working-tree-head",
      };
    case "staged":
      if (parsed.data.headCommit === undefined) {
        throw sourceError("AMBIGUOUS_STAGED_HEAD");
      }
      return {
        commit: parsed.data.headCommit,
        baselineRule: "staged-head",
      };
  }
}

async function canonicalGitRoot(
  requestedRoot: string,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  let canonicalRequestedRoot: string;
  try {
    canonicalRequestedRoot = await realpath(requestedRoot);
  } catch {
    throw sourceError("INVALID_REPOSITORY_ROOT");
  }

  const result = await runTrustedTextGit(
    canonicalRequestedRoot,
    ["rev-parse", "--show-toplevel"],
    signal,
  );
  if (
    result.isMaxBuffer ||
    result.exitCode !== 0 ||
    result.stdout.length === 0
  ) {
    throw sourceError("NOT_A_GIT_REPOSITORY");
  }

  try {
    return await realpath(result.stdout);
  } catch {
    throw sourceError("INVALID_GIT_ROOT");
  }
}

async function assertCommitExists(
  repositoryRoot: string,
  commit: string,
  signal: AbortSignal,
): Promise<void> {
  let objectId: string;
  try {
    objectId = parseGitObjectId(commit);
  } catch {
    throw sourceError("INVALID_COMMIT_ID");
  }
  const result = await runTrustedTextGit(
    repositoryRoot,
    ["cat-file", "-e", `${objectId}^{commit}`],
    signal,
  );
  if (result.isMaxBuffer || result.exitCode !== 0) {
    throw sourceError("UNREADABLE_COMMIT");
  }
}

function parseTreeEntry(
  output: string,
  expectedPath: string,
): { readonly mode: string; readonly objectId: string } | undefined {
  if (output.length === 0) {
    return undefined;
  }
  const match = GIT_TREE_ENTRY_PATTERN.exec(output);
  const groups = match?.groups;
  if (
    groups?.["path"] !== expectedPath ||
    groups["type"] !== "blob" ||
    groups["mode"] === undefined ||
    groups["objectId"] === undefined
  ) {
    throw sourceError("AMBIGUOUS_TREE_ENTRY");
  }
  if (groups["mode"] === "120000") {
    throw sourceError("SYMLINK_CONFIG_PATH");
  }
  if (groups["mode"] !== "100644" && groups["mode"] !== "100755") {
    throw sourceError("UNSUPPORTED_CONFIG_OBJECT_MODE");
  }
  return Object.freeze({
    mode: groups["mode"],
    objectId: groups["objectId"],
  });
}

async function readBlob(
  repositoryRoot: string,
  objectId: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  signal.throwIfAborted();
  const cancelSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(GIT_TIMEOUT_MS),
  ]);
  try {
    const result = await execa(
      "git",
      ["--no-replace-objects", "cat-file", "blob", objectId],
      {
        cancelSignal,
        cwd: repositoryRoot,
        encoding: "buffer",
        env: TRUSTED_GIT_ENVIRONMENT,
        maxBuffer: GIT_METADATA_OUTPUT_LIMIT_BYTES,
        reject: false,
        shell: false,
        stripFinalNewline: false,
      },
    );
    if (result.isCanceled) {
      cancelSignal.throwIfAborted();
      throw sourceError("GIT_READ_CANCELED");
    }
    if (result.isMaxBuffer || result.exitCode !== 0) {
      throw sourceError("UNREADABLE_BLOB");
    }
    return new Uint8Array(result.stdout);
  } catch (error) {
    if (signal.aborted) {
      signal.throwIfAborted();
    }
    if (error instanceof DomainError) {
      throw error;
    }
    throw sourceError("UNREADABLE_BLOB");
  }
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digestInput = new Uint8Array(bytes.byteLength);
  digestInput.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", digestInput);
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `sha256:${hex}`;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export async function buildTrustedExecutionConfigProvenance(
  reference: TrustedExecutionConfigRef,
  contents: readonly TrustedConfigContent[],
): Promise<TrustedExecutionConfigProvenance> {
  const seenPaths = new Set<string>();
  const contentHashes: { path: string; contentHash: string }[] = [];
  for (const content of [...contents].sort((left, right) =>
    compareText(left.path, right.path),
  )) {
    if (!isAllowedTrustedPath(content.path) || seenPaths.has(content.path)) {
      throw sourceError("AMBIGUOUS_CONTENT_HASH_SOURCE");
    }
    seenPaths.add(content.path);
    contentHashes.push({
      path: content.path,
      contentHash: await sha256(content.bytes),
    });
  }

  return TrustedExecutionConfigProvenanceSchema.parse({
    commit: reference.commit,
    baselineRule: reference.baselineRule,
    contentHashes,
  });
}

export class GitTrustedExecutionConfigSource
  implements TrustedExecutionConfigSource, WorkingTreeHeadSource
{
  public async resolveWorkingTreeHead(
    requestedRoot: string,
    signal: AbortSignal,
  ): Promise<TrustedExecutionConfigRef> {
    const repositoryRoot = await canonicalGitRoot(requestedRoot, signal);
    const result = await runTrustedTextGit(
      repositoryRoot,
      ["rev-parse", "--verify", "HEAD^{commit}"],
      signal,
    );
    if (result.isMaxBuffer || result.exitCode !== 0) {
      throw sourceError("AMBIGUOUS_WORKING_TREE_HEAD");
    }
    let commit: string;
    try {
      commit = parseGitObjectId(result.stdout);
    } catch {
      throw sourceError("INVALID_COMMIT_ID");
    }
    await assertCommitExists(repositoryRoot, commit, signal);
    return Object.freeze({
      repositoryRoot,
      commit,
      baselineRule: "working-tree-head",
    });
  }

  public async resolve(
    input: ReviewScopeInput,
    signal: AbortSignal,
  ): Promise<TrustedExecutionConfigRef> {
    const selected = requiredCommit(input);
    const repositoryRoot = await canonicalGitRoot(input.repositoryRoot, signal);
    await assertCommitExists(repositoryRoot, selected.commit, signal);
    return Object.freeze({
      repositoryRoot,
      commit: selected.commit,
      baselineRule: selected.baselineRule,
    });
  }

  public async read(
    reference: TrustedExecutionConfigRef,
    repositoryRelativePath: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | undefined> {
    signal.throwIfAborted();
    if (!isAllowedTrustedPath(repositoryRelativePath)) {
      throw sourceError("UNAPPROVED_CONFIG_PATH");
    }
    await assertCommitExists(
      reference.repositoryRoot,
      reference.commit,
      signal,
    );
    const result = await runTrustedTextGit(
      reference.repositoryRoot,
      [
        "ls-tree",
        "-z",
        "--full-tree",
        reference.commit,
        "--",
        repositoryRelativePath,
      ],
      signal,
    );
    if (result.isMaxBuffer || result.exitCode !== 0) {
      throw sourceError("UNREADABLE_TREE");
    }
    const entry = parseTreeEntry(result.stdout, repositoryRelativePath);
    return entry === undefined
      ? undefined
      : readBlob(reference.repositoryRoot, entry.objectId, signal);
  }
}
