import { describe, expect, it } from "vitest";

import { associateMechanicalEvidence } from "../../../src/domain/mechanical-evidence-association.js";
import {
  FindingSchema,
  MechanicalDiagnosticSchema,
  type Finding,
  type MechanicalDiagnostic,
} from "../../../src/protocol/index.js";

function finding(
  commandId: string,
  path: string,
  line: number,
  endLine?: number,
): Finding {
  return FindingSchema.parse({
    schemaVersion: "1.0",
    findingId: `finding-${commandId}-${String(line)}`,
    reviewId: "review-mechanical-association",
    role: "correctness",
    severity: "HIGH",
    category: "correctness",
    title: "Mechanical evidence association fixture",
    claim: "A deterministic diagnostic supports this location.",
    locations: [
      {
        path,
        line,
        ...(endLine === undefined ? {} : { endLine }),
      },
    ],
    affectedPaths: [path],
    policyIds: [],
    proposedEvidence: [
      {
        type: "STATIC_ANALYSIS",
        description: "Use the matching Mechanical Check.",
        commandId,
      },
    ],
    confidence: 0.9,
    status: "PROPOSED",
  });
}

function diagnostic(
  commandId: string,
  path?: string,
  line = 1,
  endLine?: number,
  fingerprint = `sha256:${commandId}-${path ?? "global"}-${String(line)}`,
): MechanicalDiagnostic {
  return MechanicalDiagnosticSchema.parse({
    fingerprint,
    checkId: `${commandId}-check`,
    commandId,
    message: "Mechanical candidate observation.",
    locations:
      path === undefined
        ? []
        : [
            {
              path,
              line,
              ...(endLine === undefined ? {} : { endLine }),
            },
          ],
    sourceEvidenceId: `evidence-${commandId}`,
  });
}

describe("associateMechanicalEvidence", () => {
  it.each([
    {
      name: "same command, file, and overlapping ranges",
      finding: finding("lint", "src/example.ts", 8, 12),
      diagnostic: diagnostic("lint", "src/example.ts", 10, 14),
      supported: true,
    },
    {
      name: "inclusive boundary point intersection",
      finding: finding("lint", "src/example.ts", 8, 10),
      diagnostic: diagnostic("lint", "src/example.ts", 10),
      supported: true,
    },
    {
      name: "normalized repository-relative path equality",
      finding: finding("lint", "./src//example.ts", 10),
      diagnostic: diagnostic("lint", "src/example.ts", 10),
      supported: true,
    },
    {
      name: "same command and file without range overlap",
      finding: finding("lint", "src/example.ts", 1, 3),
      diagnostic: diagnostic("lint", "src/example.ts", 4, 6),
      supported: false,
    },
    {
      name: "same command on a different file",
      finding: finding("lint", "src/example.ts", 10),
      diagnostic: diagnostic("lint", "src/other.ts", 10),
      supported: false,
    },
    {
      name: "different command at the same location",
      finding: finding("lint", "src/example.ts", 10),
      diagnostic: diagnostic("typecheck", "src/example.ts", 10),
      supported: false,
    },
    {
      name: "global diagnostic with matching command",
      finding: finding("lint", "src/example.ts", 10),
      diagnostic: diagnostic("lint"),
      supported: false,
    },
    {
      name: "missing endLine is a single non-overlapping line",
      finding: finding("lint", "src/example.ts", 9),
      diagnostic: diagnostic("lint", "src/example.ts", 10, 12),
      supported: false,
    },
  ])(
    "handles $name",
    ({ finding: item, diagnostic: observation, supported }) => {
      const association = associateMechanicalEvidence(item, [observation]);

      expect(association).toEqual({
        findingId: item.findingId,
        diagnosticFingerprints: supported ? [observation.fingerprint] : [],
        evidenceIds: supported ? [observation.sourceEvidenceId] : [],
      });
    },
  );

  it("uses only the Finding primary location", () => {
    const item = FindingSchema.parse({
      ...finding("lint", "src/primary.ts", 3),
      locations: [
        { path: "src/primary.ts", line: 3 },
        { path: "src/secondary.ts", line: 7 },
      ],
    });

    expect(
      associateMechanicalEvidence(item, [
        diagnostic("lint", "src/secondary.ts", 7),
      ]),
    ).toEqual({
      findingId: item.findingId,
      diagnosticFingerprints: [],
      evidenceIds: [],
    });
  });

  it("never turns one global Diagnostic into command-wide support", () => {
    const global = diagnostic("test");
    const findings = [
      finding("test", "src/first.ts", 1),
      finding("test", "src/second.ts", 2),
    ];

    expect(
      findings.map((item) => associateMechanicalEvidence(item, [global])),
    ).toEqual(
      findings.map((item) => ({
        findingId: item.findingId,
        diagnosticFingerprints: [],
        evidenceIds: [],
      })),
    );
  });

  it("is deterministic, deduplicated, and does not mutate inputs", () => {
    const item = finding("lint", "src/example.ts", 10, 12);
    const observations = [
      diagnostic("lint", "src/example.ts", 12, undefined, "sha256:z"),
      diagnostic("lint", "src/example.ts", 10, undefined, "sha256:a"),
      diagnostic("lint", "src/example.ts", 10, undefined, "sha256:a"),
    ];
    const findingBefore = structuredClone(item);
    const diagnosticsBefore = structuredClone(observations);

    const forward = associateMechanicalEvidence(item, observations);
    const reversed = associateMechanicalEvidence(
      item,
      observations.toReversed(),
    );

    expect(forward).toEqual({
      findingId: item.findingId,
      diagnosticFingerprints: ["sha256:a", "sha256:z"],
      evidenceIds: ["evidence-lint"],
    });
    expect(reversed).toEqual(forward);
    expect(item).toEqual(findingBefore);
    expect(observations).toEqual(diagnosticsBefore);
  });
});
