import { z } from "zod";

import { ChangeSetSchema } from "./change-set.js";
import { CodeIntelligenceSnapshotSchema } from "./code-intelligence.js";
import {
  NonEmptyStringSchema,
  ReviewWarningSchema,
  SchemaVersionSchema,
} from "./common.js";
import { EvidenceSchema } from "./evidence.js";
import { MechanicalCheckSnapshotSchema } from "./mechanical-check.js";
import { ReviewPolicySchema } from "./policy.js";

export const RepositorySnapshotSchema = z
  .strictObject({
    vcs: z.literal("git"),
    name: NonEmptyStringSchema,
    baseCommit: NonEmptyStringSchema.optional(),
    headCommit: NonEmptyStringSchema.optional(),
  })
  .readonly();

export const RequestContextSchema = z
  .strictObject({
    requirement: NonEmptyStringSchema.optional(),
    acceptanceCriteria: z.array(NonEmptyStringSchema).readonly(),
    changeDescription: NonEmptyStringSchema.optional(),
    issueReferences: z.array(NonEmptyStringSchema).readonly(),
  })
  .readonly();

export const ReviewProvenanceSchema = z
  .strictObject({
    changeProvider: NonEmptyStringSchema,
    codeIntelligenceProvider: NonEmptyStringSchema,
    codeIntelligenceProviderVersion: NonEmptyStringSchema.optional(),
    codeIntelligenceRevision: NonEmptyStringSchema.optional(),
    policyContentHash: NonEmptyStringSchema,
    toolVersion: NonEmptyStringSchema,
  })
  .readonly();

export const ReviewBundleV1Schema = z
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
    preflightEvidence: z.array(EvidenceSchema).readonly(),
    warnings: z.array(ReviewWarningSchema).readonly(),
    provenance: ReviewProvenanceSchema,
  })
  .readonly();

export const ReviewBundleSchema = ReviewBundleV1Schema;

export const ReviewBundleV1_1Schema = ReviewBundleV1Schema.unwrap()
  .extend({
    schemaVersion: z.literal("1.1"),
    mechanicalChecks: MechanicalCheckSnapshotSchema,
  })
  .readonly();

export const StoredReviewBundleSchema = z.discriminatedUnion("schemaVersion", [
  ReviewBundleV1Schema,
  ReviewBundleV1_1Schema,
]);

export type RepositorySnapshot = z.infer<typeof RepositorySnapshotSchema>;
export type RequestContext = z.infer<typeof RequestContextSchema>;
export type ReviewProvenance = z.infer<typeof ReviewProvenanceSchema>;
export type ReviewBundleV1 = z.infer<typeof ReviewBundleV1Schema>;
export type ReviewBundle = ReviewBundleV1;
export type ReviewBundleV1_1 = z.infer<typeof ReviewBundleV1_1Schema>;
export type StoredReviewBundle = z.infer<typeof StoredReviewBundleSchema>;
