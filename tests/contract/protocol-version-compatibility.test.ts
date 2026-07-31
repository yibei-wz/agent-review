import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { format } from "prettier";
import { describe, expect, it } from "vitest";

import { getRoleContext } from "../../src/application/get-role-context.js";
import type { ReviewStore } from "../../src/application/ports.js";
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
  type ReviewBundle,
} from "../../src/protocol/index.js";

const FIXTURE_DIRECTORY = join(process.cwd(), "tests", "fixtures", "protocol");

const V1_SCHEMA_SHA256 = new Map([
  [
    "change-set.schema.json",
    "4837af59c52c53c80491520873884d1530e3ea8265118b3cc038893d244d168b",
  ],
  [
    "code-intelligence.schema.json",
    "6dd8abb089c3e27585dcde2b8da1a915af1afb0e0f23158ffaa32a5a09ddb23e",
  ],
  [
    "evidence-config.schema.json",
    "837dbd9cc51649803c8b5809dcd3eee2f5f7c163a905dbd2b11aa822bf7aa7b7",
  ],
  [
    "evidence.schema.json",
    "5fb2bec323e73adc3f3607ed2152791b02142870ed90d118a0bbc72aeb2b85a1",
  ],
  [
    "finding.schema.json",
    "297fbabd08975a1e49107863b0c72003a83cc57c96510fbd5629dc6ac7f530e2",
  ],
  [
    "policy.schema.json",
    "ee880e303d3c2dc8982cb23e90c1c9791330448b99d1de8e10c86b53191acb64",
  ],
  [
    "review-bundle.schema.json",
    "cb7fb97be93d8264314bf59059d353a735a8ffa4cb94a305a673dbee18e58102",
  ],
  [
    "review-report.schema.json",
    "1366e86b0abcbe29cde958e8154c3d093fd878d556e63ac3a89cd7a56040745c",
  ],
  [
    "review-request.schema.json",
    "5c320d36e6e9440495395c1700ce3926eb468a4fc09fa12644035324839efd3c",
  ],
]);

const emptyMechanicalSnapshot = {
  schemaVersion: "1.0",
  plan: [],
  results: [],
  gate: {
    status: "CLEAR",
    blockingCheckIds: [],
    summary: "No blocking Mechanical Check result.",
  },
  trustedExecutionConfig: {
    commit: "trusted-base-commit",
    baselineRule: "working-tree-head",
    contentHashes: [],
  },
  candidateConfigWarnings: [],
  warnings: [],
};

async function readFixture(fileName: string): Promise<{
  readonly bytes: string;
  readonly value: unknown;
}> {
  const bytes = await readFile(join(FIXTURE_DIRECTORY, fileName), "utf8");
  const value: unknown = JSON.parse(bytes);
  return { bytes, value };
}

function serializeFixture(value: unknown): Promise<string> {
  return format(JSON.stringify(value, undefined, 2), { parser: "json" });
}

function roleContextV1_1SharedFields(
  legacy: ReturnType<typeof RoleContextSchema.parse>,
) {
  return {
    reviewId: legacy.reviewId,
    snapshotHash: legacy.snapshotHash,
    requestContext: legacy.requestContext,
    changeSet: legacy.changeSet,
    codeIntelligence: legacy.codeIntelligence,
    applicablePolicies: legacy.applicablePolicies,
    warnings: legacy.warnings,
    provenance: legacy.provenance,
    role: legacy.role,
    instructions: legacy.instructions,
    findingRequirements: legacy.findingRequirements,
  };
}

function storeWithBundle(bundle: ReviewBundle): ReviewStore {
  return {
    createBundle() {
      return Promise.resolve();
    },
    getBundle(reviewId) {
      expect(reviewId).toBe(bundle.reviewId);
      return Promise.resolve(bundle);
    },
    saveFindings() {
      return Promise.resolve();
    },
    getFindings() {
      return Promise.resolve([]);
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
      return Promise.reject(new Error("No report in this contract test"));
    },
  };
}

