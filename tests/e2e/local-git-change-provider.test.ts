import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { LocalGitChangeProvider } from "../../src/adapters/git/local-git-change-provider.js";
import { DomainError, type DomainErrorCode } from "../../src/domain/errors.js";
import {
  ReviewRequestSchema,
  type ChangeScope,
  type ReviewRequest,
} from "../../src/protocol/index.js";
import {
  createTempGitRepository,
  type TempGitRepository,
} from "../helpers/temp-git-repository.js";

function createRequest(
  repositoryRoot: string,
  scope: ChangeScope,
): ReviewRequest {
  return ReviewRequestSchema.parse({
    schemaVersion: "1.0",
    repositoryRoot,
    scope,
    provider: "basic",
    acceptanceCriteria: ["Collect the requested Git changes."],
    issueReferences: [],
  });
}

async function expectDomainError(
  promise: Promise<unknown>,
  code: DomainErrorCode,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof DomainError)) {
      throw error;
    }
    expect(error.code).toBe(code);
    return;
  }

  throw new Error(`Expected DomainError with code ${code}`);
}

async function createRepositoryWithInitialCommit(): Promise<TempGitRepository> {
  const repository = await createTempGitRepository();
  await repository.writeFile(
    "src/tracked file.ts",
    "export const value = 1;\n",
  );
  await repository.writeFile("src/unstaged.ts", "export const unstaged = 1;\n");
  await repository.commitAll("initial");
  return repository;
}

