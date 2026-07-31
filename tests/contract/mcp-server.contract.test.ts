import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { FileReviewStore } from "../../src/adapters/storage/file-review-store.js";
import { createAgentReviewApplication } from "../../src/composition-root.js";
import { DomainError } from "../../src/domain/errors.js";
import { createAgentReviewMcpServer } from "../../src/mcp/server.js";
import type { ReviewMcpApplication } from "../../src/mcp/tools.js";
import {
  ReviewBundleSchema,
  ReviewBundleV1_1Schema,
  ReviewReportSchema,
  ReviewReportV1_1Schema,
  RoleContextSchema,
  RoleContextV1_1Schema,
  StoredReviewBundleSchema,
  StoredReviewReportSchema,
  StoredRoleContextSchema,
  type ReviewerRole,
  type ReviewBundle,
  type ReviewReport,
  type StoredRoleContext,
} from "../../src/protocol/index.js";
import type { SubmitFindingsInput } from "../../src/application/submit-findings.js";

const REVIEW_ID = "review-mcp";
const SNAPSHOT_HASH = "sha256:mcp-snapshot";
const SERVER_INSTRUCTIONS_PREFIX =
  "Prepare one immutable review before delegating. Give reviewer agents only the reviewId and role. Reviewers are read-only and must submit structured findings. Do not pass the author's chat transcript or reasoning into reviewer tasks.";

const EXPECTED_TOOLS = [
  {
    name: "prepare_review",
    description: "Freeze selected Git changes into one immutable ReviewBundle.",
  },
  {
    name: "get_review_bundle",
    description: "Get the immutable ReviewBundle for one review.",
  },
  {
    name: "get_role_context",
    description: "Get read-only role-scoped context for one reviewer.",
  },
  {
    name: "submit_findings",
    description:
      "Validate and store structured findings for one reviewer role.",
  },
  {
    name: "run_evidence_checks",
    description: "Run selected allowlisted deterministic evidence commands.",
  },
  {
    name: "finalize_review",
    description: "Build and persist deterministic JSON and Markdown reports.",
  },
  {
    name: "get_review_report",
    description: "Get the finalized JSON and Markdown review report.",
  },
] as const;

const VALID_TOOL_CALLS = [
  {
    name: "prepare_review",
    arguments: {
      schemaVersion: "1.0",
      repositoryRoot: "/fixture/repository",
      scope: { kind: "working-tree" },
      provider: "basic",
      acceptanceCriteria: [],
      issueReferences: [],
    },
  },
  {
    name: "get_review_bundle",
    arguments: { reviewId: REVIEW_ID },
  },
  {
    name: "get_role_context",
    arguments: { reviewId: REVIEW_ID, role: "security" },
  },
  {
    name: "submit_findings",
    arguments: {
      reviewId: REVIEW_ID,
      snapshotHash: SNAPSHOT_HASH,
      role: "security",
      findings: [],
    },
  },
  {
    name: "run_evidence_checks",
    arguments: { reviewId: REVIEW_ID, commandIds: [] },
  },
  {
    name: "finalize_review",
    arguments: { reviewId: REVIEW_ID },
  },
  {
    name: "get_review_report",
    arguments: { reviewId: REVIEW_ID },
  },
] as const;

const INVALID_TOOL_CALLS = [
  {
    name: "prepare_review",
    applicationMethod: "prepareReview",
    arguments: { "/Users/private/review": "SERVICE_TOKEN=super-secret" },
  },
  {
    name: "get_review_bundle",
    applicationMethod: "getReviewBundle",
    arguments: {
      reviewId: REVIEW_ID,
      "/Users/private/review": "SERVICE_TOKEN=super-secret",
    },
  },
  {
    name: "get_role_context",
    applicationMethod: "getRoleContext",
    arguments: {
      reviewId: REVIEW_ID,
      role: "writer",
      "/Users/private/review": "SERVICE_TOKEN=super-secret",
    },
  },
  {
    name: "submit_findings",
    applicationMethod: "submitFindings",
    arguments: {
      reviewId: REVIEW_ID,
      "/Users/private/review": "SERVICE_TOKEN=super-secret",
    },
  },
  {
    name: "run_evidence_checks",
    applicationMethod: "runEvidenceChecks",
    arguments: {
      reviewId: REVIEW_ID,
      commandIds: [1],
      "/Users/private/review": "SERVICE_TOKEN=super-secret",
    },
  },
  {
    name: "finalize_review",
    applicationMethod: "finalizeReview",
    arguments: {
      reviewId: "",
      "/Users/private/review": "SERVICE_TOKEN=super-secret",
    },
  },
  {
    name: "get_review_report",
    applicationMethod: "getReviewReport",
    arguments: {
      reviewId: "",
      "/Users/private/review": "SERVICE_TOKEN=super-secret",
    },
  },
] as const satisfies readonly {
  readonly name: string;
  readonly applicationMethod: keyof ReviewMcpApplication;
  readonly arguments: Readonly<Record<string, unknown>>;
}[];

