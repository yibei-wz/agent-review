import { z } from "zod";

import {
  FindingSchema,
  NonEmptyStringSchema,
  ReviewerRoleSchema,
  ReviewRequestSchema,
  ReviewWarningSchema,
  StoredReviewBundleSchema,
  StoredReviewReportSchema,
} from "../protocol/index.js";

export const PrepareReviewToolInputSchema = ReviewRequestSchema;

export const ReviewIdToolInputSchema = z.strictObject({
  reviewId: NonEmptyStringSchema,
});

export const GetRoleContextToolInputSchema = z.strictObject({
  reviewId: NonEmptyStringSchema,
  role: ReviewerRoleSchema,
});

export const SubmitFindingsToolInputSchema = z.strictObject({
  reviewId: NonEmptyStringSchema,
  snapshotHash: NonEmptyStringSchema,
  role: ReviewerRoleSchema,
  findings: z.array(FindingSchema).readonly(),
});

export const RunEvidenceChecksToolInputSchema = z.strictObject({
  reviewId: NonEmptyStringSchema,
  commandIds: z.array(NonEmptyStringSchema).readonly(),
});

export const PrepareReviewToolOutputSchema = z
  .strictObject({
    reviewId: NonEmptyStringSchema,
    snapshotHash: NonEmptyStringSchema,
    provider: NonEmptyStringSchema,
    warnings: z.array(ReviewWarningSchema).readonly(),
  })
  .readonly();

export const GetReviewBundleToolOutputSchema = StoredReviewBundleSchema;

export const FinalizedReviewToolOutputSchema = z
  .strictObject({
    report: StoredReviewReportSchema,
    markdown: z.string(),
  })
  .readonly();

export const GetReviewReportToolOutputSchema = FinalizedReviewToolOutputSchema;
