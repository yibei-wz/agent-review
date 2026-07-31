import { access, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FileReviewStore } from "../../src/adapters/storage/file-review-store.js";
import { LocalGitChangeProvider } from "../../src/adapters/git/local-git-change-provider.js";
import { LocalGitSnapshotVerifier } from "../../src/adapters/git/local-git-snapshot-verifier.js";
import { GitTrustedExecutionConfigSource } from "../../src/adapters/mechanical-checks/git-trusted-execution-config-source.js";
import { YamlCandidateConfigDocumentParser } from "../../src/adapters/mechanical-checks/repository-manifest-reader.js";
import { validateCandidateExecutionConfig } from "../../src/application/validate-candidate-execution-config.js";
import { createAgentReviewApplication } from "../../src/composition-root.js";
import {
  ChangeSetSchema,
  ReviewBundleV1_1Schema,
  ReviewRequestSchema,
  type ReviewRequest,
} from "../../src/protocol/index.js";
import { createTempGitRepository } from "../helpers/temp-git-repository.js";

const CONFIG_PATH = ".agent-review/config.yaml";
const CHECKS_PATH = ".agent-review/checks.yaml";
const PACK_PATH = ".agent-review/check-packs/team.yaml";

function trustedEvidenceConfig(): string {
  return [
    'schemaVersion: "1.0"',
    "evidenceCommands:",
    "  - id: trusted-command",
    "    command: node",
    "    args:",
    "      - --input-type=module",
    "      - --eval",
    '      - process.stdout.write("trusted-preflight")',
    "    timeoutSeconds: 30",
    "",
  ].join("\n");
}

function checksConfig(enabled: boolean): string {
  return [
    'schemaVersion: "1.0"',
    `enabled: ${String(enabled)}`,
    "packs:",
    "  - source: path",
    `    path: ${PACK_PATH}`,
    "overrides: []",
    "",
  ].join("\n");
}

function packConfig(
  checkId: string,
  commandId: string,
  role: "correctness" | "security",
): string {
  return [
    'schemaVersion: "1.0"',
    "packId: team-pack",
    "displayName: Team Pack",
    'packVersion: "1"',
    "languages: [javascript]",
    "checks:",
    `  - checkId: ${checkId}`,
    "    displayName: Team check",
    "    language: javascript",
    "    applicability:",
    "      scope: changed-files",
    '      globs: ["src/**/*.js"]',
    `    commandId: ${commandId}`,
    "    mode: blocking",
    "    required: true",
    `    roles: [${role}]`,
    "    parser:",
    "      id: generic-exit-code",
    "",
  ].join("\n");
}

