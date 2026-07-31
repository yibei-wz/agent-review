import { describe, expect, it } from "vitest";

import { DomainError } from "../../../src/domain/errors.js";
import { transitionFinding } from "../../../src/domain/finding-state.js";
import {
  FindingSchema,
  type Finding,
  type FindingStatus,
} from "../../../src/protocol/index.js";

const ALL_STATUSES: readonly FindingStatus[] = [
  "PROPOSED",
  "SUPPORTED",
  "QUESTION",
  "DISMISSED",
  "FIXED",
  "VERIFIED",
];

const ALLOWED_TRANSITIONS: readonly (readonly [
  FindingStatus,
  FindingStatus,
])[] = [
  ["PROPOSED", "SUPPORTED"],
  ["PROPOSED", "QUESTION"],
  ["PROPOSED", "DISMISSED"],
  ["QUESTION", "SUPPORTED"],
  ["QUESTION", "DISMISSED"],
  ["SUPPORTED", "FIXED"],
  ["SUPPORTED", "DISMISSED"],
  ["FIXED", "VERIFIED"],
  ["FIXED", "SUPPORTED"],
];

const allowedTransitionKeys = new Set(
  ALLOWED_TRANSITIONS.map(([current, target]) => `${current}->${target}`),
);

const ILLEGAL_TRANSITIONS: readonly (readonly [
  FindingStatus,
  FindingStatus,
])[] = ALL_STATUSES.flatMap((current) =>
  ALL_STATUSES.filter(
    (target) => !allowedTransitionKeys.has(`${current}->${target}`),
  ).map((target) => createTransitionCase(current, target)),
);

function createTransitionCase(
  current: FindingStatus,
  target: FindingStatus,
): readonly [FindingStatus, FindingStatus] {
  return [current, target];
}

function createFinding(status: FindingStatus): Finding {
  return FindingSchema.parse({
    schemaVersion: "1.0",
    findingId: "finding-1",
    reviewId: "review-1",
    role: "correctness",
    severity: "HIGH",
    category: "state-transition",
    title: "Finding state transition",
    claim: "The finding has a deterministic lifecycle.",
    locations: [{ path: "src/domain/finding-state.ts", line: 1 }],
    affectedPaths: ["src/domain/finding-state.ts"],
    policyIds: [],
    proposedEvidence: [],
    confidence: 0.8,
    status,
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

describe("transitionFinding", () => {
  it.each(ALLOWED_TRANSITIONS)(
    "allows %s -> %s without mutating the current finding",
    (currentStatus, targetStatus) => {
      const current = createFinding(currentStatus);
      const transitioned = transitionFinding(current, targetStatus);

      expect(transitioned).toEqual({ ...current, status: targetStatus });
      expect(transitioned.status).toBe(targetStatus);
      expect(transitioned.findingId).toBe(current.findingId);
      expect(current.status).toBe(currentStatus);
      expect(Object.isFrozen(transitioned)).toBe(true);
    },
  );

  it.each(ILLEGAL_TRANSITIONS)(
    "rejects %s -> %s with INVALID_FINDING_TRANSITION",
    (currentStatus, targetStatus) => {
      const error = captureError(() =>
        transitionFinding(createFinding(currentStatus), targetStatus),
      );

      expect(error).toBeInstanceOf(DomainError);
      if (!(error instanceof DomainError)) {
        throw new Error("Expected a DomainError");
      }
      expect(error.code).toBe("INVALID_FINDING_TRANSITION");
      expect(error.details).toEqual({
        currentStatus,
        targetStatus,
      });
    },
  );
});
