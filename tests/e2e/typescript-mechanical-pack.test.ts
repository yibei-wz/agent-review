import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";

import { FileReviewStore } from "../../src/adapters/storage/file-review-store.js";
import { createAgentReviewApplication } from "../../src/composition-root.js";
import {
  EvidenceConfigSchema,
  RoleContextV1_1Schema,
  ReviewBundleV1_1Schema,
  ReviewRequestSchema,
  type ChangeScope,
} from "../../src/protocol/index.js";

const CLI_SOURCE = fileURLToPath(
  new URL("../../src/cli/program.ts", import.meta.url),
);
const FIXTURE_SCRIPT = fileURLToPath(
  new URL(
    "../../fixtures/mechanical-checks/typescript-service/create-fixture.mjs",
    import.meta.url,
  ),
);
const TSX_IMPORT = import.meta.resolve("tsx");
const temporaryDirectories: string[] = [];
const PackListSchema = z.object({
  packs: z.array(z.object({ packId: z.string().min(1) })),
});
const DetectionResultSchema = z.object({
  detection: z.object({
    languages: z.array(z.string()),
    nativeCapabilities: z.array(z.object({ capability: z.string() })),
  }),
});
const ReviewReferenceSchema = z.object({ reviewId: z.string().min(1) });
const ReportOutcomeSchema = z.object({
  outcome: z.literal("BLOCKED_BY_MECHANICAL_CHECKS"),
});

interface CliResult {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}

async function createFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "agent-review-typescript-pack-"));
  temporaryDirectories.push(root);
  await execa(process.execPath, [FIXTURE_SCRIPT, root], { shell: false });
  return root;
}

async function git(root: string, args: readonly string[]): Promise<string> {
  return (await execa("git", [...args], { cwd: root, shell: false })).stdout;
}

async function runCli(
  root: string,
  args: readonly string[],
): Promise<CliResult> {
  const result = await execa(
    process.execPath,
    ["--import", TSX_IMPORT, CLI_SOURCE, "--repository", root, ...args],
    {
      cwd: root,
      env: { ...process.env, NO_COLOR: "1" },
      reject: false,
      shell: false,
    },
  );
  return {
    exitCode: result.exitCode ?? 1,
    stderr: result.stderr,
    stdout: result.stdout,
  };
}

async function readBundle(root: string, reviewId: unknown) {
  if (typeof reviewId !== "string") {
    throw new Error("Expected review ID");
  }
  return ReviewBundleV1_1Schema.parse(
    await new FileReviewStore(root).getBundle(reviewId),
  );
}

