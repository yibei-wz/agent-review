import { z } from "zod";

import {
  NonEmptyStringSchema,
  RelativePathSchema,
  ReviewWarningSchema,
  SchemaVersionSchema,
} from "./common.js";

export const SymbolKindSchema = z.enum([
  "file",
  "function",
  "method",
  "class",
  "interface",
  "type",
  "field",
  "unknown",
]);

export const SymbolLocationSchema = z
  .strictObject({
    path: RelativePathSchema,
    line: z.number().int().positive().optional(),
    endLine: z.number().int().positive().optional(),
  })
  .readonly();

export const ChangedSymbolSchema = z
  .strictObject({
    symbolId: NonEmptyStringSchema,
    name: NonEmptyStringSchema,
    kind: SymbolKindSchema,
    location: SymbolLocationSchema,
  })
  .readonly();

export const ImpactedSymbolSchema = z
  .strictObject({
    symbolId: NonEmptyStringSchema,
    name: NonEmptyStringSchema,
    kind: SymbolKindSchema,
    location: SymbolLocationSchema,
    reason: NonEmptyStringSchema,
  })
  .readonly();

export const ImpactRelationSchema = z
  .strictObject({
    fromSymbolId: NonEmptyStringSchema,
    toSymbolId: NonEmptyStringSchema,
    kind: NonEmptyStringSchema,
  })
  .readonly();

export const ImpactPathSchema = z
  .strictObject({
    pathId: NonEmptyStringSchema,
    relations: z.array(ImpactRelationSchema).min(1).readonly(),
  })
  .readonly();

export const RelatedTestSchema = z
  .strictObject({
    path: RelativePathSchema,
    symbolName: NonEmptyStringSchema.optional(),
    relation: NonEmptyStringSchema,
  })
  .readonly();

export const CodeIntelligenceSnapshotSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    provider: NonEmptyStringSchema,
    providerVersion: NonEmptyStringSchema.optional(),
    graphRevision: NonEmptyStringSchema.optional(),
    changedSymbols: z.array(ChangedSymbolSchema).readonly(),
    impactedSymbols: z.array(ImpactedSymbolSchema).readonly(),
    impactPaths: z.array(ImpactPathSchema).readonly(),
    relatedTests: z.array(RelatedTestSchema).readonly(),
    warnings: z.array(ReviewWarningSchema).readonly(),
  })
  .readonly();

export type SymbolKind = z.infer<typeof SymbolKindSchema>;
export type SymbolLocation = z.infer<typeof SymbolLocationSchema>;
export type ChangedSymbol = z.infer<typeof ChangedSymbolSchema>;
export type ImpactedSymbol = z.infer<typeof ImpactedSymbolSchema>;
export type ImpactRelation = z.infer<typeof ImpactRelationSchema>;
export type ImpactPath = z.infer<typeof ImpactPathSchema>;
export type RelatedTest = z.infer<typeof RelatedTestSchema>;
export type CodeIntelligenceSnapshot = z.infer<
  typeof CodeIntelligenceSnapshotSchema
>;
