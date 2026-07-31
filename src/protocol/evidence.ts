import { z } from "zod";

import {
  CodeLocationSchema,
  NonEmptyStringSchema,
  SchemaVersionSchema,
} from "./common.js";

export const MAX_EVIDENCE_TIMEOUT_SECONDS = 3_600;

const ProcessArgumentSchema = z
  .string()
  .refine((value) => !value.includes("\0"), "NUL bytes are not allowed");

export const EvidenceCommandDefinitionSchema = z
  .strictObject({
    id: NonEmptyStringSchema,
    command: NonEmptyStringSchema.refine(
      (value) => !value.includes("\0"),
      "NUL bytes are not allowed",
    ),
    args: z.array(ProcessArgumentSchema).readonly(),
    timeoutSeconds: z
      .number()
      .int()
      .positive()
      .max(MAX_EVIDENCE_TIMEOUT_SECONDS),
  })
  .readonly();

export const EvidenceCommandSchema = EvidenceCommandDefinitionSchema.unwrap()
  .extend({
    reviewId: NonEmptyStringSchema,
  })
  .readonly();

export const EvidenceConfigSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    evidenceCommands: z.array(EvidenceCommandDefinitionSchema).readonly(),
  })
  .readonly();

export const EvidenceTypeSchema = z.enum([
  "CODE_PATH",
  "POLICY",
  "COMMAND",
  "TEST",
  "STATIC_ANALYSIS",
  "HUMAN",
]);

export const EvidenceStatusSchema = z.enum([
  "PASS",
  "FAIL",
  "ERROR",
  "TIMEOUT",
]);

export const ProposedEvidenceSchema = z
  .strictObject({
    type: EvidenceTypeSchema,
    description: NonEmptyStringSchema,
    commandId: NonEmptyStringSchema.optional(),
    policyId: NonEmptyStringSchema.optional(),
    location: CodeLocationSchema.optional(),
  })
  .readonly();

export const EvidenceSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    evidenceId: NonEmptyStringSchema,
    reviewId: NonEmptyStringSchema,
    type: EvidenceTypeSchema,
    status: EvidenceStatusSchema,
    summary: NonEmptyStringSchema,
    source: NonEmptyStringSchema,
    commandId: NonEmptyStringSchema.optional(),
    exitCode: z.number().int().optional(),
    durationMs: z.number().int().nonnegative().optional(),
    stdout: z.string().optional(),
    stderr: z.string().optional(),
    outputTruncated: z.boolean(),
    locations: z.array(CodeLocationSchema).readonly(),
    relatedFindingIds: z.array(NonEmptyStringSchema).readonly(),
  })
  .readonly();

export type EvidenceType = z.infer<typeof EvidenceTypeSchema>;
export type EvidenceStatus = z.infer<typeof EvidenceStatusSchema>;
export type EvidenceCommandDefinition = z.infer<
  typeof EvidenceCommandDefinitionSchema
>;
export type EvidenceCommand = z.infer<typeof EvidenceCommandSchema>;
export type EvidenceConfig = z.infer<typeof EvidenceConfigSchema>;
export type ProposedEvidence = z.infer<typeof ProposedEvidenceSchema>;
export type Evidence = z.infer<typeof EvidenceSchema>;
