import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ReviewBundleV1_1Schema,
  ReviewReportV1_1Schema,
} from "../../src/protocol/index.js";
import {
  createPackedInstallArguments,
  createTestCommandLauncher,
} from "../helpers/packed-install-test-runtime.js";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TYPESCRIPT_FIXTURE_ROOT = join(
  REPOSITORY_ROOT,
  "fixtures",
  "mechanical-checks",
  "typescript-service",
  "base",
);
const temporaryDirectories: string[] = [];

const DoctorResultSchema = z.object({
  checks: z.array(z.object({ id: z.string().min(1), ok: z.boolean() })),
});
const PackListSchema = z.object({
  packs: z.array(z.object({ packId: z.string().min(1) })),
});
const DetectionResultSchema = z.object({
  detection: z.object({ languages: z.array(z.string()) }),
});
const ValidationResultSchema = z.object({
  enabled: z.boolean(),
  valid: z.boolean(),
  plan: z.object({ entries: z.array(z.object({ checkId: z.string() })) }),
});
const PrepareResultSchema = z.object({
  reviewId: z.string().min(1),
  snapshotHash: z.string().min(1),
});
const ChecksRunResultSchema = z.object({
  reviewId: z.string().min(1),
  outcome: z.enum(["REVIEW_COMPLETED", "BLOCKED_BY_MECHANICAL_CHECKS"]),
  gate: z.object({
    status: z.enum(["CLEAR", "BLOCKED"]),
    blockingCheckIds: z.array(z.string()),
    summary: z.string().min(1),
  }),
  warning: z.object({
    code: z.literal("MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE"),
  }),
});
const MechanicalReportSchema = z.object({
  schemaVersion: z.literal("1.1"),
  outcome: z.enum(["REVIEW_COMPLETED", "BLOCKED_BY_MECHANICAL_CHECKS"]),
  mechanicalChecks: z.object({
    results: z.array(
      z.object({
        checkId: z.string(),
        status: z.enum([
          "PASS",
          "FAIL",
          "SKIPPED",
          "UNAVAILABLE",
          "TIMEOUT",
          "ERROR",
        ]),
      }),
    ),
    gate: z.object({
      status: z.enum(["CLEAR", "BLOCKED"]),
      blockingCheckIds: z.array(z.string()),
    }),
  }),
});
const LegacyReportSchema = z.looseObject({
  schemaVersion: z.literal("1.0"),
  reviewId: z.string().min(1),
});

interface PackedRuntime {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly executable: string;
  readonly gitExecutable: string;
  readonly root: string;
}

function includePackageSource(source: string): boolean {
  const repositoryPath = relative(REPOSITORY_ROOT, source);
  if (repositoryPath.length === 0) {
    return true;
  }
  const topLevel = repositoryPath.split(sep)[0] ?? "";
  return (
    !new Set([".agent-review", ".git", "coverage", "dist", "node_modules"]).has(
      topLevel,
    ) && !repositoryPath.endsWith(".tgz")
  );
}

async function createTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

async function locateExecutable(name: string): Promise<string> {
  return (await execa("which", [name], { shell: false })).stdout;
}

async function installPackedRuntime(): Promise<PackedRuntime> {
  const root = await createTemporaryDirectory("agent-review-mechanical-clean-");
  const packageSource = join(root, "package-source");
  const consumer = join(root, "consumer");
  const storeDirectory = join(root, "pnpm-store");
  const commandDirectory = join(root, "commands");
  const tarball = join(root, "agent-review.tgz");
  await cp(REPOSITORY_ROOT, packageSource, {
    filter: includePackageSource,
    recursive: true,
  });
  await symlink(
    join(REPOSITORY_ROOT, "node_modules"),
    join(packageSource, "node_modules"),
    "dir",
  );
  await mkdir(consumer);
  await mkdir(storeDirectory);
  await mkdir(commandDirectory);
  await writeFile(
    join(consumer, "package.json"),
    '{"name":"agent-review-mechanical-consumer","private":true,"packageManager":"pnpm@10.34.5"}\n',
    "utf8",
  );
  expect(await readdir(consumer)).toEqual(["package.json"]);
  expect(await readdir(storeDirectory)).toEqual([]);

  await execa("pnpm", ["pack", "--out", tarball], {
    cwd: packageSource,
    shell: false,
  });
  await execa(
    "pnpm",
    createPackedInstallArguments({
      storeDirectory,
      tarball,
    }),
    { cwd: consumer, shell: false },
  );

  const gitExecutable = await locateExecutable("git");
  const pnpmExecutable = await locateExecutable("pnpm");
  await Promise.all([
    symlink(gitExecutable, join(commandDirectory, "git")),
    symlink(process.execPath, join(commandDirectory, "node")),
    createTestCommandLauncher({
      executable: pnpmExecutable,
      launcher: join(commandDirectory, "pnpm"),
    }),
  ]);
  expect((await readdir(commandDirectory)).toSorted()).toEqual([
    "git",
    "node",
    "pnpm",
  ]);

  const executable = join(consumer, "node_modules", ".bin", "agent-review");
  return {
    environment: {
      ...process.env,
      NO_COLOR: "1",
      PATH: [dirname(executable), commandDirectory, "/usr/bin", "/bin"].join(
        delimiter,
      ),
    },
    executable,
    gitExecutable,
    root,
  };
}

