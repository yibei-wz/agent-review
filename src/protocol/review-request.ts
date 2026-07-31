import { z } from "zod";

import { NonEmptyStringSchema, SchemaVersionSchema } from "./common.js";

export const ChangeScopeSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("working-tree") }),
    z.strictObject({ kind: z.literal("staged") }),
    z.strictObject({
      kind: z.literal("branch"),
      baseRef: NonEmptyStringSchema,
    }),
    z.strictObject({
      kind: z.literal("commit"),
      commit: NonEmptyStringSchema,
    }),
  ])
  .readonly();

export const ReviewRequestSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    repositoryRoot: NonEmptyStringSchema,
    scope: ChangeScopeSchema,
    provider: z.enum(["auto", "crg", "basic"]),
    requirement: NonEmptyStringSchema.optional(),
    acceptanceCriteria: z.array(NonEmptyStringSchema).readonly(),
    changeDescription: NonEmptyStringSchema.optional(),
    issueReferences: z.array(NonEmptyStringSchema).readonly(),
  })
  .readonly();

export type ChangeScope = z.infer<typeof ChangeScopeSchema>;
export type ReviewRequest = z.infer<typeof ReviewRequestSchema>;
