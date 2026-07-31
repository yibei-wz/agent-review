import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  watch,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { IsolatedCliTestRuntime } from "../helpers/isolated-cli-test-runtime.js";

const fixtureDirectories: string[] = [];
const runtimes: IsolatedCliTestRuntime[] = [];

async function createCliProject(source: string): Promise<string> {
  const repositoryRoot = await mkdtemp(
    join(tmpdir(), "agent-review-cli-runtime-fixture-"),
  );
  fixtureDirectories.push(repositoryRoot);
  await mkdir(join(repositoryRoot, "src", "cli"), { recursive: true });
  await writeFile(
    join(repositoryRoot, "package.json"),
    '{"name":"cli-runtime-fixture","type":"module"}\n',
    "utf8",
  );
  await writeFile(
    join(repositoryRoot, "tsconfig.build.json"),
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        moduleResolution: "NodeNext",
        outDir: "dist",
        rootDir: "src",
        strict: true,
        target: "ES2023",
      },
      include: ["src/**/*.ts"],
    }),
    "utf8",
  );
  await writeFile(
    join(repositoryRoot, "src", "cli", "program.ts"),
    source,
    "utf8",
  );
  return repositoryRoot;
}

function createRuntime(
  repositoryRoot: string,
  temporaryDirectoryPrefix = "agent-review-cli-test-build-",
): IsolatedCliTestRuntime {
  const runtime = new IsolatedCliTestRuntime({
    repositoryRoot,
    sourceEntryPoint: join(repositoryRoot, "src", "cli", "program.ts"),
    temporaryDirectoryPrefix,
    tsconfigPath: join(repositoryRoot, "tsconfig.build.json"),
  });
  runtimes.push(runtime);
  return runtime;
}

async function waitForFile(path: string): Promise<void> {
  try {
    await access(path);
    return;
  } catch {
    // The watcher below provides the deterministic readiness signal.
  }
  const watcher = watch(dirname(path));
  try {
    for await (const event of watcher) {
      if (
        event.filename === null ||
        event.filename === path.split("/").at(-1)
      ) {
        try {
          await access(path);
          return;
        } catch {
          // Continue until the matching file exists.
        }
      }
    }
  } finally {
    await watcher.return?.();
  }
}

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.cleanup()));
  await Promise.all(
    fixtureDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

describe("IsolatedCliTestRuntime", () => {
  it("builds once outside repository dist and reuses that compiled entry", async () => {
    const repositoryRoot = await createCliProject(
      'const value: string = "compiled-v1"; console.log(value);\n',
    );
    await mkdir(join(repositoryRoot, "dist", "cli"), { recursive: true });
    await writeFile(
      join(repositoryRoot, "dist", "cli", "program.js"),
      'console.log("stale-dist");\n',
      "utf8",
    );
    const runtime = createRuntime(repositoryRoot);

    const firstBuild = await runtime.setup();
    await writeFile(
      join(repositoryRoot, "src", "cli", "program.ts"),
      'const value: string = "source-v2"; console.log(value);\n',
      "utf8",
    );
    const secondBuild = await runtime.setup();
    const firstRun = await runtime.runCli([], repositoryRoot);
    const secondRun = await runtime.runCli([], repositoryRoot);

    expect(secondBuild.entryPoint).toBe(firstBuild.entryPoint);
    expect(firstBuild.entryPoint).not.toBe(
      join(repositoryRoot, "dist", "cli", "program.js"),
    );
    expect(firstRun).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: "compiled-v1",
    });
    expect(secondRun).toEqual(firstRun);
    await expect(
      readFile(join(repositoryRoot, "dist", "cli", "program.js"), "utf8"),
    ).resolves.toContain("stale-dist");
  });

  it("fails a broken isolated build without falling back to source or repository dist", async () => {
    const repositoryRoot = await createCliProject(
      'const value: string = 1; console.log("source-fallback", value);\n',
    );
    await mkdir(join(repositoryRoot, "dist", "cli"), { recursive: true });
    await writeFile(
      join(repositoryRoot, "dist", "cli", "program.js"),
      'console.log("stale-dist-fallback");\n',
      "utf8",
    );
    const prefix = `agent-review-cli-build-failure-${randomUUID()}-`;
    const runtime = createRuntime(repositoryRoot, prefix);

    await expect(runtime.runCli([], repositoryRoot)).rejects.toThrow();

    expect(
      (await readdir(tmpdir())).filter((name) => name.startsWith(prefix)),
    ).toEqual([]);
  });

  it("uses tsx only for an explicit source entry", async () => {
    const repositoryRoot = await createCliProject(
      'const value: string = "source-entry"; console.log(value);\n',
    );
    const runtime = createRuntime(repositoryRoot);

    const result = await runtime.runSourceCli([], repositoryRoot);

    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: "source-entry" });
    expect(runtime.buildDirectory).toBeUndefined();
  });

  it("reuses a provided isolated build without rebuilding or deleting its owner directory", async () => {
    const repositoryRoot = await createCliProject(
      'const value: string = "provided-build"; console.log(value);\n',
    );
    const owner = createRuntime(repositoryRoot);
    const build = await owner.setup();
    await writeFile(
      join(repositoryRoot, "src", "cli", "program.ts"),
      'const value: string = "changed-source"; console.log(value);\n',
      "utf8",
    );
    const consumer = new IsolatedCliTestRuntime({
      isolatedBuild: build,
      repositoryRoot,
      sourceEntryPoint: join(repositoryRoot, "src", "cli", "program.ts"),
      tsconfigPath: join(repositoryRoot, "tsconfig.build.json"),
    });
    runtimes.push(consumer);

    const result = await consumer.runCli([], repositoryRoot);
    await consumer.cleanup();

    expect(result.stdout).toBe("provided-build");
    await expect(access(build.buildDirectory)).resolves.toBeUndefined();
  });

  it("untracks failed and timed-out source children", async () => {
    const repositoryRoot = await createCliProject("process.exitCode = 7;\n");
    const runtime = createRuntime(repositoryRoot);
    const failed = await runtime.runSourceCli([], repositoryRoot);
    await writeFile(
      join(repositoryRoot, "src", "cli", "program.ts"),
      "setInterval(() => undefined, 1_000);\n",
      "utf8",
    );

    const timedOut = await runtime.runSourceCli([], repositoryRoot, undefined, {
      timeoutMilliseconds: 100,
    });

    expect(failed.exitCode).toBe(7);
    expect(timedOut.exitCode).toBe(1);
    expect(runtime.activeProcessCount).toBe(0);
  });

  it("terminates an active child and removes its isolated build during cleanup", async () => {
    const repositoryRoot = await createCliProject('console.log("compiled");\n');
    const runtime = createRuntime(repositoryRoot);
    const build = await runtime.setup();
    const markerPath = join(repositoryRoot, "source-ready.marker");
    const sourceEntryPoint = join(repositoryRoot, "active-source.ts");
    await writeFile(
      sourceEntryPoint,
      [
        'import { writeFileSync } from "node:fs";',
        `writeFileSync(${JSON.stringify(markerPath)}, "ready");`,
        "setInterval(() => undefined, 1_000);",
        "",
      ].join("\n"),
      "utf8",
    );
    const pendingRun = runtime.runSourceCli(
      [],
      repositoryRoot,
      sourceEntryPoint,
    );
    await waitForFile(markerPath);

    await runtime.cleanup();
    const result = await pendingRun;

    expect(result.exitCode).toBe(1);
    expect(runtime.activeProcessCount).toBe(0);
    await expect(access(build.buildDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
