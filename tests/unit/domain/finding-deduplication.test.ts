import { describe, expect, it } from "vitest";

import { deduplicateFindings } from "../../../src/domain/finding-deduplication.js";
import { DomainError } from "../../../src/domain/errors.js";
import {
  FindingSchema,
  type CodeLocation,
  type Finding,
  type ProposedEvidence,
  type ReviewerRole,
  type Severity,
} from "../../../src/protocol/index.js";

interface FindingOptions {
  readonly findingId: string;
  readonly role?: ReviewerRole;
  readonly severity?: Severity;
  readonly confidence?: number;
  readonly claim?: string;
  readonly path?: string;
  readonly line?: number;
  readonly locations?: readonly CodeLocation[];
  readonly policyIds?: readonly string[];
  readonly proposedEvidence?: readonly ProposedEvidence[];
}

interface SeverityPair {
  readonly lower: Severity;
  readonly higher: Severity;
}

const testEvidence = {
  type: "TEST",
  description: "Run the regression test.",
  commandId: "test:unit",
} satisfies ProposedEvidence;

const codePathEvidence = {
  type: "CODE_PATH",
  description: "Inspect the failing branch.",
  location: { path: "src/service.ts", line: 20 },
} satisfies ProposedEvidence;

const alternateTestEvidence = {
  type: "TEST",
  description: "Run the integration test.",
  commandId: "test:integration",
} satisfies ProposedEvidence;

const ADJACENT_SEVERITIES: readonly SeverityPair[] = [
  { lower: "LOW", higher: "MEDIUM" },
  { lower: "MEDIUM", higher: "HIGH" },
  { lower: "HIGH", higher: "CRITICAL" },
];

function createFinding(options: FindingOptions): Finding {
  const path = options.path ?? "src/service.ts";
  const locations = options.locations ?? [{ path, line: options.line ?? 20 }];

  return FindingSchema.parse({
    schemaVersion: "1.0",
    findingId: options.findingId,
    reviewId: "review-1",
    role: options.role ?? "correctness",
    severity: options.severity ?? "MEDIUM",
    category: "correctness",
    title: `Finding ${options.findingId}`,
    claim: options.claim ?? "The service accepts an invalid state.",
    locations,
    affectedPaths: [...new Set(locations.map((location) => location.path))],
    policyIds: options.policyIds ?? [],
    proposedEvidence: options.proposedEvidence ?? [],
    confidence: options.confidence ?? 0.7,
    status: "PROPOSED",
  });
}

function captureError(operation: () => unknown): unknown {
  try {
    operation();
  } catch (error) {
    return error;
  }

  throw new Error("Expected operation to throw");
}

