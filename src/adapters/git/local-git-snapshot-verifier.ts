import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { execa } from "execa";

import type {
  ChangeProvider,
  ReviewScopeInput,
  ReviewSnapshotVerificationInput,
  ReviewSnapshotVerifier,
} from "../../application/ports.js";
import type { CandidateExecutionConfigChange } from "../../application/validate-candidate-execution-config.js";
import {
  ChangeSetSchema,
  MechanicalRepositoryPathSchema,
  ReviewRequestSchema,
  type ChangedFile,
  type ChangeSet,
} from "../../protocol/index.js";
import { parseGitObjectId } from "./git-diff-parser.js";
import { GIT_METADATA_OUTPUT_LIMIT_BYTES } from "./git-process.js";

const CANDIDATE_PACK_PATH_PATTERN =
  /^\.agent-review\/check-packs\/[A-Za-z0-9][A-Za-z0-9._-]*\.yaml$/u;
const CANDIDATE_FIXED_PATHS: ReadonlySet<string> = new Set([
  ".agent-review/checks.yaml",
  ".agent-review/config.yaml",
]);
const GIT_INDEX_ENTRY_PATTERN =
  /^(?<mode>[0-9]{6}) (?<objectId>[0-9a-f]{40}|[0-9a-f]{64}) (?<stage>[0-3])\t(?<path>[^\0]+)\0$/u;
const GIT_TREE_ENTRY_PATTERN =
  /^(?<mode>[0-9]{6}) blob (?<objectId>[0-9a-f]{40}|[0-9a-f]{64})\t(?<path>[^\0]+)\0$/u;
const GIT_TIMEOUT_MS = 30_000;
const GIT_ENVIRONMENT = Object.freeze({
  GIT_ALLOW_PROTOCOL: "",
  GIT_NO_LAZY_FETCH: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_TERMINAL_PROMPT: "0",
});

interface CandidateGitEntry {
  readonly mode: string;
  readonly objectId: string;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isCandidateConfigPath(path: string): boolean {
  return (
    MechanicalRepositoryPathSchema.safeParse(path).success &&
    (CANDIDATE_FIXED_PATHS.has(path) || CANDIDATE_PACK_PATH_PATTERN.test(path))
  );
}

function validationStatus(
  status: ChangedFile["status"],
): CandidateExecutionConfigChange["status"] {
  switch (status) {
    case "added":
    case "untracked":
      return "added";
    case "deleted":
      return "deleted";
    case "copied":
    case "modified":
    case "renamed":
    case "type-changed":
      return "modified";
    case "unmerged":
      return "unmerged";
  }
}

function containedPath(repositoryRoot: string, repositoryPath: string): string {
  const target = resolve(repositoryRoot, repositoryPath);
  const relativePath = relative(repositoryRoot, target);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error("Candidate configuration path escaped the repository");
  }
  return target;
}

async function runGitBuffer(
  repositoryRoot: string,
  arguments_: readonly string[],
  signal: AbortSignal,
): Promise<Uint8Array | undefined> {
  signal.throwIfAborted();
  const cancelSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(GIT_TIMEOUT_MS),
  ]);
  const result = await execa("git", ["--no-replace-objects", ...arguments_], {
    cancelSignal,
    cwd: repositoryRoot,
    encoding: "buffer",
    env: GIT_ENVIRONMENT,
    maxBuffer: GIT_METADATA_OUTPUT_LIMIT_BYTES,
    reject: false,
    shell: false,
    stripFinalNewline: false,
  });
  if (result.isCanceled) {
    cancelSignal.throwIfAborted();
  }
  if (result.isMaxBuffer || result.exitCode !== 0) {
    return undefined;
  }
  return new Uint8Array(result.stdout);
}

function parseGitEntry(
  bytes: Uint8Array,
  expectedPath: string,
  sourceKind: "index" | "tree",
): CandidateGitEntry | undefined {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  const pattern =
    sourceKind === "index" ? GIT_INDEX_ENTRY_PATTERN : GIT_TREE_ENTRY_PATTERN;
  const matches = [...source.matchAll(new RegExp(pattern, "gu"))];
  if (matches.length !== 1 || matches[0]?.[0] !== source) {
    return undefined;
  }
  const groups = matches[0].groups;
  if (
    groups?.["path"] !== expectedPath ||
    groups["mode"] === undefined ||
    groups["objectId"] === undefined ||
    (sourceKind === "index" && groups["stage"] !== "0")
  ) {
    return undefined;
  }
  try {
    return Object.freeze({
      mode: groups["mode"],
      objectId: parseGitObjectId(groups["objectId"]),
    });
  } catch {
    return undefined;
  }
}

async function gitCandidateEntry(
  repositoryRoot: string,
  changeSet: ChangeSet,
  path: string,
  signal: AbortSignal,
): Promise<CandidateGitEntry | undefined> {
  const arguments_ =
    changeSet.scope.kind === "staged"
      ? ["ls-files", "--stage", "-z", "--", path]
      : [
          "ls-tree",
          "-z",
          "--full-tree",
          changeSet.headCommit ?? "",
          "--",
          path,
        ];
  if (changeSet.scope.kind !== "staged" && changeSet.headCommit === undefined) {
    return undefined;
  }
  const output = await runGitBuffer(repositoryRoot, arguments_, signal);
  return output === undefined
    ? undefined
    : parseGitEntry(
        output,
        path,
        changeSet.scope.kind === "staged" ? "index" : "tree",
      );
}

