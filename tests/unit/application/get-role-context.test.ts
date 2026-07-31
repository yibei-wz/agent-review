import { describe, expect, it } from "vitest";

import { getRoleContext } from "../../../src/application/get-role-context.js";
import {
  ReviewBundleSchema,
  ReviewBundleV1_1Schema,
  RoleContextV1_1Schema,
  type ReviewBundle,
  type ReviewerRole,
  type StoredReviewBundle,
} from "../../../src/protocol/index.js";

function createBundle(): ReviewBundle {
  return ReviewBundleSchema.parse({
    schemaVersion: "1.0",
    reviewId: "review-role-context",
    createdAt: "2026-07-25T00:00:00.000Z",
    snapshotHash: "sha256:frozen-role-context",
    repository: {
      vcs: "git",
      name: "agent-review",
      baseCommit: "base-commit",
      headCommit: "head-commit",
    },
    requestContext: {
      requirement: "Accept role-scoped reviewer findings.",
      acceptanceCriteria: [
        "Only applicable policies are visible to each role.",
        "Related tests are prioritized by the test reviewer.",
      ],
      changeDescription: "Add role context and finding submission.",
      issueReferences: ["TASK-10"],
    },
    changeSet: {
      schemaVersion: "1.0",
      scope: { kind: "working-tree" },
      workingTreeFingerprint: "sha256:working-tree",
      files: [
        {
          path: "src/application/submit-findings.ts",
          status: "added",
          binary: false,
          patch: "+export async function submitFindings() {}",
          patchTruncated: false,
        },
      ],
      warnings: [],
    },
    codeIntelligence: {
      schemaVersion: "1.0",
      provider: "crg",
      providerVersion: "1.0.0",
      graphRevision: "graph-task-10",
      changedSymbols: [
        {
          symbolId: "submit-findings",
          name: "submitFindings",
          kind: "function",
          location: {
            path: "src/application/submit-findings.ts",
            line: 1,
          },
        },
      ],
      impactedSymbols: [
        {
          symbolId: "mcp-submit",
          name: "submit_findings",
          kind: "function",
          location: { path: "src/mcp/server.ts", line: 30 },
          reason: "Calls the application use case.",
        },
      ],
      impactPaths: [
        {
          pathId: "submit-to-mcp",
          relations: [
            {
              fromSymbolId: "submit-findings",
              toSymbolId: "mcp-submit",
              kind: "called-by",
            },
          ],
        },
      ],
      relatedTests: [
        {
          path: "tests/unit/application/submit-findings.test.ts",
          symbolName: "submitFindings",
          relation: "tests",
        },
      ],
      warnings: [],
    },
    applicablePolicies: [
      {
        id: "CORRECTNESS-ONLY",
        title: "Preserve finding behavior",
        categories: ["correctness"],
        severity: "HIGH",
        appliesTo: { globs: ["src/**"] },
        invariant: "Valid findings are persisted.",
        safePath: "Exercise the application use case.",
        requiredEvidence: ["TEST"],
      },
      {
        id: "SECURITY-PATHS",
        title: "Reject repository path traversal",
        categories: ["security"],
        severity: "HIGH",
        appliesTo: { globs: ["src/**"] },
        invariant: "Finding paths remain repository relative.",
        safePath: "Validate every submitted finding location.",
        requiredEvidence: ["TEST"],
      },
      {
        id: "ARCHITECTURE-BOUNDARY",
        title: "Keep storage behind its port",
        categories: ["architecture"],
        severity: "MEDIUM",
        appliesTo: { globs: ["src/**"] },
        invariant: "Application code imports no concrete store.",
        safePath: "Depend on ReviewStore.",
        requiredEvidence: ["STATIC_ANALYSIS"],
      },
      {
        id: "FORMATTING-ONLY",
        title: "Keep test fixtures readable",
        categories: ["test"],
        severity: "LOW",
        appliesTo: { globs: ["tests/**"] },
        invariant: "Test fixtures remain consistently formatted.",
        safePath: "Run the formatter.",
        requiredEvidence: ["STATIC_ANALYSIS"],
      },
      {
        id: "SHARED-SECURITY-TEST",
        title: "Cover invalid path submissions",
        categories: ["security", "test"],
        severity: "HIGH",
        appliesTo: { globs: ["src/**", "tests/**"] },
        invariant: "Traversal submissions have regression coverage.",
        safePath: "Add a rejection test.",
        requiredEvidence: ["TEST"],
      },
    ],
    preflightEvidence: [],
    warnings: [],
    provenance: {
      changeProvider: "git",
      codeIntelligenceProvider: "crg",
      codeIntelligenceProviderVersion: "1.0.0",
      codeIntelligenceRevision: "graph-task-10",
      policyContentHash: "sha256:policies",
      toolVersion: "0.1.0",
    },
  });
}

