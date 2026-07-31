import { describe, expect, it } from "vitest";

import type { ReviewStore } from "../../../src/application/ports.js";
import {
  submitFindings,
  type SubmitFindingsInput,
} from "../../../src/application/submit-findings.js";
import {
  FindingSchema,
  ReviewBundleSchema,
  type Finding,
  type ReviewBundle,
  type ReviewerRole,
} from "../../../src/protocol/index.js";

const REVIEW_ID = "review-submit-findings";
const SNAPSHOT_HASH = "sha256:frozen-submit-findings";

function createBundle(): ReviewBundle {
  return ReviewBundleSchema.parse({
    schemaVersion: "1.0",
    reviewId: REVIEW_ID,
    createdAt: "2026-07-25T00:00:00.000Z",
    snapshotHash: SNAPSHOT_HASH,
    repository: { vcs: "git", name: "agent-review" },
    requestContext: {
      requirement: "Accept structured reviewer findings.",
      acceptanceCriteria: ["Invalid reviewer submissions are rejected."],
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
          patchTruncated: false,
        },
      ],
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

interface FindingOptions {
  readonly findingId?: string;
  readonly role?: ReviewerRole;
  readonly severity?: Finding["severity"];
  readonly claim?: string;
  readonly line?: number;
  readonly status?: Finding["status"];
}

function createFinding(options: FindingOptions = {}): Finding {
  return FindingSchema.parse({
    schemaVersion: "1.0",
    findingId: options.findingId ?? "finding-submitted",
    reviewId: REVIEW_ID,
    role: options.role ?? "correctness",
    severity: options.severity ?? "HIGH",
    category: "correctness",
    title: "Finding submission can bypass validation",
    claim: options.claim ?? "The submission accepts an invalid finding.",
    locations: [
      {
        path: "src/application/submit-findings.ts",
        line: options.line ?? 10,
      },
    ],
    affectedPaths: ["src/application/submit-findings.ts"],
    policyIds: [],
    proposedEvidence: [],
    confidence: 0.9,
    status: options.status ?? "PROPOSED",
  });
}

function createInput(
  findings: readonly Finding[],
  role: ReviewerRole = "correctness",
  snapshotHash = SNAPSHOT_HASH,
): SubmitFindingsInput {
  return {
    reviewId: REVIEW_ID,
    role,
    snapshotHash,
    findings,
  };
}

interface StoreHarness {
  readonly store: ReviewStore;
  readonly savedFindings: () => readonly (readonly Finding[])[];
}

function createStoreHarness(
  initialFindings: readonly Finding[] = [],
): StoreHarness {
  const bundle = createBundle();
  const saves: (readonly Finding[])[] = [];
  const store = {
    createBundle() {
      return Promise.resolve();
    },
    getBundle(reviewId: string) {
      expect(reviewId).toBe(REVIEW_ID);
      return Promise.resolve(bundle);
    },
    saveFindings(reviewId: string, findings: readonly Finding[]) {
      expect(reviewId).toBe(REVIEW_ID);
      saves.push(findings);
      return Promise.resolve();
    },
    getFindings(reviewId: string) {
      expect(reviewId).toBe(REVIEW_ID);
      return Promise.resolve(initialFindings);
    },
    saveEvidence() {
      return Promise.resolve();
    },
    getEvidence() {
      return Promise.resolve([]);
    },
    saveReport() {
      return Promise.resolve();
    },
    getReport() {
      return Promise.reject(new Error("No report in this unit test"));
    },
  } satisfies ReviewStore;

  return {
    store,
    savedFindings: () => saves,
  };
}

describe("submitFindings", () => {
  it("deduplicates against stored cross-role findings and persists role provenance", async () => {
    const existing = createFinding({
      findingId: "finding-security",
      role: "security",
      severity: "MEDIUM",
    });
    const submitted = createFinding({
      findingId: "finding-correctness",
      role: "correctness",
      severity: "HIGH",
    });
    const harness = createStoreHarness([existing]);

    const result = await submitFindings(
      createInput([submitted]),
      harness.store,
    );

    expect(harness.savedFindings()).toHaveLength(1);
    expect(harness.savedFindings()[0]).toHaveLength(1);
    expect(result.findings).toEqual(harness.savedFindings()[0]);
    expect(result).toMatchObject({
      reviewId: REVIEW_ID,
      snapshotHash: SNAPSHOT_HASH,
    });
    expect(result.findings[0]?.findingId).toBe("finding-correctness");
    expect(result.findings[0]?.proposedEvidence).toContainEqual({
      type: "CODE_PATH",
      description: "Finding also proposed by reviewer role: security.",
      location: {
        path: "src/application/submit-findings.ts",
        line: 10,
      },
    });
  });

  it("accepts QUESTION findings for the declared role", async () => {
    const question = createFinding({ status: "QUESTION" });
    const harness = createStoreHarness();

    const result = await submitFindings(createInput([question]), harness.store);

    expect(result.findings).toEqual([question]);
    expect(harness.savedFindings()).toEqual([[question]]);
  });

  it.each([
    {
      name: "a role mismatch",
      finding: {
        ...createFinding(),
        role: "security" as const,
      },
    },
    {
      name: "a reviewer-owned status",
      finding: {
        ...createFinding(),
        status: "SUPPORTED" as const,
      },
    },
    {
      name: "a path outside the repository",
      finding: {
        ...createFinding(),
        locations: [{ path: "../outside.ts", line: 1 }],
      },
    },
    {
      name: "no location",
      finding: {
        ...createFinding(),
        locations: [],
      },
    },
    {
      name: "confidence below zero",
      finding: {
        ...createFinding(),
        confidence: -0.01,
      },
    },
    {
      name: "confidence above one",
      finding: {
        ...createFinding(),
        confidence: 1.01,
      },
    },
  ] satisfies readonly { readonly name: string; readonly finding: Finding }[])(
    "rejects $name without persisting",
    async ({ finding }) => {
      const harness = createStoreHarness();

      await expect(
        submitFindings(createInput([finding]), harness.store),
      ).rejects.toMatchObject({
        name: "DomainError",
        code: "INVALID_FINDING",
      });
      expect(harness.savedFindings()).toHaveLength(0);
    },
  );

  it("rejects duplicate IDs inside one submission", async () => {
    const duplicateId = "finding-duplicate";
    const harness = createStoreHarness();

    await expect(
      submitFindings(
        createInput([
          createFinding({ findingId: duplicateId }),
          createFinding({
            findingId: duplicateId,
            claim: "A different claim with the same identifier.",
            line: 11,
          }),
        ]),
        harness.store,
      ),
    ).rejects.toMatchObject({
      name: "DomainError",
      code: "INVALID_FINDING",
      details: { findingId: duplicateId },
    });
    expect(harness.savedFindings()).toHaveLength(0);
  });

  it("rejects an ID already present in the stored ledger", async () => {
    const duplicateId = "finding-existing-id";
    const harness = createStoreHarness([
      createFinding({ findingId: duplicateId, role: "security" }),
    ]);

    await expect(
      submitFindings(
        createInput([
          createFinding({
            findingId: duplicateId,
            claim: "A different claim reuses the stored identifier.",
            line: 12,
          }),
        ]),
        harness.store,
      ),
    ).rejects.toMatchObject({
      name: "DomainError",
      code: "INVALID_FINDING",
      details: { findingId: duplicateId },
    });
    expect(harness.savedFindings()).toHaveLength(0);
  });

  it("rejects a stale snapshot hash without persisting", async () => {
    const harness = createStoreHarness();

    await expect(
      submitFindings(
        createInput([createFinding()], "correctness", "sha256:stale"),
        harness.store,
      ),
    ).rejects.toMatchObject({
      name: "DomainError",
      code: "SNAPSHOT_MISMATCH",
      details: {
        expectedSnapshotHash: SNAPSHOT_HASH,
        receivedSnapshotHash: "sha256:stale",
      },
    });
    expect(harness.savedFindings()).toHaveLength(0);
  });
});
