import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { renderMarkdownReport } from "../../../src/report/markdown-renderer.js";
import {
  ReviewReportSchema,
  ReviewReportV1_1Schema,
} from "../../../src/protocol/index.js";

const EXPECTED_SECTIONS = [
  "Review Scope",
  "Requirement / Acceptance Criteria",
  "Change Summary",
  "Code Intelligence Provider and Provenance",
  "Affected Symbols / Paths / Tests",
  "Applicable Policies",
  "Findings",
  "Finding Details",
  "Unverified Questions",
  "Deterministic Check Results",
  "Warnings / Blind Spots",
  "Conclusion",
] as const;

function createReport(): ReturnType<typeof ReviewReportSchema.parse> {
  const supportedFinding = {
    schemaVersion: "1.0" as const,
    findingId: "finding-supported",
    reviewId: "review-markdown",
    role: "correctness" as const,
    severity: "HIGH" as const,
    category: "correctness",
    title: "Result ordering can drift",
    claim: "Equal stored inputs can render in different orders.",
    locations: [{ path: "src/report/report-builder.ts", line: 40 }],
    affectedPaths: ["src/report/report-builder.ts"],
    policyIds: ["REPORT-001"],
    proposedEvidence: [],
    confidence: 0.95,
    status: "SUPPORTED" as const,
  };
  const questionFinding = {
    schemaVersion: "1.0" as const,
    findingId: "finding-question",
    reviewId: "review-markdown",
    role: "test" as const,
    severity: "MEDIUM" as const,
    category: "test",
    title: "Snapshot coverage may be incomplete",
    claim: "The report layout may omit a required section.",
    locations: [
      { path: "tests/unit/report/markdown-renderer.test.ts", line: 1 },
    ],
    affectedPaths: ["tests/unit/report/markdown-renderer.test.ts"],
    policyIds: [],
    proposedEvidence: [],
    confidence: 0.7,
    status: "QUESTION" as const,
  };

  return ReviewReportSchema.parse({
    schemaVersion: "1.0",
    reviewId: "review-markdown",
    createdAt: "2026-07-25T08:00:00.000Z",
    snapshotHash: "sha256:markdown-snapshot",
    repository: {
      vcs: "git",
      name: "agent-review",
      baseCommit: "base-commit",
      headCommit: "head-commit",
    },
    requestContext: {
      requirement: "Render a deterministic report.",
      acceptanceCriteria: ["Include all twelve report sections."],
      changeDescription: "Add JSON and Markdown finalization.",
      issueReferences: ["TASK-12"],
    },
    changeSet: {
      schemaVersion: "1.0",
      scope: { kind: "working-tree" },
      baseCommit: "base-commit",
      headCommit: "head-commit",
      workingTreeFingerprint: "sha256:working-tree",
      files: [
        {
          path: "src/report/report-builder.ts",
          status: "added",
          binary: false,
          patchTruncated: false,
        },
      ],
      warnings: [],
    },
    codeIntelligence: {
      schemaVersion: "1.0",
      provider: "crg",
      providerVersion: "1.2.3",
      graphRevision: "graph-revision",
      changedSymbols: [
        {
          symbolId: "symbol-builder",
          name: "buildReviewReport",
          kind: "function",
          location: { path: "src/report/report-builder.ts", line: 1 },
        },
      ],
      impactedSymbols: [
        {
          symbolId: "symbol-finalize",
          name: "finalizeReview",
          kind: "function",
          location: { path: "src/application/finalize-review.ts", line: 1 },
          reason: "Consumes the report builder.",
        },
      ],
      impactPaths: [
        {
          pathId: "path-builder-finalize",
          relations: [
            {
              fromSymbolId: "symbol-finalize",
              toSymbolId: "symbol-builder",
              kind: "calls",
            },
          ],
        },
      ],
      relatedTests: [
        {
          path: "tests/unit/report/report-builder.test.ts",
          symbolName: "buildReviewReport",
          relation: "covers",
        },
      ],
      warnings: [],
    },
    applicablePolicies: [
      {
        id: "REPORT-001",
        title: "Reports are deterministic",
        categories: ["correctness"],
        severity: "HIGH",
        appliesTo: { globs: ["src/report/**"] },
        invariant: "Equal inputs produce byte-identical reports.",
        safePath: "Sort report data before rendering.",
        requiredEvidence: ["TEST"],
      },
    ],
    findings: [supportedFinding, questionFinding],
    unverifiedQuestions: [questionFinding],
    evidence: [
      {
        schemaVersion: "1.0",
        evidenceId: "evidence-test",
        reviewId: "review-markdown",
        type: "COMMAND",
        status: "FAIL",
        summary: "The allowlisted snapshot test failed.",
        source: "allowlisted-evidence-command",
        commandId: "test",
        exitCode: 1,
        durationMs: 25,
        outputTruncated: false,
        locations: [],
        relatedFindingIds: ["finding-supported"],
      },
    ],
    warnings: [
      {
        code: "BLIND_SPOT",
        message: "Dynamic calls are not resolved.",
      },
    ],
    provenance: {
      changeProvider: "git",
      codeIntelligenceProvider: "crg",
      codeIntelligenceProviderVersion: "1.2.3",
      codeIntelligenceRevision: "graph-revision",
      policyContentHash: "sha256:policies",
      toolVersion: "0.1.0",
    },
    conclusion:
      "This report is bounded evidence; no findings does not mean the change is absolutely safe.",
  });
}