describe("Mechanical preflight workflow", () => {
  it("executes only trusted HEAD configuration and freezes one Bundle 1.1", async () => {
    const repository = await createTempGitRepository();
    try {
      await repository.writeFile(".gitignore", ".agent-review/reviews/\n");
      await repository.writeFile("package.json", '{"type":"module"}\n');
      await repository.writeFile("src/value.js", "export const value = 1;\n");
      await repository.writeFile(CONFIG_PATH, trustedEvidenceConfig());
      await repository.writeFile(CHECKS_PATH, checksConfig(true));
      await repository.writeFile(
        PACK_PATH,
        packConfig("trusted-check", "trusted-command", "correctness"),
      );
      const trustedHead = await repository.commitAll("trusted baseline");

      const candidateMarker = join(repository.root, "candidate-command-ran");
      await repository.writeFile(
        CONFIG_PATH,
        [
          'schemaVersion: "1.0"',
          "evidenceCommands:",
          "  - id: candidate-command",
          "    command: node",
          "    args:",
          "      - --input-type=module",
          "      - --eval",
          '      - \'import { writeFileSync } from "node:fs"; writeFileSync("candidate-command-ran", "ran")\'',
          "    timeoutSeconds: 30",
          "",
        ].join("\n"),
      );
      await repository.writeFile(CHECKS_PATH, checksConfig(false));
      await repository.writeFile(
        PACK_PATH,
        packConfig("candidate-check", "candidate-command", "security"),
      );
      await repository.writeFile("src/value.js", "export const value = 2;\n");

      const application = createAgentReviewApplication(repository.root);
      const result = await application.prepareReview(
        ReviewRequestSchema.parse({
          schemaVersion: "1.0",
          repositoryRoot: repository.root,
          scope: { kind: "working-tree" },
          provider: "basic",
          acceptanceCriteria: ["Only trusted preflight configuration runs."],
          issueReferences: [],
        }),
        new AbortController().signal,
      );
      const stored = await new FileReviewStore(repository.root).getBundle(
        result.reviewId,
      );
      const bundle = ReviewBundleV1_1Schema.parse(stored);

      expect(bundle.mechanicalChecks.trustedExecutionConfig).toMatchObject({
        commit: trustedHead,
        baselineRule: "working-tree-head",
      });
      expect(bundle.mechanicalChecks.plan).toHaveLength(1);
      expect(bundle.mechanicalChecks.plan[0]).toMatchObject({
        checkId: "trusted-check",
        commandId: "trusted-command",
        roles: ["correctness"],
      });
      expect(bundle.mechanicalChecks.results[0]).toMatchObject({
        checkId: "trusted-check",
        status: "PASS",
      });
      expect(bundle.preflightEvidence).toHaveLength(1);
      expect(bundle.preflightEvidence[0]).toMatchObject({
        commandId: "trusted-command",
        stdout: "trusted-preflight",
      });
      expect(bundle.mechanicalChecks.candidateConfigWarnings).toHaveLength(3);
      expect(
        bundle.mechanicalChecks.candidateConfigWarnings.map(
          (warning) => warning.details?.["status"],
        ),
      ).toEqual(["VALID", "VALID", "VALID"]);
      expect(JSON.stringify(bundle.mechanicalChecks.plan)).not.toContain(
        "candidate-command",
      );
      await expect(access(candidateMarker)).rejects.toThrow();
    } finally {
      await repository.cleanup();
    }
  });

  it.each(["workspace", "trusted HEAD"] as const)(
    "detects $drift drift against the frozen working-tree review",
    async (drift) => {
      const repository = await createTempGitRepository();
      try {
        await repository.writeFile("src/value.js", "export const value = 1;\n");
        await repository.commitAll("baseline");
        await repository.writeFile("src/value.js", "export const value = 2;\n");
        const request = ReviewRequestSchema.parse({
          schemaVersion: "1.0",
          repositoryRoot: repository.root,
          scope: { kind: "working-tree" },
          provider: "basic",
          acceptanceCriteria: ["The frozen workspace remains unchanged."],
          issueReferences: [],
        });
        const changeProvider = new LocalGitChangeProvider();
        const signal = new AbortController().signal;
        const changeSet = await changeProvider.collect(request, signal);
        const trustedExecutionConfig =
          await new GitTrustedExecutionConfigSource().resolve(
            { repositoryRoot: repository.root, changeSet },
            signal,
          );

        if (drift === "workspace") {
          await repository.writeFile(
            "src/value.js",
            "export const value = 3;\n",
          );
        } else {
          await repository.git([
            "commit",
            "--allow-empty",
            "--message",
            "trusted HEAD drift",
          ]);
        }

        await expect(
          new LocalGitSnapshotVerifier(changeProvider).verify(
            { request, changeSet, trustedExecutionConfig },
            signal,
          ),
        ).resolves.toBe(false);
      } finally {
        await repository.cleanup();
      }
    },
  );

  it.each(["branch", "commit", "staged"] as const)(
    "validates real %s candidate config bytes without activating them",
    async (scopeKind) => {
      const repository = await createTempGitRepository();
      try {
        await repository.writeFile(CONFIG_PATH, trustedEvidenceConfig());
        await repository.writeFile(CHECKS_PATH, checksConfig(true));
        await repository.writeFile(
          PACK_PATH,
          packConfig("trusted-check", "trusted-command", "correctness"),
        );
        await repository.commitAll("trusted candidate-validation baseline");
        await repository.git(["branch", "trusted-base"]);

        await repository.writeFile(
          CONFIG_PATH,
          trustedEvidenceConfig().replaceAll(
            "trusted-command",
            "candidate-command",
          ),
        );
        await repository.writeFile(CHECKS_PATH, checksConfig(false));
        await repository.writeFile(
          PACK_PATH,
          packConfig("candidate-check", "candidate-command", "security"),
        );

        let scope: ReviewRequest["scope"];
        if (scopeKind === "staged") {
          await repository.git(["add", "--all"]);
          scope = { kind: "staged" as const };
        } else {
          const candidateCommit = await repository.commitAll(
            "candidate execution config",
          );
          scope =
            scopeKind === "branch"
              ? ({ kind: "branch", baseRef: "trusted-base" } as const)
              : ({ kind: "commit", commit: candidateCommit } as const);
        }
        const request = ReviewRequestSchema.parse({
          schemaVersion: "1.0",
          repositoryRoot: repository.root,
          scope,
          provider: "basic",
          acceptanceCriteria: ["Candidate config is validation-only."],
          issueReferences: [],
        });
        const signal = new AbortController().signal;
        const changeSet = await new LocalGitChangeProvider().collect(
          request,
          signal,
        );
        const reader = new LocalGitSnapshotVerifier(
          new LocalGitChangeProvider(),
        );
        const validation = await validateCandidateExecutionConfig(
          {
            changes: await reader.readCandidateExecutionConfigChanges(
              { repositoryRoot: repository.root, changeSet },
              signal,
            ),
          },
          { documentParser: new YamlCandidateConfigDocumentParser() },
        );

        expect(validation.observations).toHaveLength(3);
        expect(
          validation.observations.map((observation) => observation.status),
        ).toEqual(["VALID", "VALID", "VALID"]);
      } finally {
        await repository.cleanup();
      }
    },
  );

  it("reports a managed candidate config renamed away as removed", async () => {
    const repository = await createTempGitRepository();
    try {
      await repository.writeFile(CHECKS_PATH, checksConfig(true));
      await repository.commitAll("tracked checks config");
      await repository.writeFile("docs/.keep", "");
      await repository.git(["mv", CHECKS_PATH, "docs/checks.yaml"]);
      await repository.git(["add", "--all"]);
      const request = ReviewRequestSchema.parse({
        schemaVersion: "1.0",
        repositoryRoot: repository.root,
        scope: { kind: "staged" },
        provider: "basic",
        acceptanceCriteria: ["Candidate config removal is reportable."],
        issueReferences: [],
      });
      const signal = new AbortController().signal;
      const changeSet = await new LocalGitChangeProvider().collect(
        request,
        signal,
      );
      const reader = new LocalGitSnapshotVerifier(new LocalGitChangeProvider());
      const validation = await validateCandidateExecutionConfig(
        {
          changes: await reader.readCandidateExecutionConfigChanges(
            { repositoryRoot: repository.root, changeSet },
            signal,
          ),
        },
        { documentParser: new YamlCandidateConfigDocumentParser() },
      );

      expect(validation.observations).toContainEqual({
        source: "CANDIDATE_CONFIG_VALIDATION",
        layer: "CHECKS_CONFIG",
        path: CHECKS_PATH,
        status: "REMOVED",
        reasonCodes: [],
      });
    } finally {
      await repository.cleanup();
    }
  });

  it("does not read working-tree candidate config through a parent symlink escape", async () => {
    const repository = await createTempGitRepository();
    const outside = await mkdtemp(
      join(tmpdir(), "agent-review-config-outside-"),
    );
    try {
      await repository.writeFile("src/value.js", "export const value = 1;\n");
      await repository.commitAll("baseline");
      await repository.writeFile("src/value.js", "export const value = 2;\n");
      await symlink(outside, join(repository.root, ".agent-review"));
      const outsideChecks = join(outside, "checks.yaml");
      await writeFile(outsideChecks, checksConfig(false));
      const changeSet = ChangeSetSchema.parse({
        schemaVersion: "1.0",
        scope: { kind: "working-tree" },
        baseCommit: await repository.git(["rev-parse", "HEAD"]),
        headCommit: await repository.git(["rev-parse", "HEAD"]),
        workingTreeFingerprint: "sha256:synthetic",
        files: [
          {
            path: CHECKS_PATH,
            status: "modified",
            binary: false,
            patchTruncated: false,
          },
        ],
        warnings: [],
      });
      const changes = await new LocalGitSnapshotVerifier(
        new LocalGitChangeProvider(),
      ).readCandidateExecutionConfigChanges(
        { repositoryRoot: repository.root, changeSet },
        new AbortController().signal,
      );

      expect(changes).toEqual([
        {
          path: CHECKS_PATH,
          status: "modified",
          entryKind: "other",
        },
      ]);
      await expect(access(outsideChecks)).resolves.toBeUndefined();
    } finally {
      await Promise.all([
        repository.cleanup(),
        rm(outside, { force: true, recursive: true }),
      ]);
    }
  });
});
