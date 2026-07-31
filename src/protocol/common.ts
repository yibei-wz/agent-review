import { z } from "zod";

export const SchemaVersionSchema = z.literal("1.0");

export const ReviewerRoleSchema = z.enum([
  "correctness",
  "security",
  "architecture",
  "test",
]);

export const SeveritySchema = z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);

export const NonEmptyStringSchema = z.string().min(1).regex(/\S/u);

const RELATIVE_PATH_PATTERN =
  /^(?!\/)(?![A-Za-z]:[\\/])(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\\).+$/;

export const RelativePathSchema = z
  .string()
  .min(1)
  .regex(
    RELATIVE_PATH_PATTERN,
    "Expected a repository-relative POSIX path without '..' segments",
  );

export const CodeLocationSchema = z
  .strictObject({
    path: RelativePathSchema,
    line: z.number().int().positive(),
    endLine: z.number().int().positive().optional(),
  })
  .readonly();

export const ReviewWarningSchema = z
  .strictObject({
    code: NonEmptyStringSchema,
    message: NonEmptyStringSchema,
    details: z.record(z.string(), z.string()).readonly().optional(),
  })
  .readonly();

export type SchemaVersion = z.infer<typeof SchemaVersionSchema>;
export type ReviewerRole = z.infer<typeof ReviewerRoleSchema>;
export type Severity = z.infer<typeof SeveritySchema>;
export type RelativePath = z.infer<typeof RelativePathSchema>;
export type CodeLocation = z.infer<typeof CodeLocationSchema>;
export type ReviewWarning = z.infer<typeof ReviewWarningSchema>;