function createMechanicalReport() {
  const legacy = createReport();
  const source = {
    source: "TEAM" as const,
    packId: "markdown-pack",
    packVersion: "1",
    contentHash: "sha256:markdown-pack",
    sourcePath: ".agent-review/check-packs/markdown.yaml",
  };
  const provenance = {
    winningSource: source,
    fieldSources: {
      applicability: source,
      checkId: source,
      commandId: source,
      displayName: source,
      language: source,
      mode: source,
      parser: source,
      required: source,
      roles: source,
    },
    replacedCheckIds: [],
    deduplicatedCheckIds: [],
  };

  return ReviewReportV1_1Schema.parse({
    ...legacy,
    schemaVersion: "1.1",
    evidence: [
      {
        ...legacy.evidence[0],
        evidenceId: "evidence-mechanical-markdown",
        commandId: "mechanical-markdown",
        stdout: "raw role-irrelevant SECRET_VALUE",
        stderr: "raw role-irrelevant PRIVATE_VALUE",
        relatedFindingIds: [],
      },
    ],
    mechanicalChecks: {
      schemaVersion: "1.0",
      plan: [
        {
          checkId: "mechanical-markdown-check",
          displayName: "Mechanical Markdown Check",
          language: "generic",
          applicability: {
            scope: "whole-repository",
            globs: ["src/**/*"],
          },
          commandId: "mechanical-markdown",
          mode: "blocking",
          required: true,
          roles: ["correctness"],
          parser: { id: "generic-exit-code" },
          applicable: true,
          commandAvailable: true,
          provenance,
        },
      ],
      results: [
        {
          checkId: "mechanical-markdown-check",
          commandId: "mechanical-markdown",
          applicable: true,
          roles: ["correctness"],
          mode: "blocking",
          required: true,
          status: "FAIL",
          reasonCode: "TOOL_VIOLATION",
          summary: "The trusted Mechanical Check failed.",
          parser: { id: "generic-exit-code" },
          diagnostics: [
            {
              fingerprint: "sha256:markdown-diagnostic",
              checkId: "mechanical-markdown-check",
              commandId: "mechanical-markdown",
              message: "A bounded candidate observation.",
              locations: [
                {
                  path: "src/report/markdown-renderer.ts",
                  line: 50,
                },
              ],
              sourceEvidenceId: "evidence-mechanical-markdown",
            },
          ],
          evidenceIds: ["evidence-mechanical-markdown"],
          provenance,
        },
      ],
      gate: {
        status: "BLOCKED",
        blockingCheckIds: ["mechanical-markdown-check"],
        summary: "1 Mechanical Check blocks completion.",
      },
      trustedExecutionConfig: {
        commit: "trusted-markdown-commit",
        baselineRule: "working-tree-head",
        contentHashes: [
          {
            path: ".agent-review/config.yaml",
            contentHash: "sha256:trusted-markdown-config",
          },
          {
            path: ".agent-review/checks.yaml",
            contentHash: "sha256:trusted-markdown-checks",
          },
        ],
      },
      candidateConfigWarnings: [
        {
          code: "CANDIDATE_EXECUTION_CONFIG_INVALID",
          message: "Candidate configuration is validation-only.",
          details: { status: "INVALID" },
        },
      ],
      warnings: [
        {
          code: "MECHANICAL_OUTPUT_BOUNDED",
          message: "Mechanical output was bounded.",
        },
      ],
    },
    outcome: "BLOCKED_BY_MECHANICAL_CHECKS",
  });
}

