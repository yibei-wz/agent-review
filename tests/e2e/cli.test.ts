import {
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  inject,
  it,
} from "vitest";

import {
  IsolatedCliTestRuntime,
  type IsolatedCliBuild,
} from "../helpers/isolated-cli-test-runtime.js";
import {
  createTempGitRepository,
  type TempGitRepository,
} from "../helpers/temp-git-repository.js";

const REPOSITORY_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CLI_SOURCE = fileURLToPath(
  new URL("../../src/cli/program.ts", import.meta.url),
);
const COMPOSITION_ROOT_SOURCE = fileURLToPath(
  new URL("../../src/composition-root.ts", import.meta.url),
);
const MILESTONE_SECRET = "milestone-secret";
const temporaryDirectories: string[] = [];
const temporaryRepositories: TempGitRepository[] = [];
const providedIsolatedCliBuild = inject("isolatedCliBuild");
const cliTestRuntime = new IsolatedCliTestRuntime({
  isolatedBuild: providedIsolatedCliBuild,
  repositoryRoot: REPOSITORY_ROOT,
  sourceEntryPoint: CLI_SOURCE,
  tsconfigPath: join(REPOSITORY_ROOT, "tsconfig.build.json"),
});
let isolatedCliBuild: IsolatedCliBuild | undefined;

interface CliResult {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}

async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "agent-review-cli-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function createRepositoryWithChange(): Promise<TempGitRepository> {
  const repository = await createTempGitRepository();
  temporaryRepositories.push(repository);
  await repository.writeFile("src/example.ts", "export const value = 1;\n");
  await repository.commitAll("initial");
  await repository.writeFile("src/example.ts", "export const value = 2;\n");
  return repository;
}

function evidenceConfig(commandId: string, source: string): string {
  return [
    'schemaVersion: "1.0"',
    "evidenceCommands:",
    `  - id: ${commandId}`,
    "    command: node",
    "    args:",
    "      - -e",
    `      - ${JSON.stringify(source)}`,
    "    timeoutSeconds: 10",
    "",
  ].join("\n");
}

function checksConfig(): string {
  return [
    'schemaVersion: "1.0"',
    "enabled: true",
    "packs:",
    "  - source: path",
    "    path: .agent-review/check-packs/team.yaml",
    "overrides: []",
    "",
  ].join("\n");
}

function teamPack(
  mode: "advisory" | "blocking",
  commandId = "trusted-command",
): string {
  return [
    'schemaVersion: "1.0"',
    "packId: team-pack",
    "displayName: Team Pack",
    'packVersion: "1.0.0"',
    "languages: [typescript]",
    "checks:",
    "  - checkId: team-check",
    "    displayName: Team check",
    "    language: typescript",
    "    applicability:",
    "      scope: changed-files",
    "      globs: [src/**/*.ts]",
    `    commandId: ${commandId}`,
    `    mode: ${mode}`,
    `    required: ${mode === "blocking" ? "true" : "false"}`,
    "    roles: [correctness]",
    "    parser:",
    "      id: generic-exit-code",
    "",
  ].join("\n");
}

function candidateTeamPack(): string {
  return teamPack("blocking", "candidate-command")
    .replace("packId: team-pack", "packId: candidate-pack")
    .replace("displayName: Team Pack", "displayName: Candidate Pack")
    .replace('packVersion: "1.0.0"', 'packVersion: "9.9.9"')
    .replace("checkId: team-check", "checkId: candidate-check")
    .replace("displayName: Team check", "displayName: Candidate check");
}

function replacementCyclePack(): string {
  const first = teamPack("advisory").replace(
    "    parser:\n      id: generic-exit-code\n",
    "    parser:\n      id: generic-exit-code\n    replaces: [second-check]\n",
  );
  return `${first.trimEnd()}\n  - checkId: second-check\n    displayName: Second check\n    language: typescript\n    applicability:\n      scope: changed-files\n      globs: [src/**/*.ts]\n    commandId: second-command\n    mode: advisory\n    required: false\n    roles: [correctness]\n    parser:\n      id: generic-exit-code\n    replaces: [team-check]\n`;
}

function twoCommandEvidenceConfig(): string {
  return `${evidenceConfig("trusted-command", "process.exit(0)").trimEnd()}\n  - id: second-command\n    command: node\n    args: [--version]\n    timeoutSeconds: 10\n`;
}

async function createRepositoryWithMechanicalCheck(
  mode: "advisory" | "blocking",
  commandSource: string,
): Promise<TempGitRepository> {
  const repository = await createTempGitRepository();
  temporaryRepositories.push(repository);
  await repository.writeFile("src/example.ts", "export const value = 1;\n");
  await repository.writeFile(
    ".agent-review/config.yaml",
    evidenceConfig("trusted-command", commandSource),
  );
  await repository.writeFile(".agent-review/checks.yaml", checksConfig());
  await repository.writeFile(
    ".agent-review/check-packs/team.yaml",
    teamPack(mode),
  );
  await repository.writeFile(
    ".agent-review/policies.yaml",
    'schemaVersion: "1.0"\nrules: []\n',
  );
  await repository.writeFile(
    "package.json",
    '{"name":"fixture","type":"module"}\n',
  );
  await repository.writeFile("tsconfig.json", '{"compilerOptions":{}}\n');
  await repository.writeFile("pom.xml", "<project />\n");
  await repository.writeFile("build.gradle", "plugins {}\n");
  await repository.commitAll("trusted mechanical baseline");
  await repository.writeFile("src/example.ts", "export const value = 2;\n");
  return repository;
}

async function runCli(
  arguments_: readonly string[],
  cwd: string,
  sourceEntryPoint?: string,
): Promise<CliResult> {
  return sourceEntryPoint === undefined
    ? cliTestRuntime.runCli(arguments_, cwd)
    : cliTestRuntime.runSourceCli(arguments_, cwd, sourceEntryPoint);
}