describe("deduplicateFindings", () => {
  it("normalizes duplicate keys, keeps higher severity, and merges unique context", () => {
    const first = createFinding({
      findingId: "finding-low",
      severity: "LOW",
      confidence: 0.95,
      claim: "  Missing   null guard  ",
      path: "./src/service.ts",
      policyIds: ["POLICY-1"],
      proposedEvidence: [testEvidence],
    });
    const second = createFinding({
      findingId: "finding-high",
      severity: "HIGH",
      confidence: 0.4,
      claim: "missing null GUARD",
      path: "src/service.ts",
      policyIds: ["POLICY-1", "POLICY-2"],
      proposedEvidence: [
        { ...testEvidence },
        alternateTestEvidence,
        codePathEvidence,
      ],
    });

    const result = deduplicateFindings([first, second]);

    expect(result).toHaveLength(1);
    expect(result[0]?.findingId).toBe("finding-high");
    expect(result[0]?.policyIds).toEqual(["POLICY-1", "POLICY-2"]);
    expect(result[0]?.proposedEvidence).toEqual([
      testEvidence,
      alternateTestEvidence,
      codePathEvidence,
    ]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0]?.policyIds)).toBe(true);
    expect(first.policyIds).toEqual(["POLICY-1"]);
    expect(second.policyIds).toEqual(["POLICY-1", "POLICY-2"]);
  });

  it("keeps higher confidence when duplicate severities are equal", () => {
    const lowerConfidence = createFinding({
      findingId: "finding-lower-confidence",
      severity: "HIGH",
      confidence: 0.4,
    });
    const higherConfidence = createFinding({
      findingId: "finding-higher-confidence",
      severity: "HIGH",
      confidence: 0.9,
    });

    expect(
      deduplicateFindings([lowerConfidence, higherConfidence])[0]?.findingId,
    ).toBe("finding-higher-confidence");
    expect(
      deduplicateFindings([higherConfidence, lowerConfidence])[0]?.findingId,
    ).toBe("finding-higher-confidence");
  });

  it.each(ADJACENT_SEVERITIES)(
    "keeps $higher over $lower regardless of confidence or input order",
    ({ lower, higher }) => {
      const lowerSeverity = createFinding({
        findingId: `finding-${lower.toLowerCase()}`,
        severity: lower,
        confidence: 0.99,
      });
      const higherSeverity = createFinding({
        findingId: `finding-${higher.toLowerCase()}`,
        severity: higher,
        confidence: 0.01,
      });

      expect(
        deduplicateFindings([lowerSeverity, higherSeverity])[0]?.findingId,
      ).toBe(higherSeverity.findingId);
      expect(
        deduplicateFindings([higherSeverity, lowerSeverity])[0]?.findingId,
      ).toBe(higherSeverity.findingId);
    },
  );

  it("keeps the first finding when severity and confidence tie", () => {
    const first = createFinding({
      findingId: "finding-first-tie",
      severity: "HIGH",
      confidence: 0.8,
    });
    const second = createFinding({
      findingId: "finding-second-tie",
      severity: "HIGH",
      confidence: 0.8,
    });

    expect(deduplicateFindings([first, second])[0]?.findingId).toBe(
      "finding-first-tie",
    );
  });

  it("preserves input order for distinct finding keys", () => {
    const first = createFinding({ findingId: "finding-first" });
    const second = createFinding({
      findingId: "finding-second",
      line: 21,
    });
    const third = createFinding({
      findingId: "finding-third",
      path: "src/other.ts",
    });

    expect(
      deduplicateFindings([first, second, third]).map(
        (finding) => finding.findingId,
      ),
    ).toEqual(["finding-first", "finding-second", "finding-third"]);
  });

  it("merges equal claims across reviewer roles and preserves role provenance", () => {
    const correctness = createFinding({
      findingId: "finding-correctness",
      role: "correctness",
      severity: "HIGH",
    });
    const security = createFinding({
      findingId: "finding-security",
      role: "security",
      severity: "MEDIUM",
    });

    const result = deduplicateFindings([correctness, security]);

    expect(result).toHaveLength(1);
    expect(result[0]?.findingId).toBe("finding-correctness");
    expect(result[0]?.proposedEvidence).toContainEqual({
      type: "CODE_PATH",
      description: "Finding also proposed by reviewer role: security.",
      location: { path: "src/service.ts", line: 20 },
    });
  });

  it("uses only the first location when identifying duplicates", () => {
    const first = createFinding({
      findingId: "finding-first-locations",
      locations: [
        { path: "src/primary.ts", line: 10 },
        { path: "src/secondary-a.ts", line: 20 },
      ],
    });
    const samePrimary = createFinding({
      findingId: "finding-same-primary",
      locations: [
        { path: "src/primary.ts", line: 10 },
        { path: "src/secondary-b.ts", line: 30 },
      ],
    });
    const differentPrimary = createFinding({
      findingId: "finding-different-primary",
      locations: [
        { path: "src/different.ts", line: 10 },
        { path: "src/primary.ts", line: 10 },
      ],
    });

    expect(deduplicateFindings([first, samePrimary])).toHaveLength(1);
    expect(deduplicateFindings([first, differentPrimary])).toHaveLength(2);
  });

  it("keeps findings with different primary location end lines distinct", () => {
    const shorterRange = createFinding({
      findingId: "finding-shorter-range",
      locations: [{ path: "src/range.ts", line: 10, endLine: 12 }],
    });
    const longerRange = createFinding({
      findingId: "finding-longer-range",
      locations: [{ path: "src/range.ts", line: 10, endLine: 40 }],
    });

    expect(deduplicateFindings([shorterRange, longerRange])).toHaveLength(2);
  });

  it("rejects a structurally invalid finding without a primary location", () => {
    const valid = createFinding({ findingId: "finding-invalid" });
    const invalid: Finding = { ...valid, locations: [] };
    const error = captureError(() => deduplicateFindings([invalid]));

    expect(error).toBeInstanceOf(DomainError);
    if (!(error instanceof DomainError)) {
      throw new Error("Expected a DomainError");
    }
    expect(error.code).toBe("INVALID_FINDING");
    expect(error.details).toEqual({ findingId: "finding-invalid" });
  });
});
