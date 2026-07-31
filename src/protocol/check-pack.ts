import { z } from "zod";

import { NonEmptyStringSchema, ReviewerRoleSchema } from "./common.js";

const STABLE_IDENTIFIER_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u;
const LANGUAGE_IDENTIFIER_PATTERN = /^[a-z][a-z0-9+._-]*$/u;
const MECHANICAL_REPOSITORY_PATH_PATTERN =
  /^(?!\/)(?![A-Za-z]:[\\/])(?![A-Za-z][A-Za-z0-9+.-]*:\/\/)(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\\).+$/u;

export const StableCheckIdentifierSchema = NonEmptyStringSchema.regex(
  STABLE_IDENTIFIER_PATTERN,
  "Expected a normalized, path-independent identifier",
);

export const LanguageIdentifierSchema = NonEmptyStringSchema.regex(
  LANGUAGE_IDENTIFIER_PATTERN,
  "Expected a normalized language identifier",
);

export const CheckModeSchema = z.enum(["off", "advisory", "blocking"]);

export const PackSourceSchema = z.enum([
  "BUILTIN",
  "REPOSITORY_NATIVE",
  "TEAM",
]);

export const MechanicalRepositoryPathSchema = z
  .string()
  .min(1)
  .regex(
    MECHANICAL_REPOSITORY_PATH_PATTERN,
    "Expected a repository-relative POSIX path without '..' segments or a remote URI",
  );

export const CheckApplicabilitySchema = z
  .strictObject({
    scope: z.enum(["changed-files", "whole-repository"]),
    globs: z.array(MechanicalRepositoryPathSchema).min(1).readonly(),
    requiresFiles: z
      .array(MechanicalRepositoryPathSchema)
      .readonly()
      .optional(),
  })
  .readonly();

export const CheckParserReferenceSchema = z
  .strictObject({
    id: StableCheckIdentifierSchema,
    outputFiles: z.array(MechanicalRepositoryPathSchema).readonly().optional(),
  })
  .readonly();

const CheckDefinitionFields = {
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
};

export const CheckDefinitionSchema = z
  .discriminatedUnion("mode", [
    z.strictObject({
      ...CheckDefinitionFields,
      mode: z.literal("off"),
      required: z.literal(false),
    }),
    z.strictObject({
      ...CheckDefinitionFields,
      mode: z.literal("advisory"),
      required: z.boolean(),
    }),
    z.strictObject({
      ...CheckDefinitionFields,
      mode: z.literal("blocking"),
      required: z.boolean(),
    }),
  ])
  .readonly();

export const CheckPackSchema = z
  .strictObject({
    schemaVersion: z.literal("1.0"),
    packId: StableCheckIdentifierSchema,
    displayName: NonEmptyStringSchema,
    packVersion: NonEmptyStringSchema,
    languages: z.array(LanguageIdentifierSchema).min(1).readonly(),
    checks: z.array(CheckDefinitionSchema).min(1).readonly(),
  })
  .superRefine((pack, context) => {
    const seen = new Set<string>();
    for (const check of pack.checks) {
      if (seen.has(check.checkId)) {
        context.addIssue({
          code: "custom",
          path: ["checks"],
          message: `Duplicate checkId: ${check.checkId}`,
        });
      }
      seen.add(check.checkId);
    }
  })
  .readonly();

export const BuiltinCheckPackReferenceSchema = z
  .strictObject({
    source: z.literal("builtin"),
    id: StableCheckIdentifierSchema,
  })
  .readonly();

export const LocalCheckPackReferenceSchema = z
  .strictObject({
    source: z.literal("path"),
    path: MechanicalRepositoryPathSchema,
  })
  .readonly();

export const CheckPackReferenceSchema = z.discriminatedUnion("source", [
  BuiltinCheckPackReferenceSchema,
  LocalCheckPackReferenceSchema,
]);

const CheckOverrideFields = {
  checkId: StableCheckIdentifierSchema,
  displayName: NonEmptyStringSchema.optional(),
  description: NonEmptyStringSchema.optional(),
  capability: StableCheckIdentifierSchema.optional(),
  language: LanguageIdentifierSchema.optional(),
  applicability: CheckApplicabilitySchema.optional(),
  commandId: NonEmptyStringSchema.optional(),
  roles: z.array(ReviewerRoleSchema).min(1).readonly().optional(),
  parser: CheckParserReferenceSchema.optional(),
  replaces: z.array(StableCheckIdentifierSchema).readonly().optional(),
};

const CheckOverrideSchema = z
  .union([
    z.strictObject({
      ...CheckOverrideFields,
      mode: z.literal("off"),
      required: z.literal(false).optional(),
    }),
    z.strictObject({
      ...CheckOverrideFields,
      mode: z.enum(["advisory", "blocking"]).optional(),
      required: z.boolean().optional(),
    }),
  ])
  .readonly();

export const MechanicalChecksConfigSchema = z
  .strictObject({
    schemaVersion: z.literal("1.0"),
    enabled: z.boolean(),
    packs: z.array(CheckPackReferenceSchema).readonly(),
    overrides: z.array(CheckOverrideSchema).readonly(),
  })
  .readonly();

export type CheckMode = z.infer<typeof CheckModeSchema>;
export type PackSource = z.infer<typeof PackSourceSchema>;
export type CheckApplicability = z.infer<typeof CheckApplicabilitySchema>;
export type CheckParserReference = z.infer<typeof CheckParserReferenceSchema>;
export type CheckDefinition = z.infer<typeof CheckDefinitionSchema>;
export type CheckPack = z.infer<typeof CheckPackSchema>;
export type CheckPackReference = z.infer<typeof CheckPackReferenceSchema>;
export type MechanicalChecksConfig = z.infer<
  typeof MechanicalChecksConfigSchema
>;
