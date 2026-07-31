import { z } from "zod";

import { NonEmptyStringSchema, ReviewerRoleSchema } from "./common.js";
import { MechanicalRoleProjectionSchema } from "./mechanical-check.js";
import { ReviewBundleV1Schema } from "./review-bundle.js";

export const RoleContextV1Schema = ReviewBundleV1Schema.unwrap()
  .pick({
    reviewId: true,
    snapshotHash: true,
    requestContext: true,
    changeSet: true,
    codeIntelligence: true,
    applicablePolicies: true,
    preflightEvidence: true,
    warnings: true,
    provenance: true,
  })
  .extend({
    role: ReviewerRoleSchema,
    instructions: NonEmptyStringSchema.array().min(1).readonly(),
    findingRequirements: NonEmptyStringSchema.array().min(1).readonly(),
  })
  .readonly();

export const RoleContextSchema = RoleContextV1Schema;

export const RoleContextV1_1Schema = RoleContextV1Schema.unwrap()
  .omit({ preflightEvidence: true })
  .extend({
    schemaVersion: z.literal("1.1"),
    mechanicalChecks: MechanicalRoleProjectionSchema,
  })
  .readonly();

export const StoredRoleContextSchema = z.union([
  RoleContextV1Schema,
  RoleContextV1_1Schema,
]);

export type RoleContextV1 = z.infer<typeof RoleContextV1Schema>;
export type RoleContext = RoleContextV1;
export type RoleContextV1_1 = z.infer<typeof RoleContextV1_1Schema>;
export type StoredRoleContext = z.infer<typeof StoredRoleContextSchema>;
