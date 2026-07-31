import { lstat, realpath } from "node:fs/promises";
import { devNull } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";

import type { ChangeProvider } from "../../application/ports.js";
import { DomainError } from "../../domain/errors.js";
import {
  computeSnapshotHash,
  type JsonValue,
} from "../../domain/snapshot-hash.js";
import {
  ChangeSetSchema,
  RelativePathSchema,
  type ChangeScope,
  type ChangeSet,
  type ReviewRequest,
} from "../../protocol/index.js";
import {
  DEFAULT_PATCH_LIMITS,
  finalizeGitChanges,
  parseGitCommitParents,
  parseGitNameStatus,
  parseGitObjectId,
  type GitChange,
} from "./git-diff-parser.js";
import { runGit, type GitProcessResult } from "./git-process.js";

const PATCH_PROCESS_OUTPUT_LIMIT_BYTES =
  DEFAULT_PATCH_LIMITS.perFileBytes + 64 * 1024;
const PRIVATE_KEY_FILE_NAMES: ReadonlySet<string> = new Set([
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_rsa",
]);

interface CollectionPlan {
  readonly baseCommit?: string;
  readonly headCommit?: string;
  readonly nameStatusArguments: readonly string[];
  readonly patchArguments: (change: GitChange) => readonly string[];
  readonly patchExitCodes: readonly number[];
  readonly requireWorkingTreeFile?: boolean;
}

function assertGitSuccess(
  result: GitProcessResult,
  operation: string,
  allowedExitCodes: readonly number[] = [0],
): void {
  if (result.isMaxBuffer) {
    throw new Error(`Git output exceeded its limit while ${operation}`);
  }
  if (result.exitCode === null || !allowedExitCodes.includes(result.exitCode)) {
    throw new Error(`Git failed while ${operation}`);
  }
}

async function canonicalRepositoryRoot(
  requestedRoot: string,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  let canonicalRequestedRoot: string;
  try {
    canonicalRequestedRoot = await realpath(requestedRoot);
  } catch {
    throw new DomainError(
      "NOT_A_GIT_REPOSITORY",
      "The requested path is not a Git repository",
      { repositoryRoot: requestedRoot },
    );
  }
  signal.throwIfAborted();

  const result = await runGit(
    canonicalRequestedRoot,
    ["rev-parse", "--show-toplevel"],
    signal,
  );
  if (
    result.isMaxBuffer ||
    result.exitCode !== 0 ||
    result.stdout.length === 0
  ) {
    throw new DomainError(
      "NOT_A_GIT_REPOSITORY",
      "The requested path is not a Git repository",
      { repositoryRoot: requestedRoot },
    );
  }

  try {
    return await realpath(result.stdout);
  } catch {
    throw new DomainError(
      "NOT_A_GIT_REPOSITORY",
      "Git did not return a valid repository root",
      { repositoryRoot: requestedRoot },
    );
  }
}

async function tryResolveCommit(
  repositoryRoot: string,
  reference: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const result = await runGit(
    repositoryRoot,
    ["rev-parse", "--verify", "--end-of-options", `${reference}^{commit}`],
    signal,
  );
  if (result.isMaxBuffer) {
    throw new Error("Git output exceeded its limit while resolving a commit");
  }
  if (result.exitCode !== 0) {
    return undefined;
  }

  return parseGitObjectId(result.stdout);
}

async function resolveRequestedCommit(
  repositoryRoot: string,
  reference: string,
  signal: AbortSignal,
): Promise<string> {
  const commit = await tryResolveCommit(repositoryRoot, reference, signal);
  if (commit === undefined) {
    throw new DomainError(
      "INVALID_GIT_REFERENCE",
      "The requested Git reference does not resolve to a commit",
      { reference },
    );
  }
  return commit;
}

function pathArguments(change: GitChange): readonly string[] {
  return change.oldPath === undefined
    ? [change.path]
    : [change.oldPath, change.path];
}

function trackedDiffArguments(
  baseCommit: string,
  headCommit: string | undefined,
  change: GitChange,
): readonly string[] {
  return [
    "diff",
    "--binary",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--find-renames",
    baseCommit,
    ...(headCommit === undefined ? [] : [headCommit]),
    "--",
    ...pathArguments(change),
  ];
}

