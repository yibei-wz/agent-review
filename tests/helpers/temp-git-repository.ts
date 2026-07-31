import { mkdtemp, mkdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { execa } from "execa";

export interface TempGitRepository {
  readonly root: string;
  readonly cleanup: () => Promise<void>;
  readonly commitAll: (message: string) => Promise<string>;
  readonly git: (arguments_: readonly string[]) => Promise<string>;
  readonly removeFile: (path: string) => Promise<void>;
  readonly writeFile: (
    path: string,
    contents: string | Uint8Array,
  ) => Promise<void>;
}

function resolveContainedPath(root: string, path: string): string {
  const resolvedPath = resolve(root, path);
  const relativePath = relative(root, resolvedPath);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error(`Test path escapes the temporary repository: ${path}`);
  }
  return resolvedPath;
}

export async function createTempGitRepository(): Promise<TempGitRepository> {
  const root = await mkdtemp(join(tmpdir(), "agent-review-git-"));

  async function git(arguments_: readonly string[]): Promise<string> {
    const result = await execa("git", arguments_, {
      cwd: root,
      shell: false,
    });
    return result.stdout;
  }

  await git(["init", "--quiet", "--initial-branch=main"]);
  await git(["config", "user.email", "agent-review@example.invalid"]);
  await git(["config", "user.name", "Agent Review Test"]);

  return Object.freeze({
    root,
    async cleanup(): Promise<void> {
      await rm(root, { force: true, recursive: true });
    },
    async commitAll(message: string): Promise<string> {
      await git(["add", "--all"]);
      await git(["commit", "--quiet", "--message", message]);
      return git(["rev-parse", "HEAD"]);
    },
    git,
    async removeFile(path: string): Promise<void> {
      await unlink(resolveContainedPath(root, path));
    },
    async writeFile(
      path: string,
      contents: string | Uint8Array,
    ): Promise<void> {
      const target = resolveContainedPath(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, contents);
    },
  });
}
