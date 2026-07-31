import { describe, expect, it, vi } from "vitest";

import { runMechanicalChecks } from "../../../src/application/run-mechanical-checks.js";
import { validateMechanicalChecks } from "../../../src/application/validate-mechanical-checks.js";
import type { MechanicalCheckParserRegistry } from "../../../src/application/ports.js";
import {
  CheckPackSchema,
  EvidenceConfigSchema,
  MechanicalSourceReferenceSchema,
  ReviewBundleV1_1Schema,
  ReviewReportV1_1Schema,
  TrustedExecutionConfigProvenanceSchema,
} from "../../../src/protocol/index.js";

const source = MechanicalSourceReferenceSchema.parse({
  source: "BUILTIN",
  packId: "test-pack",
  packVersion: "1.0.0",
  contentHash: "sha256:test-pack",
});

const trustedExecutionConfig = TrustedExecutionConfigProvenanceSchema.parse({
  commit: "trusted-head",
  baselineRule: "working-tree-head",
  contentHashes: [],
});

function pack(
  overrides: Readonly<Record<string, unknown>> = {},
  secondCheck?: Readonly<Record<string, unknown>>,
) {
  const check = {
    checkId: "test-check",
    displayName: "Test check",
    language: "typescript",
    applicability: { scope: "changed-files", globs: ["src/**/*.ts"] },
    commandId: "test-command",
    mode: "blocking",
    required: true,
    roles: ["correctness"],
    parser: { id: "generic-exit-code" },
    ...overrides,
  };
  return CheckPackSchema.parse({
    schemaVersion: "1.0",
    packId: "test-pack",
    displayName: "Test Pack",
    packVersion: "1.0.0",
    languages: ["typescript"],
    checks: secondCheck === undefined ? [check] : [check, secondCheck],
  });
}

function evidenceConfig(commandId = "test-command") {
  return EvidenceConfigSchema.parse({
    schemaVersion: "1.0",
    evidenceCommands: [
      {
        id: commandId,
        command: "node",
        args: ["--version"],
        timeoutSeconds: 10,
      },
    ],
  });
}

function registry(parserIds: readonly string[]): MechanicalCheckParserRegistry {
  const registered = new Set(parserIds);
  return {
    get(parserId) {
      return registered.has(parserId)
        ? {
            id: parserId,
            parse: () => {
              throw new Error("Parser execution is outside validation.");
            },
          }
        : undefined;
    },
  };
}

function dependencies(parserIds: readonly string[]) {
  return {
    parserRegistry: registry(parserIds),
    builtinPackRegistry: {
      list: () => [],
      get: () => undefined,
    },
    candidateDocumentParser: {
      parse: (contents: unknown) => Promise.resolve(contents),
    },
  };
}

const noCandidateChanges = Object.freeze({
  checksConfig: undefined,
  candidateChanges: Object.freeze([]),
});

describe("validateMechanicalChecks", () => {
  it("returns a deterministic trusted Plan without executing a parser", async () => {
    const result = await validateMechanicalChecks(
      {
        ...noCandidateChanges,
        enabled: true,
        packs: [{ pack: pack(), source }],
        overrides: [],
        trustedExecutionConfig,
        evidenceConfig: evidenceConfig(),
        candidateConfigValidation: { observations: [] },
      },
      dependencies(["generic-exit-code"]),
    );

    expect(result).toMatchObject({
      valid: true,
      enabled: true,
      trustedCommit: "trusted-head",
      candidateConfigValidation: { observations: [] },
    });
    expect(result.plan.entries.map((entry) => entry.checkId)).toEqual([
      "test-check",
    ]);
  });

  it.each([
    {
      label: "unknown command",
      selectedPack: pack({ commandId: "missing-command" }),
      selectedRegistry: registry(["generic-exit-code"]),
      reason: "UNKNOWN_COMMAND_ID",
    },
    {
      label: "unknown parser",
      selectedPack: pack({ parser: { id: "missing-parser" } }),
      selectedRegistry: registry([]),
      reason: "UNKNOWN_PARSER_ID",
    },
  ])(
    "rejects $label before execution",
    async ({ selectedPack, selectedRegistry, reason }) => {
      let thrown: unknown;
      try {
        await validateMechanicalChecks(
          {
            ...noCandidateChanges,
            enabled: true,
            packs: [{ pack: selectedPack, source }],
            overrides: [],
            trustedExecutionConfig,
            evidenceConfig: evidenceConfig(),
            candidateConfigValidation: { observations: [] },
          },
          {
            ...dependencies([]),
            parserRegistry: selectedRegistry,
          },
        );
      } catch (error: unknown) {
        thrown = error;
      }
      expect(thrown).toMatchObject({ details: { reason } });
    },
  );

  it("rejects replacement cycles through the deterministic resolver", async () => {
    const cyclePack = pack(
      { replaces: ["second-check"] },
      {
        checkId: "second-check",
        displayName: "Second check",
        language: "typescript",
        applicability: { scope: "changed-files", globs: ["src/**/*.ts"] },
        commandId: "second-command",
        mode: "advisory",
        required: false,
        roles: ["correctness"],
        parser: { id: "generic-exit-code" },
        replaces: ["test-check"],
      },
    );

    let thrown: unknown;
    try {
      await validateMechanicalChecks(
        {
          ...noCandidateChanges,
          enabled: true,
          packs: [{ pack: cyclePack, source }],
          overrides: [],
          trustedExecutionConfig,
          evidenceConfig: EvidenceConfigSchema.parse({
            schemaVersion: "1.0",
            evidenceCommands: [
              ...evidenceConfig().evidenceCommands,
              {
                id: "second-command",
                command: "node",
                args: ["--version"],
                timeoutSeconds: 10,
              },
            ],
          }),
          candidateConfigValidation: { observations: [] },
        },
        dependencies(["generic-exit-code"]),
      );
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      details: { reason: "REPLACEMENT_CYCLE" },
    });
  });
});