async function planForScope(
  repositoryRoot: string,
  scope: ChangeScope,
  signal: AbortSignal,
): Promise<CollectionPlan> {
  switch (scope.kind) {
    case "working-tree": {
      const headCommit = await tryResolveCommit(repositoryRoot, "HEAD", signal);
      return Object.freeze({
        ...(headCommit === undefined
          ? {}
          : { baseCommit: headCommit, headCommit }),
        nameStatusArguments:
          headCommit === undefined
            ? [
                "diff",
                "--cached",
                "--name-status",
                "-z",
                "--no-ext-diff",
                "--no-textconv",
                "--find-renames",
              ]
            : [
                "diff",
                "--name-status",
                "-z",
                "--no-ext-diff",
                "--no-textconv",
                "--find-renames",
                headCommit,
              ],
        patchArguments: (change: GitChange): readonly string[] =>
          headCommit === undefined
            ? [
                "diff",
                "--cached",
                "--binary",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--find-renames",
                "--",
                ...pathArguments(change),
              ]
            : trackedDiffArguments(headCommit, undefined, change),
        patchExitCodes: [0],
        ...(headCommit === undefined ? { requireWorkingTreeFile: true } : {}),
      });
    }
    case "staged": {
      const headCommit = await tryResolveCommit(repositoryRoot, "HEAD", signal);
      return Object.freeze({
        ...(headCommit === undefined
          ? {}
          : { baseCommit: headCommit, headCommit }),
        nameStatusArguments: [
          "diff",
          "--cached",
          "--name-status",
          "-z",
          "--no-ext-diff",
          "--no-textconv",
          "--find-renames",
        ],
        patchArguments: (change: GitChange): readonly string[] => [
          "diff",
          "--cached",
          "--binary",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--find-renames",
          "--",
          ...pathArguments(change),
        ],
        patchExitCodes: [0],
      });
    }
    case "branch": {
      const headCommit = await resolveRequestedCommit(
        repositoryRoot,
        "HEAD",
        signal,
      );
      const requestedBase = await resolveRequestedCommit(
        repositoryRoot,
        scope.baseRef,
        signal,
      );
      const mergeBaseResult = await runGit(
        repositoryRoot,
        ["merge-base", "--", requestedBase, headCommit],
        signal,
      );
      if (mergeBaseResult.exitCode !== 0) {
        throw new DomainError(
          "INVALID_GIT_REFERENCE",
          "The branch reference has no merge base with HEAD",
          { reference: scope.baseRef },
        );
      }
      assertGitSuccess(mergeBaseResult, "resolving the branch merge base");
      const baseCommit = parseGitObjectId(mergeBaseResult.stdout);
      return Object.freeze({
        baseCommit,
        headCommit,
        nameStatusArguments: [
          "diff",
          "--name-status",
          "-z",
          "--no-ext-diff",
          "--no-textconv",
          "--find-renames",
          baseCommit,
          headCommit,
        ],
        patchArguments: (change: GitChange): readonly string[] =>
          trackedDiffArguments(baseCommit, headCommit, change),
        patchExitCodes: [0],
      });
    }
    case "commit": {
      const headCommit = await resolveRequestedCommit(
        repositoryRoot,
        scope.commit,
        signal,
      );
      const parentsResult = await runGit(
        repositoryRoot,
        ["rev-list", "--parents", "--max-count=1", headCommit],
        signal,
      );
      assertGitSuccess(parentsResult, "resolving commit parents");
      const parentCommits = parseGitCommitParents(
        parentsResult.stdout,
        headCommit,
      );
      const baseCommit = parentCommits[0];

      if (baseCommit === undefined) {
        return Object.freeze({
          headCommit,
          nameStatusArguments: [
            "diff-tree",
            "--root",
            "--no-commit-id",
            "--name-status",
            "--recursive",
            "-z",
            "--find-renames",
            headCommit,
          ],
          patchArguments: (change: GitChange): readonly string[] => [
            "show",
            "--format=",
            "--binary",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
            headCommit,
            "--",
            ...pathArguments(change),
          ],
          patchExitCodes: [0],
        });
      }

      return Object.freeze({
        baseCommit,
        headCommit,
        nameStatusArguments: [
          "diff",
          "--name-status",
          "-z",
          "--no-ext-diff",
          "--no-textconv",
          "--find-renames",
          baseCommit,
          headCommit,
        ],
        patchArguments: (change: GitChange): readonly string[] =>
          trackedDiffArguments(baseCommit, headCommit, change),
        patchExitCodes: [0],
      });
    }
  }
}

