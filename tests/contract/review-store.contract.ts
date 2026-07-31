import {
  access,
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ReviewStore } from "../../src/application/ports.js";
import { DomainError, type DomainErrorCode } from "../../src/domain/errors.js";
import {
  computeSnapshotHash,
  type JsonValue,
} from "../../src/domain/snapshot-hash.js";
import {
  EvidenceSchema,
  FindingSchema,
  MechanicalCheckSnapshotSchema,
  ReviewBundleSchema,
  ReviewBundleV1_1Schema,
  ReviewReportSchema,
  type Evidence,
  type Finding,
  type ReviewBundle,
  type ReviewReport,
  type StoredReviewBundle,
} from "../../src/protocol/index.js";

function asJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(asJsonValue);
  }
  if (typeof value === "object") {
    const result: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) {
        throw new Error("Contract snapshot contains undefined.");
      }
      result[key] = asJsonValue(entry);
    }
    return result;
  }
  throw new Error("Contract snapshot is not JSON.");
}

function asJsonObject(value: unknown): Readonly<Record<string, JsonValue>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Contract snapshot must be a JSON object.");
  }
  const result: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    result[key] = asJsonValue(entry);
  }
  return result;
}

export interface ReviewStoreContractOptions {
  readonly createStore: (
    repositoryRoot: string,
  ) => ReviewStore<StoredReviewBundle>;
  readonly name: string;
}

interface CorruptionCase {
  readonly contents: string;
  readonly fileName: string;
  readonly read: (
    store: ReviewStore<StoredReviewBundle>,
    reviewId: string,
  ) => Promise<unknown>;
}

