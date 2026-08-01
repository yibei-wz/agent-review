import {
  access,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
const providedIsolatedCliBuild = inject("isolatedCliBuild");
const cliTestRuntime = new IsolatedCliTestRuntime({
  isolatedBuild: providedIsolatedCliBuild,
  repositoryRoot: REPOSITORY_ROOT,
  sourceEntryPoint: CLI_SOURCE,
  tsconfigPath: join(REPOSITORY_ROOT, "tsconfig.build.json"),
});
const temporaryDirectories: string[] = [];
const temporaryRepositories: TempGitRepository[] = [];
let isolatedCliBuild: IsolatedCliBuild | undefined;

const CODEX_ASSET_PATHS = [
  ".agents/skills/review-current-changes/SKILL.md",
  ".codex/agents/product-architecture-reviewer.toml",
  ".codex/agents/product-correctness-reviewer.toml",
  ".codex/agents/product-security-reviewer.toml",
  ".codex/agents/product-test-reviewer.toml",
] as const;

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

async function missing(path: string): Promise<boolean> {
  try {
    await access(path);
    return false;
  } catch (error: unknown) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    );
  }
}

async function createTypeScriptRepository(): Promise<TempGitRepository> {
  const repository = await createTempGitRepository();
  temporaryRepositories.push(repository);
  await repository.writeFile(
    "package.json",
    JSON.stringify({
      name: "setup-fixture",
      scripts: {
        lint: "node -e \"require('node:fs').writeFileSync('setup.marker', 'executed')\"",
        test: "node -e \"require('node:fs').writeFileSync('setup.marker', 'executed')\"",
        typecheck:
          "node -e \"require('node:fs').writeFileSync('setup.marker', 'executed')\"",
      },
      devDependencies: { typescript: "1.0.0" },
    }),
  );
  await repository.writeFile("tsconfig.json", '{"compilerOptions":{}}\n');
  await repository.writeFile("src/example.ts", "export const value = 1;\n");
  await repository.commitAll("initial fixture");
  return repository;
}

async function runSetup(repository: TempGitRepository) {
  return cliTestRuntime.runCli(
    ["--repository", repository.root, "--json", "setup", "--yes"],
    repository.root,
  );
}

beforeAll(async () => {
  isolatedCliBuild = await cliTestRuntime.setup();
});

afterAll(async () => {
  await cliTestRuntime.cleanup();
});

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

