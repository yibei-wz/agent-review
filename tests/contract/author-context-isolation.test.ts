import { describe, expect, it } from "vitest";

import {
  prepareReview,
  type PrepareReviewMechanicalDependencies,
  type PrepareReviewDependencies,
} from "../../src/application/prepare-review.js";
import { computeSnapshotHash } from "../../src/domain/snapshot-hash.js";
import {
  ChangeSetSchema,
  CodeIntelligenceSnapshotSchema,
  PolicyBundleSchema,
  ReviewBundleSchema,
  ReviewRequestSchema,
  type ReviewBundle,
} from "../../src/protocol/index.js";

const FORBIDDEN_KEYS = [
  "transcript",
  "authorReasoning",
  "chainOfThought",
  "authorSelfAssessment",
  "authorIdentity",
] as const;

function disabledMechanicalDependencies(): PrepareReviewMechanicalDependencies {
  return {
    trustedExecutionConfigSource: {
      resolve(input) {
        return Promise.resolve({
          repositoryRoot: input.repositoryRoot,
          commit: input.changeSet.headCommit ?? "trusted-head",
          baselineRule: "working-tree-head",
        });
      },
      read() {
        return Promise.resolve(undefined);
      },
    },
    checksConfigLoader: {
      load() {
        return Promise.resolve(undefined);
      },
    },
    trustedEvidenceConfigLoader: {
      load() {
        throw new Error("Disabled checks must not load commands");
      },
    },
    checkPackLoader: {
      load() {
        throw new Error("Disabled checks must not load Packs");
      },
    },
    builtinPackRegistry: { list: () => [], get: () => undefined },
    validateCandidateConfig: () => Promise.resolve({ observations: [] }),
    detectChecks() {
      throw new Error("Disabled checks must not detect");
    },
    resolvePlan() {
      throw new Error("Disabled checks must not resolve");
    },
    runPreflight() {
      throw new Error("Disabled checks must not run");
    },
    snapshotVerifier: { verify: () => Promise.resolve(true) },
  };
}

describe("ReviewBundle author context isolation", () => {
  it("serializes only allowed request context", async () => {
    const request = ReviewRequestSchema.parse({
      schemaVersion: "1.0",
      repositoryRoot: "/work/example-repository",
      scope: { kind: "working-tree" },
      provider: "basic",
      requirement: "Implement isolated review preparation.",
      acceptanceCriteria: ["Author-only context is excluded."],
      changeDescription: "Build an immutable ReviewBundle.",
      issueReferences: ["REVIEW-8"],
    });
    const changes = ChangeSetSchema.parse({
      schemaVersion: "1.0",
      scope: { kind: "working-tree" },
      workingTreeFingerprint: "fingerprint",
      files: [
        {
          path: "src/example.ts",
          status: "modified",
          binary: false,
          patch: "+export const isolated = true;",
          patchTruncated: false,
        },
      ],
      warnings: [],
    });
    const intelligence = CodeIntelligenceSnapshotSchema.parse({
      schemaVersion: "1.0",
      provider: "basic",
      changedSymbols: [],
      impactedSymbols: [],
      impactPaths: [],
      relatedTests: [],
      warnings: [],
    });
    const policies = PolicyBundleSchema.parse({
      schemaVersion: "1.0",
      rules: [],
    });
    let persistedBundle: ReviewBundle | undefined;
    const dependencies = {
      changeProvider: {
        collect() {
          return Promise.resolve(changes);
        },
      },
      providerSelector: {
        select() {
          return Promise.resolve(intelligence);
        },
      },
      policyLoader: {
        load() {
          return Promise.resolve(policies);
        },
      },
      policyMatcher: {
        match() {
          return [];
        },
      },
      reviewStore: {
        createBundle(bundle: ReviewBundle) {
          persistedBundle = bundle;
          return Promise.resolve();
        },
      },
      mechanicalChecks: disabledMechanicalDependencies(),
      snapshotHasher: computeSnapshotHash,
      reviewIdFactory: () => "review-author-context",
      clock: {
        now() {
          return new Date("2026-07-24T12:00:00.000Z");
        },
      },
    } satisfies PrepareReviewDependencies;

    await prepareReview(request, dependencies, new AbortController().signal);
    if (persistedBundle === undefined) {
      throw new Error("Expected a persisted ReviewBundle");
    }

    const serialized = JSON.stringify(persistedBundle);
    for (const key of FORBIDDEN_KEYS) {
      expect(serialized).not.toMatch(new RegExp(`"${key}"\\s*:`, "u"));
    }
    const roundTripInput: unknown = JSON.parse(serialized);
    const roundTrip = ReviewBundleSchema.parse(roundTripInput);
    expect(roundTrip.requestContext).toEqual({
      requirement: "Implement isolated review preparation.",
      acceptanceCriteria: ["Author-only context is excluded."],
      changeDescription: "Build an immutable ReviewBundle.",
      issueReferences: ["REVIEW-8"],
    });
  });

  it("rejects a forbidden author-context key nested in warning details", async () => {
    const request = ReviewRequestSchema.parse({
      schemaVersion: "1.0",
      repositoryRoot: "/work/example-repository",
      scope: { kind: "working-tree" },
      provider: "basic",
      acceptanceCriteria: ["Author-only context is excluded."],
      issueReferences: [],
    });
    const changes = ChangeSetSchema.parse({
      schemaVersion: "1.0",
      scope: { kind: "working-tree" },
      workingTreeFingerprint: "fingerprint",
      files: [
        {
          path: "src/example.ts",
          status: "modified",
          binary: false,
          patchTruncated: false,
        },
      ],
      warnings: [],
    });
    const intelligence = CodeIntelligenceSnapshotSchema.parse({
      schemaVersion: "1.0",
      provider: "basic",
      changedSymbols: [],
      impactedSymbols: [],
      impactPaths: [],
      relatedTests: [],
      warnings: [
        {
          code: "UNTRUSTED_WARNING",
          message: "A provider supplied warning details.",
          details: { authorIdentity: "must-not-enter-the-bundle" },
        },
      ],
    });
    const policies = PolicyBundleSchema.parse({
      schemaVersion: "1.0",
      rules: [],
    });
    let persistenceCalls = 0;
    const dependencies = {
      changeProvider: {
        collect() {
          return Promise.resolve(changes);
        },
      },
      providerSelector: {
        select() {
          return Promise.resolve(intelligence);
        },
      },
      policyLoader: {
        load() {
          return Promise.resolve(policies);
        },
      },
      policyMatcher: {
        match() {
          return [];
        },
      },
      reviewStore: {
        createBundle() {
          persistenceCalls += 1;
          return Promise.resolve();
        },
      },
      mechanicalChecks: disabledMechanicalDependencies(),
      snapshotHasher: computeSnapshotHash,
      reviewIdFactory: () => "review-author-context",
      clock: {
        now() {
          return new Date("2026-07-24T12:00:00.000Z");
        },
      },
    } satisfies PrepareReviewDependencies;

    await expect(
      prepareReview(request, dependencies, new AbortController().signal),
    ).rejects.toThrow("forbidden author context");
    expect(persistenceCalls).toBe(0);
  });
});