describe("LocalGitChangeProvider", () => {
  it("collects working-tree changes including full untracked-file patches", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      await repository.writeFile(
        "src/tracked file.ts",
        "export const value = 2;\n",
      );
      await repository.git(["add", "--", "src/tracked file.ts"]);
      await repository.writeFile(
        "src/tracked file.ts",
        "export const value = 3;\n",
      );
      await repository.writeFile(
        "src/unstaged.ts",
        "export const unstaged = 2;\n",
      );
      await repository.writeFile(
        "src/untracked file.ts",
        "export const untracked = true;\n",
      );
      const provider = new LocalGitChangeProvider();
      const request = createRequest(repository.root, { kind: "working-tree" });

      const first = await provider.collect(
        request,
        new AbortController().signal,
      );
      const repeated = await provider.collect(
        request,
        new AbortController().signal,
      );

      expect(first.files.map(({ path, status }) => ({ path, status }))).toEqual(
        [
          { path: "src/tracked file.ts", status: "modified" },
          { path: "src/unstaged.ts", status: "modified" },
          { path: "src/untracked file.ts", status: "untracked" },
        ],
      );
      expect(first.files[0]?.patch).toContain("+export const value = 3;");
      expect(first.files[1]?.patch).toContain("+export const unstaged = 2;");
      expect(first.files[2]?.patch).toContain(
        "+export const untracked = true;",
      );
      expect(first.files.every((file) => !file.patchTruncated)).toBe(true);
      expect(first.warnings).toEqual([]);
      expect(first.workingTreeFingerprint).toBe(
        repeated.workingTreeFingerprint,
      );

      await repository.writeFile(
        "src/untracked file.ts",
        "export const untracked = false;\n",
      );
      const changed = await provider.collect(
        request,
        new AbortController().signal,
      );
      expect(changed.workingTreeFingerprint).not.toBe(
        first.workingTreeFingerprint,
      );
    } finally {
      await repository.cleanup();
    }
  });

  it("collects only staged changes for the staged scope", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      await repository.writeFile(
        "src/tracked file.ts",
        "export const value = 2;\n",
      );
      await repository.git(["add", "--", "src/tracked file.ts"]);
      await repository.writeFile(
        "src/tracked file.ts",
        "export const value = 3;\n",
      );
      await repository.writeFile("src/untracked.ts", "untracked\n");

      const result = await new LocalGitChangeProvider().collect(
        createRequest(repository.root, { kind: "staged" }),
        new AbortController().signal,
      );

      expect(
        result.files.map(({ path, status }) => ({ path, status })),
      ).toEqual([{ path: "src/tracked file.ts", status: "modified" }]);
      expect(result.files[0]?.patch).toContain("+export const value = 2;");
      expect(result.files[0]?.patch).not.toContain("+export const value = 3;");
      expect(result.files[0]?.patchTruncated).toBe(false);
      expect(result.warnings).toEqual([]);
    } finally {
      await repository.cleanup();
    }
  });

  it("collects branch changes from the merge base to HEAD", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      const baseCommit = await repository.git(["rev-parse", "HEAD"]);
      await repository.git(["switch", "--quiet", "--create", "feature"]);
      await repository.writeFile(
        "src/tracked file.ts",
        "export const value = 3;\n",
      );
      const headCommit = await repository.commitAll("feature change");
      await repository.git(["switch", "--quiet", "main"]);
      await repository.writeFile("src/main-only.ts", "main only\n");
      await repository.commitAll("advance main");
      await repository.git(["switch", "--quiet", "feature"]);

      const result = await new LocalGitChangeProvider().collect(
        createRequest(repository.root, { kind: "branch", baseRef: "main" }),
        new AbortController().signal,
      );

      expect(result.baseCommit).toBe(baseCommit);
      expect(result.headCommit).toBe(headCommit);
      expect(result.files).toHaveLength(1);
      expect(result.files[0]).toMatchObject({
        path: "src/tracked file.ts",
        status: "modified",
        patchTruncated: false,
      });
      expect(result.files[0]?.patch).toContain("+export const value = 3;");
      expect(result.files.map((file) => file.path)).not.toContain(
        "src/main-only.ts",
      );
      expect(result.warnings).toEqual([]);
    } finally {
      await repository.cleanup();
    }
  });

  it("collects exactly one commit against its first parent", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      const baseCommit = await repository.git(["rev-parse", "HEAD"]);
      await repository.writeFile(
        "src/tracked file.ts",
        "export const value = 4;\n",
      );
      const headCommit = await repository.commitAll("commit scope change");

      const result = await new LocalGitChangeProvider().collect(
        createRequest(repository.root, { kind: "commit", commit: headCommit }),
        new AbortController().signal,
      );

      expect(result.baseCommit).toBe(baseCommit);
      expect(result.headCommit).toBe(headCommit);
      expect(result.files).toHaveLength(1);
      expect(result.files[0]).toMatchObject({
        path: "src/tracked file.ts",
        status: "modified",
        patchTruncated: false,
      });
      expect(result.files[0]?.patch).toContain("+export const value = 4;");
      expect(result.warnings).toEqual([]);
    } finally {
      await repository.cleanup();
    }
  });

  it("uses current file contents for a working tree with no commits", async () => {
    const repository = await createTempGitRepository();
    try {
      await repository.writeFile("src/current.ts", "staged content\n");
      await repository.writeFile("src/deleted.ts", "staged then deleted\n");
      await repository.git(["add", "--all"]);
      await repository.writeFile("src/current.ts", "working content\n");
      await repository.removeFile("src/deleted.ts");

      const result = await new LocalGitChangeProvider().collect(
        createRequest(repository.root, { kind: "working-tree" }),
        new AbortController().signal,
      );

      expect(result.files.map((file) => file.path)).toEqual(["src/current.ts"]);
      expect(result.files[0]?.patch).toContain("+working content");
      expect(result.files[0]?.patch).not.toContain("+staged content");
      expect(result.warnings).toEqual([]);
    } finally {
      await repository.cleanup();
    }
  });

  it("omits tracked and untracked sensitive file contents", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      await repository.writeFile(".env", "TOKEN=baseline\n");
      await repository.writeFile(
        "keys/server.pem",
        "-----BEGIN PRIVATE KEY-----\nbaseline\n",
      );
      await repository.commitAll("add sensitive fixtures");
      await repository.writeFile(".env", "TOKEN=tracked-secret-value\n");
      await repository.writeFile(
        "keys/server.pem",
        "-----BEGIN PRIVATE KEY-----\nprivate-secret-value\n",
      );
      await repository.writeFile(
        "credentials.json",
        '{"password":"untracked-secret-value"}\n',
      );

      const result = await new LocalGitChangeProvider().collect(
        createRequest(repository.root, { kind: "working-tree" }),
        new AbortController().signal,
      );
      const serialized = JSON.stringify(result);

      expect(result.files.map((file) => file.path)).toEqual([
        ".env",
        "credentials.json",
        "keys/server.pem",
      ]);
      expect(result.files.every((file) => file.patch === undefined)).toBe(true);
      expect(result.files.every((file) => file.patchTruncated)).toBe(true);
      expect(result.warnings.map((warning) => warning.code)).toEqual([
        "SENSITIVE_FILE_OMITTED",
        "SENSITIVE_FILE_OMITTED",
        "SENSITIVE_FILE_OMITTED",
      ]);
      expect(serialized).not.toContain("tracked-secret-value");
      expect(serialized).not.toContain("private-secret-value");
      expect(serialized).not.toContain("untracked-secret-value");
    } finally {
      await repository.cleanup();
    }
  });

  it("does not execute a configured Git textconv driver", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      await repository.writeFile(
        ".gitattributes",
        "*.danger diff=agent-review-danger\n",
      );
      await repository.writeFile("src/payload.danger", "before\n");
      await repository.commitAll("add textconv fixture");
      await repository.git([
        "config",
        "diff.agent-review-danger.textconv",
        "/definitely/missing/agent-review-textconv",
      ]);
      await repository.writeFile("src/payload.danger", "after\n");

      const result = await new LocalGitChangeProvider().collect(
        createRequest(repository.root, { kind: "working-tree" }),
        new AbortController().signal,
      );

      expect(result.files[0]?.patch).toContain("+after");
      expect(result.warnings).toEqual([]);
    } finally {
      await repository.cleanup();
    }
  });

  it("enforces the real patch output limit and detects real binary patches", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      await repository.writeFile("src/large.txt", "small\n");
      await repository.writeFile("assets/data.bin", new Uint8Array([0, 1, 2]));
      await repository.commitAll("add size fixtures");
      await repository.writeFile("src/large.txt", `${"x".repeat(400_000)}\n`);
      await repository.writeFile("assets/data.bin", new Uint8Array([0, 3, 4]));

      const result = await new LocalGitChangeProvider().collect(
        createRequest(repository.root, { kind: "working-tree" }),
        new AbortController().signal,
      );
      const binary = result.files.find(
        (file) => file.path === "assets/data.bin",
      );
      const large = result.files.find((file) => file.path === "src/large.txt");

      expect(binary).toMatchObject({
        binary: true,
        patchTruncated: false,
      });
      expect(binary?.patch).toBeUndefined();
      expect(large).toMatchObject({
        binary: false,
        patchTruncated: true,
      });
      expect(large?.patch).toBeUndefined();
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]?.code).toBe("PATCH_TRUNCATED");
      expect(result.warnings[0]?.details?.["path"]).toBe("src/large.txt");
    } finally {
      await repository.cleanup();
    }
  });

  it("orders paths with locale-independent UTF-16 ordering", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      await repository.writeFile("z.ts", "z\n");
      await repository.writeFile("ä.ts", "umlaut\n");

      const result = await new LocalGitChangeProvider().collect(
        createRequest(repository.root, { kind: "working-tree" }),
        new AbortController().signal,
      );

      expect(result.files.map((file) => file.path)).toEqual(["z.ts", "ä.ts"]);
    } finally {
      await repository.cleanup();
    }
  });

  it("propagates a pre-aborted collection signal", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      await repository.writeFile(
        "src/tracked file.ts",
        "export const value = 2;\n",
      );
      const controller = new AbortController();
      controller.abort();

      await expect(
        new LocalGitChangeProvider().collect(
          createRequest(repository.root, { kind: "working-tree" }),
          controller.signal,
        ),
      ).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      await repository.cleanup();
    }
  });

  it("rejects repositories with no changes", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      await expectDomainError(
        new LocalGitChangeProvider().collect(
          createRequest(repository.root, { kind: "working-tree" }),
          new AbortController().signal,
        ),
        "EMPTY_CHANGE_SET",
      );
    } finally {
      await repository.cleanup();
    }
  });

  it("rejects invalid branch and commit references", async () => {
    const repository = await createRepositoryWithInitialCommit();
    try {
      const provider = new LocalGitChangeProvider();
      await expectDomainError(
        provider.collect(
          createRequest(repository.root, {
            kind: "branch",
            baseRef: "missing-branch",
          }),
          new AbortController().signal,
        ),
        "INVALID_GIT_REFERENCE",
      );
      await expectDomainError(
        provider.collect(
          createRequest(repository.root, {
            kind: "commit",
            commit: "missing-commit",
          }),
          new AbortController().signal,
        ),
        "INVALID_GIT_REFERENCE",
      );
    } finally {
      await repository.cleanup();
    }
  });

  it("rejects a directory that is not a Git repository", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agent-review-not-git-"));
    try {
      await expectDomainError(
        new LocalGitChangeProvider().collect(
          createRequest(directory, { kind: "working-tree" }),
          new AbortController().signal,
        ),
        "NOT_A_GIT_REPOSITORY",
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
});