async function createPackEnabledCliEntry(
  commandSource: string,
): Promise<string> {
  const directory = await createTemporaryDirectory();
  const entryPoint = join(directory, "pack-enabled-cli.mts");
  const pack = {
    schemaVersion: "1.0",
    packId: "test-pack",
    displayName: "Test Pack",
    packVersion: "1.0.0",
    languages: ["typescript"],
    checks: [
      {
        checkId: "test-pack-check",
        displayName: "Test Pack check",
        language: "typescript",
        applicability: { scope: "changed-files", globs: ["src/**/*.ts"] },
        commandId: "test-pack-command",
        mode: "advisory",
        required: false,
        roles: ["correctness"],
        parser: { id: "generic-exit-code" },
      },
    ],
  };
  const command = {
    id: "test-pack-command",
    command: "node",
    args: ["-e", commandSource],
    timeoutSeconds: 10,
  };
  await writeFile(
    entryPoint,
    [
      `import { runCli } from ${JSON.stringify(pathToFileURL(CLI_SOURCE).href)};`,
      `import { createAgentReviewApplication } from ${JSON.stringify(pathToFileURL(COMPOSITION_ROOT_SOURCE).href)};`,
      `const builtinPack = ${JSON.stringify(pack)};`,
      `const commandTemplate = ${JSON.stringify(command)};`,
      "const applicationFactory = (repositoryRoot) => createAgentReviewApplication(repositoryRoot, { builtinPacks: [builtinPack], commandTemplates: [commandTemplate] });",
      "process.exitCode = await runCli(process.argv, new AbortController().signal, applicationFactory);",
      "",
    ].join("\n"),
    "utf8",
  );
  return entryPoint;
}

async function createWarningSynchronizedCliEntry(
  releasePath: string,
  markerPath: string,
): Promise<string> {
  const directory = await createTemporaryDirectory();
  const entryPoint = join(directory, "warning-synchronized-cli.mts");
  await writeFile(
    entryPoint,
    [
      'import { existsSync, writeFileSync } from "node:fs";',
      'import { setTimeout as delay } from "node:timers/promises";',
      `import { runCli } from ${JSON.stringify(pathToFileURL(CLI_SOURCE).href)};`,
      `import { createAgentReviewApplication } from ${JSON.stringify(pathToFileURL(COMPOSITION_ROOT_SOURCE).href)};`,
      `const releasePath = ${JSON.stringify(releasePath)};`,
      `const markerPath = ${JSON.stringify(markerPath)};`,
      "const applicationFactory = (repositoryRoot) => {",
      "  const application = createAgentReviewApplication(repositoryRoot);",
      "  return Object.freeze({",
      "    ...application,",
      "    runMechanicalChecks: async (signal) => {",
      "      while (!existsSync(releasePath)) {",
      "        await delay(5);",
      "      }",
      "      writeFileSync(markerPath, 'started');",
      "      return application.runMechanicalChecks(signal);",
      "    },",
      "  });",
      "};",
      "process.exitCode = await runCli(process.argv, new AbortController().signal, applicationFactory);",
      "",
    ].join("\n"),
    "utf8",
  );
  return entryPoint;
}

function parseJsonObject(source: string): Readonly<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(source);
  if (!isUnknownRecord(parsed)) {
    throw new Error("Expected a JSON object from the CLI.");
  }
  return parsed;
}

function isUnknownRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function normalizedMechanicalSnapshot(
  bundle: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const mechanicalChecks = bundle["mechanicalChecks"];
  if (!isUnknownRecord(mechanicalChecks)) {
    throw new Error("Expected a Mechanical-enabled ReviewBundle.");
  }
  const results = mechanicalChecks["results"];
  if (!isUnknownArray(results)) {
    throw new Error("Expected Mechanical Check results.");
  }
  return {
    ...mechanicalChecks,
    results: results.map((result) =>
      isUnknownRecord(result) ? { ...result, evidenceIds: [] } : result,
    ),
  };
}