async function writeTrustedTeamConfiguration(root: string): Promise<void> {
  await writeFile(
    join(root, ".agent-review/config.yaml"),
    [
      'schemaVersion: "1.0"',
      "evidenceCommands:",
      "  - id: trusted-command",
      "    command: node",
      '    args: ["-e", "process.stdout.write(\'TRUSTED_BASE_COMMAND\')"]',
      "    timeoutSeconds: 30",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(root, ".agent-review/checks.yaml"),
    [
      'schemaVersion: "1.0"',
      "enabled: true",
      "packs:",
      "  - { source: builtin, id: typescript-core }",
      "  - { source: path, path: .agent-review/check-packs/team.yaml }",
      "overrides: []",
      "",
    ].join("\n"),
  );
  await mkdir(join(root, ".agent-review/check-packs"), { recursive: true });
  await writeFile(
    join(root, ".agent-review/check-packs/team.yaml"),
    [
      'schemaVersion: "1.0"',
      "packId: trusted-team",
      "displayName: Trusted team",
      'packVersion: "1"',
      "languages: [typescript]",
      "checks:",
      "  - checkId: trusted-team-check",
      "    displayName: Trusted team check",
      "    language: typescript",
      "    applicability:",
      "      scope: changed-files",
      "      globs: [src/**/*.ts]",
      "    commandId: trusted-command",
      "    mode: advisory",
      "    required: false",
      "    roles: [correctness]",
      "    parser: { id: generic-exit-code }",
      "",
    ].join("\n"),
  );
}

async function writeCandidateShadow(root: string): Promise<void> {
  await writeFile(
    join(root, ".agent-review/config.yaml"),
    [
      'schemaVersion: "1.0"',
      "evidenceCommands:",
      "  - id: candidate-command",
      "    command: node",
      '    args: ["-e", "process.stdout.write(\'CANDIDATE_COMMAND\')"]',
      "    timeoutSeconds: 30",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(root, ".agent-review/checks.yaml"),
    [
      'schemaVersion: "1.0"',
      "enabled: false",
      "packs:",
      "  - { source: path, path: .agent-review/check-packs/team.yaml }",
      "overrides: []",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(root, ".agent-review/check-packs/team.yaml"),
    [
      'schemaVersion: "1.0"',
      "packId: trusted-team",
      "displayName: Candidate team replacement",
      'packVersion: "999"',
      "languages: [typescript]",
      "checks:",
      "  - checkId: trusted-team-check",
      "    displayName: Candidate team check",
      "    language: typescript",
      "    applicability:",
      "      scope: changed-files",
      "      globs: [src/**/*.ts]",
      "    commandId: candidate-command",
      "    mode: blocking",
      "    required: true",
      "    roles: [security]",
      "    parser: { id: generic-exit-code }",
      "",
    ].join("\n"),
  );
  await writeFile(join(root, "src/example.ts"), "export const value = 3;\n");
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("packaged TypeScript Mechanical Checks", () => {
  it(
    "detects, initializes, and runs advisory results without mutating project inputs",
    { timeout: 30_000 },
    async () => {
      const root = await createFixture();
      const listed = await runCli(root, ["--json", "checks", "list"]);
      const detected = await runCli(root, ["--json", "checks", "detect"]);
      expect(listed.exitCode, listed.stderr).toBe(0);
      const listedDocument: unknown = JSON.parse(listed.stdout);
      expect(
        PackListSchema.parse(listedDocument).packs.some(
          (pack) => pack.packId === "typescript-core",
        ),
      ).toBe(true);
      expect(detected.exitCode, detected.stderr).toBe(0);
      const detectedDocument: unknown = JSON.parse(detected.stdout);
      const detection = DetectionResultSchema.parse(detectedDocument).detection;
      expect(detection.languages).toEqual(
        expect.arrayContaining(["javascript", "typescript"]),
      );
      expect(
        detection.nativeCapabilities.map((capability) => capability.capability),
      ).toEqual(
        expect.arrayContaining([
          "typescript-eslint",
          "typescript-test",
          "typescript-typecheck",
        ]),
      );

      for (const packId of ["generic-core", "typescript-core"]) {
        const initialized = await runCli(root, [
          "--json",
          "init",
          "--check-pack",
          packId,
        ]);
        expect(initialized.exitCode, initialized.stderr).toBe(0);
      }
      await git(root, [
        "add",
        ".agent-review/config.yaml",
        ".agent-review/checks.yaml",
      ]);
      await git(root, [
        "commit",
        "--quiet",
        "--message",
        "trust TypeScript Pack",
      ]);
      await writeFile(
        join(root, "src/example.ts"),
        "export const value: number = 2;\n",
        "utf8",
      );
      const protectedPaths = [
        "package.json",
        "tsconfig.json",
        "eslint.config.mjs",
        "src/example.ts",
        "tests/example.test.ts",
      ];
      const before = await Promise.all(
        protectedPaths.map((path) => readFile(join(root, path))),
      );

      const run = await runCli(root, ["--json", "checks", "run"]);
      expect(run.exitCode, run.stderr).toBe(0);
      const runDocument: unknown = JSON.parse(run.stdout);
      const bundle = await readBundle(
        root,
        ReviewReferenceSchema.parse(runDocument).reviewId,
      );
      expect(bundle.mechanicalChecks.gate.status).toBe("CLEAR");
      const lint = bundle.mechanicalChecks.results.find(
        (result) => result.checkId === "typescript-lint",
      );
      const test = bundle.mechanicalChecks.results.find(
        (result) => result.checkId === "typescript-test",
      );
      const optional = bundle.mechanicalChecks.results.find(
        (result) => result.checkId === "typescript-optional-secret-scan",
      );
      expect(lint?.status).toBe("FAIL");
      expect(lint?.roles).toEqual(["correctness", "architecture"]);
      expect(test?.status).toBe("FAIL");
      expect(test?.roles).toEqual(["correctness", "test"]);
      expect(optional?.status).toBe("SKIPPED");
      expect(optional?.evidenceIds).toEqual([]);
      for (const checkId of [
        "typescript-lint",
        "typescript-test",
        "typescript-typecheck",
      ]) {
        expect(
          bundle.mechanicalChecks.plan.find(
            (entry) => entry.checkId === checkId,
          )?.provenance.winningSource.source,
        ).toBe("REPOSITORY_NATIVE");
      }
      expect(
        bundle.mechanicalChecks.plan.map((entry) => entry.checkId),
      ).not.toEqual(
        expect.arrayContaining([
          "generic-build",
          "generic-lint",
          "generic-test",
        ]),
      );
      const application = createAgentReviewApplication(root);
      const roles = [
        "correctness",
        "architecture",
        "test",
        "security",
      ] as const;
      const contexts = new Map(
        await Promise.all(
          roles.map(
            async (role) =>
              [
                role,
                RoleContextV1_1Schema.parse(
                  await application.getRoleContext(bundle.reviewId, role),
                ),
              ] as const,
          ),
        ),
      );
      const roleCheckIds = (role: (typeof roles)[number]) =>
        (contexts.get(role)?.mechanicalChecks.results ?? []).map(
          (result) => result.checkId,
        );
      expect(roleCheckIds("correctness")).toEqual(
        expect.arrayContaining(["typescript-lint", "typescript-test"]),
      );
      expect(roleCheckIds("architecture")).toContain("typescript-lint");
      expect(roleCheckIds("architecture")).not.toContain("typescript-test");
      expect(roleCheckIds("test")).toContain("typescript-test");
      expect(roleCheckIds("test")).not.toContain("typescript-lint");
      expect(roleCheckIds("security")).not.toEqual(
        expect.arrayContaining(["typescript-lint", "typescript-test"]),
      );
      await expect(
        Promise.all(protectedPaths.map((path) => readFile(join(root, path)))),
      ).resolves.toEqual(before);
    },
  );

  it.each([
    ["package-lock.json", "npm"],
    ["yarn.lock", "yarn"],
  ] as const)(
    "initializes existing package scripts through %s",
    { timeout: 20_000 },
    async (lockfile, expectedCommand) => {
      const root = await createFixture();
      await writeFile(join(root, lockfile), "fixture\n", "utf8");
      const initialized = await runCli(root, [
        "--json",
        "init",
        "--check-pack",
        "typescript-core",
      ]);
      expect(initialized.exitCode, initialized.stderr).toBe(0);
      const configDocument: unknown = parse(
        await readFile(join(root, ".agent-review/config.yaml"), "utf8"),
      );
      const config = EvidenceConfigSchema.parse(configDocument);
      for (const commandId of [
        "typescript-lint",
        "typescript-test",
        "typescript-typecheck",
      ]) {
        expect(
          config.evidenceCommands.find((command) => command.id === commandId),
        ).toMatchObject({ command: expectedCommand });
      }
    },
  );

  it.each(["branch", "commit", "working-tree", "staged"] as const)(
    "keeps candidate Pack shadowing and allowlist changes pending for %s scope",
    { timeout: 40_000 },
    async (scopeKind) => {
      const root = await createFixture();
      const initialized = await runCli(root, [
        "--json",
        "init",
        "--check-pack",
        "typescript-core",
      ]);
      expect(initialized.exitCode, initialized.stderr).toBe(0);
      await writeTrustedTeamConfiguration(root);
      await git(root, ["add", "--all"]);
      await git(root, [
        "commit",
        "--quiet",
        "--message",
        "trusted TypeScript Pack",
      ]);
      const trustedHead = await git(root, ["rev-parse", "HEAD"]);
      await writeCandidateShadow(root);

      let scope: ChangeScope;
      if (scopeKind === "staged") {
        await git(root, ["add", "--all"]);
        scope = { kind: "staged" };
      } else if (scopeKind === "working-tree") {
        scope = { kind: "working-tree" };
      } else {
        await git(root, ["add", "--all"]);
        await git(root, ["commit", "--quiet", "--message", "candidate shadow"]);
        const candidateCommit = await git(root, ["rev-parse", "HEAD"]);
        scope =
          scopeKind === "branch"
            ? { kind: "branch", baseRef: "HEAD~1" }
            : { kind: "commit", commit: candidateCommit };
      }

      const prepared = await createAgentReviewApplication(root).prepareReview(
        ReviewRequestSchema.parse({
          schemaVersion: "1.0",
          repositoryRoot: root,
          scope,
          provider: "basic",
          acceptanceCriteria: [],
          issueReferences: [],
        }),
        new AbortController().signal,
      );
      const bundle = await readBundle(root, prepared.reviewId);
      const trustedEntry = bundle.mechanicalChecks.plan.find(
        (entry) => entry.checkId === "trusted-team-check",
      );
      expect(trustedEntry).toMatchObject({
        commandId: "trusted-command",
        displayName: "Trusted team check",
        mode: "advisory",
        required: false,
        roles: ["correctness"],
        provenance: {
          winningSource: {
            source: "TEAM",
            packId: "trusted-team",
            packVersion: "1",
            sourcePath: ".agent-review/check-packs/team.yaml",
          },
        },
      });
      expect(JSON.stringify(bundle.mechanicalChecks.plan)).not.toContain(
        "candidate-command",
      );
      expect(bundle.mechanicalChecks.trustedExecutionConfig).toMatchObject({
        commit: trustedHead,
        baselineRule:
          scopeKind === "branch"
            ? "branch-base"
            : scopeKind === "commit"
              ? "commit-parent"
              : scopeKind === "staged"
                ? "staged-head"
                : "working-tree-head",
      });
      expect(bundle.preflightEvidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            commandId: "trusted-command",
            status: "PASS",
            stdout: "TRUSTED_BASE_COMMAND",
          }),
        ]),
      );
      expect(JSON.stringify(bundle.preflightEvidence)).not.toContain(
        "CANDIDATE_COMMAND",
      );
      expect(
        bundle.mechanicalChecks.results.find(
          (result) => result.checkId === "trusted-team-check",
        )?.status,
      ).toBe("PASS");
    },
  );

  it(
    "persists a blocked report when the required TypeScript check fails",
    { timeout: 30_000 },
    async () => {
      const root = await createFixture();
      const initialized = await runCli(root, [
        "--json",
        "init",
        "--check-pack",
        "typescript-core",
      ]);
      expect(initialized.exitCode, initialized.stderr).toBe(0);
      await git(root, ["add", "--all"]);
      await git(root, [
        "commit",
        "--quiet",
        "--message",
        "trusted TypeScript Pack",
      ]);
      await writeFile(
        join(root, "src/example.ts"),
        "export const value = 2; // TYPE_ERROR\n",
      );

      const run = await runCli(root, ["--json", "checks", "run"]);
      expect(run.exitCode).toBe(3);
      const runDocument: unknown = JSON.parse(run.stdout);
      const bundle = await readBundle(
        root,
        ReviewReferenceSchema.parse(runDocument).reviewId,
      );
      expect(bundle.mechanicalChecks.gate.status).toBe("BLOCKED");
      expect(bundle.mechanicalChecks.gate.blockingCheckIds).toContain(
        "typescript-typecheck",
      );
      const report = await readFile(
        join(root, ".agent-review/reviews", bundle.reviewId, "report.json"),
        "utf8",
      );
      const reportDocument: unknown = JSON.parse(report);
      expect(ReportOutcomeSchema.parse(reportDocument).outcome).toBe(
        "BLOCKED_BY_MECHANICAL_CHECKS",
      );
    },
  );
});