async function runCli(
  runtime: PackedRuntime,
  repository: string,
  args: readonly string[],
) {
  return execa(
    runtime.executable,
    ["--repository", repository, "--json", ...args],
    {
      cwd: repository,
      env: runtime.environment,
      reject: false,
      shell: false,
    },
  );
}

async function git(
  runtime: PackedRuntime,
  repository: string,
  args: readonly string[],
): Promise<void> {
  await execa(runtime.gitExecutable, [...args], {
    cwd: repository,
    env: runtime.environment,
    shell: false,
  });
}

async function createTypeScriptRepository(
  runtime: PackedRuntime,
  name: string,
): Promise<string> {
  const repository = join(runtime.root, name);
  await cp(TYPESCRIPT_FIXTURE_ROOT, repository, { recursive: true });
  await git(runtime, repository, ["init", "--quiet", "--initial-branch=main"]);
  await git(runtime, repository, [
    "config",
    "user.email",
    "agent-review@example.invalid",
  ]);
  await git(runtime, repository, [
    "config",
    "user.name",
    "Agent Review Clean Install Fixture",
  ]);
  await git(runtime, repository, ["add", "--all"]);
  await git(runtime, repository, [
    "commit",
    "--quiet",
    "--message",
    "base TypeScript fixture",
  ]);
  return repository;
}

async function trustTypeScriptPack(
  runtime: PackedRuntime,
  repository: string,
): Promise<void> {
  const initialized = await runCli(runtime, repository, [
    "init",
    "--check-pack",
    "typescript-core",
  ]);
  expect(initialized.exitCode, initialized.shortMessage).toBe(0);
  expect(initialized.stderr).toBe("");
  expect(initialized.stdout).toContain(
    "MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE",
  );
  await git(runtime, repository, ["add", "--all"]);
  await git(runtime, repository, [
    "commit",
    "--quiet",
    "--message",
    "trust TypeScript Pack",
  ]);
}

async function readReport(repository: string, reviewId: string) {
  const source = await readFile(
    join(repository, ".agent-review", "reviews", reviewId, "report.json"),
    "utf8",
  );
  const document: unknown = JSON.parse(source);
  return document;
}

