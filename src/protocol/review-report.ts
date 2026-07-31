import { z } from "zod";

import { ChangeSetSchema } from "./change-set.js";
import { CodeIntelligenceSnapshotSchema } from "./code-intelligence.js";
import {
  NonEmptyStringSchema,
  ReviewWarningSchema,
  SchemaVersionSchema,
} from "./common.js";
import { EvidenceSchema } from "./evidence.js";
import { FindingSchema } from "./finding.js";
import {
  MechanicalCheckSnapshotSchema,
  ReviewOutcomeSchema,
} from "./mechanical-check.js";
import { ReviewPolicySchema } from "./policy.js";
import {
  RepositorySnapshotSchema,
  RequestContextSchema,
  ReviewProvenanceSchema,
} from "./review-bundle.js";

export const ReviewReportV1Schema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    reviewId: NonEmptyStringSchema,
    createdAt: z.iso.datetime(),
    snapshotHash: NonEmptyStringSchema,
    repository: RepositorySnapshotSchema,
    requestContext: RequestContextSchema,
    changeSet: ChangeSetSchema,
    codeIntelligence: CodeIntelligenceSnapshotSchema,
    applicablePolicies: z.array(ReviewPolicySchema).readonly(),
    findings: z.array(FindingSchema).readonly(),
    unverifiedQuestions: z.array(FindingSchema).readonly(),
    evidence: z.array(EvidenceSchema).readonly(),
    warnings: z.array(ReviewWarningSchema).readonly(),
    provenance: ReviewProvenanceSchema,
    conclusion: NonEmptyStringSchema,
  })
  .readonly();

export const ReviewReportSchema = ReviewReportV1Schema;

export const ReviewReportV1_1Schema = ReviewReportV1Schema.unwrap()
  .extend({
    schemaVersion: z.literal("1.1"),
    mechanicalChecks: MechanicalCheckSnapshotSchema,
    outcome: ReviewOutcomeSchema,
  })
  .readonly();

export const StoredReviewReportSchema = z.discriminatedUnion("schemaVersion", [
  ReviewReportV1Schema,
  ReviewReportV1_1Schema,
]);

export type ReviewReportV1 = z.infer<typeof ReviewReportV1Schema>;
export type ReviewReport = ReviewReportV1;
export type ReviewReportV1_1 = z.infer<typeof ReviewReportV1_1Schema>;
export type StoredReviewReport = z.infer<typeof StoredReviewReportSchema>;