function storeWithBundle(bundle: unknown) {
  return {
    getBundle(reviewId: string) {
      if (
        typeof bundle === "object" &&
        bundle !== null &&
        "reviewId" in bundle
      ) {
        expect(reviewId).toBe(bundle.reviewId);
      }
      return Promise.resolve(bundle);
    },
  };
}

const mechanicalSource = {
  source: "TEAM",
  packId: "role-context-pack",
  packVersion: "1",
  contentHash: "sha256:role-context-pack",
  sourcePath: ".agent-review/check-packs/role-context.yaml",
} as const;

const mechanicalProvenance = {
  winningSource: mechanicalSource,
  fieldSources: {
    applicability: mechanicalSource,
    checkId: mechanicalSource,
    commandId: mechanicalSource,
    displayName: mechanicalSource,
    language: mechanicalSource,
    mode: mechanicalSource,
    parser: mechanicalSource,
    required: mechanicalSource,
    roles: mechanicalSource,
  },
  replacedCheckIds: [],
  deduplicatedCheckIds: [],
} as const;

interface MechanicalFixture {
  readonly checkId: string;
  readonly commandId: string;
  readonly roles: readonly ReviewerRole[];
  readonly mode: "advisory" | "blocking";
  readonly status: "PASS" | "FAIL";
  readonly evidenceId: string;
  readonly diagnosticPath?: string;
}

function mechanicalPlanEntry(fixture: MechanicalFixture) {
  return {
    checkId: fixture.checkId,
    displayName: `${fixture.checkId} display name`,
    language: "generic",
    applicability: {
      scope: "whole-repository",
      globs: ["src/**/*"],
    },
    commandId: fixture.commandId,
    mode: fixture.mode,
    required: false,
    roles: fixture.roles,
    parser: { id: "generic-exit-code" },
    applicable: true,
    commandAvailable: true,
    provenance: mechanicalProvenance,
  };
}

function mechanicalResult(fixture: MechanicalFixture) {
  return {
    checkId: fixture.checkId,
    commandId: fixture.commandId,
    applicable: true,
    roles: fixture.roles,
    mode: fixture.mode,
    required: false,
    status: fixture.status,
    reasonCode:
      fixture.status === "PASS" ? "CHECK_COMPLETED" : "TOOL_VIOLATION",
    summary: `${fixture.checkId} ${fixture.status.toLowerCase()} summary`,
    parser: { id: "generic-exit-code" },
    diagnostics:
      fixture.status === "FAIL"
        ? [
            {
              fingerprint: `sha256:${fixture.checkId}-diagnostic`,
              checkId: fixture.checkId,
              commandId: fixture.commandId,
              message: `${fixture.checkId} candidate observation`,
              locations:
                fixture.diagnosticPath === undefined
                  ? []
                  : [{ path: fixture.diagnosticPath, line: 7, endLine: 9 }],
              sourceEvidenceId: fixture.evidenceId,
            },
          ]
        : [],
    evidenceIds: [fixture.evidenceId],
    provenance: mechanicalProvenance,
  };
}

const mechanicalFixtures = [
  {
    checkId: "compile-only",
    commandId: "compile-command",
    roles: ["correctness"],
    mode: "advisory",
    status: "PASS",
    evidenceId: "evidence-compile",
  },
  {
    checkId: "shared-boundary",
    commandId: "shared-command",
    roles: ["correctness", "architecture"],
    mode: "advisory",
    status: "PASS",
    evidenceId: "evidence-shared",
  },
  {
    checkId: "security-scan",
    commandId: "security-command",
    roles: ["security"],
    mode: "advisory",
    status: "FAIL",
    evidenceId: "evidence-security",
    diagnosticPath: "src/security.ts",
  },
  {
    checkId: "test-suite",
    commandId: "test-command",
    roles: ["test"],
    mode: "blocking",
    status: "FAIL",
    evidenceId: "evidence-test",
  },
] as const satisfies readonly MechanicalFixture[];

