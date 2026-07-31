import { z } from "zod";

import {
  NonEmptyStringSchema,
  RelativePathSchema,
  ReviewWarningSchema,
  SchemaVersionSchema,
} from "./common.js";
import { ChangeScopeSchema } from "./review-request.js";

export const ChangedFileStatusSchema = z.enum([
  "added",
  "modified",
  "deleted",
  "renamed",
  "copied",
  "type-changed",
  "unmerged",
  "untracked",
]);

export const ChangedFileSchema = z
  .strictObject({
    path: RelativePathSchema,
    status: ChangedFileStatusSchema,
    oldPath: RelativePathSchema.optional(),
    binary: z.boolean(),
    patch: z.string().optional(),
    patchTruncated: z.boolean(),
  })
  .readonly();

export const ChangeSetSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    scope: ChangeScopeSchema,
    baseCommit: NonEmptyStringSchema.optional(),
    headCommit: NonEmptyStringSchema.optional(),
    workingTreeFingerprint: NonEmptyStringSchema,
    files: z.array(ChangedFileSchema).readonly(),
    warnings: z.array(ReviewWarningSchema).readonly(),
  })
  .readonly();

export type ChangedFileStatus = z.infer<typeof ChangedFileStatusSchema>;
export type ChangedFile = z.infer<typeof ChangedFileSchema>;
export type ChangeSet = z.infer<typeof ChangeSetSchema>;
