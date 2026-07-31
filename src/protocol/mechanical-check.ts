import { z } from "zod";

import {
  CheckApplicabilitySchema,
  CheckParserReferenceSchema,
  LanguageIdentifierSchema,
  MechanicalRepositoryPathSchema,
  PackSourceSchema,
  StableCheckIdentifierSchema,
} from "./check-pack.js";
import {
  CodeLocationSchema,
  NonEmptyStringSchema,
  ReviewerRoleSchema,
  ReviewWarningSchema,
} from "./common.js";

export const CheckResultStatusSchema = z.enum([
  "PASS",
  "FAIL",
  "SKIPPED",
  "UNAVAILABLE",
  "TIMEOUT",
  "ERROR",
]);

export const MechanicalReasonCodeSchema = NonEmptyStringSchema.regex(
  /^[A-Z][A-Z0-9_]*$/u,
  "Expected a stable upper-snake-case reason code",
);

export const MechanicalSourceReferenceSchema = z
  .strictObject({
    source: PackSourceSchema,
    packId: StableCheckIdentifierSchema,
    packVersion: NonEmptyStringSchema,
    contentHash: NonEmptyStringSchema,
    sourcePath: MechanicalRepositoryPathSchema.optional(),
  })
  .readonly();

export const MechanicalProvenanceSchema = z
  .strictObject({
    winningSource: MechanicalSourceReferenceSchema,
    fieldSources: z
      .record(NonEmptyStringSchema, MechanicalSourceReferenceSchema)
      .readonly(),
    replacedCheckIds: z.array(StableCheckIdentifierSchema).readonly(),
    deduplicatedCheckIds: z.array(StableCheckIdentifierSchema).readonly(),
  })
  .readonly();

const ResolvedCheckPlanEntryFields = {
  checkId: StableCheckIdentifierSchema,
  displayName: NonEmptyStringSchema,
  description: NonEmptyStringSchema.optional(),
  capability: StableCheckIdentifierSchema.optional(),
  language: LanguageIdentifierSchema,
  applicability: CheckApplicabilitySchema,
  commandId: NonEmptyStringSchema,
  roles: z.array(ReviewerRoleSchema).min(1).readonly(),
  parser: CheckParserReferenceSchema,
  replaces: z.array(StableCheckIdentifierSchema).readonly().optional(),
  applicable: z.boolean(),
  commandAvailable: z.boolean(),
  provenance: MechanicalProvenanceSchema,
};

export const ResolvedCheckPlanEntrySchema = z
  .discriminatedUnion("mode", [
    z.strictObject({
      ...ResolvedCheckPlanEntryFields,
      mode: z.literal("off"),
      required: z.literal(false),
    }),
    z.strictObject({
      ...ResolvedCheckPlanEntryFields,
      mode: z.literal("advisory"),
      required: z.boolean(),
    }),
    z.strictObject({
      ...ResolvedCheckPlanEntryFields,
      mode: z.literal("blocking"),
      required: z.boolean(),
    }),
  ])
  .readonly();

export const MechanicalCodeLocationSchema = CodeLocationSchema.unwrap()
  .extend({
    path: MechanicalRepositoryPathSchema,
  })
  .readonly();

export const MechanicalDiagnosticSchema = z
  .strictObject({
    fingerprint: NonEmptyStringSchema,
    checkId: StableCheckIdentifierSchema,
    commandId: NonEmptyStringSchema,
    message: NonEmptyStringSchema,
    ruleId: NonEmptyStringSchema.optional(),
    locations: z.array(MechanicalCodeLocationSchema).readonly(),
    sourceEvidenceId: NonEmptyStringSchema,
  })
  .readonly();

export const MechanicalExecutionObservationSchema = z
  .strictObject({
    status: z.enum(["PASS", "FAIL", "ERROR"]),
    reasonCode: MechanicalReasonCodeSchema,
    summary: NonEmptyStringSchema,
    diagnostics: z.array(MechanicalDiagnosticSchema).readonly(),
  })
  .readonly();