describe("agent-review setup", () => {
  it("requires explicit approval when no interactive terminal is available", async () => {
    const repository = await createTypeScriptRepository();

    const result = await cliTestRuntime.runCli(
      ["--repository", repository.root, "setup"],
      repository.root,
    );

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("Agent Review setup plan:");
    expect(result.stderr).toBe("Invalid command input.");
    expect(await missing(join(repository.root, ".agent-review"))).toBe(true);
    expect(await missing(join(repository.root, ".codex"))).toBe(true);
  });

  it("sets up one Codex repository from packaged assets without executing candidate code", async () => {
    const repository = await createTypeScriptRepository();

    const first = await runSetup(repository);

    expect(isolatedCliBuild?.entryPoint).not.toBe(CLI_SOURCE);
    expect(first.exitCode, first.stderr).toBe(0);
    expect(first.stderr).toBe("");
    expect(parseJsonObject(first.stdout)).toMatchObject({
      applied: true,
      host: "codex",
      checks: "auto",
      activation: "PENDING_TRUSTED_BASELINE",
      detectedLanguages: ["javascript", "typescript"],
      selectedPacks: ["generic-core", "typescript-core"],
      warning: {
        code: "MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE",
      },
    });
    await expect(
      readFile(join(repository.root, ".agent-review", "checks.yaml"), "utf8"),
    ).resolves.toContain("id: typescript-core");
    await expect(
      readFile(join(repository.root, ".agent-review", "checks.yaml"), "utf8"),
    ).resolves.toContain("id: generic-core");
    await expect(
      readFile(join(repository.root, ".agent-review", "config.yaml"), "utf8"),
    ).resolves.toContain("typescript-typecheck");
    await expect(
      readFile(join(repository.root, ".agent-review", "policies.yaml"), "utf8"),
    ).resolves.toBe('schemaVersion: "1.0"\nrules: []\n');
    for (const assetPath of CODEX_ASSET_PATHS) {
      await expect(
        readFile(join(repository.root, assetPath), "utf8"),
      ).resolves.toBe(await readFile(join(REPOSITORY_ROOT, assetPath), "utf8"));
    }
    const codexConfig = await readFile(
      join(repository.root, ".codex", "config.toml"),
      "utf8",
    );
    expect(codexConfig).toContain("[mcp_servers.agent_review]");
    expect(codexConfig).toContain('command = "agent-review"');
    expect(codexConfig).toContain('"prepare_review"');
    expect(codexConfig).toContain('"get_review_report"');
    expect(await missing(join(repository.root, "setup.marker"))).toBe(true);

    const trackedSnapshot = await Promise.all(
      [
        ".agent-review/config.yaml",
        ".agent-review/checks.yaml",
        ".agent-review/policies.yaml",
        ".codex/config.toml",
        ...CODEX_ASSET_PATHS,
      ].map((path) => readFile(join(repository.root, path), "utf8")),
    );
    const repeated = await runSetup(repository);

    expect(repeated.exitCode, repeated.stderr).toBe(0);
    expect(parseJsonObject(repeated.stdout)).toMatchObject({
      applied: true,
      selectedPacks: ["generic-core", "typescript-core"],
    });
    await expect(
      Promise.all(
        [
          ".agent-review/config.yaml",
          ".agent-review/checks.yaml",
          ".agent-review/policies.yaml",
          ".codex/config.toml",
          ...CODEX_ASSET_PATHS,
        ].map((path) => readFile(join(repository.root, path), "utf8")),
      ),
    ).resolves.toEqual(trackedSnapshot);
    expect(await missing(join(repository.root, "setup.marker"))).toBe(true);
  });

  it("preserves unrelated project Codex configuration while appending the MCP registration", async () => {
    const repository = await createTypeScriptRepository();
    const existing = "[features]\nexample = true\n";
    await repository.writeFile(".codex/config.toml", existing);

    const result = await runSetup(repository);

    expect(result.exitCode, result.stderr).toBe(0);
    const config = await readFile(
      join(repository.root, ".codex", "config.toml"),
      "utf8",
    );
    expect(config.startsWith(existing)).toBe(true);
    expect(config.match(/\[mcp_servers\.agent_review\]/gu)).toHaveLength(1);
  });

  it("blocks a conflicting managed asset before creating any other setup file", async () => {
    const repository = await createTypeScriptRepository();
    const conflictingPath =
      ".agents/skills/review-current-changes/SKILL.md" as const;
    await repository.writeFile(conflictingPath, "team-owned content\n");

    const result = await runSetup(repository);

    expect(result.exitCode).toBe(1);
    expect(parseJsonObject(result.stderr)).toEqual({
      ok: false,
      error: { code: "SETUP_CONFLICT" },
    });
    await expect(
      readFile(join(repository.root, conflictingPath), "utf8"),
    ).resolves.toBe("team-owned content\n");
    for (const path of [
      ".agent-review/config.yaml",
      ".agent-review/checks.yaml",
      ".agent-review/policies.yaml",
      ".codex/config.toml",
      ".codex/agents/product-correctness-reviewer.toml",
    ]) {
      expect(await missing(join(repository.root, path)), path).toBe(true);
    }
  });

  it("blocks a semantically equivalent quoted MCP table before writing", async () => {
    const repository = await createTypeScriptRepository();
    const existing = [
      '[mcp_servers."agent_review"]',
      'command = "team-agent-review"',
      'args = ["mcp"]',
      "",
    ].join("\n");
    await repository.writeFile(".codex/config.toml", existing);

    const result = await runSetup(repository);

    expect(result.exitCode).toBe(1);
    expect(parseJsonObject(result.stderr)).toEqual({
      ok: false,
      error: { code: "SETUP_CONFLICT" },
    });
    await expect(
      readFile(join(repository.root, ".codex", "config.toml"), "utf8"),
    ).resolves.toBe(existing);
    expect(await missing(join(repository.root, ".agent-review"))).toBe(true);
    expect(await missing(join(repository.root, ".agents"))).toBe(true);
  });

  it("rejects a Codex directory symlink without writing outside the repository", async () => {
    const repository = await createTypeScriptRepository();
    const outside = await mkdtemp(
      join(tmpdir(), "agent-review-setup-outside-"),
    );
    temporaryDirectories.push(outside);
    await symlink(outside, join(repository.root, ".codex"), "dir");

    const result = await runSetup(repository);

    expect(result.exitCode).toBe(1);
    expect(parseJsonObject(result.stderr)).toEqual({
      ok: false,
      error: { code: "INVALID_REVIEW_PATH" },
    });
    await expect(readdir(outside)).resolves.toEqual([]);
    expect(await missing(join(repository.root, ".agent-review"))).toBe(true);
    expect(await missing(join(repository.root, ".agents"))).toBe(true);
  });
});