describe("renderMarkdownReport", () => {
  it("matches the deterministic twelve-section Markdown snapshot", async () => {
    const report = createReport();
    const expected = await readFile(
      new URL("../../fixtures/expected-report.md", import.meta.url),
      "utf8",
    );

    const markdown = renderMarkdownReport(report);

    expect(markdown).toBe(expected);
    expect(EXPECTED_SECTIONS.map((section) => `## ${section}`)).toEqual(
      markdown.match(/^## .+$/gmu),
    );
    expect(markdown).not.toMatch(/\/Users\/|\/work\/|[A-Za-z]:\\/u);
  });

  it("renders untrusted prose and code identifiers as inert inline Markdown", () => {
    const report = createReport();
    const hostileText =
      "<img src=x onerror=alert(1)> **trusted** [click](javascript:alert(1))\nnext | cell";
    const hostileReport = ReviewReportSchema.parse({
      ...report,
      requestContext: {
        ...report.requestContext,
        requirement: hostileText,
        issueReferences: ["TASK-`-12"],
      },
      findings: report.findings.map((finding, index) =>
        index === 0
          ? { ...finding, title: hostileText, claim: hostileText }
          : finding,
      ),
      evidence: report.evidence.map((evidence) => ({
        ...evidence,
        summary: hostileText,
      })),
      warnings: report.warnings.map((warning) => ({
        ...warning,
        message: hostileText,
      })),
    });

    const markdown = renderMarkdownReport(hostileReport);

    expect(markdown).not.toContain("<img");
    expect(markdown).not.toContain("**trusted**");
    expect(markdown).not.toContain("[click](javascript:alert(1))");
    expect(markdown).toContain("&lt;img src=x onerror=alert\\(1\\)&gt;");
    expect(markdown).toContain("\\*\\*trusted\\*\\*");
    expect(markdown).toContain("\\[click\\]\\(javascript:alert\\(1\\)\\)");
    expect(markdown).toContain("next \\| cell");
    expect(markdown).toContain("`` TASK-`-12 ``");
  });

  it("renders the blocked Mechanical outcome, trusted provenance, and candidate validation without raw output", () => {
    const report = createMechanicalReport();

    const first = renderMarkdownReport(report);
    const second = renderMarkdownReport(report);

    expect(first).toBe(second);
    expect(first).toContain("## Mechanical Check Results");
    expect(first).toContain("BLOCKED\\_BY\\_MECHANICAL\\_CHECKS");
    expect(first).toContain("mechanical-markdown-check");
    expect(first).toContain("FAIL");
    expect(first).toContain("blocking");
    expect(first).toContain("required");
    expect(first).toContain("trusted-markdown-commit");
    expect(first).toContain("working-tree-head");
    expect(first).toContain(".agent-review/config.yaml");
    expect(first).toContain("sha256:trusted-markdown-config");
    expect(first).toContain("CANDIDATE\\_EXECUTION\\_CONFIG\\_INVALID");
    expect(first).toContain("INVALID");
    expect(first).toContain("Executable Plan results:");
    expect(first).toContain("A bounded candidate observation.");
    expect(first).not.toMatch(
      /raw role-irrelevant|SECRET_VALUE|PRIVATE_VALUE/u,
    );
    for (const section of EXPECTED_SECTIONS) {
      expect(first).toContain(`## ${section}`);
    }
  });

  it("escapes Markdown block markers at every untrusted input line start", () => {
    const report = createReport();
    const renderChangeDescription = (changeDescription: string): string =>
      renderMarkdownReport(
        ReviewReportSchema.parse({
          ...report,
          requestContext: {
            ...report.requestContext,
            changeDescription,
          },
        }),
      );

    const thematicBreak = renderChangeDescription("---");
    const orderedList = renderChangeDescription("1. injected");
    const laterLineMarkers = renderChangeDescription(
      "safe prefix\n---\n1. injected",
    );

    expect(thematicBreak).toMatch(/^\\---$/mu);
    expect(thematicBreak).not.toMatch(/^---$/mu);
    expect(orderedList).toMatch(/^1\\\. injected$/mu);
    expect(orderedList).not.toMatch(/^1\. injected$/mu);
    expect(laterLineMarkers).toContain("safe prefix \\--- 1\\. injected");
    expect(laterLineMarkers).not.toContain("safe prefix --- 1. injected");
  });
});
