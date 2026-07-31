import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FileSystemLocalExecutableResolver } from "../../../../src/adapters/mechanical-checks/local-executable-resolver.js";

const temporaryRoots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "agent-review-executable-"));
  temporaryRoots.push(root);
  return root;
}

async function executable(path: string, markerPath: string): Promise<void> {
  await writeFile(
    path,
    `#!/bin/sh\ntouch ${JSON.stringify(markerPath)}\n`,
    "utf8",
  );
  await chmod(path, 0o755);
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("FileSystemLocalExecutableResolver", () => {
  it("resolves a repository-local executable path without executing it", async () => {
    const repositoryRoot = await temporaryRoot();
    const markerPath = join(repositoryRoot, "must-not-run");
    const executablePath = join(repositoryRoot, "gradlew");
    await executable(executablePath, markerPath);

    await expect(
      new FileSystemLocalExecutableResolver({ PATH: "" }).resolve(
        "./gradlew",
        repositoryRoot,
      ),
    ).resolves.toBe(await realpath(executablePath));
    await expect(access(markerPath)).rejects.toBeDefined();
  });

  it("resolves a bare executable from PATH without invoking a version command", async () => {
    const repositoryRoot = await temporaryRoot();
    const binRoot = await temporaryRoot();
    const markerPath = join(repositoryRoot, "path-tool-must-not-run");
    const executablePath = join(binRoot, "tool-check");
    await executable(executablePath, markerPath);
    const resolver = new FileSystemLocalExecutableResolver({
      PATH: [join(binRoot, "missing"), binRoot].join(delimiter),
    });

    await expect(resolver.resolve("tool-check", repositoryRoot)).resolves.toBe(
      await realpath(executablePath),
    );
    await expect(access(markerPath)).rejects.toBeDefined();
  });

  it("distinguishes a missing executable with undefined", async () => {
    const repositoryRoot = await temporaryRoot();
    await expect(
      new FileSystemLocalExecutableResolver({ PATH: "" }).resolve(
        "missing-tool",
        repositoryRoot,
      ),
    ).resolves.toBeUndefined();
  });

  it.each([
    "/usr/bin/tool",
    "../outside-tool",
    "./../outside-tool",
    "https://example.com/tool",
    "file://outside/tool",
    "folder\\tool",
  ])("rejects unsafe executable reference %s", async (command) => {
    const repositoryRoot = await temporaryRoot();
    await expect(
      new FileSystemLocalExecutableResolver({ PATH: "" }).resolve(
        command,
        repositoryRoot,
      ),
    ).resolves.toBeUndefined();
  });

  it("rejects a repository-relative executable symlink that escapes the repository", async () => {
    const repositoryRoot = await temporaryRoot();
    const outsideRoot = await temporaryRoot();
    const outsideExecutable = join(outsideRoot, "outside-tool");
    await executable(outsideExecutable, join(outsideRoot, "ran"));
    await symlink(outsideExecutable, join(repositoryRoot, "tool"));

    await expect(
      new FileSystemLocalExecutableResolver({ PATH: "" }).resolve(
        "./tool",
        repositoryRoot,
      ),
    ).resolves.toBeUndefined();
  });

  it("ignores non-executable files and empty PATH segments", async () => {
    const repositoryRoot = await temporaryRoot();
    const binRoot = await temporaryRoot();
    await mkdir(join(binRoot, "nested"));
    await writeFile(join(binRoot, "plain-file"), "not executable", "utf8");
    const resolver = new FileSystemLocalExecutableResolver({
      PATH: ["", binRoot, ""].join(delimiter),
    });

    await expect(
      resolver.resolve("plain-file", repositoryRoot),
    ).resolves.toBeUndefined();
  });
});