async function candidateChangeFromGit(
  repositoryRoot: string,
  changeSet: ChangeSet,
  file: ChangedFile,
  signal: AbortSignal,
): Promise<CandidateExecutionConfigChange> {
  const status = validationStatus(file.status);
  if (status === "deleted") {
    return Object.freeze({ path: file.path, status, entryKind: "file" });
  }
  const entry = await gitCandidateEntry(
    repositoryRoot,
    changeSet,
    file.path,
    signal,
  );
  if (entry === undefined) {
    return Object.freeze({ path: file.path, status, entryKind: "other" });
  }
  if (entry.mode === "120000") {
    return Object.freeze({ path: file.path, status, entryKind: "symlink" });
  }
  if (entry.mode !== "100644" && entry.mode !== "100755") {
    return Object.freeze({ path: file.path, status, entryKind: "other" });
  }
  const contents = await runGitBuffer(
    repositoryRoot,
    ["cat-file", "blob", entry.objectId],
    signal,
  );
  return contents === undefined
    ? Object.freeze({ path: file.path, status, entryKind: "other" })
    : Object.freeze({ path: file.path, status, entryKind: "file", contents });
}

async function candidateChangeFromWorkingTree(
  repositoryRoot: string,
  file: ChangedFile,
): Promise<CandidateExecutionConfigChange> {
  const status = validationStatus(file.status);
  if (status === "deleted") {
    return Object.freeze({ path: file.path, status, entryKind: "file" });
  }
  const path = containedPath(repositoryRoot, file.path);
  try {
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink()) {
      return Object.freeze({ path: file.path, status, entryKind: "symlink" });
    }
    if (!metadata.isFile()) {
      return Object.freeze({ path: file.path, status, entryKind: "other" });
    }
    const canonicalPath = await realpath(path);
    const canonicalRelativePath = relative(repositoryRoot, canonicalPath);
    if (
      canonicalRelativePath.length === 0 ||
      canonicalRelativePath === ".." ||
      canonicalRelativePath.startsWith(`..${sep}`) ||
      isAbsolute(canonicalRelativePath)
    ) {
      return Object.freeze({ path: file.path, status, entryKind: "other" });
    }
    return Object.freeze({
      path: file.path,
      status,
      entryKind: "file",
      contents: new Uint8Array(await readFile(canonicalPath)),
    });
  } catch {
    return Object.freeze({ path: file.path, status, entryKind: "other" });
  }
}

function expectedTrustedCommit(
  changeSet: ChangeSet,
  baselineRule: ReviewSnapshotVerificationInput["trustedExecutionConfig"]["baselineRule"],
): string | undefined {
  switch (baselineRule) {
    case "branch-base":
    case "commit-parent":
      return changeSet.baseCommit;
    case "working-tree-head":
    case "staged-head":
      return changeSet.headCommit;
  }
}

export class LocalGitSnapshotVerifier implements ReviewSnapshotVerifier {
  readonly #changeProvider: ChangeProvider;

  public constructor(changeProvider: ChangeProvider) {
    this.#changeProvider = changeProvider;
  }

  public async verify(
    input: ReviewSnapshotVerificationInput,
    signal: AbortSignal,
  ): Promise<boolean> {
    signal.throwIfAborted();
    const request = ReviewRequestSchema.parse(input.request);
    const original = ChangeSetSchema.parse(input.changeSet);
    let current: ChangeSet;
    try {
      current = ChangeSetSchema.parse(
        await this.#changeProvider.collect(request, signal),
      );
    } catch {
      signal.throwIfAborted();
      return false;
    }
    return (
      current.workingTreeFingerprint === original.workingTreeFingerprint &&
      current.baseCommit === original.baseCommit &&
      current.headCommit === original.headCommit &&
      JSON.stringify(current.scope) === JSON.stringify(original.scope) &&
      expectedTrustedCommit(
        current,
        input.trustedExecutionConfig.baselineRule,
      ) === input.trustedExecutionConfig.commit
    );
  }

  public async readCandidateExecutionConfigChanges(
    input: ReviewScopeInput,
    signal: AbortSignal,
  ): Promise<readonly CandidateExecutionConfigChange[]> {
    signal.throwIfAborted();
    const changeSet = ChangeSetSchema.parse(input.changeSet);
    const repositoryRoot = await realpath(input.repositoryRoot);
    const changes: CandidateExecutionConfigChange[] = [];
    for (const file of changeSet.files.toSorted((left, right) =>
      compareText(left.path, right.path),
    )) {
      signal.throwIfAborted();
      if (
        file.status === "renamed" &&
        file.oldPath !== undefined &&
        isCandidateConfigPath(file.oldPath)
      ) {
        changes.push(
          Object.freeze({
            path: file.oldPath,
            status: "deleted",
            entryKind: "file",
          }),
        );
      }
      if (isCandidateConfigPath(file.path)) {
        changes.push(
          changeSet.scope.kind === "working-tree"
            ? await candidateChangeFromWorkingTree(repositoryRoot, file)
            : await candidateChangeFromGit(
                repositoryRoot,
                changeSet,
                file,
                signal,
              ),
        );
      }
    }
    return Object.freeze(
      changes.toSorted((left, right) =>
        compareText(
          typeof left.path === "string" ? left.path : "",
          typeof right.path === "string" ? right.path : "",
        ),
      ),
    );
  }
}
