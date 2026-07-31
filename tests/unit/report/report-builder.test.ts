import { describe, expect, it } from "vitest";

import type { ReviewStore } from "../../../src/application/ports.js";
import { finalizeReview } from "../../../src/application/finalize-review.js";
import { getReviewReport } from "../../../src/application/get-review-report.js";
import { buildReviewReport } from "../../../src/report/report-builder.js";
import { renderMarkdownReport } from "../../../src/report/markdown-renderer.js";
import {
  EvidenceSchema,
  FindingSchema,
  ReviewBundleSchema,
  ReviewBundleV1_1Schema,
  ReviewReportV1_1Schema,
  type Evidence,
  type EvidenceType,
  type Finding,
  type MechanicalCheckResult,
  type ReviewBundle,
  type ReviewReport,
  type StoredReviewBundle,
  type StoredReviewReport,
} from "../../../src/protocol/index.js";

const REVIEW_ID = "review-report";
const CREATED_AT = "2026-07-25T08:00:00.000Z";
const MILESTONE_SECRET = "milestone-secret";
const ENVIRONMENT_SECRET = "milestone-environment-value";

function createBundle(): ReviewBundle {
  return ReviewBundleSchema.parse({
    schemaVersion: "1.0",
    reviewId: REVIEW_ID,
    createdAt: CREATED_AT,
    snapshotHash: "sha256:report-snapshot",
    repository: {
      vcs: "git",
      name: "agent-review",
      baseCommit: "base-commit",
      headCommit: "head-commit",
    },
    requestContext: {
      requirement: "Produce a deterministic review report.",
      acceptanceCriteria: [
        "Classify findings from independent evidence.",
        "Render twelve stable Markdown sections.",
      ],
      changeDescription: "Add deterministic report finalization.",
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
          path: "src/entry.ts",
          status: "modified",
          binary: false,
          patchTruncated: false,
        },
        {
          path: "src/service.ts",
          status: "modified",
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
          symbolId: "symbol-entry",
          name: "entry",
          kind: "function",
          location: { path: "src/entry.ts", line: 10 },
        },
      ],
      impactedSymbols: [
        {
          symbolId: "symbol-service",
          name: "service",
          kind: "function",
          location: { path: "src/service.ts", line: 20 },
          reason: "Called by entry.",
        },
      ],
      impactPaths: [
        {
          pathId: "path-entry-service",
          relations: [
            {
              fromSymbolId: "symbol-entry",
              toSymbolId: "symbol-service",
              kind: "calls",
            },
          ],
        },
      ],
      relatedTests: [
        {
          path: "tests/service.test.ts",
          symbolName: "service",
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
        appliesTo: { globs: ["src/**"] },
        invariant: "Equal stored inputs produce equal reports.",
        safePath: "Reuse the Bundle creation time.",
        requiredEvidence: ["TEST"],
      },
    ],
    preflightEvidence: [],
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
  });
}

interface FindingOptions {
  readonly findingId: string;
  readonly severity: Finding["severity"];
  readonly title: string;
  readonly path: string;
  readonly line?: number;
  readonly policyIds?: readonly string[];
  readonly commandId?: string;
  readonly status?: Finding["status"];
}

function createFinding(options: FindingOptions): Finding {
  return FindingSchema.parse({
    schemaVersion: "1.0",
    findingId: options.findingId,
    reviewId: REVIEW_ID,
    role: "correctness",
    severity: options.severity,
    category: "correctness",
    title: options.title,
    claim: `${options.title} is observable.`,
    locations: [{ path: options.path, line: options.line ?? 1 }],
    affectedPaths: [options.path],
    policyIds: options.policyIds ?? [],
    proposedEvidence:
      options.commandId === undefined
        ? []
        : [
            {
              type: "STATIC_ANALYSIS",
              description: "Use the matching Mechanical Check diagnostic.",
              commandId: options.commandId,
            },
          ],
    confidence: 0.9,
    status: options.status ?? "PROPOSED",
  });
}