function createBundle(): ReviewBundle {
  return ReviewBundleSchema.parse({
    schemaVersion: "1.0",
    reviewId: REVIEW_ID,
    createdAt: "2026-07-25T10:00:00.000Z",
    snapshotHash: SNAPSHOT_HASH,
    repository: {
      vcs: "git",
      name: "fixture-repository",
      baseCommit: "base-commit",
      headCommit: "head-commit",
    },
    requestContext: {
      requirement: "Expose the review workflow through MCP.",
      acceptanceCriteria: ["Every tool has a stable transport contract."],
      changeDescription: "Add a thin MCP delivery layer.",
      issueReferences: ["TASK-13"],
    },
    changeSet: {
      schemaVersion: "1.0",
      scope: { kind: "working-tree" },
      baseCommit: "base-commit",
      headCommit: "head-commit",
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
  });
}

function createReport(bundle: ReviewBundle): ReviewReport {
  return ReviewReportSchema.parse({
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
    conclusion: "No findings does not mean the change is absolutely safe.",
  });
}

function createMechanicalBundle() {
  const bundle = createBundle();
  return ReviewBundleV1_1Schema.parse({
    ...bundle,
    schemaVersion: "1.1",
    mechanicalChecks: {
      schemaVersion: "1.0",
      plan: [],
      results: [],
      gate: {
        status: "CLEAR",
        blockingCheckIds: [],
        summary: "No blocking Mechanical Check result.",
      },
      trustedExecutionConfig: {
        commit: "trusted-mcp-commit",
        baselineRule: "working-tree-head",
        contentHashes: [],
      },
      candidateConfigWarnings: [],
      warnings: [],
    },
  });
}

function createMechanicalReport(
  bundle: ReturnType<typeof createMechanicalBundle>,
  blocked = false,
) {
  const legacy = createReport(createBundle());
  return ReviewReportV1_1Schema.parse({
    ...legacy,
    schemaVersion: "1.1",
    reviewId: bundle.reviewId,
    createdAt: bundle.createdAt,
    snapshotHash: bundle.snapshotHash,
    repository: bundle.repository,
    requestContext: bundle.requestContext,
    changeSet: bundle.changeSet,
    codeIntelligence: bundle.codeIntelligence,
    applicablePolicies: bundle.applicablePolicies,
    evidence: bundle.preflightEvidence,
    warnings: bundle.warnings,
    provenance: bundle.provenance,
    mechanicalChecks: {
      ...bundle.mechanicalChecks,
      gate: blocked
        ? {
            status: "BLOCKED",
            blockingCheckIds: ["blocking-mcp-check"],
            summary: "1 Mechanical Check blocks completion.",
          }
        : bundle.mechanicalChecks.gate,
    },
    outcome: blocked ? "BLOCKED_BY_MECHANICAL_CHECKS" : "REVIEW_COMPLETED",
  });
}

function createLegacyRoleContext(bundle: ReviewBundle, role: ReviewerRole) {
  return RoleContextSchema.parse({
    reviewId: bundle.reviewId,
    role,
    snapshotHash: bundle.snapshotHash,
    requestContext: bundle.requestContext,
    changeSet: bundle.changeSet,
    codeIntelligence: bundle.codeIntelligence,
    applicablePolicies: bundle.applicablePolicies,
    preflightEvidence: bundle.preflightEvidence,
    warnings: bundle.warnings,
    provenance: bundle.provenance,
    instructions: ["Review only the supplied immutable context."],
    findingRequirements: ["Submit one falsifiable claim per finding."],
  });
}

function createMechanicalRoleContext(
  bundle: ReviewBundle,
  role: ReviewerRole,
): StoredRoleContext {
  const legacy = createLegacyRoleContext(bundle, role);
  return RoleContextV1_1Schema.parse({
    schemaVersion: "1.1",
    reviewId: legacy.reviewId,
    role: legacy.role,
    snapshotHash: legacy.snapshotHash,
    requestContext: legacy.requestContext,
    changeSet: legacy.changeSet,
    codeIntelligence: legacy.codeIntelligence,
    applicablePolicies: legacy.applicablePolicies,
    warnings: legacy.warnings,
    provenance: legacy.provenance,
    instructions: legacy.instructions,
    findingRequirements: legacy.findingRequirements,
    mechanicalChecks: {
      gate: {
        status: "CLEAR",
        blockingCheckIds: [],
        summary: "No blocking Mechanical Check result.",
      },
      results: [],
      warnings: [],
    },
  });
}

function createApplication(): ReviewMcpApplication {
  const bundle = createBundle();
  const report = createReport(bundle);

  return {
    prepareReview: vi.fn(() =>
      Promise.resolve({
        reviewId: bundle.reviewId,
        snapshotHash: bundle.snapshotHash,
        provider: bundle.codeIntelligence.provider,
        warnings: bundle.warnings,
      }),
    ),
    getReviewBundle: vi.fn(() => Promise.resolve(bundle)),
    getRoleContext: vi.fn((_reviewId: string, role: ReviewerRole) =>
      Promise.resolve(createLegacyRoleContext(bundle, role)),
    ),
    submitFindings: vi.fn((input: SubmitFindingsInput) =>
      Promise.resolve({
        reviewId: input.reviewId,
        snapshotHash: input.snapshotHash,
        findings: input.findings,
      }),
    ),
    runEvidenceChecks: vi.fn(() => Promise.resolve([])),
    finalizeReview: vi.fn(() =>
      Promise.resolve({ report, markdown: "# Agent Review Report\n" }),
    ),
    getReviewReport: vi.fn(() =>
      Promise.resolve({ report, markdown: "# Agent Review Report\n" }),
    ),
  };
}

interface McpHarness {
  readonly client: Client;
  close(): Promise<void>;
}

const openHarnesses: McpHarness[] = [];

async function openHarness(
  application: ReviewMcpApplication,
): Promise<McpHarness> {
  const server = createAgentReviewMcpServer(application);
  const client = new Client({
    name: "agent-review-contract",
    version: "1.0.0",
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const harness = {
    client,
    async close() {
      await client.close();
      await server.close();
    },
  } satisfies McpHarness;
  openHarnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of openHarnesses.splice(0)) {
    await harness.close();
  }
});

function expectJsonSerializable(value: unknown): void {
  expect(() => JSON.stringify(value)).not.toThrow();
  expect(JSON.stringify(value)).not.toBeUndefined();
}

describe("Agent Review MCP server contract", () => {
  it("advertises stable tools and starts its instructions with the isolation contract", async () => {
    const { client } = await openHarness(createApplication());

    const listed = await client.listTools();

    expect(
      listed.tools.map(({ name, description }) => ({ name, description })),
    ).toEqual(EXPECTED_TOOLS);
    expect(
      listed.tools.every(
        (tool) =>
          typeof tool.description === "string" && tool.description.length > 0,
      ),
    ).toBe(true);
    expect(
      listed.tools
        .map((tool) => tool.name)
        .filter(
          (name) => name.startsWith("checks_") || name.includes("mechanical"),
        ),
    ).toEqual([]);
    expect(
      client.getInstructions()?.startsWith(SERVER_INSTRUCTIONS_PREFIX),
    ).toBe(true);
  });

  it("returns JSON-serializable results from all seven tools", async () => {
    const { client } = await openHarness(createApplication());

    const results = await Promise.all(
      VALID_TOOL_CALLS.map((tool) => client.callTool(tool)),
    );

    for (const result of results) {
      expect(result.isError).not.toBe(true);
      expectJsonSerializable(result);
    }
    expect(JSON.stringify(results)).not.toMatch(
      /\/Users\/|\/fixture\/repository|[A-Za-z]:\\/u,
    );
  });

  it("accepts exact legacy and explicit Role Context 1.1 outputs", async () => {
    const legacyApplication = createApplication();
    const legacyHarness = await openHarness(legacyApplication);
    const legacyResult = await legacyHarness.client.callTool({
      name: "get_role_context",
      arguments: { reviewId: REVIEW_ID, role: "correctness" },
    });
    const legacyPayload = z
      .strictObject({ ok: z.literal(true), result: StoredRoleContextSchema })
      .parse(legacyResult.structuredContent);
    expect(RoleContextSchema.safeParse(legacyPayload.result).success).toBe(
      true,
    );

    const mechanicalApplication = createApplication();
    const mechanicalBundle = createBundle();
    Object.defineProperty(mechanicalApplication, "getRoleContext", {
      value: vi.fn((_reviewId: string, role: ReviewerRole) =>
        Promise.resolve(createMechanicalRoleContext(mechanicalBundle, role)),
      ),
    });
    const mechanicalHarness = await openHarness(mechanicalApplication);
    const mechanicalResult = await mechanicalHarness.client.callTool({
      name: "get_role_context",
      arguments: { reviewId: REVIEW_ID, role: "security" },
    });
    const mechanicalPayload = z
      .strictObject({ ok: z.literal(true), result: StoredRoleContextSchema })
      .parse(mechanicalResult.structuredContent);
    expect(mechanicalPayload.result).toMatchObject({
      schemaVersion: "1.1",
      role: "security",
      mechanicalChecks: { results: [] },
    });
  });

  it("maps Bundle and Report V1 to legacy output and V1.1 to explicit output", async () => {
    const legacyApplication = createApplication();
    const legacyHarness = await openHarness(legacyApplication);
    const legacyBundleResult = await legacyHarness.client.callTool({
      name: "get_review_bundle",
      arguments: { reviewId: REVIEW_ID },
    });
    const legacyFinalizeResult = await legacyHarness.client.callTool({
      name: "finalize_review",
      arguments: { reviewId: REVIEW_ID },
    });
    expect(
      z
        .strictObject({
          ok: z.literal(true),
          result: StoredReviewBundleSchema,
        })
        .parse(legacyBundleResult.structuredContent).result.schemaVersion,
    ).toBe("1.0");
    expect(
      z
        .strictObject({
          ok: z.literal(true),
          result: z.strictObject({
            report: StoredReviewReportSchema,
            markdown: z.string(),
          }),
        })
        .parse(legacyFinalizeResult.structuredContent).result.report
        .schemaVersion,
    ).toBe("1.0");

    const mechanicalBundle = createMechanicalBundle();
    const mechanicalReport = createMechanicalReport(mechanicalBundle);
    const mechanicalApplication = createApplication();
    Object.defineProperties(mechanicalApplication, {
      getReviewBundle: {
        value: vi.fn(() => Promise.resolve(mechanicalBundle)),
      },
      finalizeReview: {
        value: vi.fn(() =>
          Promise.resolve({
            report: mechanicalReport,
            markdown: "# Agent Review Report\n",
          }),
        ),
      },
      getReviewReport: {
        value: vi.fn(() =>
          Promise.resolve({
            report: mechanicalReport,
            markdown: "# Agent Review Report\n",
          }),
        ),
      },
    });
    const mechanicalHarness = await openHarness(mechanicalApplication);
    for (const name of [
      "get_review_bundle",
      "finalize_review",
      "get_review_report",
    ] as const) {
      const result = await mechanicalHarness.client.callTool({
        name,
        arguments: { reviewId: REVIEW_ID },
      });
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result.structuredContent)).toContain(
        '\"schemaVersion\":\"1.1\"',
      );
    }
  });

  it("returns a blocked V1.1 finalization as a successful MCP result", async () => {
    const bundle = createMechanicalBundle();
    const report = createMechanicalReport(bundle, true);
    const application = createApplication();
    Object.defineProperty(application, "finalizeReview", {
      value: vi.fn(() =>
        Promise.resolve({ report, markdown: "# Agent Review Report\n" }),
      ),
    });
    const { client } = await openHarness(application);

    const result = await client.callTool({
      name: "finalize_review",
      arguments: { reviewId: REVIEW_ID },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      ok: true,
      result: {
        report: {
          schemaVersion: "1.1",
          outcome: "BLOCKED_BY_MECHANICAL_CHECKS",
        },
      },
    });
  });

  it("rejects unknown Bundle, Report, and malformed prepare outputs", async () => {
    const unknownBundleApplication = createApplication();
    Object.defineProperty(unknownBundleApplication, "getReviewBundle", {
      value: vi.fn(() =>
        Promise.resolve({
          ...createMechanicalBundle(),
          schemaVersion: "1.2",
          privateUnknownField: "must-not-be-forwarded",
        }),
      ),
    });
    const unknownReportApplication = createApplication();
    const unknownReport = {
      ...createMechanicalReport(createMechanicalBundle()),
      schemaVersion: "1.2",
      privateUnknownField: "must-not-be-forwarded",
    };
    Object.defineProperties(unknownReportApplication, {
      finalizeReview: {
        value: vi.fn(() =>
          Promise.resolve({
            report: unknownReport,
            markdown: "# Agent Review Report\n",
          }),
        ),
      },
      getReviewReport: {
        value: vi.fn(() =>
          Promise.resolve({
            report: unknownReport,
            markdown: "# Agent Review Report\n",
          }),
        ),
      },
    });
    const malformedPrepareApplication = createApplication();
    Object.defineProperty(malformedPrepareApplication, "prepareReview", {
      value: vi.fn(() =>
        Promise.resolve({
          reviewId: REVIEW_ID,
          snapshotHash: SNAPSHOT_HASH,
          provider: "basic",
          warnings: [],
          privateUnknownField: "must-not-be-forwarded",
        }),
      ),
    });
    const cases = [
      {
        application: unknownBundleApplication,
        name: "get_review_bundle",
        arguments: { reviewId: REVIEW_ID },
      },
      {
        application: unknownReportApplication,
        name: "finalize_review",
        arguments: { reviewId: REVIEW_ID },
      },
      {
        application: unknownReportApplication,
        name: "get_review_report",
        arguments: { reviewId: REVIEW_ID },
      },
      {
        application: malformedPrepareApplication,
        name: "prepare_review",
        arguments: VALID_TOOL_CALLS[0].arguments,
      },
    ] as const;

    for (const item of cases) {
      const { client } = await openHarness(item.application);
      const result = await client.callTool({
        name: item.name,
        arguments: item.arguments,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        ok: false,
        error: { code: "INTERNAL_ERROR" },
      });
      expect(JSON.stringify(result)).not.toContain("privateUnknownField");
    }
  });

  it("finalizes a stored blocked Bundle 1.1 through the composed MCP tool", async () => {
    const bundle = createMechanicalBundle();
    const blockedBundle = ReviewBundleV1_1Schema.parse({
      ...bundle,
      mechanicalChecks: {
        ...bundle.mechanicalChecks,
        gate: {
          status: "BLOCKED",
          blockingCheckIds: ["blocking-mcp-check"],
          summary: "1 Mechanical Check blocks completion.",
        },
      },
    });
    vi.spyOn(FileReviewStore.prototype, "getBundle").mockResolvedValue(
      blockedBundle,
    );
    vi.spyOn(FileReviewStore.prototype, "getFindings").mockResolvedValue([]);
    vi.spyOn(FileReviewStore.prototype, "getEvidence").mockResolvedValue([]);
    const saveReport = vi
      .spyOn(FileReviewStore.prototype, "saveReport")
      .mockResolvedValue();
    const application = createAgentReviewApplication(process.cwd());
    const { client } = await openHarness(application);

    const result = await client.callTool({
      name: "finalize_review",
      arguments: { reviewId: blockedBundle.reviewId },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      ok: true,
      result: {
        report: {
          schemaVersion: "1.1",
          outcome: "BLOCKED_BY_MECHANICAL_CHECKS",
        },
      },
    });
    expect(saveReport).toHaveBeenCalledTimes(1);
  });

  it("serves a stored Bundle 1.1 through the composed get_role_context tool", async () => {
    const bundle = createMechanicalBundle();
    vi.spyOn(FileReviewStore.prototype, "getBundle").mockResolvedValue(bundle);
    const application = createAgentReviewApplication(process.cwd());
    const { client } = await openHarness(application);

    const result = await client.callTool({
      name: "get_role_context",
      arguments: { reviewId: bundle.reviewId, role: "architecture" },
    });

    const payload = z
      .strictObject({ ok: z.literal(true), result: StoredRoleContextSchema })
      .parse(result.structuredContent);
    expect(payload.result).toMatchObject({
      schemaVersion: "1.1",
      role: "architecture",
      mechanicalChecks: { results: [] },
    });
  });

  it("rejects an unknown Role Context output version instead of serializing it", async () => {
    const application = createApplication();
    Object.defineProperty(application, "getRoleContext", {
      value: vi.fn(() =>
        Promise.resolve({
          schemaVersion: "1.2",
          reviewId: REVIEW_ID,
          role: "security",
          privateUnknownField: "must-not-be-forwarded",
        }),
      ),
    });
    const { client } = await openHarness(application);

    const result = await client.callTool({
      name: "get_role_context",
      arguments: { reviewId: REVIEW_ID, role: "security" },
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({
      ok: false,
      error: { code: "INTERNAL_ERROR" },
    });
    expect(JSON.stringify(result)).not.toContain("privateUnknownField");
  });

  it("rejects invalid input for every tool without calling Application or reflecting diagnostics", async () => {
    const application = createApplication();
    const { client } = await openHarness(application);

    for (const tool of INVALID_TOOL_CALLS) {
      const result = await client.callTool(tool);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        ok: false,
        error: { code: "INVALID_INPUT" },
      });
      expect(JSON.stringify(result)).not.toMatch(
        /super-secret|SERVICE_TOKEN|\/Users\/|Error:|\sat\s/u,
      );
      expect(application[tool.applicationMethod]).not.toHaveBeenCalled();
    }
  });

  it("maps DomainError for every tool without leaking diagnostics", async () => {
    const leakingDomainError = new DomainError(
      "REVIEW_NOT_FOUND",
      "Missing /Users/private/review with SERVICE_TOKEN=super-secret",
      { repositoryRoot: "/Users/private/review" },
    );
    const rejectingApplication = {
      prepareReview: vi.fn(() => Promise.reject(leakingDomainError)),
      getReviewBundle: vi.fn(() => Promise.reject(leakingDomainError)),
      getRoleContext: vi.fn(() => Promise.reject(leakingDomainError)),
      submitFindings: vi.fn(() => Promise.reject(leakingDomainError)),
      runEvidenceChecks: vi.fn(() => Promise.reject(leakingDomainError)),
      finalizeReview: vi.fn(() => Promise.reject(leakingDomainError)),
      getReviewReport: vi.fn(() => Promise.reject(leakingDomainError)),
    } satisfies ReviewMcpApplication;
    const { client } = await openHarness(rejectingApplication);

    const failures = await Promise.all(
      VALID_TOOL_CALLS.map((tool) => client.callTool(tool)),
    );

    for (const failure of failures) {
      expect(failure.isError).toBe(true);
      expect(failure.structuredContent).toEqual({
        ok: false,
        error: { code: "REVIEW_NOT_FOUND" },
      });
    }
    const serialized = JSON.stringify(failures);
    expect(serialized).not.toMatch(
      /super-secret|SERVICE_TOKEN|\/Users\/|Error:|\sat\s/u,
    );
  });

  it("maps unknown failures to a fixed internal error", async () => {
    const application = createApplication();
    const { client } = await openHarness({
      ...application,
      finalizeReview: vi.fn(() =>
        Promise.reject(
          new Error(
            "Unexpected /Users/private/failure with PASSWORD=super-secret",
          ),
        ),
      ),
    });

    const unknownFailure = await client.callTool({
      name: "finalize_review",
      arguments: { reviewId: REVIEW_ID },
    });

    expect(unknownFailure.isError).toBe(true);
    expect(unknownFailure.structuredContent).toEqual({
      ok: false,
      error: { code: "INTERNAL_ERROR" },
    });
    const serialized = JSON.stringify(unknownFailure);
    expect(serialized).not.toMatch(
      /super-secret|SERVICE_TOKEN|PASSWORD|\/Users\/|Error:|\sat\s/u,
    );
  });
});
