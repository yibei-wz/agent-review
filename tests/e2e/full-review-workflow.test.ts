import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createAgentReviewApplication } from "../../src/composition-root.js";
import { createAgentReviewMcpServer } from "../../src/mcp/server.js";
import {
  EvidenceSchema,
  FindingSchema,
  ReviewerRoleSchema,
  ReviewBundleSchema,
  ReviewBundleV1_1Schema,
  ReviewReportSchema,
  ReviewReportV1_1Schema,
  ReviewRequestSchema,
  ReviewWarningSchema,
  type Finding,
  type ReviewerRole,
} from "../../src/protocol/index.js";

const FIXTURE_GENERATOR = fileURLToPath(
  new URL("../../fixtures/java-service/create-fixture.mjs", import.meta.url),
);
const FINDING_DIRECTORY = fileURLToPath(
  new URL("../fixtures/findings/", import.meta.url),
);
const EVIDENCE_COMMAND_ID = "payment-idempotency-test";
const POLICY_ID = "PAYMENT-IDEMPOTENCY";
const CORRECTNESS_FINDING_ID = "java-payment-retry-idempotency";
const TEST_FINDING_ID = "java-retry-regression-test";
const MILESTONE_SECRET = "milestone-secret";

const ROLES = ReviewerRoleSchema.options;
const FINDING_FILES = {
  correctness: "correctness.json",
  security: "security.json",
  architecture: "architecture.json",
  test: "test.json",
} as const satisfies Readonly<Record<ReviewerRole, string>>;

const PrepareResultSchema = z.strictObject({
  reviewId: z.string().min(1),
  snapshotHash: z.string().min(1),
  provider: z.string().min(1),
  warnings: z.array(ReviewWarningSchema),
});
const RoleContextResultSchema = z.object({
  reviewId: z.string().min(1),
  role: ReviewerRoleSchema,
  snapshotHash: z.string().min(1),
  applicablePolicies: z.array(z.object({ id: z.string().min(1) })),
});
const SubmitResultSchema = z.object({
  reviewId: z.string().min(1),
  snapshotHash: z.string().min(1),
  findings: z.array(FindingSchema),
});
const FinalizedResultSchema = z.object({
  report: ReviewReportSchema,
  markdown: z.string(),
});

interface GeneratedFixture {
  readonly root: string;
  cleanup(): Promise<void>;
}

async function generateJavaFixture(): Promise<GeneratedFixture> {
  const root = await mkdtemp(join(tmpdir(), "agent-review-java-service-"));
  try {
    await execa(process.execPath, [FIXTURE_GENERATOR, root], { shell: false });
  } catch (error: unknown) {
    await rm(root, { force: true, recursive: true });
    throw error;
  }
  return {
    root,
    cleanup: () => rm(root, { force: true, recursive: true }),
  };
}