const contractSnapshotMaterial = {
  schemaVersion: "1.0",
  repository: { vcs: "git", name: "contract-repository" },
  requestContext: {
    requirement: "Persist the local review ledger atomically.",
    acceptanceCriteria: ["Stored review data is validated on every read."],
    changeDescription: "Add a file-backed ReviewStore.",
    issueReferences: ["REVIEW-9"],
  },
  changeSet: {
    schemaVersion: "1.0",
    scope: { kind: "working-tree" },
    workingTreeFingerprint: "sha256:working-tree",
    files: [
      {
        path: "src/example.ts",
        status: "modified",
        binary: false,
        patch: "+export const stored = true;",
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
    policyContentHash: "sha256:policy-content",
    toolVersion: "0.1.0",
  },
} satisfies JsonValue;

const contractSnapshotHash = await computeSnapshotHash(
  contractSnapshotMaterial,
);

export function createContractBundle(
  reviewId = "review-contract",
): ReviewBundle {
  return ReviewBundleSchema.parse({
    ...contractSnapshotMaterial,
    reviewId,
    createdAt: "2026-07-24T12:00:00.000Z",
    snapshotHash: contractSnapshotHash,
  });
}

const mechanicalContractReviewId = "review-mechanical-contract";
const mechanicalContractSource = {
  source: "TEAM" as const,
  packId: "contract-team",
  packVersion: "1",
  contentHash: "sha256:contract-pack",
  sourcePath: ".agent-review/check-packs/contract.yaml",
};
const mechanicalContractProvenance = {
  winningSource: mechanicalContractSource,
  fieldSources: Object.fromEntries(
    [
      "applicability",
      "checkId",
      "commandId",
      "displayName",
      "language",
      "mode",
      "parser",
      "required",
      "roles",
    ].map((field) => [field, mechanicalContractSource]),
  ),
  replacedCheckIds: [],
  deduplicatedCheckIds: [],
};
const mechanicalContractPlanEntry = {
  checkId: "contract-check",
  displayName: "Contract check",
  language: "generic",
  applicability: { scope: "changed-files" as const, globs: ["src/**/*"] },
  commandId: "contract-command",
  mode: "blocking" as const,
  required: true,
  roles: ["correctness" as const],
  parser: { id: "generic-exit-code" },
  applicable: true,
  commandAvailable: true,
  provenance: mechanicalContractProvenance,
};
const mechanicalContractEvidence = EvidenceSchema.parse({
  schemaVersion: "1.0",
  evidenceId: "evidence-mechanical-contract",
  reviewId: mechanicalContractReviewId,
  type: "COMMAND",
  status: "PASS",
  summary: "The trusted Mechanical command passed.",
  source: "allowlisted-evidence-command",
  commandId: "contract-command",
  exitCode: 0,
  durationMs: 4,
  stdout: "contract output",
  stderr: "",
  outputTruncated: false,
  locations: [],
  relatedFindingIds: [],
});
const mechanicalContractSnapshot = MechanicalCheckSnapshotSchema.parse({
  schemaVersion: "1.0",
  plan: [mechanicalContractPlanEntry],
  results: [
    {
      checkId: "contract-check",
      commandId: "contract-command",
      applicable: true,
      mode: "blocking",
      required: true,
      roles: ["correctness"],
      status: "PASS",
      reasonCode: "CHECK_COMPLETED",
      summary: "The contract check passed.",
      parser: { id: "generic-exit-code" },
      diagnostics: [],
      evidenceIds: [mechanicalContractEvidence.evidenceId],
      provenance: mechanicalContractProvenance,
    },
  ],
  gate: {
    status: "CLEAR",
    blockingCheckIds: [],
    summary: "Mechanical Checks are clear.",
  },
  trustedExecutionConfig: {
    commit: "a".repeat(40),
    baselineRule: "working-tree-head",
    contentHashes: [
      {
        path: ".agent-review/check-packs/contract.yaml",
        contentHash: "sha256:contract-pack",
      },
      {
        path: ".agent-review/checks.yaml",
        contentHash: "sha256:contract-checks",
      },
      {
        path: ".agent-review/config.yaml",
        contentHash: "sha256:contract-config",
      },
    ],
  },
  candidateConfigWarnings: [
    {
      code: "CANDIDATE_EXECUTION_CONFIG_INVALID",
      message: "Candidate execution configuration was validated only.",
      details: { status: "INVALID" },
    },
  ],
  warnings: [],
});
const mechanicalContractSnapshotMaterial = asJsonObject({
  ...contractSnapshotMaterial,
  schemaVersion: "1.1",
  preflightEvidence: [mechanicalContractEvidence],
  warnings: mechanicalContractSnapshot.candidateConfigWarnings,
  mechanicalChecks: mechanicalContractSnapshot,
});
const mechanicalContractSnapshotHash = await computeSnapshotHash(
  mechanicalContractSnapshotMaterial,
);

export function createMechanicalContractBundle(): StoredReviewBundle {
  return ReviewBundleV1_1Schema.parse({
    ...mechanicalContractSnapshotMaterial,
    reviewId: mechanicalContractReviewId,
    createdAt: "2026-07-24T12:00:00.000Z",
    snapshotHash: mechanicalContractSnapshotHash,
  });
}

export function createContractFinding(reviewId: string): Finding {
  return FindingSchema.parse({
    schemaVersion: "1.0",
    findingId: "finding-contract",
    reviewId,
    role: "correctness",
    severity: "HIGH",
    category: "correctness",
    title: "Stored behavior can regress",
    claim: "The changed method lacks its required guard.",
    locations: [{ path: "src/example.ts", line: 1 }],
    affectedPaths: ["src/example.ts"],
    policyIds: [],
    proposedEvidence: [],
    confidence: 0.9,
    status: "PROPOSED",
  });
}

export function createContractEvidence(reviewId: string): Evidence {
  return EvidenceSchema.parse({
    schemaVersion: "1.0",
    evidenceId: "evidence-contract",
    reviewId,
    type: "TEST",
    status: "PASS",
    summary: "The focused storage contract passed.",
    source: "review-store-contract",
    durationMs: 1,
    stdout: "1 test passed",
    stderr: "",
    outputTruncated: false,
    locations: [{ path: "src/example.ts", line: 1 }],
    relatedFindingIds: ["finding-contract"],
  });
}

export function createContractReport(
  bundle: ReviewBundle,
  findings: readonly Finding[],
  evidence: readonly Evidence[],
): ReviewReport {
  return ReviewReportSchema.parse({
    schemaVersion: "1.0",
    reviewId: bundle.reviewId,
    createdAt: bundle.createdAt,
    snapshotHash: bundle.snapshotHash,
    repository: bundle.repository,
    requestContext: bundle.requestContext,
    changeSet: bundle.changeSet,
    codeIntelligence: bundle.codeIntelligence,
    applicablePolicies: bundle.applicablePolicies,
    findings,
    unverifiedQuestions: [],
    evidence,
    warnings: bundle.warnings,
    provenance: bundle.provenance,
    conclusion: "The focused storage contract completed.",
  });
}

export async function expectDomainError(
  promise: Promise<unknown>,
  code: DomainErrorCode,
): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof DomainError)) {
      throw error;
    }
    expect(error.code).toBe(code);
    return error;
  }
  throw new Error(`Expected DomainError with code ${code}`);
}

