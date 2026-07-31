import { z } from "zod";

import {
  CodeLocationSchema,
  NonEmptyStringSchema,
  RelativePathSchema,
  ReviewerRoleSchema,
  SchemaVersionSchema,
  SeveritySchema,
} from "./common.js";
import { ProposedEvidenceSchema } from "./evidence.js";

export const FindingStatusSchema = z.enum([
  "PROPOSED",
  "SUPPORTED",
  "QUESTION",
  "DISMISSED",
  "FIXED",
  "VERIFIED",
]);

export const FindingSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    findingId: NonEmptyStringSchema,
    reviewId: NonEmptyStringSchema,
    role: ReviewerRoleSchema,
    severity: SeveritySchema,
    category: NonEmptyStringSchema,
    title: NonEmptyStringSchema,
    claim: NonEmptyStringSchema,
    locations: z.array(CodeLocationSchema).min(1).readonly(),
    affectedPaths: z.array(RelativePathSchema).readonly(),
    policyIds: z.array(NonEmptyStringSchema).readonly(),
    proposedEvidence: z.array(ProposedEvidenceSchema).readonly(),
    confidence: z.number().min(0).max(1),
    status: FindingStatusSchema,
  })
  .readonly();

export type FindingStatus = z.infer<typeof FindingStatusSchema>;
export type Finding = z.infer<typeof FindingSchema>;