async function enableBlockingMechanicalBaseline(
  repositoryRoot: string,
): Promise<void> {
  const packDirectory = join(repositoryRoot, ".agent-review", "check-packs");
  await mkdir(packDirectory, { recursive: true });
  await writeFile(
    join(repositoryRoot, "pom.xml"),
    "<project><modelVersion>4.0.0</modelVersion></project>\n",
    "utf8",
  );
  await writeFile(
    join(repositoryRoot, ".agent-review", "checks.yaml"),
    [
      'schemaVersion: "1.0"',
      "enabled: true",
      "packs:",
      "  - source: path",
      "    path: .agent-review/check-packs/payment.yaml",
      "overrides: []",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(packDirectory, "payment.yaml"),
    [
      'schemaVersion: "1.0"',
      "packId: payment-review",
      "displayName: Payment Review",
      'packVersion: "1"',
      "languages: [java]",
      "checks:",
      "  - checkId: payment-idempotency-mechanical",
      "    displayName: Payment idempotency check",
      "    language: java",
      "    applicability:",
      "      scope: changed-files",
      '      globs: ["src/main/**/*.java"]',
      `    commandId: ${EVIDENCE_COMMAND_ID}`,
      "    mode: blocking",
      "    required: true",
      "    roles: [correctness, test]",
      "    parser:",
      "      id: generic-exit-code",
      "",
    ].join("\n"),
    "utf8",
  );
  await execa(
    "git",
    [
      "add",
      "pom.xml",
      ".agent-review/checks.yaml",
      ".agent-review/check-packs/payment.yaml",
    ],
    { cwd: repositoryRoot, shell: false },
  );
  await execa("git", ["commit", "--amend", "--no-edit", "--quiet"], {
    cwd: repositoryRoot,
    shell: false,
  });
}

function reviewRequest(repositoryRoot: string) {
  return ReviewRequestSchema.parse({
    schemaVersion: "1.0",
    repositoryRoot,
    scope: { kind: "working-tree" },
    provider: "basic",
    requirement: `Payment retries must preserve idempotency. Authorization: Bearer ${MILESTONE_SECRET}`,
    acceptanceCriteria: [
      "A retry reuses the caller-provided idempotency key.",
      "The deterministic payment idempotency check passes.",
    ],
    changeDescription:
      "Add a payment retry path in OrderService without an idempotency guard.",
    issueReferences: ["TASK-16"],
  });
}

async function loadFinding(
  role: ReviewerRole,
  reviewId: string,
): Promise<Finding> {
  const source = await readFile(join(FINDING_DIRECTORY, FINDING_FILES[role]), {
    encoding: "utf8",
  });
  const document: unknown = JSON.parse(source);
  const fixtureFinding = FindingSchema.parse(document);
  if (fixtureFinding.role !== role) {
    throw new Error(`Finding fixture role mismatch: ${role}`);
  }
  return FindingSchema.parse({ ...fixtureFinding, reviewId });
}

function assertCompleteReport(
  report: z.infer<typeof ReviewReportSchema>,
  markdown: string,
): void {
  expect(report.codeIntelligence.provider).toBe("basic");
  expect(report.warnings).toContainEqual(
    expect.objectContaining({ code: "LIMITED_CODE_INTELLIGENCE" }),
  );
  expect(report.applicablePolicies).toContainEqual(
    expect.objectContaining({ id: POLICY_ID }),
  );
  expect(report.findings).toContainEqual(
    expect.objectContaining({
      findingId: CORRECTNESS_FINDING_ID,
      policyIds: [POLICY_ID],
      status: "SUPPORTED",
    }),
  );
  expect(report.evidence).toContainEqual(
    expect.objectContaining({
      commandId: EVIDENCE_COMMAND_ID,
      exitCode: 1,
      relatedFindingIds: [CORRECTNESS_FINDING_ID, TEST_FINDING_ID],
      status: "FAIL",
    }),
  );
  expect(markdown).toContain("Payment retry can create a duplicate charge");
  expect(markdown).toContain(POLICY_ID);
  expect(markdown).toContain(`${EVIDENCE_COMMAND_ID}\``);
  expect(markdown).toContain("COMMAND/FAIL");
  expect(markdown).toContain("LIMITED\_CODE\_INTELLIGENCE");
  const failedEvidence = report.evidence.find(
    (item) => item.commandId === EVIDENCE_COMMAND_ID,
  );
  expect(failedEvidence).toBeDefined();
  const correctnessDetails = markdown.slice(
    markdown.indexOf(`### ${CORRECTNESS_FINDING_ID}`),
    markdown.indexOf(
      "\n### ",
      markdown.indexOf(`### ${CORRECTNESS_FINDING_ID}`) + 1,
    ),
  );
  expect(correctnessDetails).toContain(failedEvidence?.evidenceId);
  expect(JSON.stringify(report)).not.toContain(MILESTONE_SECRET);
  expect(markdown).not.toContain(MILESTONE_SECRET);
}

async function callTool<Output>(
  client: Client,
  name: string,
  arguments_: Readonly<Record<string, unknown>>,
  resultSchema: z.ZodType<Output>,
): Promise<Output> {
  const response = await client.callTool({ name, arguments: arguments_ });
  expect(response.isError).not.toBe(true);
  return z
    .strictObject({ ok: z.literal(true), result: resultSchema })
    .parse(response.structuredContent).result;
}

describe("complete local review workflow", () => {
  it("finalizes a blocking Mechanical workflow twice with a successful blocked outcome", async () => {
    const fixture = await generateJavaFixture();
    try {
      await enableBlockingMechanicalBaseline(fixture.root);
      const application = createAgentReviewApplication(fixture.root);
      const signal = new AbortController().signal;
      const prepared = await application.prepareReview(
        reviewRequest(fixture.root),
        signal,
      );
      const bundle = ReviewBundleV1_1Schema.parse(
        await application.getReviewBundle(prepared.reviewId),
      );
      expect(
        bundle.mechanicalChecks.gate.status,
        JSON.stringify(bundle.mechanicalChecks, undefined, 2),
      ).toBe("BLOCKED");
      expect(bundle.mechanicalChecks.results).toContainEqual(
        expect.objectContaining({
          checkId: "payment-idempotency-mechanical",
          mode: "blocking",
          status: "FAIL",
        }),
      );
      await application.submitFindings({
        reviewId: prepared.reviewId,
        snapshotHash: prepared.snapshotHash,
        role: "correctness",
        findings: [await loadFinding("correctness", prepared.reviewId)],
      });

      const first = await application.finalizeReview(prepared.reviewId);
      const second = await application.finalizeReview(prepared.reviewId);
      const stored = await application.getReviewReport(prepared.reviewId);
      const report = ReviewReportV1_1Schema.parse(first.report);

      expect(report.outcome).toBe("BLOCKED_BY_MECHANICAL_CHECKS");
      expect(report.findings).toHaveLength(1);
      expect(report.evidence).toHaveLength(1);
      expect(
        report.mechanicalChecks.trustedExecutionConfig.contentHashes,
      ).not.toHaveLength(0);
      expect(JSON.stringify(first.report)).toBe(JSON.stringify(second.report));
      expect(first.markdown).toBe(second.markdown);
      expect(stored).toEqual(second);
      expect(first.markdown).toContain("## Mechanical Check Results");
      expect(first.markdown).toContain("BLOCKED\\_BY\\_MECHANICAL\\_CHECKS");
      expect(first.markdown).not.toContain("milestone-secret");
    } finally {
      await fixture.cleanup();
    }
  });

  it("runs the Basic provider workflow through Application use cases", async () => {
    const fixture = await generateJavaFixture();
    try {
      const application = createAgentReviewApplication(fixture.root);
      const signal = new AbortController().signal;
      const prepared = await application.prepareReview(
        reviewRequest(fixture.root),
        signal,
      );

      expect(prepared.provider).toBe("basic");
      expect(prepared.warnings.map((warning) => warning.code)).toContain(
        "LIMITED_CODE_INTELLIGENCE",
      );

      for (const role of ROLES) {
        const context = await application.getRoleContext(
          prepared.reviewId,
          role,
        );
        expect(context.role).toBe(role);
        expect(context.snapshotHash).toBe(prepared.snapshotHash);
        expect(context.applicablePolicies.map((policy) => policy.id)).toContain(
          POLICY_ID,
        );
        expect(JSON.stringify(context)).not.toMatch(
          /authorReasoning|authorSelfAssessment|chainOfThought|transcript/u,
        );
        await application.submitFindings({
          reviewId: prepared.reviewId,
          snapshotHash: prepared.snapshotHash,
          role,
          findings: [await loadFinding(role, prepared.reviewId)],
        });
      }

      const evidence = await application.runEvidenceChecks(
        {
          reviewId: prepared.reviewId,
          commandIds: [EVIDENCE_COMMAND_ID],
        },
        signal,
      );
      expect(evidence).toHaveLength(1);
      expect(evidence[0]).toMatchObject({
        commandId: EVIDENCE_COMMAND_ID,
        status: "FAIL",
      });

      const finalized = await application.finalizeReview(prepared.reviewId);
      const stored = await application.getReviewReport(prepared.reviewId);
      expect(stored).toEqual(finalized);
      assertCompleteReport(
        ReviewReportSchema.parse(stored.report),
        stored.markdown,
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("runs the same seven-tool workflow through MCP without an LLM", async () => {
    const fixture = await generateJavaFixture();
    const server = createAgentReviewMcpServer(
      createAgentReviewApplication(fixture.root),
    );
    const client = new Client({
      name: "agent-review-task-16",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const prepared = await callTool(
        client,
        "prepare_review",
        reviewRequest(fixture.root),
        PrepareResultSchema,
      );
      const bundle = await callTool(
        client,
        "get_review_bundle",
        { reviewId: prepared.reviewId },
        ReviewBundleSchema,
      );
      expect(bundle.snapshotHash).toBe(prepared.snapshotHash);

      for (const role of ROLES) {
        const context = await callTool(
          client,
          "get_role_context",
          { reviewId: prepared.reviewId, role },
          RoleContextResultSchema,
        );
        expect(context.role).toBe(role);
        expect(context.applicablePolicies.map((policy) => policy.id)).toContain(
          POLICY_ID,
        );
        await callTool(
          client,
          "submit_findings",
          {
            reviewId: prepared.reviewId,
            snapshotHash: prepared.snapshotHash,
            role,
            findings: [await loadFinding(role, prepared.reviewId)],
          },
          SubmitResultSchema,
        );
      }

      const evidence = await callTool(
        client,
        "run_evidence_checks",
        {
          reviewId: prepared.reviewId,
          commandIds: [EVIDENCE_COMMAND_ID],
        },
        z.array(EvidenceSchema),
      );
      expect(evidence).toContainEqual(
        expect.objectContaining({ status: "FAIL" }),
      );

      const finalized = await callTool(
        client,
        "finalize_review",
        { reviewId: prepared.reviewId },
        FinalizedResultSchema,
      );
      const stored = await callTool(
        client,
        "get_review_report",
        { reviewId: prepared.reviewId },
        FinalizedResultSchema,
      );
      expect(stored).toEqual(finalized);
      assertCompleteReport(stored.report, stored.markdown);
    } finally {
      await client.close();
      await server.close();
      await fixture.cleanup();
    }
  });
});