function parseUntrackedPaths(output: string): readonly string[] {
  const paths: string[] = [];
  for (const token of output.split("\0")) {
    if (token.length > 0) {
      paths.push(RelativePathSchema.parse(token));
    }
  }
  return Object.freeze(paths);
}

function isSensitivePath(path: string): boolean {
  const fileName = path.split("/").at(-1)?.toLowerCase();
  if (fileName === undefined) {
    throw new Error("A changed path must contain a file name");
  }

  return (
    fileName === ".env" ||
    fileName.startsWith(".env.") ||
    fileName === ".credentials" ||
    fileName === "credential" ||
    fileName === "credentials" ||
    fileName.startsWith("credential.") ||
    fileName.startsWith("credentials.") ||
    fileName.endsWith(".key") ||
    fileName.endsWith(".pem") ||
    fileName.endsWith(".p12") ||
    fileName.endsWith(".pfx") ||
    PRIVATE_KEY_FILE_NAMES.has(fileName)
  );
}

function noIndexPatchArguments(path: string): readonly string[] {
  return [
    "diff",
    "--no-index",
    "--binary",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--",
    devNull,
    path,
  ];
}

function containedWorkingTreePath(
  repositoryRoot: string,
  path: string,
): string {
  const target = resolve(repositoryRoot, path);
  const relativePath = relative(repositoryRoot, target);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error("A Git path escaped the canonical repository root");
  }
  return target;
}

async function workingTreeFileExists(
  repositoryRoot: string,
  path: string,
): Promise<boolean> {
  try {
    await lstat(containedWorkingTreePath(repositoryRoot, path));
    return true;
  } catch {
    return false;
  }
}

async function collectUntrackedChanges(
  repositoryRoot: string,
  signal: AbortSignal,
): Promise<readonly GitChange[]> {
  const listResult = await runGit(
    repositoryRoot,
    ["ls-files", "--others", "--exclude-standard", "-z"],
    signal,
  );
  assertGitSuccess(listResult, "listing untracked files");

  const changes: GitChange[] = [];
  for (const path of parseUntrackedPaths(listResult.stdout)) {
    if (isSensitivePath(path)) {
      changes.push(
        Object.freeze({
          path,
          status: "untracked",
          patchOmittedReason: "sensitive",
        }),
      );
      continue;
    }
    const patchResult = await runGit(
      repositoryRoot,
      noIndexPatchArguments(path),
      signal,
      PATCH_PROCESS_OUTPUT_LIMIT_BYTES,
    );
    if (!patchResult.isMaxBuffer) {
      assertGitSuccess(patchResult, "collecting an untracked patch", [0, 1]);
    }
    const change: GitChange = Object.freeze({
      path,
      status: "untracked",
      patch: patchResult.stdout,
      ...(patchResult.isMaxBuffer ? { patchOutputTruncated: true } : {}),
    });
    changes.push(change);
  }
  return Object.freeze(changes);
}

async function collectPatches(
  repositoryRoot: string,
  changes: readonly GitChange[],
  plan: CollectionPlan,
  signal: AbortSignal,
): Promise<readonly GitChange[]> {
  const patchedChanges: GitChange[] = [];
  for (const change of changes) {
    if (
      plan.requireWorkingTreeFile === true &&
      !(await workingTreeFileExists(repositoryRoot, change.path))
    ) {
      continue;
    }
    if (isSensitivePath(change.path)) {
      patchedChanges.push(
        Object.freeze({ ...change, patchOmittedReason: "sensitive" }),
      );
      continue;
    }
    const patchResult = await runGit(
      repositoryRoot,
      plan.requireWorkingTreeFile === true
        ? noIndexPatchArguments(change.path)
        : plan.patchArguments(change),
      signal,
      PATCH_PROCESS_OUTPUT_LIMIT_BYTES,
    );
    if (!patchResult.isMaxBuffer) {
      assertGitSuccess(
        patchResult,
        "collecting a tracked patch",
        plan.requireWorkingTreeFile === true ? [0, 1] : plan.patchExitCodes,
      );
    }
    patchedChanges.push(
      Object.freeze({
        ...change,
        patch: patchResult.stdout,
        ...(patchResult.isMaxBuffer ? { patchOutputTruncated: true } : {}),
      }),
    );
  }
  return Object.freeze(patchedChanges);
}