function createMechanicalBundle(): StoredReviewBundle {
  const legacy = createBundle();
  const evidence = mechanicalFixtures.map((fixture) => ({
    schemaVersion: "1.0" as const,
    evidenceId: fixture.evidenceId,
    reviewId: legacy.reviewId,
    type: "COMMAND" as const,
    status: fixture.status,
    summary: `${fixture.checkId} command evidence`,
    source: "SafeCommandRunner",
    commandId: fixture.commandId,
    exitCode: fixture.status === "PASS" ? 0 : 1,
    durationMs: 5,
    stdout: `raw stdout ${fixture.checkId} SECRET_VALUE`,
    stderr: `raw stderr ${fixture.checkId} PRIVATE_VALUE`,
    outputTruncated: false,
    locations: [],
    relatedFindingIds: [],
  }));
  return ReviewBundleV1_1Schema.parse({
    ...legacy,
    schemaVersion: "1.1",
    preflightEvidence: evidence,
    mechanicalChecks: {
      schemaVersion: "1.0",
      plan: mechanicalFixtures.map(mechanicalPlanEntry),
      results: mechanicalFixtures.toReversed().map(mechanicalResult),
      gate: {
        status: "BLOCKED",
        blockingCheckIds: ["test-suite"],
        summary: "1 Mechanical Check blocks completion.",
      },
      trustedExecutionConfig: {
        commit: "trusted-role-context-commit",
        baselineRule: "working-tree-head",
        contentHashes: [
          {
            path: ".agent-review/config.yaml",
            contentHash: "sha256:trusted-config",
          },
        ],
      },
      candidateConfigWarnings: [
        {
          code: "CANDIDATE_CONFIG_VALID",
          message: "Candidate configuration remains validation-only.",
        },
      ],
      warnings: [
        {
          code: "MECHANICAL_CONTEXT_BOUNDED",
          message: "Mechanical diagnostics remain candidate observations.",
        },
      ],
    },
  });
}

