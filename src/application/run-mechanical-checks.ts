import type { FinalizedReview } from "./finalize-review.js";
import {
  MECHANICAL_CHECKS_EXECUTION_WARNING_CODE,
  MECHANICAL_CHECKS_EXECUTION_WARNING_MESSAGE,
} from "./initialize-check-pack.js";
import {
  computeMechanicalGate,
  summarizeMechanicalCheckExecution,
  type MechanicalCheckExecutionSummary,
} from "../domain/mechanical-check-result.js";
import {
  NonEmptyStringSchema,
  MechanicalRepositoryPathSchema,
  ReviewBundleV1_1Schema,
  ReviewRequestSchema,
  StoredReviewReportSchema,
  type MechanicalGate,
  type ReviewRequest,
  type StoredReviewBundle,
} from "../protocol/index.js";

interface PreparedReviewReference {
  readonly reviewId: string;
  readonly snapshotHash: string;
}

export interface RunMechanicalChecksInput {
  readonly repositoryRoot: unknown;
}

export interface RunMechanicalChecksDependencies {
  readonly prepareReview: (
    request: ReviewRequest,
    signal: AbortSignal,
  ) => Promise<PreparedReviewReference>;
  readonly getReviewBundle: (reviewId: string) => Promise<StoredReviewBundle>;
  readonly finalizeReview: (reviewId: string) => Promise<FinalizedReview>;
  readonly reportPath: (reviewId: string) => unknown;
}

export interface RunMechanicalChecksResult {
  readonly reviewId: string;
  readonly snapshotHash: string;
  readonly gate: MechanicalGate;
  readonly outcome: "REVIEW_COMPLETED" | "BLOCKED_BY_MECHANICAL_CHECKS";
  readonly reportPath: string;
  readonly counts: MechanicalCheckExecutionSummary;
  readonly warning: {
    readonly code: typeof MECHANICAL_CHECKS_EXECUTION_WARNING_CODE;
    readonly message: string;
  };
}

export async function runMechanicalChecks(
  input: RunMechanicalChecksInput,
  dependencies: RunMechanicalChecksDependencies,
  signal: AbortSignal,
): Promise<RunMechanicalChecksResult> {
  signal.throwIfAborted();
  const repositoryRoot = NonEmptyStringSchema.parse(input.repositoryRoot);
  const request = ReviewRequestSchema.parse({
    schemaVersion: "1.0",
    repositoryRoot,
    scope: { kind: "working-tree" },
    provider: "basic",
    acceptanceCriteria: [],
    issueReferences: [],
  });
  const prepared = await dependencies.prepareReview(request, signal);
  const bundle = await dependencies.getReviewBundle(prepared.reviewId);
  const mechanicalBundle = ReviewBundleV1_1Schema.safeParse(bundle);
  const gate = mechanicalBundle.success
    ? mechanicalBundle.data.mechanicalChecks.gate
    : computeMechanicalGate([], false);
  const counts = mechanicalBundle.success
    ? summarizeMechanicalCheckExecution(
        mechanicalBundle.data.mechanicalChecks.plan,
        mechanicalBundle.data.mechanicalChecks.results,
      )
    : summarizeMechanicalCheckExecution([], []);
  const finalized = await dependencies.finalizeReview(prepared.reviewId);
  const report = StoredReviewReportSchema.parse(finalized.report);
  const reportPath = MechanicalRepositoryPathSchema.parse(
    dependencies.reportPath(prepared.reviewId),
  );
  return Object.freeze({
    reviewId: prepared.reviewId,
    snapshotHash: prepared.snapshotHash,
    gate,
    outcome:
      report.schemaVersion === "1.1" ? report.outcome : "REVIEW_COMPLETED",
    reportPath,
    counts,
    warning: Object.freeze({
      code: MECHANICAL_CHECKS_EXECUTION_WARNING_CODE,
      message: MECHANICAL_CHECKS_EXECUTION_WARNING_MESSAGE,
    }),
  });
}
