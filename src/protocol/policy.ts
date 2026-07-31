import { z } from "zod";

import {
  NonEmptyStringSchema,
  RelativePathSchema,
  ReviewerRoleSchema,
  SchemaVersionSchema,
  SeveritySchema,
} from "./common.js";
import { EvidenceTypeSchema } from "./evidence.js";

export const PolicyScopeSchema = z
  .strictObject({
    globs: z.array(RelativePathSchema).min(1).readonly(),
  })
  .readonly();

export const ReviewPolicySchema = z
  .strictObject({
    id: NonEmptyStringSchema,
    title: NonEmptyStringSchema,
    categories: z.array(ReviewerRoleSchema).min(1).readonly(),
    severity: SeveritySchema,
    appliesTo: PolicyScopeSchema,
    invariant: NonEmptyStringSchema,
    safePath: NonEmptyStringSchema,
    requiredEvidence: z.array(EvidenceTypeSchema).readonly(),
  })
  .readonly();

export const PolicyBundleSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    rules: z.array(ReviewPolicySchema).readonly(),
  })
  .readonly();

export type PolicyScope = z.infer<typeof PolicyScopeSchema>;
export type ReviewPolicy = z.infer<typeof ReviewPolicySchema>;
export type PolicyBundle = z.infer<typeof PolicyBundleSchema>;