describe("getRoleContext", () => {
  it("keeps the legacy Role Context wire shape and field order byte-identical", async () => {
    const bundle = createBundle();
    const context = await getRoleContext(
      bundle.reviewId,
      "correctness",
      storeWithBundle(bundle),
    );
    const expected = {
      reviewId: bundle.reviewId,
      snapshotHash: bundle.snapshotHash,
      requestContext: bundle.requestContext,
      changeSet: bundle.changeSet,
      codeIntelligence: bundle.codeIntelligence,
      applicablePolicies: [bundle.applicablePolicies[0]],
      preflightEvidence: bundle.preflightEvidence,
      warnings: bundle.warnings,
      provenance: bundle.provenance,
      role: "correctness",
      instructions: context.instructions,
      findingRequirements: context.findingRequirements,
    };

    expect(JSON.stringify(context)).toBe(JSON.stringify(expected));
    expect(context).not.toHaveProperty("schemaVersion");
    expect(context).not.toHaveProperty("mechanicalChecks");
  });

  it("returns common frozen-bundle context and only security policies", async () => {
    const bundle = createBundle();
    const context = await getRoleContext(
      bundle.reviewId,
      "security",
      storeWithBundle(bundle),
    );

    expect(context).toMatchObject({
      reviewId: bundle.reviewId,
      role: "security",
      snapshotHash: bundle.snapshotHash,
      requestContext: bundle.requestContext,
      changeSet: bundle.changeSet,
      provenance: bundle.provenance,
    });
    expect(context.applicablePolicies.map((policy) => policy.id)).toEqual([
      "SECURITY-PATHS",
      "SHARED-SECURITY-TEST",
    ]);
    expect(context.applicablePolicies.map((policy) => policy.id)).not.toContain(
      "FORMATTING-ONLY",
    );
    expect(context.codeIntelligence.impactedSymbols).toEqual(
      bundle.codeIntelligence.impactedSymbols,
    );
    expect(context.codeIntelligence.impactPaths).toEqual(
      bundle.codeIntelligence.impactPaths,
    );
    expect(context.codeIntelligence.relatedTests).toEqual(
      bundle.codeIntelligence.relatedTests,
    );
    expect(context.instructions.join(" ").toLowerCase()).toContain(
      "untrusted input",
    );
    expect(JSON.stringify(context)).not.toMatch(
      /authorTranscript|chainOfThought|authorIdentity|selfAssessment/u,
    );
  });

  it("gives every role distinct instructions and its exact policy slice", async () => {
    const bundle = createBundle();
    const store = storeWithBundle(bundle);
    const correctness = await getRoleContext(
      bundle.reviewId,
      "correctness",
      store,
    );
    const architecture = await getRoleContext(
      bundle.reviewId,
      "architecture",
      store,
    );

    expect(correctness.applicablePolicies.map((policy) => policy.id)).toEqual([
      "CORRECTNESS-ONLY",
    ]);
    expect(architecture.applicablePolicies.map((policy) => policy.id)).toEqual([
      "ARCHITECTURE-BOUNDARY",
    ]);
    expect(correctness.instructions).not.toEqual(architecture.instructions);
    expect(correctness.findingRequirements).toEqual(
      architecture.findingRequirements,
    );
  });

  it("puts acceptance criteria and related tests first for the test role", async () => {
    const bundle = createBundle();
    const context = await getRoleContext(
      bundle.reviewId,
      "test",
      storeWithBundle(bundle),
    );

    expect(context.applicablePolicies.map((policy) => policy.id)).toEqual([
      "FORMATTING-ONLY",
      "SHARED-SECURITY-TEST",
    ]);
    expect(context.instructions[0]?.toLowerCase()).toContain(
      "acceptance criteria",
    );
    expect(context.instructions[0]?.toLowerCase()).toContain("related tests");
    expect(context.requestContext.acceptanceCriteria).toEqual(
      bundle.requestContext.acceptanceCriteria,
    );
    expect(context.codeIntelligence.relatedTests).toEqual(
      bundle.codeIntelligence.relatedTests,
    );
  });

  it("maps Bundle 1.1 to explicit Role Context 1.1 without raw command output", async () => {
    const bundle = createMechanicalBundle();
    const context = RoleContextV1_1Schema.parse(
      await getRoleContext(
        bundle.reviewId,
        "security",
        storeWithBundle(bundle),
      ),
    );

    expect(context.schemaVersion).toBe("1.1");
    expect(
      context.mechanicalChecks.results.map((result) => result.checkId),
    ).toEqual(["security-scan"]);
    expect(context.mechanicalChecks.results[0]).toMatchObject({
      commandId: "security-command",
      status: "FAIL",
      evidenceIds: ["evidence-security"],
      parser: { id: "generic-exit-code" },
      diagnostics: [
        {
          message: "security-scan candidate observation",
          locations: [{ path: "src/security.ts", line: 7, endLine: 9 }],
        },
      ],
    });
    expect(context.mechanicalChecks.gate).toEqual({
      status: "CLEAR",
      blockingCheckIds: [],
      summary: "No blocking Mechanical Check result.",
    });
    expect(
      context.mechanicalChecks.warnings.map((warning) => warning.code),
    ).toEqual(["CANDIDATE_CONFIG_VALID", "MECHANICAL_CONTEXT_BOUNDED"]);
    const serialized = JSON.stringify(context);
    expect(serialized).not.toMatch(
      /raw stdout|raw stderr|SECRET_VALUE|PRIVATE_VALUE/u,
    );
    expect(context).not.toHaveProperty("preflightEvidence");
  });

  it("projects checks to exactly the four target roles in stable Plan order", async () => {
    const bundle = createMechanicalBundle();
    const store = storeWithBundle(bundle);
    const roles = ["correctness", "security", "architecture", "test"] as const;
    const projections = await Promise.all(
      roles.map(
        async (role) =>
          [
            role,
            RoleContextV1_1Schema.parse(
              await getRoleContext(bundle.reviewId, role, store),
            ),
          ] as const,
      ),
    );
    const resultIds = Object.fromEntries(
      projections.map(([role, context]) => [
        role,
        context.mechanicalChecks.results.map((result) => result.checkId),
      ]),
    );

    expect(resultIds).toEqual({
      correctness: ["compile-only", "shared-boundary"],
      security: ["security-scan"],
      architecture: ["shared-boundary"],
      test: ["test-suite"],
    });
    expect(
      JSON.stringify(projections.find(([role]) => role === "security")),
    ).not.toContain("compile-only");
    expect(
      JSON.stringify(projections.find(([role]) => role === "architecture")),
    ).not.toContain("test-suite");
    expect(projections.map(([role]) => role)).toEqual(roles);
  });

  it("does not mutate the Bundle, Results, Diagnostics, or Evidence", async () => {
    const bundle = createMechanicalBundle();
    const before = structuredClone(bundle);

    await getRoleContext(bundle.reviewId, "security", storeWithBundle(bundle));

    expect(bundle).toEqual(before);
  });

  it("rejects unknown Bundle versions without downgrading", async () => {
    const bundle = createMechanicalBundle();
    const unknownBundle: unknown = { ...bundle, schemaVersion: "1.2" };

    await expect(
      getRoleContext(
        bundle.reviewId,
        "security",
        storeWithBundle(unknownBundle),
      ),
    ).rejects.toThrow();
  });
});