const mechanicalSource = {
  source: "TEAM",
  packId: "report-pack",
  packVersion: "1",
  contentHash: "sha256:report-pack",
  sourcePath: ".agent-review/check-packs/report.yaml",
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
  readonly mode: "advisory" | "blocking";
  readonly required: boolean;
  readonly status: MechanicalCheckResult["status"];
  readonly diagnostics?: MechanicalCheckResult["diagnostics"];
}

function createMechanicalBundle(
  fixtures: readonly MechanicalFixture[],
): StoredReviewBundle {
  const legacy = createBundle();
  const results = fixtures.map((fixture) => ({
    checkId: fixture.checkId,
    commandId: fixture.commandId,
    applicable: true,
    roles: ["correctness" as const],
    mode: fixture.mode,
    required: fixture.required,
    status: fixture.status,
    reasonCode:
      fixture.status === "UNAVAILABLE"
        ? "EXECUTABLE_NOT_FOUND"
        : fixture.status === "PASS"
          ? "CHECK_COMPLETED"
          : "TOOL_VIOLATION",
    summary: `${fixture.checkId} ${fixture.status.toLowerCase()}.`,
    parser: { id: "generic-exit-code" },
    diagnostics: fixture.diagnostics ?? [],
    evidenceIds:
      fixture.status === "UNAVAILABLE" ? [] : [`evidence-${fixture.checkId}`],
    provenance: mechanicalProvenance,
  }));
  const blocked = fixtures.some(
    (fixture) =>
      (fixture.mode === "blocking" &&
        ["FAIL", "UNAVAILABLE", "TIMEOUT", "ERROR"].includes(fixture.status)) ||
      (fixture.required &&
        ["UNAVAILABLE", "TIMEOUT", "ERROR"].includes(fixture.status)),
  );
  const preflightEvidence = fixtures.flatMap((fixture) =>
    fixture.status === "UNAVAILABLE"
      ? []
      : [
          EvidenceSchema.parse({
            schemaVersion: "1.0",
            evidenceId: `evidence-${fixture.checkId}`,
            reviewId: REVIEW_ID,
            type: "COMMAND",
            status: fixture.status,
            summary: `${fixture.checkId} command result.`,
            source: "allowlisted-evidence-command",
            commandId: fixture.commandId,
            exitCode: fixture.status === "PASS" ? 0 : 1,
            durationMs: 10,
            stdout: `raw output ${MILESTONE_SECRET}`,
            stderr: "",
            outputTruncated: false,
            locations: [],
            relatedFindingIds: [],
          }),
        ],
  );

  return ReviewBundleV1_1Schema.parse({
    ...legacy,
    schemaVersion: "1.1",
    preflightEvidence,
    mechanicalChecks: {
      schemaVersion: "1.0",
      plan: fixtures.map((fixture) => ({
        checkId: fixture.checkId,
        displayName: `${fixture.checkId} display name`,
        language: "generic",
        applicability: {
          scope: "whole-repository",
          globs: ["src/**/*"],
        },
        commandId: fixture.commandId,
        roles: ["correctness"],
        parser: { id: "generic-exit-code" },
        mode: fixture.mode,
        required: fixture.required,
        applicable: true,
        commandAvailable: fixture.status !== "UNAVAILABLE",
        provenance: mechanicalProvenance,
      })),
      results,
      gate: {
        status: blocked ? "BLOCKED" : "CLEAR",
        blockingCheckIds: blocked
          ? fixtures
              .filter(
                (fixture) =>
                  (fixture.mode === "blocking" &&
                    ["FAIL", "UNAVAILABLE", "TIMEOUT", "ERROR"].includes(
                      fixture.status,
                    )) ||
                  (fixture.required &&
                    ["UNAVAILABLE", "TIMEOUT", "ERROR"].includes(
                      fixture.status,
                    )),
              )
              .map((fixture) => fixture.checkId)
          : [],
        summary: blocked
          ? "Mechanical Checks block completion."
          : "No blocking Mechanical Check result.",
      },
      trustedExecutionConfig: {
        commit: "trusted-report-commit",
        baselineRule: "working-tree-head",
        contentHashes: [
          {
            path: ".agent-review/config.yaml",
            contentHash: "sha256:trusted-report-config",
          },
        ],
      },
      candidateConfigWarnings: [
        {
          code: "CANDIDATE_EXECUTION_CONFIG_VALID",
          message: "Candidate configuration was validated only.",
          details: { status: "VALID" },
        },
      ],
      warnings: [],
    },
  });
}