function fingerprintScope(scope: ChangeScope): JsonValue {
  switch (scope.kind) {
    case "working-tree":
      return { kind: "working-tree" };
    case "staged":
      return { kind: "staged" };
    case "branch":
      return { baseRef: scope.baseRef, kind: "branch" };
    case "commit":
      return { commit: scope.commit, kind: "commit" };
  }
}

async function contentIdentity(
  repositoryRoot: string,
  scope: ChangeScope,
  headCommit: string | undefined,
  change: GitChange,
  signal: AbortSignal,
): Promise<string> {
  if (change.status === "deleted") {
    return "deleted";
  }
  if (isSensitivePath(change.path)) {
    return "sensitive-content-omitted";
  }

  let arguments_: readonly string[];
  switch (scope.kind) {
    case "working-tree":
      arguments_ = ["hash-object", "--no-filters", "--", change.path];
      break;
    case "staged":
      arguments_ = [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `:${change.path}`,
      ];
      break;
    case "branch":
    case "commit": {
      if (headCommit === undefined) {
        throw new Error("A committed scope must have a head commit");
      }
      arguments_ = [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${headCommit}:${change.path}`,
      ];
      break;
    }
  }

  const result = await runGit(repositoryRoot, arguments_, signal);
  assertGitSuccess(result, "calculating a changed-file identity");
  return parseGitObjectId(result.stdout);
}

async function calculateFingerprint(
  repositoryRoot: string,
  scope: ChangeScope,
  plan: CollectionPlan,
  changes: readonly GitChange[],
  signal: AbortSignal,
): Promise<string> {
  const files: JsonValue[] = [];
  for (const change of changes) {
    files.push({
      contentIdentity: await contentIdentity(
        repositoryRoot,
        scope,
        plan.headCommit,
        change,
        signal,
      ),
      oldPath: change.oldPath ?? null,
      path: change.path,
      status: change.status,
    });
  }

  return computeSnapshotHash({
    baseCommit: plan.baseCommit ?? null,
    files,
    headCommit: plan.headCommit ?? null,
    scope: fingerprintScope(scope),
  });
}

function compareUtf16(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

export class LocalGitChangeProvider implements ChangeProvider {
  public async collect(
    request: ReviewRequest,
    signal: AbortSignal,
  ): Promise<ChangeSet> {
    const repositoryRoot = await canonicalRepositoryRoot(
      request.repositoryRoot,
      signal,
    );
    const plan = await planForScope(repositoryRoot, request.scope, signal);
    const nameStatusResult = await runGit(
      repositoryRoot,
      plan.nameStatusArguments,
      signal,
    );
    assertGitSuccess(nameStatusResult, "collecting changed-file names");

    const trackedChanges = await collectPatches(
      repositoryRoot,
      parseGitNameStatus(nameStatusResult.stdout),
      plan,
      signal,
    );
    const untrackedChanges =
      request.scope.kind === "working-tree"
        ? await collectUntrackedChanges(repositoryRoot, signal)
        : [];
    const changes = [...trackedChanges, ...untrackedChanges].sort(
      (left, right) =>
        compareUtf16(left.path, right.path) ||
        compareUtf16(left.status, right.status),
    );

    if (changes.length === 0) {
      throw new DomainError(
        "EMPTY_CHANGE_SET",
        "The requested Git scope contains no changes",
        { scope: request.scope.kind },
      );
    }

    const finalized = finalizeGitChanges(changes);
    const workingTreeFingerprint = await calculateFingerprint(
      repositoryRoot,
      request.scope,
      plan,
      changes,
      signal,
    );

    return ChangeSetSchema.parse({
      schemaVersion: "1.0",
      scope: request.scope,
      ...(plan.baseCommit === undefined ? {} : { baseCommit: plan.baseCommit }),
      ...(plan.headCommit === undefined ? {} : { headCommit: plan.headCommit }),
      workingTreeFingerprint,
      files: finalized.files,
      warnings: finalized.warnings,
    });
  }
}