const MechanicalCheckResultFields = {
  checkId: StableCheckIdentifierSchema,
  commandId: NonEmptyStringSchema,
  applicable: z.boolean(),
  roles: z.array(ReviewerRoleSchema).min(1).readonly(),
  status: CheckResultStatusSchema,
  reasonCode: MechanicalReasonCodeSchema,
  summary: NonEmptyStringSchema,
  parser: CheckParserReferenceSchema,
  diagnostics: z.array(MechanicalDiagnosticSchema).readonly(),
  evidenceIds: z.array(NonEmptyStringSchema).readonly(),
  provenance: MechanicalProvenanceSchema,
};

export const MechanicalCheckResultSchema = z
  .discriminatedUnion("mode", [
    z.strictObject({
      ...MechanicalCheckResultFields,
      mode: z.literal("off"),
      required: z.literal(false),
    }),
    z.strictObject({
      ...MechanicalCheckResultFields,
      mode: z.literal("advisory"),
      required: z.boolean(),
    }),
    z.strictObject({
      ...MechanicalCheckResultFields,
      mode: z.literal("blocking"),
      required: z.boolean(),
    }),
  ])
  .readonly();

export const MechanicalGateStatusSchema = z.enum([
  "NOT_RUN",
  "CLEAR",
  "BLOCKED",
]);

export const MechanicalGateSchema = z
  .strictObject({
    status: MechanicalGateStatusSchema,
    blockingCheckIds: z.array(StableCheckIdentifierSchema).readonly(),
    summary: NonEmptyStringSchema,
  })
  .readonly();

export const TrustedExecutionConfigContentHashSchema = z
  .strictObject({
    path: MechanicalRepositoryPathSchema,
    contentHash: NonEmptyStringSchema,
  })
  .readonly();

export const TrustedExecutionConfigProvenanceSchema = z
  .strictObject({
    commit: NonEmptyStringSchema,
    baselineRule: z.enum([
      "branch-base",
      "commit-parent",
      "working-tree-head",
      "staged-head",
    ]),
    contentHashes: z.array(TrustedExecutionConfigContentHashSchema).readonly(),
  })
  .readonly();

export const MechanicalCheckSnapshotSchema = z
  .strictObject({
    schemaVersion: z.literal("1.0"),
    plan: z.array(ResolvedCheckPlanEntrySchema).readonly(),
    results: z.array(MechanicalCheckResultSchema).readonly(),
    gate: MechanicalGateSchema,
    trustedExecutionConfig: TrustedExecutionConfigProvenanceSchema,
    candidateConfigWarnings: z.array(ReviewWarningSchema).readonly(),
    warnings: z.array(ReviewWarningSchema).readonly(),
  })
  .readonly();

export const MechanicalRoleProjectionSchema = z
  .strictObject({
    gate: MechanicalGateSchema,
    results: z.array(MechanicalCheckResultSchema).readonly(),
    warnings: z.array(ReviewWarningSchema).readonly(),
  })
  .readonly();

export const ReviewOutcomeSchema = z.enum([
  "REVIEW_COMPLETED",
  "BLOCKED_BY_MECHANICAL_CHECKS",
]);

export type CheckResultStatus = z.infer<typeof CheckResultStatusSchema>;
export type MechanicalSourceReference = z.infer<
  typeof MechanicalSourceReferenceSchema
>;
export type MechanicalProvenance = z.infer<typeof MechanicalProvenanceSchema>;
export type ResolvedCheckPlanEntry = z.infer<
  typeof ResolvedCheckPlanEntrySchema
>;
export type MechanicalDiagnostic = z.infer<typeof MechanicalDiagnosticSchema>;
export type MechanicalExecutionObservation = z.infer<
  typeof MechanicalExecutionObservationSchema
>;
export type MechanicalCheckResult = z.infer<typeof MechanicalCheckResultSchema>;
export type MechanicalGate = z.infer<typeof MechanicalGateSchema>;
export type MechanicalCheckSnapshot = z.infer<
  typeof MechanicalCheckSnapshotSchema
>;
export type MechanicalRoleProjection = z.infer<
  typeof MechanicalRoleProjectionSchema
>;
export type ReviewOutcome = z.infer<typeof ReviewOutcomeSchema>;