function createEvidence(
  evidenceId: string,
  relatedFindingIds: readonly string[],
  type: EvidenceType = "COMMAND",
): Evidence {
  return EvidenceSchema.parse({
    schemaVersion: "1.0",
    evidenceId,
    reviewId: REVIEW_ID,
    type,
    status: "FAIL",
    summary: "The allowlisted test command failed.",
    source: "allowlisted-evidence-command",
    commandId: "test",
    exitCode: 1,
    durationMs: 25,
    outputTruncated: false,
    locations: [],
    relatedFindingIds,
  });
}

describe("buildReviewReport", () => {
  it("maps advisory failure to REVIEW_COMPLETED", () => {
    const report = ReviewReportV1_1Schema.parse(
      buildReviewReport(
        createMechanicalBundle([
          {
            checkId: "advisory-lint",
            commandId: "lint",
            mode: "advisory",
            required: false,
            status: "FAIL",
          },
        ]),
        [],
        [],
      ),
    );

    expect(report.outcome).toBe("REVIEW_COMPLETED");
    expect(report.mechanicalChecks.gate.status).toBe("CLEAR");
    expect(report.mechanicalChecks.results[0]).toMatchObject({
      mode: "advisory",
      status: "FAIL",
    });
  });

  it.each(["FAIL", "UNAVAILABLE"] as const)(
    "maps blocking %s to BLOCKED_BY_MECHANICAL_CHECKS",
    (status) => {
      const report = ReviewReportV1_1Schema.parse(
        buildReviewReport(
          createMechanicalBundle([
            {
              checkId: `blocking-${status.toLowerCase()}`,
              commandId: "blocking-command",
              mode: "blocking",
              required: false,
              status,
            },
          ]),
          [],
          [],
        ),
      );

      expect(report.outcome).toBe("BLOCKED_BY_MECHANICAL_CHECKS");
      expect(report.mechanicalChecks.gate.status).toBe("BLOCKED");
    },
  );

  it("uses only location-scoped Mechanical association to support Findings", () => {
    const commandId = "mechanical-lint";
    const sourceEvidenceId = "evidence-location-check";
    const bundle = createMechanicalBundle([
      {
        checkId: "location-check",
        commandId,
        mode: "advisory",
        required: false,
        status: "FAIL",
        diagnostics: [
          {
            fingerprint: "sha256:location-diagnostic",
            checkId: "location-check",
            commandId,
            message: "A location-scoped candidate observation.",
            locations: [{ path: "src/example.ts", line: 10, endLine: 12 }],
            sourceEvidenceId,
          },
          {
            fingerprint: "sha256:global-diagnostic",
            checkId: "location-check",
            commandId,
            message: "A global candidate observation.",
            locations: [],
            sourceEvidenceId,
          },
        ],
      },
    ]);
    const matching = createFinding({
      findingId: "finding-mechanical-match",
      severity: "HIGH",
      title: "Matching Mechanical location",
      path: "./src//example.ts",
      line: 12,
      commandId,
    });
    const differentFile = createFinding({
      findingId: "finding-mechanical-other-file",
      severity: "HIGH",
      title: "Different Mechanical file",
      path: "src/other.ts",
      line: 12,
      commandId,
    });
    const globalOnly = createFinding({
      findingId: "finding-mechanical-global",
      severity: "HIGH",
      title: "Global Mechanical context",
      path: "src/global.ts",
      line: 1,
      commandId,
    });

    const report = ReviewReportV1_1Schema.parse(
      buildReviewReport(bundle, [matching, differentFile, globalOnly], []),
    );

    expect(
      Object.fromEntries(
        report.findings.map((finding) => [finding.findingId, finding.status]),
      ),
    ).toEqual({
      "finding-mechanical-global": "QUESTION",
      "finding-mechanical-match": "SUPPORTED",
      "finding-mechanical-other-file": "QUESTION",
    });
    expect(
      report.findings.every((finding) => !("diagnostics" in finding)),
    ).toBe(true);
    expect(JSON.stringify(bundle)).toContain("A global candidate observation.");
  });

  it("does not let one global Mechanical result support multiple Findings", () => {
    const commandId = "global-build";
    const findings = [
      createFinding({
        findingId: "finding-global-first",
        severity: "MEDIUM",
        title: "First global candidate",
        path: "src/first.ts",
        commandId,
      }),
      createFinding({
        findingId: "finding-global-second",
        severity: "MEDIUM",
        title: "Second global candidate",
        path: "src/second.ts",
        commandId,
      }),
    ];
    const baseBundle = createMechanicalBundle([
      {
        checkId: "global-build-check",
        commandId,
        mode: "advisory",
        required: false,
        status: "FAIL",
        diagnostics: [
          {
            fingerprint: "sha256:global-build",
            checkId: "global-build-check",
            commandId,
            message: "The overall build failed.",
            locations: [],
            sourceEvidenceId: "evidence-global-build-check",
          },
        ],
      },
    ]);
    const bundle = ReviewBundleV1_1Schema.parse({
      ...baseBundle,
      preflightEvidence: baseBundle.preflightEvidence.map((evidence) => ({
        ...evidence,
        relatedFindingIds: findings.map((finding) => finding.findingId),
      })),
    });

    const report = ReviewReportV1_1Schema.parse(
      buildReviewReport(bundle, findings, []),
    );

    expect(report.findings.map((finding) => finding.status)).toEqual([
      "QUESTION",
      "QUESTION",
    ]);
  });

  it("classifies policy, graph-path, and related deterministic evidence without supporting unrelated findings", () => {
    const policyFinding = createFinding({
      findingId: "finding-policy",
      severity: "HIGH",
      title: "Policy invariant is violated",
      path: "src/policy.ts",
      policyIds: ["REPORT-001"],
    });
    const graphFinding = createFinding({
      findingId: "finding-graph",
      severity: "CRITICAL",
      title: "Impacted service path regresses",
      path: "src/service.ts",
      line: 20,
    });
    const unsupportedFinding = createFinding({
      findingId: "finding-question",
      severity: "MEDIUM",
      title: "Unverified edge case remains",
      path: "src/question.ts",
    });
    const commandFinding = createFinding({
      findingId: "finding-command",
      severity: "LOW",
      title: "Related deterministic command failed",
      path: "src/command.ts",
    });
    const failedCommand = createEvidence("evidence-test", [
      commandFinding.findingId,
    ]);

    const report = buildReviewReport(
      createBundle(),
      [unsupportedFinding, commandFinding, policyFinding, graphFinding],
      [failedCommand],
    );

    expect(report.findings.map((finding) => finding.findingId)).toEqual([
      "finding-graph",
      "finding-policy",
      "finding-question",
      "finding-command",
    ]);
    expect(
      Object.fromEntries(
        report.findings.map((finding) => [finding.findingId, finding.status]),
      ),
    ).toEqual({
      "finding-command": "SUPPORTED",
      "finding-graph": "SUPPORTED",
      "finding-policy": "SUPPORTED",
      "finding-question": "QUESTION",
    });
    expect(
      report.unverifiedQuestions.map((finding) => finding.findingId),
    ).toEqual(["finding-question"]);
    expect(report.evidence).toEqual([failedCommand]);
    expect(report.createdAt).toBe(CREATED_AT);
    expect(report.findings.map((finding) => finding.status)).not.toContain(
      "FIXED",
    );
    expect(report.findings.map((finding) => finding.status)).not.toContain(
      "VERIFIED",
    );
  });

  it("sorts equal-severity findings by path, line, title, then identifier", () => {
    const report = buildReviewReport(
      createBundle(),
      [
        createFinding({
          findingId: "finding-z",
          severity: "HIGH",
          title: "Zulu",
          path: "src/z.ts",
          line: 1,
        }),
        createFinding({
          findingId: "finding-title-b",
          severity: "HIGH",
          title: "Beta",
          path: "src/a.ts",
          line: 2,
        }),
        createFinding({
          findingId: "finding-title-a",
          severity: "HIGH",
          title: "Alpha",
          path: "src/a.ts",
          line: 2,
        }),
        createFinding({
          findingId: "finding-line",
          severity: "HIGH",
          title: "Later title",
          path: "src/a.ts",
          line: 1,
        }),
      ],
      [],
    );

    expect(report.findings.map((finding) => finding.findingId)).toEqual([
      "finding-line",
      "finding-title-a",
      "finding-title-b",
      "finding-z",
    ]);
  });

  it("does not promote a finding from related human evidence", () => {
    const finding = createFinding({
      findingId: "finding-human",
      severity: "HIGH",
      title: "A human assertion needs deterministic support",
      path: "src/human.ts",
    });
    const humanEvidence = createEvidence(
      "evidence-human",
      [finding.findingId],
      "HUMAN",
    );

    const report = buildReviewReport(
      createBundle(),
      [finding],
      [humanEvidence],
    );

    expect(report.findings[0]?.status).toBe("QUESTION");
    expect(report.unverifiedQuestions[0]?.findingId).toBe(finding.findingId);
    expect(report.evidence).toEqual([humanEvidence]);
  });

  it("reuses the Bundle creation time and produces byte-identical JSON for equal inputs", () => {
    const bundle = createBundle();
    const findings = [
      createFinding({
        findingId: "finding-deterministic",
        severity: "MEDIUM",
        title: "Report output is stable",
        path: "src/report/report-builder.ts",
      }),
    ];
    const evidence = [createEvidence("evidence-deterministic", [])];

    const first = buildReviewReport(bundle, findings, evidence);
    const second = buildReviewReport(bundle, findings, evidence);

    expect(first.createdAt).toBe(bundle.createdAt);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  it("redacts shareable JSON and Markdown without mutating the Bundle or its snapshot hash", () => {
    const original = createBundle();
    const bundle = ReviewBundleSchema.parse({
      ...original,
      requestContext: {
        ...original.requestContext,
        requirement: `Authorization: Bearer ${MILESTONE_SECRET}; opaque ${ENVIRONMENT_SECRET}`,
        changeDescription: `SERVICE_TOKEN=${ENVIRONMENT_SECRET}`,
      },
      changeSet: {
        ...original.changeSet,
        files: original.changeSet.files.map((file, index) =>
          index === 0
            ? {
                ...file,
                patch: `+Authorization: Bearer ${MILESTONE_SECRET}\n+opaque=${ENVIRONMENT_SECRET}`,
              }
            : file,
        ),
      },
    });
    const bundleBefore = JSON.stringify(bundle);

    const report = buildReviewReport(bundle, [], [], {
      MILESTONE_TOKEN: ENVIRONMENT_SECRET,
    });
    const serialized = JSON.stringify(report);
    const markdown = renderMarkdownReport(report);

    for (const secret of [MILESTONE_SECRET, ENVIRONMENT_SECRET]) {
      expect(serialized).not.toContain(secret);
      expect(markdown).not.toContain(secret);
    }
    expect(serialized).toContain("[REDACTED]");
    expect(markdown).toContain("REDACTED");
    expect(report.snapshotHash).toBe(bundle.snapshotHash);
    expect(JSON.stringify(bundle)).toBe(bundleBefore);
  });

  it("keeps redacted Mechanical identifiers schema-valid and referentially consistent", () => {
    const report = ReviewReportV1_1Schema.parse(
      buildReviewReport(
        createMechanicalBundle([
          {
            checkId: "secret-check",
            commandId: "secret-command",
            mode: "blocking",
            required: true,
            status: "FAIL",
          },
        ]),
        [],
        [],
        { CHECK_SECRET: "secret" },
      ),
    );

    expect(report.mechanicalChecks.plan[0]?.checkId).toBe("redacted-check");
    expect(report.mechanicalChecks.results[0]?.checkId).toBe("redacted-check");
    expect(report.mechanicalChecks.gate.blockingCheckIds).toEqual([
      "redacted-check",
    ]);
    expect(JSON.stringify(report)).not.toContain("secret");
  });

  it("preserves closed Mechanical provenance sources without preserving arbitrary source text", () => {
    const freeTextSecret = "free-text-secret";
    const evidenceSourceSecret = "allowlisted-evidence-command";
    const mechanicalBundle = createMechanicalBundle([
      {
        checkId: "source-collision",
        commandId: "source-command",
        mode: "blocking",
        required: true,
        status: "FAIL",
      },
    ]);
    const bundle = ReviewBundleV1_1Schema.parse({
      ...mechanicalBundle,
      requestContext: {
        ...mechanicalBundle.requestContext,
        changeDescription: `Contains ${freeTextSecret}.`,
      },
    });

    const report = ReviewReportV1_1Schema.parse(
      buildReviewReport(bundle, [], [], {
        MECHANICAL_SOURCE_SECRET: "TEAM",
        EVIDENCE_SOURCE_SECRET: evidenceSourceSecret,
        FREE_TEXT_SECRET: freeTextSecret,
      }),
    );
    const planEntry = report.mechanicalChecks.plan[0];
    const result = report.mechanicalChecks.results[0];

    expect(planEntry?.provenance.winningSource.source).toBe("TEAM");
    expect(
      Object.values(planEntry?.provenance.fieldSources ?? {}).map(
        (source) => source.source,
      ),
    ).toEqual(Array(9).fill("TEAM"));
    expect(result?.provenance.winningSource.source).toBe("TEAM");
    expect(
      Object.values(result?.provenance.fieldSources ?? {}).map(
        (source) => source.source,
      ),
    ).toEqual(Array(9).fill("TEAM"));
    expect(report.mechanicalChecks.gate).toMatchObject({
      status: "BLOCKED",
      blockingCheckIds: [planEntry?.checkId],
    });
    expect(report.evidence[0]?.source).toBe("[REDACTED]");
    expect(report.requestContext.changeDescription).toBe(
      "Contains [REDACTED].",
    );
    expect(JSON.stringify(report)).not.toContain(evidenceSourceSecret);
    expect(JSON.stringify(report)).not.toContain(freeTextSecret);
  });
});

describe("report application use cases", () => {
  it("finalizes the same blocked V1.1 Ledger byte-identically without dropping report sections", async () => {
    const bundle = createMechanicalBundle([
      {
        checkId: "blocking-finalize",
        commandId: "finalize-check",
        mode: "blocking",
        required: true,
        status: "FAIL",
      },
    ]);
    const findings = [
      createFinding({
        findingId: "finding-blocked-finalize",
        severity: "HIGH",
        title: "Blocked finalization keeps Findings",
        path: "src/finalize.ts",
      }),
    ];
    const saves: {
      readonly report: StoredReviewReport;
      readonly markdown: string;
    }[] = [];
    const store = {
      getBundle: () => Promise.resolve(bundle),
      getFindings: () => Promise.resolve(findings),
      getEvidence: () => Promise.resolve([]),
      saveReport: (
        _reviewId: string,
        report: StoredReviewReport,
        markdown: string,
      ) => {
        saves.push({ report, markdown });
        return Promise.resolve();
      },
    };
    const dependencies = {
      store,
      buildReport: buildReviewReport,
      renderMarkdown: renderMarkdownReport,
    };

    const first = await finalizeReview(REVIEW_ID, dependencies);
    const second = await finalizeReview(REVIEW_ID, dependencies);

    expect(saves).toHaveLength(2);
    expect(JSON.stringify(first.report)).toBe(JSON.stringify(second.report));
    expect(first.markdown).toBe(second.markdown);
    const report = ReviewReportV1_1Schema.parse(first.report);
    expect(report).toMatchObject({
      schemaVersion: "1.1",
      outcome: "BLOCKED_BY_MECHANICAL_CHECKS",
      findings: [{ findingId: "finding-blocked-finalize" }],
      evidence: [{ commandId: "finalize-check" }],
    });
    expect(report.warnings).toEqual(createBundle().warnings);
    expect(report.conclusion).toBe(
      "This report is bounded evidence; no findings does not mean the change is absolutely safe.",
    );
    expect(first.markdown).toContain("## Unverified Questions");
    expect(first.markdown).toContain("## Mechanical Check Results");
    expect(first.markdown).toContain("## Warnings / Blind Spots");
    expect(first.markdown).toContain("## Conclusion");
  });

  it("finalizes equal stored data byte-identically, persists it, and reads it back", async () => {
    const bundle = createBundle();
    const findings = [
      createFinding({
        findingId: "finding-finalize",
        severity: "HIGH",
        title: "Finalization is deterministic",
        path: "src/application/finalize-review.ts",
        policyIds: ["REPORT-001"],
      }),
    ];
    const evidence = [createEvidence("evidence-finalize", [])];
    const saves: {
      readonly report: ReviewReport;
      readonly markdown: string;
    }[] = [];
    const store = {
      createBundle() {
        return Promise.resolve();
      },
      getBundle(reviewId: string) {
        expect(reviewId).toBe(REVIEW_ID);
        return Promise.resolve(bundle);
      },
      saveFindings() {
        return Promise.resolve();
      },
      getFindings(reviewId: string) {
        expect(reviewId).toBe(REVIEW_ID);
        return Promise.resolve(findings);
      },
      saveEvidence() {
        return Promise.resolve();
      },
      getEvidence(reviewId: string) {
        expect(reviewId).toBe(REVIEW_ID);
        return Promise.resolve(evidence);
      },
      saveReport(reviewId: string, report: ReviewReport, markdown: string) {
        expect(reviewId).toBe(REVIEW_ID);
        saves.push({ report, markdown });
        return Promise.resolve();
      },
      getReport(reviewId: string) {
        expect(reviewId).toBe(REVIEW_ID);
        const saved = saves.at(-1);
        return saved === undefined
          ? Promise.reject(new Error("No saved report"))
          : Promise.resolve(saved);
      },
    } satisfies ReviewStore;

    const dependencies = {
      store,
      buildReport: buildReviewReport,
      renderMarkdown: renderMarkdownReport,
    };
    const first = await finalizeReview(REVIEW_ID, dependencies);
    const second = await finalizeReview(REVIEW_ID, dependencies);
    const loaded = await getReviewReport(REVIEW_ID, store);

    expect(saves).toHaveLength(2);
    expect(JSON.stringify(first.report)).toBe(JSON.stringify(second.report));
    expect(first.markdown).toBe(second.markdown);
    expect(loaded).toEqual(second);
  });
});