const CORRUPTION_CASES: readonly CorruptionCase[] = [
  {
    fileName: "bundle.json",
    contents: "{",
    read: (store, reviewId) => store.getBundle(reviewId),
  },
  {
    fileName: "findings.json",
    contents: "{}\n",
    read: (store, reviewId) => store.getFindings(reviewId),
  },
  {
    fileName: "evidence.json",
    contents: "{}\n",
    read: (store, reviewId) => store.getEvidence(reviewId),
  },
  {
    fileName: "report.json",
    contents: "{}\n",
    read: (store, reviewId) => store.getReport(reviewId),
  },
];

export function defineReviewStoreContract(
  options: ReviewStoreContractOptions,
): void {
  describe(`${options.name} ReviewStore contract`, () => {
    const temporaryDirectories: string[] = [];

    async function createRepositoryRoot(): Promise<string> {
      const root = await mkdtemp(join(tmpdir(), "agent-review-store-"));
      temporaryDirectories.push(root);
      return root;
    }

    afterEach(async () => {
      await Promise.all(
        temporaryDirectories
          .splice(0)
          .map((directory) => rm(directory, { recursive: true })),
      );
    });

    it("round-trips every ledger value and initializes empty collections", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const store = options.createStore(repositoryRoot);
      const bundle = createContractBundle();
      const finding = createContractFinding(bundle.reviewId);
      const evidence = createContractEvidence(bundle.reviewId);
      const report = createContractReport(bundle, [finding], [evidence]);

      await store.createBundle(bundle);
      await expect(store.getBundle(bundle.reviewId)).resolves.toEqual(bundle);
      await expect(store.getFindings(bundle.reviewId)).resolves.toEqual([]);
      await expect(store.getEvidence(bundle.reviewId)).resolves.toEqual([]);

      await store.saveFindings(bundle.reviewId, [finding]);
      await store.saveEvidence(bundle.reviewId, [evidence]);
      await store.saveReport(bundle.reviewId, report, "# Review report\n");

      await expect(store.getFindings(bundle.reviewId)).resolves.toEqual([
        finding,
      ]);
      await expect(store.getEvidence(bundle.reviewId)).resolves.toEqual([
        evidence,
      ]);
      await expect(store.getReport(bundle.reviewId)).resolves.toEqual({
        report,
        markdown: "# Review report\n",
      });
    });

    it("round-trips Bundle 1.1 while continuing to read Bundle 1.0", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const store = options.createStore(repositoryRoot);
      const legacyBundle = createContractBundle("review-legacy-contract");
      const mechanicalBundle = createMechanicalContractBundle();

      await store.createBundle(legacyBundle);
      await store.createBundle(mechanicalBundle);

      await expect(store.getBundle(legacyBundle.reviewId)).resolves.toEqual(
        legacyBundle,
      );
      await expect(store.getBundle(mechanicalBundle.reviewId)).resolves.toEqual(
        mechanicalBundle,
      );
    });

    it("creates review IDs exclusively", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const store = options.createStore(repositoryRoot);
      const bundle = createContractBundle();

      await store.createBundle(bundle);

      await expectDomainError(
        store.createBundle(bundle),
        "REVIEW_ALREADY_EXISTS",
      );
      await expect(store.getBundle(bundle.reviewId)).resolves.toEqual(bundle);
    });

    it("allows exactly one concurrent creator for a review ID", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const bundle = createContractBundle();
      const competingSnapshotMaterial = {
        ...contractSnapshotMaterial,
        requestContext: {
          ...contractSnapshotMaterial.requestContext,
          changeDescription: "Competing process bundle.",
        },
      } satisfies JsonValue;
      const competingBundle = ReviewBundleSchema.parse({
        ...bundle,
        requestContext: competingSnapshotMaterial.requestContext,
        snapshotHash: await computeSnapshotHash(competingSnapshotMaterial),
      });

      const results = await Promise.allSettled([
        options.createStore(repositoryRoot).createBundle(bundle),
        options.createStore(repositoryRoot).createBundle(competingBundle),
      ]);

      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      const rejected = results.find((result) => result.status === "rejected");
      expect(rejected).toBeDefined();
      if (rejected?.status !== "rejected") {
        throw new Error("Expected one rejected concurrent create.");
      }
      const reason: unknown = rejected.reason;
      expect(reason).toBeInstanceOf(DomainError);
      if (!(reason instanceof DomainError)) {
        throw reason;
      }
      expect(reason.code).toBe("REVIEW_ALREADY_EXISTS");
    });

    it.each(CORRUPTION_CASES)(
      "reparses $fileName and reports corrupt stored data",
      async ({ contents, fileName, read }) => {
        const repositoryRoot = await createRepositoryRoot();
        const store = options.createStore(repositoryRoot);
        const bundle = createContractBundle();
        await store.createBundle(bundle);
        await store.saveReport(
          bundle.reviewId,
          createContractReport(bundle, [], []),
          "# Report\n",
        );
        const reviewDirectory = join(
          repositoryRoot,
          ".agent-review",
          "reviews",
          bundle.reviewId,
        );
        await writeFile(join(reviewDirectory, fileName), contents, "utf8");

        await expectDomainError(
          read(store, bundle.reviewId),
          "CORRUPT_REVIEW_DATA",
        );
      },
    );

    it("does not replace prior valid data when a save is rejected", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const store = options.createStore(repositoryRoot);
      const bundle = createContractBundle();
      const finding = createContractFinding(bundle.reviewId);
      await store.createBundle(bundle);
      await store.saveFindings(bundle.reviewId, [finding]);
      const invalidFinding = Object.assign({}, finding, {
        unexpected: "not allowed",
      });

      await expectDomainError(
        store.saveFindings(bundle.reviewId, [invalidFinding]),
        "INVALID_REVIEW_DATA",
      );

      await expect(store.getFindings(bundle.reviewId)).resolves.toEqual([
        finding,
      ]);
    });

    it("rejects later writes when the stored bundle no longer matches its snapshot hash", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const store = options.createStore(repositoryRoot);
      const bundle = createContractBundle();
      const finding = createContractFinding(bundle.reviewId);
      const evidence = createContractEvidence(bundle.reviewId);
      const report = createContractReport(bundle, [finding], [evidence]);
      const reviewDirectory = join(
        repositoryRoot,
        ".agent-review",
        "reviews",
        bundle.reviewId,
      );
      await store.createBundle(bundle);
      await store.saveFindings(bundle.reviewId, [finding]);
      await store.saveEvidence(bundle.reviewId, [evidence]);
      await store.saveReport(bundle.reviewId, report, "# Prior report\n");
      const findingsBefore = await readFile(
        join(reviewDirectory, "findings.json"),
        "utf8",
      );
      const evidenceBefore = await readFile(
        join(reviewDirectory, "evidence.json"),
        "utf8",
      );
      const reportBefore = await readFile(
        join(reviewDirectory, "report.json"),
        "utf8",
      );
      const markdownBefore = await readFile(
        join(reviewDirectory, "report.md"),
        "utf8",
      );
      await writeFile(
        join(reviewDirectory, "bundle.json"),
        `${JSON.stringify(
          {
            ...bundle,
            requestContext: {
              ...bundle.requestContext,
              requirement: "Schema-valid tampered requirement.",
            },
          },
          undefined,
          2,
        )}\n`,
        "utf8",
      );

      await expectDomainError(
        store.saveFindings(bundle.reviewId, []),
        "SNAPSHOT_MISMATCH",
      );
      await expectDomainError(
        store.saveEvidence(bundle.reviewId, []),
        "SNAPSHOT_MISMATCH",
      );
      await expectDomainError(
        store.saveReport(bundle.reviewId, report, "# Replacement report\n"),
        "SNAPSHOT_MISMATCH",
      );
      await expectDomainError(
        store.getBundle(bundle.reviewId),
        "CORRUPT_REVIEW_DATA",
      );
      await expect(
        readFile(join(reviewDirectory, "findings.json"), "utf8"),
      ).resolves.toBe(findingsBefore);
      await expect(
        readFile(join(reviewDirectory, "evidence.json"), "utf8"),
      ).resolves.toBe(evidenceBefore);
      await expect(
        readFile(join(reviewDirectory, "report.json"), "utf8"),
      ).resolves.toBe(reportBefore);
      await expect(
        readFile(join(reviewDirectory, "report.md"), "utf8"),
      ).resolves.toBe(markdownBefore);
    });

    it("binds stored reports to the immutable bundle snapshot", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const store = options.createStore(repositoryRoot);
      const bundle = createContractBundle();
      const report = createContractReport(bundle, [], []);
      const foreignReport = ReviewReportSchema.parse({
        ...report,
        snapshotHash: "sha256:foreign-snapshot",
      });
      const reportPath = join(
        repositoryRoot,
        ".agent-review",
        "reviews",
        bundle.reviewId,
        "report.json",
      );
      await store.createBundle(bundle);
      await store.saveReport(bundle.reviewId, report, "# Prior report\n");

      await expectDomainError(
        store.saveReport(bundle.reviewId, foreignReport, "# Foreign report\n"),
        "SNAPSHOT_MISMATCH",
      );
      await expect(store.getReport(bundle.reviewId)).resolves.toEqual({
        report,
        markdown: "# Prior report\n",
      });

      await writeFile(
        reportPath,
        `${JSON.stringify(foreignReport, undefined, 2)}\n`,
        "utf8",
      );
      await expectDomainError(
        store.getReport(bundle.reviewId),
        "CORRUPT_REVIEW_DATA",
      );
    });

    it("rejects traversal IDs across every store operation", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const traversalId = "../escape";
      const bundle = createContractBundle(traversalId);
      const finding = createContractFinding(traversalId);
      const evidence = createContractEvidence(traversalId);
      const report = createContractReport(bundle, [finding], [evidence]);
      const operations: readonly ((
        store: ReviewStore<StoredReviewBundle>,
      ) => Promise<unknown>)[] = [
        (store) => store.createBundle(bundle),
        (store) => store.getBundle(traversalId),
        (store) => store.saveFindings(traversalId, [finding]),
        (store) => store.getFindings(traversalId),
        (store) => store.saveEvidence(traversalId, [evidence]),
        (store) => store.getEvidence(traversalId),
        (store) => store.saveReport(traversalId, report, "# Report\n"),
        (store) => store.getReport(traversalId),
      ];

      for (const operation of operations) {
        await expectDomainError(
          operation(options.createStore(repositoryRoot)),
          "INVALID_REVIEW_ID",
        );
      }
      await expect(
        access(join(repositoryRoot, ".agent-review", "escape")),
      ).rejects.toThrow();
    });

    it("uses restrictive directory and file permissions where supported", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const reviewsRoot = join(repositoryRoot, ".agent-review", "reviews");
      await options
        .createStore(repositoryRoot)
        .createBundle(createContractBundle());

      if (process.platform !== "win32") {
        const reviewDirectory = join(reviewsRoot, "review-contract");
        for (const directory of [
          join(repositoryRoot, ".agent-review"),
          reviewsRoot,
          reviewDirectory,
        ]) {
          expect((await stat(directory)).mode & 0o077).toBe(0);
        }
        for (const fileName of [
          "bundle.json",
          "findings.json",
          "evidence.json",
        ]) {
          expect(
            (await stat(join(reviewDirectory, fileName))).mode & 0o077,
          ).toBe(0);
        }
      }
    });

    it("tightens pre-existing storage-parent permissions where supported", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const agentReviewRoot = join(repositoryRoot, ".agent-review");
      const reviewsRoot = join(agentReviewRoot, "reviews");
      await mkdir(reviewsRoot, { recursive: true });
      if (process.platform !== "win32") {
        await chmod(agentReviewRoot, 0o755);
        await chmod(reviewsRoot, 0o755);
      }

      await options
        .createStore(repositoryRoot)
        .createBundle(createContractBundle());

      if (process.platform !== "win32") {
        expect((await stat(agentReviewRoot)).mode & 0o077).toBe(0);
        expect((await stat(reviewsRoot)).mode & 0o077).toBe(0);
      }
    });

    it("stores versioned JSON without temporary files or absolute repository paths", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const store = options.createStore(repositoryRoot);
      const bundle = createContractBundle();
      await store.createBundle(bundle);
      await store.saveReport(
        bundle.reviewId,
        createContractReport(bundle, [], []),
        "# Report\n",
      );
      const reviewDirectory = join(
        repositoryRoot,
        ".agent-review",
        "reviews",
        bundle.reviewId,
      );

      for (const fileName of [
        "bundle.json",
        "findings.json",
        "evidence.json",
        "report.json",
      ]) {
        const source = await readFile(join(reviewDirectory, fileName), "utf8");
        const document: unknown = JSON.parse(source);
        expect(document).toMatchObject({ schemaVersion: "1.0" });
        expect(source).not.toContain(repositoryRoot);
      }
      const entries = await readdir(
        join(repositoryRoot, ".agent-review", "reviews"),
        { recursive: true },
      );
      expect(entries.filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
    });

    it("rejects absolute repository paths in JSON payloads before replacing data", async () => {
      const repositoryRoot = await createRepositoryRoot();
      const store = options.createStore(repositoryRoot);
      const unsafeSnapshotMaterial = {
        ...contractSnapshotMaterial,
        requestContext: {
          ...contractSnapshotMaterial.requestContext,
          requirement: repositoryRoot,
        },
      } satisfies JsonValue;
      const unsafeBundle = ReviewBundleSchema.parse({
        ...createContractBundle("unsafe-bundle"),
        requestContext: unsafeSnapshotMaterial.requestContext,
        snapshotHash: await computeSnapshotHash(unsafeSnapshotMaterial),
      });

      await expectDomainError(
        store.createBundle(unsafeBundle),
        "INVALID_REVIEW_DATA",
      );
      await expect(
        access(
          join(
            repositoryRoot,
            ".agent-review",
            "reviews",
            unsafeBundle.reviewId,
          ),
        ),
      ).rejects.toThrow();

      const bundle = createContractBundle();
      const priorFinding = createContractFinding(bundle.reviewId);
      await store.createBundle(bundle);
      await store.saveFindings(bundle.reviewId, [priorFinding]);
      const unsafeFinding = FindingSchema.parse({
        ...priorFinding,
        claim: repositoryRoot,
      });

      await expectDomainError(
        store.saveFindings(bundle.reviewId, [unsafeFinding]),
        "INVALID_REVIEW_DATA",
      );
      await expect(store.getFindings(bundle.reviewId)).resolves.toEqual([
        priorFinding,
      ]);
    });

    it("rejects repository paths that require JSON escaping", async () => {
      const repositoryParent = await createRepositoryRoot();
      const repositoryRoot = join(repositoryParent, 'repository-"quoted');
      await mkdir(repositoryRoot);
      const store = options.createStore(repositoryRoot);
      const unsafeSnapshotMaterial = {
        ...contractSnapshotMaterial,
        requestContext: {
          ...contractSnapshotMaterial.requestContext,
          requirement: repositoryRoot,
        },
      } satisfies JsonValue;
      const unsafeBundle = ReviewBundleSchema.parse({
        ...createContractBundle("escaped-path-bundle"),
        requestContext: unsafeSnapshotMaterial.requestContext,
        snapshotHash: await computeSnapshotHash(unsafeSnapshotMaterial),
      });

      await expectDomainError(
        store.createBundle(unsafeBundle),
        "INVALID_REVIEW_DATA",
      );
      await expect(
        access(
          join(
            repositoryRoot,
            ".agent-review",
            "reviews",
            unsafeBundle.reviewId,
          ),
        ),
      ).rejects.toThrow();
    });
  });
}