describe("protocol version compatibility", () => {
  it.each([
    ["v1-review-bundle.json", StoredReviewBundleSchema],
    ["v1-role-context.json", StoredRoleContextSchema],
    ["v1-review-report.json", StoredReviewReportSchema],
  ] as const)(
    "parses and reserializes the legacy %s fixture byte-identically",
    async (fileName, schema) => {
      const fixture = await readFixture(fileName);
      const parsed = schema.parse(fixture.value);

      await expect(serializeFixture(parsed)).resolves.toBe(fixture.bytes);
    },
  );

  it("keeps getRoleContext Bundle 1.0 output byte-identical", async () => {
    const bundleFixture = await readFixture("v1-review-bundle.json");
    const roleContextFixture = await readFixture("v1-role-context.json");
    const bundle = ReviewBundleSchema.parse(bundleFixture.value);

    const context = await getRoleContext(
      bundle.reviewId,
      "correctness",
      storeWithBundle(bundle),
    );

    await expect(serializeFixture(context)).resolves.toBe(
      roleContextFixture.bytes,
    );
  });

  it("keeps the compatibility RoleContextSchema export legacy-only", async () => {
    const fixture = await readFixture("v1-role-context.json");
    const legacy = RoleContextSchema.parse(fixture.value);
    const sharedContext = roleContextV1_1SharedFields(legacy);
    const mechanical = {
      schemaVersion: "1.1",
      ...sharedContext,
      mechanicalChecks: {
        gate: {
          status: "CLEAR",
          blockingCheckIds: [],
          summary: "No blocking Mechanical Check result.",
        },
        results: [],
        warnings: [],
      },
    };

    expect(RoleContextSchema.safeParse(mechanical).success).toBe(false);
    expect(RoleContextV1_1Schema.safeParse(mechanical).success).toBe(true);
  });

  it("requires explicit complete Role Context 1.1 data", async () => {
    const fixture = await readFixture("v1-role-context.json");
    const legacy = RoleContextSchema.parse(fixture.value);
    const sharedContext = roleContextV1_1SharedFields(legacy);
    const mechanical = {
      schemaVersion: "1.1",
      ...sharedContext,
      mechanicalChecks: {
        gate: {
          status: "CLEAR",
          blockingCheckIds: [],
          summary: "No blocking Mechanical Check result.",
        },
        results: [],
        warnings: [],
      },
    };

    expect(RoleContextV1_1Schema.safeParse(mechanical).success).toBe(true);
    expect(
      RoleContextV1_1Schema.safeParse({
        ...mechanical,
        schemaVersion: undefined,
      }).success,
    ).toBe(false);

    const withoutProjection = {
      schemaVersion: "1.1",
      ...sharedContext,
    };
    expect(RoleContextV1_1Schema.safeParse(withoutProjection).success).toBe(
      false,
    );
  });

  it("accepts only legacy Role Context or the known explicit version", async () => {
    const fixture = await readFixture("v1-role-context.json");
    const legacy = RoleContextSchema.parse(fixture.value);
    const sharedContext = roleContextV1_1SharedFields(legacy);
    const mechanical = RoleContextV1_1Schema.parse({
      schemaVersion: "1.1",
      ...sharedContext,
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

    expect(StoredRoleContextSchema.safeParse(legacy).success).toBe(true);
    expect(StoredRoleContextSchema.safeParse(mechanical).success).toBe(true);
    expect(
      StoredRoleContextSchema.safeParse({
        ...mechanical,
        schemaVersion: "1.2",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown Bundle and Report versions", async () => {
    const bundleFixture = await readFixture("v1-review-bundle.json");
    const reportFixture = await readFixture("v1-review-report.json");
    const bundle = ReviewBundleSchema.parse(bundleFixture.value);
    const report = ReviewReportSchema.parse(reportFixture.value);

    expect(
      StoredReviewBundleSchema.safeParse({
        ...bundle,
        schemaVersion: "1.2",
      }).success,
    ).toBe(false);
    expect(
      StoredReviewReportSchema.safeParse({
        ...report,
        schemaVersion: "1.2",
      }).success,
    ).toBe(false);
  });

  it("accepts the exact V1.1 Bundle and Report versions", async () => {
    const bundleFixture = await readFixture("v1-review-bundle.json");
    const reportFixture = await readFixture("v1-review-report.json");
    const bundle = ReviewBundleSchema.parse(bundleFixture.value);
    const report = ReviewReportSchema.parse(reportFixture.value);
    const bundleV1_1 = ReviewBundleV1_1Schema.parse({
      ...bundle,
      schemaVersion: "1.1",
      mechanicalChecks: emptyMechanicalSnapshot,
    });
    const reportV1_1 = ReviewReportV1_1Schema.parse({
      ...report,
      schemaVersion: "1.1",
      mechanicalChecks: emptyMechanicalSnapshot,
      outcome: "REVIEW_COMPLETED",
    });

    expect(StoredReviewBundleSchema.safeParse(bundleV1_1).success).toBe(true);
    expect(StoredReviewReportSchema.safeParse(reportV1_1).success).toBe(true);
  });

  it("requires a Mechanical snapshot in Bundle 1.1", async () => {
    const bundleFixture = await readFixture("v1-review-bundle.json");
    const legacy = ReviewBundleSchema.parse(bundleFixture.value);

    expect(
      ReviewBundleV1_1Schema.safeParse({
        ...legacy,
        schemaVersion: "1.1",
      }).success,
    ).toBe(false);
  });

  it.each([...V1_SCHEMA_SHA256])(
    "keeps the committed V1 Schema %s byte-identical",
    async (fileName, expectedHash) => {
      const bytes = await readFile(join(process.cwd(), "schemas", fileName));
      const actualHash = createHash("sha256").update(bytes).digest("hex");

      expect(actualHash).toBe(expectedHash);
    },
  );
});
