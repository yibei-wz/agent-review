import { access, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import type { Readable } from "node:stream";

import { execa } from "execa";

const DEFAULT_BUILD_PREFIX = "agent-review-cli-test-build-";
const DEFAULT_COMPILED_ENTRY = join("cli", "program.js");
const require = createRequire(import.meta.url);
const TSC_ENTRY_POINT = require.resolve("typescript/bin/tsc");
const TSX_IMPORT = require.resolve("tsx");

export interface CliTestResult {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}

export interface IsolatedCliBuild {
  readonly buildDirectory: string;
  readonly durationMilliseconds: number;
  readonly entryPoint: string;
}

export interface CliTestRunOptions {
  readonly timeoutMilliseconds?: number;
}

export interface RunningCliTestProcess {
  readonly result: Promise<CliTestResult>;
  readonly stdout: Readable;
}

export interface IsolatedCliTestRuntimeOptions {
  readonly isolatedBuild?: IsolatedCliBuild;
  readonly repositoryRoot: string;
  readonly sourceEntryPoint: string;
  readonly temporaryDirectoryPrefix?: string;
  readonly tsconfigPath: string;
}

interface ManagedProcess {
  readonly completion: Promise<void>;
  readonly terminate: () => void;
}

function errorCode(error: unknown): string | undefined {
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

export class IsolatedCliTestRuntime {
  readonly #activeProcesses = new Set<ManagedProcess>();
  readonly #repositoryRoot: string;
  readonly #sourceEntryPoint: string;
  readonly #temporaryDirectoryPrefix: string;
  readonly #tsconfigPath: string;
  readonly #ownsBuildDirectory: boolean;
  #buildDirectory: string | undefined;
  #buildPromise: Promise<IsolatedCliBuild> | undefined;
  #cleaned = false;

  public constructor(options: IsolatedCliTestRuntimeOptions) {
    this.#repositoryRoot = resolve(options.repositoryRoot);
    this.#sourceEntryPoint = resolve(options.sourceEntryPoint);
    this.#tsconfigPath = resolve(options.tsconfigPath);
    this.#ownsBuildDirectory = options.isolatedBuild === undefined;
    this.#temporaryDirectoryPrefix =
      options.temporaryDirectoryPrefix ?? DEFAULT_BUILD_PREFIX;
    if (
      this.#temporaryDirectoryPrefix.length === 0 ||
      basename(this.#temporaryDirectoryPrefix) !==
        this.#temporaryDirectoryPrefix
    ) {
      throw new Error("The temporary CLI build prefix must be a file name.");
    }
    if (options.isolatedBuild !== undefined) {
      const buildDirectory = resolve(options.isolatedBuild.buildDirectory);
      const entryPoint = resolve(options.isolatedBuild.entryPoint);
      const relativeEntryPoint = relative(buildDirectory, entryPoint);
      if (
        relativeEntryPoint.length === 0 ||
        relativeEntryPoint.startsWith("..") ||
        isAbsolute(relativeEntryPoint)
      ) {
        throw new Error(
          "The provided CLI entry must be inside its isolated build directory.",
        );
      }
      const isolatedBuild = Object.freeze({
        buildDirectory,
        durationMilliseconds: options.isolatedBuild.durationMilliseconds,
        entryPoint,
      });
      this.#buildDirectory = buildDirectory;
      this.#buildPromise = Promise.resolve(isolatedBuild);
    }
  }

  public get activeProcessCount(): number {
    return this.#activeProcesses.size;
  }

  public get buildDirectory(): string | undefined {
    return this.#buildDirectory;
  }

  public async setup(): Promise<IsolatedCliBuild> {
    if (this.#cleaned) {
      throw new Error(
        "The isolated CLI test runtime has already been cleaned.",
      );
    }
    this.#buildPromise ??= this.#build();
    return this.#buildPromise;
  }

  public async runCli(
    arguments_: readonly string[],
    cwd: string,
    options?: CliTestRunOptions,
  ): Promise<CliTestResult> {
    const build = await this.setup();
    return this.#startProcess([build.entryPoint, ...arguments_], cwd, options)
      .result;
  }

  public async runSourceCli(
    arguments_: readonly string[],
    cwd: string,
    entryPoint = this.#sourceEntryPoint,
    options?: CliTestRunOptions,
  ): Promise<CliTestResult> {
    return this.startSourceCli(arguments_, cwd, entryPoint, options).result;
  }

  public startSourceCli(
    arguments_: readonly string[],
    cwd: string,
    entryPoint = this.#sourceEntryPoint,
    options?: CliTestRunOptions,
  ): RunningCliTestProcess {
    if (this.#cleaned) {
      throw new Error(
        "The isolated CLI test runtime has already been cleaned.",
      );
    }
    return this.#startProcess(
      ["--import", TSX_IMPORT, resolve(entryPoint), ...arguments_],
      cwd,
      options,
    );
  }

  public async cleanup(): Promise<void> {
    if (this.#cleaned) {
      return;
    }
    this.#cleaned = true;
    const processes = [...this.#activeProcesses];
    for (const process of processes) {
      process.terminate();
    }
    await Promise.all(processes.map((process) => process.completion));
    if (this.#buildPromise !== undefined) {
      await this.#buildPromise.catch(() => undefined);
    }
    const buildDirectory = this.#buildDirectory;
    this.#buildDirectory = undefined;
    if (buildDirectory === undefined || !this.#ownsBuildDirectory) {
      return;
    }
    await rm(buildDirectory, { force: true, recursive: true });
    try {
      await access(buildDirectory);
    } catch (error: unknown) {
      if (errorCode(error) === "ENOENT") {
        return;
      }
      throw error;
    }
    throw new Error("The isolated CLI build directory was not removed.");
  }

  async #build(): Promise<IsolatedCliBuild> {
    const startedAt = performance.now();
    const buildDirectory = await mkdtemp(
      join(tmpdir(), this.#temporaryDirectoryPrefix),
    );
    this.#buildDirectory = buildDirectory;
    try {
      await writeFile(
        join(buildDirectory, "package.json"),
        '{"private":true,"type":"module"}\n',
        "utf8",
      );
      await symlink(
        join(this.#repositoryRoot, "node_modules"),
        join(buildDirectory, "node_modules"),
        "dir",
      );
      await symlink(
        join(this.#repositoryRoot, "packs"),
        join(buildDirectory, "packs"),
        "dir",
      );
      await symlink(
        join(this.#repositoryRoot, ".agents"),
        join(buildDirectory, ".agents"),
        "dir",
      );
      await symlink(
        join(this.#repositoryRoot, ".codex"),
        join(buildDirectory, ".codex"),
        "dir",
      );
      const outputDirectory = join(buildDirectory, "dist");
      const result = await this.#startProcess(
        [
          TSC_ENTRY_POINT,
          "-p",
          this.#tsconfigPath,
          "--outDir",
          outputDirectory,
        ],
        this.#repositoryRoot,
      ).result;
      if (result.exitCode !== 0) {
        throw new Error(
          `Isolated CLI build failed with exit code ${String(result.exitCode)}.\n${result.stderr}`,
        );
      }
      const entryPoint = join(outputDirectory, DEFAULT_COMPILED_ENTRY);
      await access(entryPoint);
      return {
        buildDirectory,
        durationMilliseconds: performance.now() - startedAt,
        entryPoint,
      };
    } catch (error: unknown) {
      await rm(buildDirectory, { force: true, recursive: true });
      this.#buildDirectory = undefined;
      throw error;
    }
  }

  #startProcess(
    arguments_: readonly string[],
    cwd: string,
    options?: CliTestRunOptions,
  ): RunningCliTestProcess {
    const baseOptions = {
      cwd,
      env: { ...process.env, NO_COLOR: "1" },
      forceKillAfterDelay: 1_000,
      reject: false,
      shell: false,
    } as const;
    const subprocess =
      options?.timeoutMilliseconds === undefined
        ? execa(process.execPath, arguments_, baseOptions)
        : execa(process.execPath, arguments_, {
            ...baseOptions,
            timeout: options.timeoutMilliseconds,
          });
    const managedProcess: ManagedProcess = {
      completion: subprocess.then(
        () => undefined,
        () => undefined,
      ),
      terminate: () => {
        subprocess.kill("SIGTERM");
      },
    };
    this.#activeProcesses.add(managedProcess);
    const result = (async (): Promise<CliTestResult> => {
      try {
        const completed = await subprocess;
        return {
          exitCode: completed.exitCode ?? 1,
          stderr: completed.stderr,
          stdout: completed.stdout,
        };
      } finally {
        this.#activeProcesses.delete(managedProcess);
      }
    })();
    return { result, stdout: subprocess.stdout };
  }
}