function redactDiagnosticText(value: string, runtime: PackedRuntime): string {
  const replacements: [string, string][] = [
    [runtime.root, "<runtime>"],
    [REPOSITORY_ROOT, "<source>"],
    [tmpdir(), "<tmp>"],
  ];
  for (const [source, replacement] of [
    [process.env["HOME"], "<home>"],
    [process.env["TMPDIR"], "<tmp>"],
  ] as const) {
    if (source !== undefined && source.length > 0) {
      replacements.push([source, replacement]);
    }
  }
  replacements.sort((left, right) => right[0].length - left[0].length);
  return replacements.reduce(
    (redacted, [source, replacement]) =>
      redacted.replaceAll(source, replacement),
    value,
  );
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function executableDiagnostic(
  runtime: PackedRuntime,
  repository: string,
  name: string,
) {
  const located = await execa("which", [name], {
    cwd: repository,
    env: runtime.environment,
    reject: false,
    shell: false,
  });
  if (located.exitCode !== 0 || located.stdout.length === 0) {
    return { available: false, name };
  }
  const canonical = await realpath(located.stdout);
  const metadata = await stat(canonical);
  const prefix = Buffer.alloc(256);
  const handle = await open(canonical, "r");
  let bytesRead = 0;
  try {
    ({ bytesRead } = await handle.read(prefix, 0, prefix.byteLength, 0));
  } finally {
    await handle.close();
  }
  const firstLine = prefix
    .subarray(0, bytesRead)
    .toString("utf8")
    .split(/\r?\n/u)[0];
  return {
    available: true,
    name,
    resolvedName: basename(canonical),
    executable: (metadata.mode & 0o111) !== 0,
    ...(firstLine?.startsWith("#!") === true ? { shebang: firstLine } : {}),
  };
}

async function exposeAdvisoryFailure(
  runtime: PackedRuntime,
  repository: string,
  result: Awaited<ReturnType<typeof runCli>>,
): Promise<void> {
  if (result.exitCode === 0) {
    return;
  }
  const cliResult = ChecksRunResultSchema.parse(JSON.parse(result.stdout));
  const reviewDirectory = join(
    repository,
    ".agent-review",
    "reviews",
    cliResult.reviewId,
  );
  const bundle = ReviewBundleV1_1Schema.parse(
    JSON.parse(await readFile(join(reviewDirectory, "bundle.json"), "utf8")),
  );
  const report = ReviewReportV1_1Schema.parse(
    JSON.parse(await readFile(join(reviewDirectory, "report.json"), "utf8")),
  );
  const evidenceById = new Map(
    bundle.preflightEvidence.map((evidence) => [evidence.evidenceId, evidence]),
  );
  const pathEntries = (runtime.environment["PATH"] ?? "").split(delimiter);
  const packageRoot = join(dirname(runtime.executable), "..", "agent-review");
  const diagnostic = {
    cli: {
      exitCode: result.exitCode,
      stdoutIsJson: true,
      stdout: cliResult,
      stderr: redactDiagnosticText(result.stderr, runtime),
    },
    environment: {
      node: process.version,
      platform: process.platform,
      architecture: process.arch,
      homePresent: process.env["HOME"] !== undefined,
      temporaryDirectoryPresent: process.env["TMPDIR"] !== undefined,
      ci: process.env["CI"] === "true",
      githubActions: process.env["GITHUB_ACTIONS"] === "true",
      repositoryLocalBinInPath: pathEntries.includes(
        join(repository, "node_modules", ".bin"),
      ),
      consumerBinInPath: pathEntries.includes(dirname(runtime.executable)),
      commandDirectoryInPath: pathEntries.includes(
        join(runtime.root, "commands"),
      ),
      executables: await Promise.all(
        ["git", "node", "pnpm"].map((name) =>
          executableDiagnostic(runtime, repository, name),
        ),
      ),
    },
    packagedResources: {
      commandTemplates: await pathExists(
        join(packageRoot, "packs", "command-templates.yaml"),
      ),
      typescriptPack: await pathExists(
        join(packageRoot, "packs", "typescript-core.yaml"),
      ),
      mechanicalSchema: await pathExists(
        join(packageRoot, "schemas", "mechanical-check.schema.json"),
      ),
    },
    planHash: `sha256:${createHash("sha256")
      .update(JSON.stringify(bundle.mechanicalChecks.plan))
      .digest("hex")}`,
    trustedExecutionConfig: bundle.mechanicalChecks.trustedExecutionConfig,
    plan: bundle.mechanicalChecks.plan.map((entry) => ({
      checkId: entry.checkId,
      packId: entry.provenance.winningSource.packId,
      mode: entry.mode,
      required: entry.required,
      applicable: entry.applicable,
      commandId: entry.commandId,
      commandAvailable: entry.commandAvailable,
      parserId: entry.parser.id,
      artifacts: (entry.parser.outputFiles ?? []).map((path) => ({
        path,
        exists: false,
      })),
      trustedSource: entry.provenance.winningSource.source,
      replacements: entry.provenance.replacedCheckIds,
      deduplications: entry.provenance.deduplicatedCheckIds,
    })),
    results: bundle.mechanicalChecks.results.map((check) => ({
      checkId: check.checkId,
      packId: check.provenance.winningSource.packId,
      mode: check.mode,
      required: check.required,
      applicable: check.applicable,
      commandId: check.commandId,
      parserId: check.parser.id,
      status: check.status,
      reasonCode: check.reasonCode,
      summary: check.summary,
      diagnostics: check.diagnostics.length,
      evidence: check.evidenceIds.map((evidenceId) => {
        const evidence = evidenceById.get(evidenceId);
        return evidence === undefined
          ? { evidenceId, missing: true }
          : {
              evidenceId,
              status: evidence.status,
              exitCode: evidence.exitCode,
              summary: evidence.summary,
              stdout: redactDiagnosticText(evidence.stdout ?? "", runtime),
              stderr: redactDiagnosticText(evidence.stderr ?? "", runtime),
              outputTruncated: evidence.outputTruncated,
            };
      }),
      trustedSource: check.provenance.winningSource.source,
      replacements: check.provenance.replacedCheckIds,
      deduplications: check.provenance.deduplicatedCheckIds,
    })),
    warnings: [
      ...bundle.mechanicalChecks.warnings,
      ...bundle.mechanicalChecks.candidateConfigWarnings,
    ].map((warning) => warning.code),
    gate: bundle.mechanicalChecks.gate,
    report: {
      persisted: true,
      outcome: report.outcome,
      gate: report.mechanicalChecks.gate,
    },
  };
  console.error(
    `MECHANICAL_INSTALLED_CLI_DIAGNOSTIC ${JSON.stringify(diagnostic)}`,
  );
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

describe("Mechanical Checks from a clean packed installation", () => {
  it(
    "supports legacy V1 plus read-only, advisory, and blocked Mechanical workflows without CRG or global Pack tools",
    { timeout: 240_000 },
    async () => {
      const runtime = await installPackedRuntime();
      const doctorRepository = await createTypeScriptRepository(
        runtime,
        "doctor-repository",
      );
      const doctor = await runCli(runtime, doctorRepository, ["doctor"]);
      expect(
        doctor.exitCode,
        [doctor.shortMessage, doctor.stderr].join("\n"),
      ).toBe(0);
      const doctorDocument: unknown = JSON.parse(doctor.stdout);
      const doctorResult = DoctorResultSchema.parse(doctorDocument);
      expect(doctorResult.checks).toContainEqual({
        id: "crg-installed",
        ok: false,
      });

      const legacyRepository = await createTypeScriptRepository(
        runtime,
        "legacy-repository",
      );
      const initializedV1 = await runCli(runtime, legacyRepository, ["init"]);
      expect(initializedV1.exitCode, initializedV1.shortMessage).toBe(0);
      await writeFile(join(legacyRepository, "findings.json"), "[]\n", "utf8");
      await git(runtime, legacyRepository, ["add", "--all"]);
      await git(runtime, legacyRepository, [
        "commit",
        "--quiet",
        "--message",
        "trust V1 configuration",
      ]);
      await writeFile(
        join(legacyRepository, "src", "example.ts"),
        "export const value: number = 2;\n",
        "utf8",
      );
      const prepared = await runCli(runtime, legacyRepository, [
        "prepare",
        "--scope",
        "working-tree",
        "--provider",
        "basic",
      ]);
      expect(prepared.exitCode, prepared.shortMessage).toBe(0);
      const preparedResult = PrepareResultSchema.parse(
        JSON.parse(prepared.stdout),
      );
      for (const role of ["correctness", "security", "architecture", "test"]) {
        const submitted = await runCli(runtime, legacyRepository, [
          "submit",
          preparedResult.reviewId,
          "--role",
          role,
          "--snapshot-hash",
          preparedResult.snapshotHash,
          "--findings",
          "findings.json",
        ]);
        expect(submitted.exitCode, submitted.shortMessage).toBe(0);
      }
      const finalized = await runCli(runtime, legacyRepository, [
        "finalize",
        preparedResult.reviewId,
      ]);
      expect(finalized.exitCode, finalized.shortMessage).toBe(0);
      const legacyReportDocument = await readReport(
        legacyRepository,
        preparedResult.reviewId,
      );
      const legacyReport = LegacyReportSchema.parse(legacyReportDocument);
      expect(legacyReport.schemaVersion).toBe("1.0");
      expect(legacyReportDocument).not.toHaveProperty("mechanicalChecks");

      const advisoryRepository = await createTypeScriptRepository(
        runtime,
        "advisory-repository",
      );
      await trustTypeScriptPack(runtime, advisoryRepository);
      await writeFile(
        join(advisoryRepository, "src", "example.ts"),
        "export const value: number = 2;\n",
        "utf8",
      );

      const listed = await runCli(runtime, advisoryRepository, [
        "checks",
        "list",
      ]);
      expect(listed.exitCode, listed.shortMessage).toBe(0);
      expect(
        PackListSchema.parse(JSON.parse(listed.stdout)).packs.map(
          (pack) => pack.packId,
        ),
      ).toEqual(["generic-core", "java-core", "typescript-core"]);

      const detected = await runCli(runtime, advisoryRepository, [
        "checks",
        "detect",
      ]);
      expect(detected.exitCode, detected.shortMessage).toBe(0);
      expect(
        DetectionResultSchema.parse(JSON.parse(detected.stdout)).detection
          .languages,
      ).toContain("typescript");

      const validated = await runCli(runtime, advisoryRepository, [
        "checks",
        "validate",
      ]);
      expect(validated.exitCode, validated.shortMessage).toBe(0);
      const validation = ValidationResultSchema.parse(
        JSON.parse(validated.stdout),
      );
      expect(validation.enabled).toBe(true);
      expect(validation.valid).toBe(true);
      expect(validation.plan.entries.map((entry) => entry.checkId)).toContain(
        "typescript-typecheck",
      );

      const advisoryRun = await runCli(runtime, advisoryRepository, [
        "checks",
        "run",
      ]);
      await exposeAdvisoryFailure(runtime, advisoryRepository, advisoryRun);
      expect(advisoryRun.exitCode, advisoryRun.shortMessage).toBe(0);
      const advisoryResult = ChecksRunResultSchema.parse(
        JSON.parse(advisoryRun.stdout),
      );
      expect(advisoryResult.outcome).toBe("REVIEW_COMPLETED");
      expect(advisoryResult.gate.status).toBe("CLEAR");
      expect(advisoryResult.gate.blockingCheckIds).toEqual([]);
      expect(advisoryResult.gate.summary.length).toBeGreaterThan(0);
      const advisoryReport = MechanicalReportSchema.parse(
        await readReport(advisoryRepository, advisoryResult.reviewId),
      );
      expect(advisoryReport.outcome).toBe("REVIEW_COMPLETED");
      expect(advisoryReport.mechanicalChecks.gate).toEqual({
        status: "CLEAR",
        blockingCheckIds: [],
      });
      expect(advisoryReport.mechanicalChecks.results).toContainEqual(
        expect.objectContaining({
          checkId: "typescript-lint",
          status: "FAIL",
        }),
      );

      const blockedRepository = await createTypeScriptRepository(
        runtime,
        "blocked-repository",
      );
      await trustTypeScriptPack(runtime, blockedRepository);
      await writeFile(
        join(blockedRepository, "src", "example.ts"),
        "export const value: number = 2; // TYPE_ERROR\n",
        "utf8",
      );
      const blockedRun = await runCli(runtime, blockedRepository, [
        "checks",
        "run",
      ]);
      expect(blockedRun.exitCode, blockedRun.shortMessage).toBe(3);
      const blockedResult = ChecksRunResultSchema.parse(
        JSON.parse(blockedRun.stdout),
      );
      expect(blockedResult.outcome).toBe("BLOCKED_BY_MECHANICAL_CHECKS");
      expect(blockedResult.gate.blockingCheckIds).toContain(
        "typescript-typecheck",
      );
      const blockedReport = MechanicalReportSchema.parse(
        await readReport(blockedRepository, blockedResult.reviewId),
      );
      expect(blockedReport.outcome).toBe("BLOCKED_BY_MECHANICAL_CHECKS");
      expect(blockedReport.mechanicalChecks.gate).toEqual({
        status: "BLOCKED",
        blockingCheckIds: ["typescript-typecheck"],
      });
      expect(blockedReport.mechanicalChecks.results).toContainEqual(
        expect.objectContaining({
          checkId: "typescript-typecheck",
          status: "FAIL",
        }),
      );
    },
  );
});