describe("runMechanicalChecks cancellation finalization", () => {
  it("finalizes an already-created Ledger when cancellation arrives after prepare", async () => {
    const controller = new AbortController();
    const bundle = ReviewBundleV1_1Schema.parse({
      schemaVersion: "1.1",
      reviewId: "review-cancel-after-prepare",
      createdAt: "2026-07-28T00:00:00.000Z",
      snapshotHash: "sha256:cancel-after-prepare",
      repository: {
        vcs: "git",
        name: "fixture",
        headCommit: "trusted-head",
      },
      requestContext: {
        acceptanceCriteria: [],
        issueReferences: [],
      },
      changeSet: {
        schemaVersion: "1.0",
        scope: { kind: "working-tree" },
        headCommit: "trusted-head",
        workingTreeFingerprint: "sha256:working-tree",
        files: [],
        warnings: [],
      },
      codeIntelligence: {
        schemaVersion: "1.0",
        provider: "basic",
        changedSymbols: [],
        impactedSymbols: [],
        impactPaths: [],
        relatedTests: [],
        warnings: [],
      },
      applicablePolicies: [],
      preflightEvidence: [],
      warnings: [],
      provenance: {
        changeProvider: "git",
        codeIntelligenceProvider: "basic",
        policyContentHash: "sha256:policies",
        toolVersion: "0.1.0",
      },
      mechanicalChecks: {
        schemaVersion: "1.0",
        plan: [],
        results: [],
        gate: {
          status: "NOT_RUN",
          blockingCheckIds: [],
          summary: "Mechanical Checks are disabled.",
        },
        trustedExecutionConfig: {
          commit: "trusted-head",
          baselineRule: "working-tree-head",
          contentHashes: [],
        },
        candidateConfigWarnings: [],
        warnings: [],
      },
    });
    const report = ReviewReportV1_1Schema.parse({
      schemaVersion: bundle.schemaVersion,
      reviewId: bundle.reviewId,
      createdAt: bundle.createdAt,
      snapshotHash: bundle.snapshotHash,
      repository: bundle.repository,
      requestContext: bundle.requestContext,
      changeSet: bundle.changeSet,
      codeIntelligence: bundle.codeIntelligence,
      applicablePolicies: bundle.applicablePolicies,
      findings: [],
      unverifiedQuestions: [],
      evidence: [],
      warnings: bundle.warnings,
      provenance: bundle.provenance,
      conclusion: "Review finalized after cancellation.",
      mechanicalChecks: bundle.mechanicalChecks,
      outcome: "REVIEW_COMPLETED",
    });
    const finalizeReview = vi.fn().mockResolvedValue({
      report,
      markdown: "# Finalized\n",
    });

    await expect(
      runMechanicalChecks(
        { repositoryRoot: "/fixture" },
        {
          prepareReview: () => {
            controller.abort();
            return Promise.resolve({
              reviewId: bundle.reviewId,
              snapshotHash: bundle.snapshotHash,
            });
          },
          getReviewBundle: () => Promise.resolve(bundle),
          finalizeReview,
          reportPath: () =>
            ".agent-review/reviews/review-cancel-after-prepare/report.md",
        },
        controller.signal,
      ),
    ).resolves.toMatchObject({ reviewId: bundle.reviewId });
    expect(finalizeReview).toHaveBeenCalledOnce();
  });
});
