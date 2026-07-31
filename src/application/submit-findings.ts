import { deduplicateFindings } from "../domain/finding-deduplication.js";
import { DomainError } from "../domain/errors.js";
import {
  FindingSchema,
  ReviewerRoleSchema,
  ReviewBundleSchema,
  StoredReviewBundleSchema,
  type Finding,
} from "../protocol/index.js";

const SubmitFindingsInputSchema = ReviewBundleSchema.unwrap()
  .pick({ reviewId: true, snapshotHash: true })
  .extend({
    role: ReviewerRoleSchema,
    findings: FindingSchema.array().readonly(),
  })
  .readonly();

const SubmitFindingsResultSchema = ReviewBundleSchema.unwrap()
  .pick({ reviewId: true, snapshotHash: true })
  .extend({
    findings: FindingSchema.array().readonly(),
  })
  .readonly();

export type SubmitFindingsInput = ReturnType<
  typeof SubmitFindingsInputSchema.parse
>;
export type SubmitFindingsResult = ReturnType<
  typeof SubmitFindingsResultSchema.parse
>;

export interface FindingSubmissionStore {
  getBundle(reviewId: string): Promise<unknown>;
  getFindings(reviewId: string): Promise<readonly Finding[]>;
  saveFindings(reviewId: string, findings: readonly Finding[]): Promise<void>;
}

function parseInput(input: SubmitFindingsInput): SubmitFindingsInput {
  const result = SubmitFindingsInputSchema.safeParse(input);

  if (!result.success) {
    const issue = result.error.issues.at(0);
    throw new DomainError(
      "INVALID_FINDING",
      "Finding submission failed schema validation",
      issue === undefined
        ? {}
        : {
            path: issue.path.map(String).join("."),
            reason: issue.message,
          },
    );
  }

  return result.data;
}

function validateSubmissionOwnership(input: SubmitFindingsInput): void {
  const findingIds = new Set<string>();

  for (const finding of input.findings) {
    if (finding.reviewId !== input.reviewId) {
      throw new DomainError(
        "INVALID_FINDING",
        "A submitted finding must belong to the declared review",
        {
          findingId: finding.findingId,
          expectedReviewId: input.reviewId,
          receivedReviewId: finding.reviewId,
        },
      );
    }

    if (finding.role !== input.role) {
      throw new DomainError(
        "INVALID_FINDING",
        "A submitted finding must match the declared reviewer role",
        {
          findingId: finding.findingId,
          expectedRole: input.role,
          receivedRole: finding.role,
        },
      );
    }

    if (finding.status !== "PROPOSED" && finding.status !== "QUESTION") {
      throw new DomainError(
        "INVALID_FINDING",
        "A reviewer may submit only PROPOSED or QUESTION findings",
        { findingId: finding.findingId, status: finding.status },
      );
    }

    if (findingIds.has(finding.findingId)) {
      throw new DomainError(
        "INVALID_FINDING",
        "A finding ID may appear only once in a submission",
        { findingId: finding.findingId },
      );
    }

    findingIds.add(finding.findingId);
  }
}

function rejectStoredIdCollisions(
  submittedFindings: SubmitFindingsInput["findings"],
  storedFindingIds: ReadonlySet<string>,
): void {
  for (const finding of submittedFindings) {
    if (storedFindingIds.has(finding.findingId)) {
      throw new DomainError(
        "INVALID_FINDING",
        "A submitted finding ID already exists in the review ledger",
        { findingId: finding.findingId },
      );
    }
  }
}

export async function submitFindings(
  input: SubmitFindingsInput,
  store: FindingSubmissionStore,
): Promise<SubmitFindingsResult> {
  const validatedInput = parseInput(input);
  validateSubmissionOwnership(validatedInput);

  const bundle = StoredReviewBundleSchema.parse(
    await store.getBundle(validatedInput.reviewId),
  );

  if (validatedInput.snapshotHash !== bundle.snapshotHash) {
    throw new DomainError(
      "SNAPSHOT_MISMATCH",
      "Finding submission targets a stale review snapshot",
      {
        expectedSnapshotHash: bundle.snapshotHash,
        receivedSnapshotHash: validatedInput.snapshotHash,
      },
    );
  }

  const storedFindings = await store.getFindings(validatedInput.reviewId);
  rejectStoredIdCollisions(
    validatedInput.findings,
    new Set(storedFindings.map((finding) => finding.findingId)),
  );

  const findings = deduplicateFindings([
    ...storedFindings,
    ...validatedInput.findings,
  ]);
  await store.saveFindings(validatedInput.reviewId, findings);

  return SubmitFindingsResultSchema.parse({
    reviewId: validatedInput.reviewId,
    snapshotHash: bundle.snapshotHash,
    findings,
  });
}
