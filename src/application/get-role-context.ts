import {
  ReviewerRoleSchema,
  RoleContextV1Schema,
  RoleContextV1_1Schema,
  StoredReviewBundleSchema,
  type ReviewerRole,
  type ReviewWarning,
  type StoredRoleContext,
} from "../protocol/index.js";
import { computeMechanicalGate } from "../domain/mechanical-check-result.js";

const ROLE_INSTRUCTIONS = {
  correctness: [
    "Check behavior regressions, boundary conditions, state transitions, concurrency, idempotency, error handling, and API contracts.",
    "Tie every claim to an explicit acceptance criterion, invariant, or directly observable failure.",
  ],
  security: [
    "Treat paths, commands, configuration, reviewer submissions, and other external values as untrusted input.",
    "Check authorization, data leakage, injection, secrets, and unsafe path or process handling within the stated threat model.",
  ],
  architecture: [
    "Check dependency direction, cross-layer calls, provider leakage, coupling, and protocol compatibility.",
    "Keep findings within the approved V1 boundaries and identify architecture decisions without inventing new scope.",
  ],
  test: [
    "Prioritize acceptance criteria and related tests before broader coverage suggestions.",
    "Check negative paths, regression coverage, critical affected paths, and tests that only mirror implementation details.",
  ],
} satisfies Readonly<Record<ReviewerRole, readonly string[]>>;

const FINDING_REQUIREMENTS = [
  "Submit one falsifiable claim per finding.",
  "Include at least one precise repository-relative location.",
  "Use only PROPOSED or QUESTION status.",
  "Set confidence between 0 and 1.",
  "Reference an applicable policy when the claim depends on that policy.",
  "Propose evidence; do not claim an unexecuted check passed.",
] as const;

export type { RoleContext } from "../protocol/index.js";

export interface RoleContextStore {
  getBundle(reviewId: string): Promise<unknown>;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareWarnings(left: ReviewWarning, right: ReviewWarning): number {
  return (
    compareText(left.code, right.code) ||
    compareText(left.message, right.message) ||
    compareText(
      JSON.stringify(left.details ?? {}),
      JSON.stringify(right.details ?? {}),
    )
  );
}

export async function getRoleContext(
  reviewId: string,
  role: ReviewerRole,
  store: RoleContextStore,
): Promise<StoredRoleContext> {
  const validatedRole = ReviewerRoleSchema.parse(role);
  const bundle = StoredReviewBundleSchema.parse(
    await store.getBundle(reviewId),
  );
  const applicablePolicies = bundle.applicablePolicies.filter((policy) =>
    policy.categories.includes(validatedRole),
  );
  const sharedContext = {
    reviewId: bundle.reviewId,
    role: validatedRole,
    snapshotHash: bundle.snapshotHash,
    requestContext: bundle.requestContext,
    changeSet: bundle.changeSet,
    codeIntelligence: bundle.codeIntelligence,
    applicablePolicies,
    warnings: bundle.warnings,
    provenance: bundle.provenance,
    instructions: ROLE_INSTRUCTIONS[validatedRole],
    findingRequirements: FINDING_REQUIREMENTS,
  };

  if (bundle.schemaVersion === "1.0") {
    return RoleContextV1Schema.parse({
      ...sharedContext,
      preflightEvidence: bundle.preflightEvidence,
    });
  }

  const resultByCheckId = new Map(
    bundle.mechanicalChecks.results.map((result) => [result.checkId, result]),
  );
  const roleResults = bundle.mechanicalChecks.plan.flatMap((entry) => {
    if (!entry.roles.includes(validatedRole)) {
      return [];
    }
    const result = resultByCheckId.get(entry.checkId);
    return result === undefined ? [] : [result];
  });
  const mechanicalWarnings = [
    ...bundle.mechanicalChecks.candidateConfigWarnings,
    ...bundle.mechanicalChecks.warnings,
  ].toSorted(compareWarnings);

  return RoleContextV1_1Schema.parse({
    schemaVersion: "1.1",
    ...sharedContext,
    mechanicalChecks: {
      gate: computeMechanicalGate(roleResults, true),
      results: roleResults,
      warnings: mechanicalWarnings,
    },
  });
}