async function delay(milliseconds: number): Promise<void> {
  await new Promise<void>((resolveDelay) => {
    setTimeout(resolveDelay, milliseconds);
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map((repository) => repository.cleanup()),
  );
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

beforeAll(async () => {
  isolatedCliBuild = await cliTestRuntime.setup();
});

afterAll(async () => {
  await cliTestRuntime.cleanup();
});

describe("agent-review CLI", () => {
  it("exits successfully from help and advertises every V1 command", async () => {
    const directory = await createTemporaryDirectory();

    const result = await runCli(["--help"], directory);

    expect(isolatedCliBuild?.entryPoint).not.toBe(CLI_SOURCE);
    expect(isolatedCliBuild?.buildDirectory).not.toBe(
      join(REPOSITORY_ROOT, "dist"),
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    for (const command of [
      "setup",
      "init",
      "checks",
      "prepare",
      "context",
      "submit",
      "evidence",
      "finalize",
      "report",
      "mcp",
      "doctor",
    ]) {
      expect(result.stdout).toContain(command);
    }
  });

  it("advertises the Mechanical Checks command group and explicit Pack initialization", async () => {
    const directory = await createTemporaryDirectory();

    const checksHelp = await runCli(["checks", "--help"], directory);
    const initHelp = await runCli(["init", "--help"], directory);

    expect(checksHelp).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: [
        "Usage: agent-review checks [options] [command]",
        "",
        "Inspect or run trusted-baseline Mechanical Checks.",
        "",
        "Options:",
        "  -h, --help      display help for command",
        "",
        "Commands:",
        "  list            List trusted and packaged Mechanical Check Packs.",
        "  detect          Detect applicable trusted Mechanical Checks without execution.",
        "  explain <id>    Explain one trusted resolved Mechanical Check.",
        "  validate        Validate trusted and pending Mechanical Check configuration.",
        "  run             Run trusted-baseline Mechanical Checks through the controlled",
        "                  runner (not an OS sandbox).",
        "  help [command]  display help for command",
      ].join("\n"),
    });
    expect(initHelp.exitCode).toBe(0);
    expect(initHelp.stderr).toBe("");
    expect(initHelp.stdout).toBe(
      [
        "Usage: agent-review init [options]",
        "",
        "Create the local Agent Review configuration files.",
        "",
        "Options:",
        "  --force              overwrite existing configuration files",
        "  --check-pack <pack>  enable a built-in Pack as pending trusted-baseline",
        "                       configuration",
        "  -h, --help           display help for command",
      ].join("\n"),
    );
  });

  it("reports Git and CRG as separate doctor checks", async () => {
    const repository = await createRepositoryWithChange();

    const result = await runCli(
      ["--repository", repository.root, "--json", "doctor"],
      repository.root,
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain("\u001b[");
    const output = parseJsonObject(result.stdout);
    const checks = Array.isArray(output["checks"]) ? output["checks"] : [];
    expect(checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "git-available" }),
        expect.objectContaining({ id: "git-repository" }),
        expect.objectContaining({ id: "crg-installed" }),
        expect.objectContaining({ id: "crg-mcp" }),
      ]),
    );
  });

  it("initializes only missing files unless force is explicit", async () => {
    const directory = await createTemporaryDirectory();
    const configPath = join(directory, ".agent-review", "config.yaml");
    const policyPath = join(directory, ".agent-review", "policies.yaml");

    const first = await runCli(["--repository", directory, "init"], directory);
    expect(first.exitCode).toBe(0);
    const generatedConfig = await readFile(configPath, "utf8");
    const generatedPolicies = await readFile(policyPath, "utf8");

    await writeFile(configPath, "user-content: preserved\n", "utf8");
    await unlink(policyPath);
    const repeated = await runCli(
      ["--repository", directory, "init"],
      directory,
    );

    expect(repeated.exitCode).toBe(0);
    expect(await readFile(configPath, "utf8")).toBe(
      "user-content: preserved\n",
    );
    expect(await readFile(policyPath, "utf8")).toBe(generatedPolicies);

    const forced = await runCli(
      ["--repository", directory, "init", "--force"],
      directory,
    );
    expect(forced.exitCode).toBe(0);
    expect(await readFile(configPath, "utf8")).toBe(generatedConfig);
  });

  it("initializes an injected Pack through the real CLI and keeps it pending until a later trusted HEAD", async () => {
    const markerDirectory = await createTemporaryDirectory();
    const marker = join(markerDirectory, "pack.marker");
    const entryPoint = await createPackEnabledCliEntry(
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
    );
    const repository = await createTempGitRepository();
    temporaryRepositories.push(repository);
    await repository.writeFile("src/example.ts", "export const value = 1;\n");
    await repository.writeFile("tsconfig.json", '{"compilerOptions":{}}\n');
    await repository.writeFile(
      ".agent-review/policies.yaml",
      'schemaVersion: "1.0"\nrules: []\n',
    );
    await repository.writeFile("package.json", '{"name":"fixture"}\n');
    await repository.writeFile("pom.xml", "<project />\n");
    await repository.writeFile("build.gradle", "plugins {}\n");
    await repository.commitAll("baseline without Mechanical Checks");
    await repository.writeFile("src/example.ts", "export const value = 2;\n");
    const protectedPaths = [
      ".agent-review/policies.yaml",
      "package.json",
      "pom.xml",
      "build.gradle",
    ];
    const protectedContents = await Promise.all(
      protectedPaths.map((path) =>
        readFile(join(repository.root, path), "utf8"),
      ),
    );

    const initialized = await runCli(
      [
        "--repository",
        repository.root,
        "--json",
        "init",
        "--check-pack",
        "test-pack",
      ],
      repository.root,
      entryPoint,
    );
    expect(initialized.exitCode, initialized.stderr).toBe(0);
    expect(initialized.stderr).toBe("");
    const initializedOutput = parseJsonObject(initialized.stdout);
    expect(initializedOutput).toMatchObject({
      packId: "test-pack",
      activation: "PENDING_TRUSTED_BASELINE",
      warning: {
        code: "MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE",
      },
    });

    const human = await runCli(
      ["--repository", repository.root, "init", "--check-pack", "test-pack"],
      repository.root,
      entryPoint,
    );
    expect(human.exitCode).toBe(0);
    expect(human.stdout).toContain(
      "MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE",
    );
    expect(human.stdout).toContain("pending configuration");

    const pendingRun = await runCli(
      ["--repository", repository.root, "--json", "checks", "run"],
      repository.root,
      entryPoint,
    );
    expect(pendingRun.exitCode, pendingRun.stderr).toBe(0);
    expect(parseJsonObject(pendingRun.stdout)["gate"]).toEqual(
      expect.objectContaining({ status: "NOT_RUN" }),
    );
    await expect(readFile(marker, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });

    await repository.git([
      "add",
      ".agent-review/config.yaml",
      ".agent-review/checks.yaml",
    ]);
    await repository.git([
      "commit",
      "--quiet",
      "--message",
      "trust Mechanical Check Pack",
    ]);
    const activeRun = await runCli(
      ["--repository", repository.root, "--json", "checks", "run"],
      repository.root,
      entryPoint,
    );
    expect(activeRun.exitCode, activeRun.stderr).toBe(0);
    expect(parseJsonObject(activeRun.stdout)["gate"]).toEqual(
      expect.objectContaining({ status: "CLEAR" }),
    );
    await expect(readFile(marker, "utf8")).resolves.toBe("executed");
    const prepared = await runCli(
      [
        "--repository",
        repository.root,
        "--json",
        "prepare",
        "--scope",
        "working-tree",
        "--provider",
        "basic",
      ],
      repository.root,
      entryPoint,
    );
    expect(prepared.exitCode, prepared.stderr).toBe(0);
    const activeReviewId = parseJsonObject(activeRun.stdout)["reviewId"];
    const preparedReviewId = parseJsonObject(prepared.stdout)["reviewId"];
    if (
      typeof activeReviewId !== "string" ||
      typeof preparedReviewId !== "string"
    ) {
      throw new Error("Expected both built-in Pack runs to return review IDs.");
    }
    const readBundle = async (
      reviewId: string,
    ): Promise<Readonly<Record<string, unknown>>> =>
      parseJsonObject(
        await readFile(
          join(
            repository.root,
            ".agent-review",
            "reviews",
            reviewId,
            "bundle.json",
          ),
          "utf8",
        ),
      );
    const [activeBundle, preparedBundle] = await Promise.all([
      readBundle(activeReviewId),
      readBundle(preparedReviewId),
    ]);
    expect(normalizedMechanicalSnapshot(activeBundle)).toEqual(
      normalizedMechanicalSnapshot(preparedBundle),
    );
    await expect(
      Promise.all(
        protectedPaths.map((path) =>
          readFile(join(repository.root, path), "utf8"),
        ),
      ),
    ).resolves.toEqual(protectedContents);
  }, 15_000);

  it("leaves both Agent Review config files byte-identical on CLI Pack command conflict", async () => {
    const entryPoint = await createPackEnabledCliEntry("process.exit(0)");
    const repository = await createTempGitRepository();
    temporaryRepositories.push(repository);
    await repository.writeFile("README.md", "baseline\n");
    await repository.commitAll("baseline");
    const config = [
      'schemaVersion: "1.0"',
      "evidenceCommands:",
      "  - id: test-pack-command",
      "    command: node",
      "    args: [--version]",
      "    timeoutSeconds: 10",
      "",
    ].join("\n");
    const checks =
      'schemaVersion: "1.0"\nenabled: false\npacks: []\noverrides: []\n';
    await repository.writeFile(".agent-review/config.yaml", config);
    await repository.writeFile(".agent-review/checks.yaml", checks);

    const result = await runCli(
      [
        "--repository",
        repository.root,
        "--json",
        "init",
        "--check-pack",
        "test-pack",
      ],
      repository.root,
      entryPoint,
    );

    expect(result.exitCode, result.stderr).toBe(1);
    expect(parseJsonObject(result.stderr)).toEqual({
      ok: false,
      error: { code: "INVALID_MECHANICAL_CHECK_CONFIG" },
    });
    await expect(
      readFile(join(repository.root, ".agent-review", "config.yaml"), "utf8"),
    ).resolves.toBe(config);
    await expect(
      readFile(join(repository.root, ".agent-review", "checks.yaml"), "utf8"),
    ).resolves.toBe(checks);
  });

  it("runs read-only checks discovery on a clean committed repository", async () => {
    const repository = await createTempGitRepository();
    temporaryRepositories.push(repository);
    await repository.writeFile("README.md", "clean\n");
    await repository.commitAll("clean baseline");

    for (const command of ["list", "detect", "validate"]) {
      const result = await runCli(
        ["--repository", repository.root, "--json", "checks", command],
        repository.root,
      );
      expect(result.exitCode, command).toBe(0);
      expect(result.stderr, command).toBe("");
    }
    await expect(repository.git(["status", "--short"])).resolves.toBe("");
  });

  it("keeps list, detect, explain, and validate read-only and never executes an allowlisted sentinel", async () => {
    const repository = await createRepositoryWithMechanicalCheck(
      "advisory",
      "require('node:fs').writeFileSync('read-only.marker', 'executed')",
    );
    const protectedPaths = [
      ".agent-review/policies.yaml",
      "package.json",
      "tsconfig.json",
      "pom.xml",
      "build.gradle",
    ];
    const before = await Promise.all(
      protectedPaths.map((path) =>
        readFile(join(repository.root, path), "utf8"),
      ),
    );
    const statusBefore = await repository.git(["status", "--short"]);

    const readOnlyCommands = [
      {
        arguments: ["checks", "list"],
        keys: [
          "candidateConfigValidation",
          "enabled",
          "packs",
          "trustedCommit",
        ],
      },
      {
        arguments: ["checks", "detect"],
        keys: [
          "candidateConfigValidation",
          "checks",
          "detection",
          "states",
          "summary",
          "trustedCommit",
        ],
      },
      {
        arguments: ["checks", "explain", "team-check"],
        keys: [
          "candidateConfigValidation",
          "overlayChain",
          "resolved",
          "trustedCommit",
          "winningFields",
        ],
      },
      {
        arguments: ["checks", "validate"],
        keys: [
          "candidateConfigValidation",
          "enabled",
          "plan",
          "trustedCommit",
          "valid",
        ],
      },
    ] as const;
    for (const readOnlyCommand of readOnlyCommands) {
      const result = await runCli(
        [
          "--repository",
          repository.root,
          "--json",
          ...readOnlyCommand.arguments,
        ],
        repository.root,
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).not.toContain(repository.root);
      expect(result.stdout).not.toContain("\u001b[");
      expect(Object.keys(parseJsonObject(result.stdout)).sort()).toEqual(
        [...readOnlyCommand.keys].sort(),
      );
    }

    await expect(
      readFile(join(repository.root, "read-only.marker"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      Promise.all(
        protectedPaths.map((path) =>
          readFile(join(repository.root, path), "utf8"),
        ),
      ),
    ).resolves.toEqual(before);
    await expect(repository.git(["status", "--short"])).resolves.toBe(
      statusBefore,
    );
  });

  it("persists an advisory checks run and returns a clear gate with the stable warning", async () => {
    const repository = await createRepositoryWithMechanicalCheck(
      "advisory",
      "process.exit(1)",
    );
    const protectedPaths = [
      ".agent-review/policies.yaml",
      "package.json",
      "pom.xml",
      "build.gradle",
    ];
    const protectedContents = await Promise.all(
      protectedPaths.map((path) =>
        readFile(join(repository.root, path), "utf8"),
      ),
    );

    const result = await runCli(
      ["--repository", repository.root, "--json", "checks", "run"],
      repository.root,
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain(repository.root);
    expect(result.stdout).not.toContain("\u001b[");
    const output = parseJsonObject(result.stdout);
    expect(Object.keys(output).sort()).toEqual([
      "counts",
      "gate",
      "outcome",
      "reportPath",
      "reviewId",
      "snapshotHash",
      "warning",
    ]);
    expect(output["counts"]).toEqual({
      configured: 1,
      applicable: 1,
      runnable: 1,
      executed: 1,
      skipped: 0,
      unavailable: 0,
    });
    expect(output["gate"]).toEqual(
      expect.objectContaining({ status: "CLEAR", blockingCheckIds: [] }),
    );
    expect(output["warning"]).toEqual(
      expect.objectContaining({
        code: "MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE",
      }),
    );
    const reviewId = output["reviewId"];
    if (typeof reviewId !== "string") {
      throw new Error("checks run did not return a review ID.");
    }
    await expect(
      readFile(
        join(
          repository.root,
          ".agent-review",
          "reviews",
          reviewId,
          "report.json",
        ),
        "utf8",
      ),
    ).resolves.toContain('"outcome": "REVIEW_COMPLETED"');
    await expect(
      Promise.all(
        protectedPaths.map((path) =>
          readFile(join(repository.root, path), "utf8"),
        ),
      ),
    ).resolves.toEqual(protectedContents);
  });

  it("keeps arbitrary absolute paths from command output out of checks run JSON", async () => {
    const leakedPath = "/private/agent-review-command-output";
    const repository = await createRepositoryWithMechanicalCheck(
      "advisory",
      `console.log(${JSON.stringify(leakedPath)})`,
    );

    const result = await runCli(
      ["--repository", repository.root, "--json", "checks", "run"],
      repository.root,
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain(leakedPath);
    const reportPath = parseJsonObject(result.stdout)["reportPath"];
    expect(typeof reportPath).toBe("string");
    expect(reportPath).toMatch(
      /^\.agent-review\/reviews\/review-[a-f0-9-]+\/report\.md$/u,
    );
  });

  it("emits the human trust warning before the candidate command starts", async () => {
    const markerDirectory = await createTemporaryDirectory();
    const marker = join(markerDirectory, "started.marker");
    const release = join(markerDirectory, "release.marker");
    const repository = await createRepositoryWithMechanicalCheck(
      "advisory",
      "process.exit(0)",
    );
    const entryPoint = await createWarningSynchronizedCliEntry(release, marker);
    const subprocess = cliTestRuntime.startSourceCli(
      ["--repository", repository.root, "checks", "run"],
      repository.root,
      entryPoint,
    );
    subprocess.stdout.setEncoding("utf8");
    const warningObserved = new Promise<void>(
      (resolveWarning, rejectWarning) => {
        const timeout = setTimeout(() => {
          rejectWarning(
            new Error("The trust warning was not observed before the timeout."),
          );
        }, 5_000);
        subprocess.stdout.on("data", (chunk: unknown) => {
          if (
            typeof chunk === "string" &&
            chunk.includes(
              "MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE",
            )
          ) {
            clearTimeout(timeout);
            resolveWarning();
          }
        });
      },
    );

    await warningObserved;
    await expect(readFile(marker, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await writeFile(release, "release", "utf8");

    let markerContent: string | undefined;
    for (let attempt = 0; attempt < 150; attempt += 1) {
      try {
        markerContent = await readFile(marker, "utf8");
        break;
      } catch (error: unknown) {
        if (!isUnknownRecord(error) || error["code"] !== "ENOENT") {
          throw error;
        }
      }
      await delay(20);
    }

    expect(markerContent).toBe("started");
    const result = await subprocess.result;
    expect(result.exitCode).toBe(0);
  });

  it("uses the same Mechanical snapshot semantics as normal prepare", async () => {
    const repository = await createRepositoryWithMechanicalCheck(
      "advisory",
      "process.exit(0)",
    );
    const prepared = await runCli(
      [
        "--repository",
        repository.root,
        "--json",
        "prepare",
        "--scope",
        "working-tree",
        "--provider",
        "basic",
      ],
      repository.root,
    );
    const run = await runCli(
      ["--repository", repository.root, "--json", "checks", "run"],
      repository.root,
    );
    const preparedId = parseJsonObject(prepared.stdout)["reviewId"];
    const runId = parseJsonObject(run.stdout)["reviewId"];
    if (typeof preparedId !== "string" || typeof runId !== "string") {
      throw new Error("Expected both commands to return review IDs.");
    }
    const preparedBundle = parseJsonObject(
      await readFile(
        join(
          repository.root,
          ".agent-review",
          "reviews",
          preparedId,
          "bundle.json",
        ),
        "utf8",
      ),
    );
    const runBundle = parseJsonObject(
      await readFile(
        join(repository.root, ".agent-review", "reviews", runId, "bundle.json"),
        "utf8",
      ),
    );

    expect(normalizedMechanicalSnapshot(runBundle)).toEqual(
      normalizedMechanicalSnapshot(preparedBundle),
    );
  });

  it("prints and persists a blocked checks run before returning exit code 3", async () => {
    const repository = await createRepositoryWithMechanicalCheck(
      "blocking",
      "process.exit(1)",
    );

    const result = await runCli(
      ["--repository", repository.root, "--json", "checks", "run"],
      repository.root,
    );

    expect(result.exitCode).toBe(3);
    expect(result.stderr).toBe("");
    const output = parseJsonObject(result.stdout);
    expect(output["gate"]).toEqual(
      expect.objectContaining({
        status: "BLOCKED",
        blockingCheckIds: ["team-check"],
      }),
    );
    const reviewId = output["reviewId"];
    if (typeof reviewId !== "string") {
      throw new Error("checks run did not return a review ID.");
    }
    await expect(
      readFile(
        join(
          repository.root,
          ".agent-review",
          "reviews",
          reviewId,
          "report.md",
        ),
        "utf8",
      ),
    ).resolves.toContain("- Gate: BLOCKED");
  });

  it("keeps candidate-only enablement pending and never executes it against the same HEAD", async () => {
    const repository = await createRepositoryWithChange();
    await repository.writeFile(
      ".agent-review/config.yaml",
      evidenceConfig(
        "candidate-command",
        "require('node:fs').writeFileSync('candidate.marker', 'executed')",
      ),
    );
    await repository.writeFile(".agent-review/checks.yaml", checksConfig());
    await repository.writeFile(
      ".agent-review/check-packs/team.yaml",
      teamPack("blocking", "candidate-command"),
    );

    const result = await runCli(
      ["--repository", repository.root, "--json", "checks", "run"],
      repository.root,
    );

    expect(result.exitCode).toBe(0);
    expect(parseJsonObject(result.stdout)["gate"]).toEqual(
      expect.objectContaining({ status: "NOT_RUN" }),
    );
    await expect(
      readFile(join(repository.root, "candidate.marker"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("shows candidate config changes as pending but executes only the trusted Plan", async () => {
    const markerDirectory = await createTemporaryDirectory();
    const trustedMarker = join(markerDirectory, "trusted.marker");
    const candidateMarker = join(markerDirectory, "candidate.marker");
    const repository = await createRepositoryWithMechanicalCheck(
      "advisory",
      `require('node:fs').writeFileSync(${JSON.stringify(trustedMarker)}, 'executed')`,
    );
    await repository.writeFile(
      ".agent-review/config.yaml",
      evidenceConfig(
        "candidate-command",
        `require('node:fs').writeFileSync(${JSON.stringify(candidateMarker)}, 'executed')`,
      ),
    );
    await repository.writeFile(
      ".agent-review/checks.yaml",
      checksConfig().replace("enabled: true", "enabled: false"),
    );
    await repository.writeFile(
      ".agent-review/check-packs/team.yaml",
      candidateTeamPack(),
    );
    const trustedCommit = await repository.git(["rev-parse", "HEAD"]);
    const pendingCandidateValidation = {
      observations: [
        {
          source: "CANDIDATE_CONFIG_VALIDATION",
          layer: "EVIDENCE_CONFIG",
          path: ".agent-review/config.yaml",
          status: "VALID",
          reasonCodes: [],
        },
        {
          source: "CANDIDATE_CONFIG_VALIDATION",
          layer: "CHECK_PACK",
          path: ".agent-review/check-packs/team.yaml",
          status: "VALID",
          reasonCodes: [],
        },
        {
          source: "CANDIDATE_CONFIG_VALIDATION",
          layer: "CHECKS_CONFIG",
          path: ".agent-review/checks.yaml",
          status: "VALID",
          reasonCodes: [],
        },
      ],
    };

    const listed = await runCli(
      ["--repository", repository.root, "--json", "checks", "list"],
      repository.root,
    );
    expect(listed.exitCode, listed.stderr).toBe(0);
    const listedOutput = parseJsonObject(listed.stdout);
    expect(listedOutput).toMatchObject({
      trustedCommit,
      enabled: true,
    });
    expect(listedOutput["packs"]).toEqual(
      expect.arrayContaining([
        {
          packId: "generic-core",
          displayName: "Generic core checks",
          packVersion: "1",
          source: "BUILTIN",
          configured: false,
          defaultModes: ["advisory"],
          languages: ["generic"],
        },
        {
          packId: "java-core",
          displayName: "Java core checks",
          packVersion: "1",
          source: "BUILTIN",
          configured: false,
          defaultModes: ["advisory", "blocking"],
          languages: ["java"],
        },
        {
          packId: "team-pack",
          displayName: "Team Pack",
          packVersion: "1.0.0",
          source: "TEAM",
          configured: true,
          defaultModes: ["advisory"],
          languages: ["typescript"],
        },
        {
          packId: "typescript-core",
          displayName: "TypeScript core checks",
          packVersion: "1",
          source: "BUILTIN",
          configured: false,
          defaultModes: ["advisory", "blocking"],
          languages: ["javascript", "typescript"],
        },
      ]),
    );
    expect(listedOutput["candidateConfigValidation"]).toEqual(
      pendingCandidateValidation,
    );
    expect(listed.stdout).not.toContain("candidate-command");
    expect(listed.stdout).not.toContain("candidate-pack");
    await expect(readFile(candidateMarker, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });

    const detected = await runCli(
      ["--repository", repository.root, "--json", "checks", "detect"],
      repository.root,
    );
    expect(detected.exitCode, detected.stderr).toBe(0);
    const detectedOutput = parseJsonObject(detected.stdout);
    expect(detectedOutput).toMatchObject({
      trustedCommit,
      checks: [
        {
          definitionSource: "TRUSTED_EXECUTION_CONFIG",
          checkId: "team-check",
          commandId: "trusted-command",
          availabilitySource: "TRUSTED_EXECUTION_CONFIG",
          commandAllowlisted: true,
          commandAvailable: true,
        },
      ],
      states: {
        "team-check": {
          availabilitySource: "TRUSTED_EXECUTION_CONFIG",
          commandAvailable: true,
        },
      },
    });
    expect(detectedOutput["candidateConfigValidation"]).toEqual(
      pendingCandidateValidation,
    );
    expect(detected.stdout).not.toContain("candidate-command");
    expect(detected.stdout).not.toContain("candidate-pack");
    expect(detected.stdout).not.toContain("candidate-check");
    await expect(readFile(candidateMarker, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });

    const explained = await runCli(
      [
        "--repository",
        repository.root,
        "--json",
        "checks",
        "explain",
        "team-check",
      ],
      repository.root,
    );
    expect(explained.exitCode, explained.stderr).toBe(0);
    const explainedOutput = parseJsonObject(explained.stdout);
    expect(explainedOutput).toMatchObject({
      trustedCommit,
      resolved: {
        checkId: "team-check",
        displayName: "Team check",
        commandId: "trusted-command",
        mode: "advisory",
        required: false,
        provenance: {
          winningSource: {
            source: "TEAM",
            packId: "team-pack",
            packVersion: "1.0.0",
          },
        },
      },
      overlayChain: [
        {
          kind: "PACK",
          source: {
            source: "TEAM",
            packId: "team-pack",
            packVersion: "1.0.0",
          },
        },
      ],
    });
    expect(explainedOutput["candidateConfigValidation"]).toEqual(
      pendingCandidateValidation,
    );
    expect(explained.stdout).not.toContain("candidate-command");
    expect(explained.stdout).not.toContain("candidate-pack");
    expect(explained.stdout).not.toContain("candidate-check");
    await expect(readFile(candidateMarker, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });

    const validated = await runCli(
      ["--repository", repository.root, "--json", "checks", "validate"],
      repository.root,
    );
    expect(validated.exitCode, validated.stderr).toBe(0);
    const validatedOutput = parseJsonObject(validated.stdout);
    expect(validatedOutput).toMatchObject({
      trustedCommit,
      enabled: true,
      valid: true,
      plan: {
        trustedExecutionConfig: { commit: trustedCommit },
        entries: [
          {
            checkId: "team-check",
            displayName: "Team check",
            commandId: "trusted-command",
            mode: "advisory",
            required: false,
            provenance: {
              winningSource: {
                source: "TEAM",
                packId: "team-pack",
                packVersion: "1.0.0",
              },
            },
          },
        ],
      },
    });
    expect(validatedOutput["candidateConfigValidation"]).toEqual(
      pendingCandidateValidation,
    );
    expect(validated.stdout).not.toContain("candidate-command");
    expect(validated.stdout).not.toContain("candidate-pack");
    expect(validated.stdout).not.toContain("candidate-check");
    await expect(readFile(candidateMarker, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    const run = await runCli(
      ["--repository", repository.root, "--json", "checks", "run"],
      repository.root,
    );

    expect(run.exitCode).toBe(0);
    await expect(readFile(trustedMarker, "utf8")).resolves.toBe("executed");
    await expect(readFile(candidateMarker, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("fails an invalid trusted source without falling back to valid candidate bytes", async () => {
    const repository = await createRepositoryWithChange();
    await repository.writeFile(
      ".agent-review/checks.yaml",
      "schemaVersion: [\n",
    );
    await repository.commitAll("invalid trusted checks config");
    await repository.writeFile("src/example.ts", "export const value = 3;\n");
    await repository.writeFile(".agent-review/checks.yaml", checksConfig());
    await repository.writeFile(
      ".agent-review/config.yaml",
      evidenceConfig(
        "candidate-command",
        "require('node:fs').writeFileSync('fallback.marker', 'executed')",
      ),
    );
    await repository.writeFile(
      ".agent-review/check-packs/team.yaml",
      teamPack("blocking", "candidate-command"),
    );

    const result = await runCli(
      ["--repository", repository.root, "--json", "checks", "detect"],
      repository.root,
    );

    expect(result.exitCode).toBe(1);
    expect(parseJsonObject(result.stderr)).toEqual({
      ok: false,
      error: { code: "INVALID_MECHANICAL_CHECK_CONFIG" },
    });
    await expect(
      readFile(join(repository.root, "fallback.marker"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("validates unknown command IDs, parser IDs, and replacement cycles without execution", async () => {
    const cases = [
      {
        label: "unknown command",
        config: evidenceConfig(
          "trusted-command",
          "require('node:fs').writeFileSync('validation.marker', 'executed')",
        ),
        pack: teamPack("advisory", "missing-command"),
      },
      {
        label: "unknown parser",
        config: evidenceConfig(
          "trusted-command",
          "require('node:fs').writeFileSync('validation.marker', 'executed')",
        ),
        pack: teamPack("advisory").replace(
          "id: generic-exit-code",
          "id: missing-parser",
        ),
      },
      {
        label: "replacement cycle",
        config: twoCommandEvidenceConfig(),
        pack: replacementCyclePack(),
      },
    ] as const;

    for (const invalidCase of cases) {
      const repository = await createRepositoryWithMechanicalCheck(
        "advisory",
        "process.exit(0)",
      );
      await repository.writeFile(
        ".agent-review/config.yaml",
        invalidCase.config,
      );
      await repository.writeFile(
        ".agent-review/check-packs/team.yaml",
        invalidCase.pack,
      );
      await repository.commitAll(`trusted ${invalidCase.label}`);
      await repository.writeFile("src/example.ts", "export const value = 3;\n");

      const result = await runCli(
        ["--repository", repository.root, "--json", "checks", "validate"],
        repository.root,
      );

      expect(result.exitCode, invalidCase.label).toBe(1);
      expect(parseJsonObject(result.stderr), invalidCase.label).toEqual({
        ok: false,
        error: { code: "INVALID_MECHANICAL_CHECK_CONFIG" },
      });
      await expect(
        readFile(join(repository.root, "validation.marker"), "utf8"),
        invalidCase.label,
      ).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("rejects pending candidate unknown commands, parsers, and replacement cycles without activating them", async () => {
    const cases = [
      {
        label: "candidate unknown command",
        config: undefined,
        pack: teamPack("advisory", "candidate-missing-command"),
      },
      {
        label: "candidate unknown parser",
        config: undefined,
        pack: teamPack("advisory").replace(
          "id: generic-exit-code",
          "id: candidate-missing-parser",
        ),
      },
      {
        label: "candidate replacement cycle",
        config: twoCommandEvidenceConfig(),
        pack: replacementCyclePack(),
      },
    ] as const;

    for (const invalidCase of cases) {
      const repository = await createRepositoryWithMechanicalCheck(
        "advisory",
        "process.exit(0)",
      );
      if (invalidCase.config !== undefined) {
        await repository.writeFile(
          ".agent-review/config.yaml",
          invalidCase.config,
        );
      }
      await repository.writeFile(
        ".agent-review/check-packs/team.yaml",
        invalidCase.pack,
      );

      const result = await runCli(
        ["--repository", repository.root, "--json", "checks", "validate"],
        repository.root,
      );

      expect(result.exitCode, invalidCase.label).toBe(1);
      expect(parseJsonObject(result.stderr), invalidCase.label).toEqual({
        ok: false,
        error: { code: "INVALID_MECHANICAL_CHECK_CONFIG" },
      });
    }
  });

  it("uses exit code 2 for an invalid scope", async () => {
    const directory = await createTemporaryDirectory();

    const result = await runCli(
      ["--repository", directory, "prepare", "--scope", "everything"],
      directory,
    );

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("Invalid command input.");
  });

  it("sanitizes invalid scope output as JSON when requested", async () => {
    const directory = await createTemporaryDirectory();
    const secretScope = "/private/tmp/TASK14_SECRET_SCOPE";

    const result = await runCli(
      ["--repository", directory, "--json", "prepare", "--scope", secretScope],
      directory,
    );

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain(secretScope);
    expect(result.stderr).not.toContain("\u001b[");
    expect(parseJsonObject(result.stderr)).toEqual({
      ok: false,
      error: { code: "INVALID_INPUT" },
    });
  });

  it("runs when the package entry is invoked through a POSIX bin symlink", async () => {
    const directory = await createTemporaryDirectory();
    const binPath = join(directory, "agent-review");
    await symlink(CLI_SOURCE, binPath);

    const result = await cliTestRuntime.runSourceCli(
      ["--help"],
      directory,
      binPath,
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: agent-review");
  });

  it("uses exit code 1 and stderr for an operational failure", async () => {
    const directory = await createTemporaryDirectory();

    const result = await runCli(
      [
        "--repository",
        directory,
        "prepare",
        "--scope",
        "working-tree",
        "--provider",
        "basic",
      ],
      directory,
    );

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("NOT_A_GIT_REPOSITORY");
    expect(result.stderr).not.toContain(directory);
    expect(result.stderr).not.toContain("    at ");
  });

  it("prints a concise prepare summary and clean machine-readable JSON", async () => {
    const repository = await createRepositoryWithChange();

    const human = await runCli(
      [
        "--repository",
        repository.root,
        "prepare",
        "--scope",
        "working-tree",
        "--provider",
        "basic",
      ],
      repository.root,
    );
    expect(human.exitCode).toBe(0);
    expect(human.stderr).toBe("");
    expect(human.stdout.split("\n")).toHaveLength(1);
    expect(human.stdout).toMatch(/^Prepared review review-/u);
    expect(human.stdout).not.toContain(repository.root);

    const machine = await runCli(
      [
        "--repository",
        repository.root,
        "--json",
        "prepare",
        "--scope",
        "working-tree",
        "--provider",
        "basic",
      ],
      repository.root,
    );
    expect(machine.exitCode).toBe(0);
    expect(machine.stderr).toBe("");
    expect(machine.stdout).not.toContain("\u001b[");
    const output = parseJsonObject(machine.stdout);
    expect(output["provider"]).toBe("basic");
    expect(output["reviewId"]).toMatch(/^review-/u);
    expect(typeof output["snapshotHash"]).toBe("string");
    expect(Array.isArray(output["warnings"])).toBe(true);
  });

  it("prints a finalized Markdown report or its repository-relative path", async () => {
    const repository = await createRepositoryWithChange();
    const prepared = await runCli(
      [
        "--repository",
        repository.root,
        "--json",
        "prepare",
        "--scope",
        "working-tree",
        "--provider",
        "basic",
        "--requirement",
        `Authorization: Bearer ${MILESTONE_SECRET}`,
      ],
      repository.root,
    );
    const preparedOutput = parseJsonObject(prepared.stdout);
    const reviewId = preparedOutput["reviewId"];
    if (typeof reviewId !== "string") {
      throw new Error("Prepare did not return a review ID.");
    }
    const finalized = await runCli(
      ["--repository", repository.root, "finalize", reviewId],
      repository.root,
    );
    expect(finalized.exitCode).toBe(0);

    const markdown = await runCli(
      ["--repository", repository.root, "report", reviewId],
      repository.root,
    );
    expect(markdown.exitCode).toBe(0);
    expect(markdown.stderr).toBe("");
    expect(markdown.stdout).toMatch(/^# Agent Review Report/u);
    expect(markdown.stdout).not.toContain(repository.root);
    expect(markdown.stdout).not.toContain(MILESTONE_SECRET);

    const json = await runCli(
      ["--repository", repository.root, "--json", "report", reviewId],
      repository.root,
    );
    expect(json.exitCode).toBe(0);
    expect(json.stdout).not.toContain(MILESTONE_SECRET);

    const reviewDirectory = join(
      repository.root,
      ".agent-review",
      "reviews",
      reviewId,
    );
    expect(
      await readFile(join(reviewDirectory, "report.json"), "utf8"),
    ).not.toContain(MILESTONE_SECRET);
    expect(
      await readFile(join(reviewDirectory, "report.md"), "utf8"),
    ).not.toContain(MILESTONE_SECRET);

    const path = await runCli(
      ["--repository", repository.root, "report", reviewId, "--path"],
      repository.root,
    );
    expect(path.exitCode).toBe(0);
    expect(path.stderr).toBe("");
    expect(path.stdout).toBe(`.agent-review/reviews/${reviewId}/report.md`);
  });
});
