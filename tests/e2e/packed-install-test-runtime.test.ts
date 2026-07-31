import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { execa } from "execa";
import { describe, expect, it } from "vitest";

import { createTestCommandLauncher } from "../helpers/packed-install-test-runtime.js";

async function createPositionDependentTool(root: string): Promise<string> {
  const toolRoot = join(root, "fixture tool");
  const binDirectory = join(toolRoot, "bin");
  const libraryDirectory = join(toolRoot, "lib");
  await mkdir(binDirectory, { recursive: true });
  await mkdir(libraryDirectory, { recursive: true });

  await writeFile(
    join(libraryDirectory, "entry.mjs"),
    [
      "const arguments_ = process.argv.slice(2);",
      "process.stdout.write(`stdout:${JSON.stringify(arguments_)}\\n`);",
      "process.stderr.write(`stderr:${JSON.stringify(arguments_)}\\n`);",
      'const signal = process.env["SYNTHETIC_TOOL_SIGNAL"];',
      'if (signal === "SIGTERM") {',
      "  process.kill(process.pid, signal);",
      "} else {",
      '  process.exitCode = Number.parseInt(process.env["SYNTHETIC_TOOL_EXIT_CODE"] ?? "0", 10);',
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  const executable = join(binDirectory, "tool");
  await writeFile(
    executable,
    '#!/bin/sh\nexec node "$(dirname "$0")/../lib/entry.mjs" "$@"\n',
    { encoding: "utf8", mode: 0o700 },
  );
  return executable;
}

function isolatedEnvironment(
  home: string,
  additions: Readonly<Record<string, string>> = {},
): Readonly<Record<string, string>> {
  return {
    HOME: home,
    PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
    ...additions,
  };
}

describe("packed-install command launcher", () => {
  it("preserves a position-dependent executable location and process contract", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent review launcher "));
    try {
      const originalExecutable = await createPositionDependentTool(root);
      const emptyHome = join(root, "empty home");
      const commandDirectory = join(root, "relocated commands");
      await mkdir(emptyHome);
      await mkdir(commandDirectory);

      const arguments_ = ["plain", "two words", "literal;$()"];
      const relocatedExecutable = join(commandDirectory, "relocated-tool");
      await symlink(originalExecutable, relocatedExecutable);
      const relocatedResult = await execa(relocatedExecutable, arguments_, {
        env: isolatedEnvironment(emptyHome),
        extendEnv: false,
        reject: false,
        shell: false,
      });
      expect(relocatedResult.exitCode).not.toBe(0);
      expect(relocatedResult.stderr).toContain("entry.mjs");

      const launcher = join(commandDirectory, "pnpm");
      await createTestCommandLauncher({
        executable: originalExecutable,
        launcher,
      });
      const launcherMetadata = await lstat(launcher);
      expect(launcherMetadata.isFile()).toBe(true);
      expect(launcherMetadata.isSymbolicLink()).toBe(false);

      const successfulResult = await execa(launcher, arguments_, {
        env: isolatedEnvironment(emptyHome),
        extendEnv: false,
        reject: false,
        shell: false,
      });
      const expectedArguments = JSON.stringify(arguments_);
      expect(successfulResult.exitCode).toBe(0);
      expect(successfulResult.stdout).toBe(`stdout:${expectedArguments}`);
      expect(successfulResult.stderr).toBe(`stderr:${expectedArguments}`);

      const failedResult = await execa(launcher, arguments_, {
        env: isolatedEnvironment(emptyHome, {
          SYNTHETIC_TOOL_EXIT_CODE: "7",
        }),
        extendEnv: false,
        reject: false,
        shell: false,
      });
      expect(failedResult.exitCode).toBe(7);
      expect(failedResult.stdout).toBe(`stdout:${expectedArguments}`);
      expect(failedResult.stderr).toBe(`stderr:${expectedArguments}`);
      expect(await readdir(emptyHome)).toEqual([]);

      const signaledResult = await execa(launcher, [], {
        env: isolatedEnvironment(emptyHome, {
          SYNTHETIC_TOOL_SIGNAL: "SIGTERM",
        }),
        extendEnv: false,
        reject: false,
        shell: false,
      });
      expect(signaledResult.exitCode).toBeUndefined();
      expect(signaledResult.signal).toBe("SIGTERM");
    } finally {
      await rm(root, { force: true, recursive: true });
    }

    await expect(lstat(root)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
