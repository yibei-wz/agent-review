import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, posix, relative, sep, win32 } from "node:path";

import { z } from "zod";

import type { CodeIntelligenceProvider } from "../../application/ports.js";
import {
  CodeIntelligenceSnapshotSchema,
  NonEmptyStringSchema,
  RelativePathSchema,
  type ChangeSet,
  type ChangedSymbol,
  type CodeIntelligenceSnapshot,
  type ImpactPath,
  type ImpactedSymbol,
  type RelatedTest,
  type ReviewWarning,
  type SymbolKind,
} from "../../protocol/index.js";
import {
  CrgMcpProtocolError,
  type CrgMcpClient,
  type CrgToolResults,
} from "./crg-mcp-client.js";

export type { CrgToolResults } from "./crg-mcp-client.js";

const RawGraphMetadataSchema = z.object({
  built_at_sha: NonEmptyStringSchema,
});

const RawNodeSchema = z.object({
  id: z.number().int().nonnegative(),
  name: NonEmptyStringSchema,
  kind: NonEmptyStringSchema,
  qualified_name: NonEmptyStringSchema,
  file_path: NonEmptyStringSchema,
  line_start: z.number().int().positive(),
  line_end: z.number().int().positive(),
  language: NonEmptyStringSchema,
  parent_name: NonEmptyStringSchema.nullable(),
  is_test: z.boolean(),
});

const RawEdgeSchema = z.object({
  id: z.number().int().nonnegative(),
  kind: NonEmptyStringSchema,
  source: NonEmptyStringSchema,
  target: NonEmptyStringSchema,
  file_path: NonEmptyStringSchema,
  line: z.number().int().positive(),
});

const RawBuildResultSchema = z.object({
  status: z.literal("ok"),
  build_type: NonEmptyStringSchema,
  errors: z.array(z.string()),
  _graph: RawGraphMetadataSchema,
});

const RawChangeResultSchema = z.object({
  status: z.literal("ok"),
  changed_files: z.array(NonEmptyStringSchema),
  changed_functions: z.array(RawNodeSchema),
  functions_truncated: z.boolean(),
  _hints: z.object({ warnings: z.array(z.string()) }),
});

const RawContextResultSchema = z.object({
  status: z.literal("ok"),
  context: z.object({
    changed_files: z.array(NonEmptyStringSchema),
    impacted_files: z.array(NonEmptyStringSchema),
    graph: z.object({
      changed_nodes: z.array(RawNodeSchema),
      impacted_nodes: z.array(RawNodeSchema),
      edges: z.array(RawEdgeSchema),
    }),
    source_snippets: z.record(z.string(), z.string()),
    review_guidance: z.string(),
  }),
});

const RawQueryResultSchema = z.object({
  status: z.literal("ok"),
  pattern: z.literal("callers_of"),
  target: NonEmptyStringSchema,
  result_count: z.number().int().nonnegative(),
  results: z.array(RawNodeSchema),
  edges: z.array(RawEdgeSchema),
});

const KNOWN_EDGE_TYPES: ReadonlyMap<string, string> = new Map([
  ["CALLS", "calls"],
]);

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeSymbolKind(
  kind: string,
  parentName: string | null,
): SymbolKind {
  const normalizedKind = kind.toLowerCase();
  switch (normalizedKind) {
    case "file":
    case "function":
      return parentName === null ? "function" : "method";
    case "method":
    case "class":
    case "interface":
    case "type":
    case "field":
      return normalizedKind;
    default:
      return "unknown";
  }
}

function normalizeQualifiedName(
  qualifiedName: string,
  repositoryRoot: string,
): string {
  const separatorIndex = qualifiedName.indexOf("::");
  const rawPath =
    separatorIndex < 0 ? qualifiedName : qualifiedName.slice(0, separatorIndex);
  const suffix = separatorIndex < 0 ? "" : qualifiedName.slice(separatorIndex);
  return `${normalizeRepositoryPath(rawPath, repositoryRoot)}${suffix}`;
}

function symbolId(qualifiedName: string, repositoryRoot: string): string {
  return `crg:${normalizeQualifiedName(qualifiedName, repositoryRoot)}`;
}

function symbolName(node: z.infer<typeof RawNodeSchema>): string {
  return node.parent_name === null
    ? node.name
    : `${node.parent_name}.${node.name}`;
}

function isTestNode(
  node: z.infer<typeof RawNodeSchema>,
  repositoryRoot: string,
): boolean {
  const path = normalizeRepositoryPath(node.file_path, repositoryRoot);
  return (
    node.is_test ||
    /(?:^|\/)tests?(?:\/|$)/iu.test(path) ||
    /test/iu.test(node.parent_name ?? node.name)
  );
}

function normalizeRepositoryPath(path: string, repositoryRoot: string): string {
  const usesPosixPaths = posix.isAbsolute(repositoryRoot);
  if (!usesPosixPaths && !win32.isAbsolute(repositoryRoot)) {
    throw new Error("CRG normalization requires an absolute repository root.");
  }
  const pathApi = usesPosixPaths ? posix : win32;
  const isPrimaryAbsolute = pathApi.isAbsolute(path);
  const usesOtherAbsoluteFlavor =
    !isPrimaryAbsolute &&
    (usesPosixPaths ? win32.isAbsolute(path) : posix.isAbsolute(path));
  if (usesOtherAbsoluteFlavor) {
    return RelativePathSchema.parse(path);
  }

  const relativePath = isPrimaryAbsolute
    ? pathApi.relative(pathApi.resolve(repositoryRoot), pathApi.resolve(path))
    : path;
  return RelativePathSchema.parse(relativePath.split(pathApi.sep).join("/"));
}

function symbolLocation(
  path: string,
  repositoryRoot: string,
  line: number | undefined,
  endLine: number | undefined,
): Readonly<{ path: string; line?: number; endLine?: number }> {
  return {
    path: normalizeRepositoryPath(path, repositoryRoot),
    ...(line === undefined ? {} : { line }),
    ...(endLine === undefined ? {} : { endLine }),
  };
}

function canonicalWarning(warning: ReviewWarning): ReviewWarning {
  if (warning.details === undefined) {
    return { code: warning.code, message: warning.message };
  }
  return {
    code: warning.code,
    message: warning.message,
    details: Object.fromEntries(
      Object.entries(warning.details).sort(([left], [right]) =>
        compareText(left, right),
      ),
    ),
  };
}

function warningSortKey(warning: ReviewWarning): string {
  const details = Object.entries(warning.details ?? {})
    .sort(([left], [right]) => compareText(left, right))
    .map(([key, value]) => `${key}=${value}`)
    .join("\u0000");
  return `${warning.code}\u0000${warning.message}\u0000${details}`;
}

function sortWarnings(
  warnings: readonly ReviewWarning[],
): readonly ReviewWarning[] {
  return warnings
    .map(canonicalWarning)
    .sort((left, right) =>
      compareText(warningSortKey(left), warningSortKey(right)),
    );
}

function compareLocations(
  left: Readonly<{
    path: string;
    line?: number | undefined;
    endLine?: number | undefined;
  }>,
  right: Readonly<{
    path: string;
    line?: number | undefined;
    endLine?: number | undefined;
  }>,
): number {
  return (
    compareText(left.path, right.path) ||
    (left.line ?? 0) - (right.line ?? 0) ||
    (left.endLine ?? 0) - (right.endLine ?? 0)
  );
}

function sortChangedSymbols(
  symbols: readonly ChangedSymbol[],
): readonly ChangedSymbol[] {
  return [...symbols].sort(
    (left, right) =>
      compareLocations(left.location, right.location) ||
      compareText(left.name, right.name) ||
      compareText(left.symbolId, right.symbolId),
  );
}

function sortImpactedSymbols(
  symbols: readonly ImpactedSymbol[],
): readonly ImpactedSymbol[] {
  return [...symbols].sort(
    (left, right) =>
      compareLocations(left.location, right.location) ||
      compareText(left.name, right.name) ||
      compareText(left.symbolId, right.symbolId),
  );
}

function sortImpactPaths(paths: readonly ImpactPath[]): readonly ImpactPath[] {
  return [...paths].sort((left, right) =>
    compareText(left.pathId, right.pathId),
  );
}

function sortRelatedTests(
  tests: readonly RelatedTest[],
): readonly RelatedTest[] {
  return [...tests].sort(
    (left, right) =>
      compareText(left.path, right.path) ||
      compareText(left.symbolName ?? "", right.symbolName ?? "") ||
      compareText(left.relation, right.relation),
  );
}

export function normalizeCrgToolResults(
  results: CrgToolResults,
  canonicalRepositoryRoot: string,
  upstreamWarnings: readonly ReviewWarning[],
): CodeIntelligenceSnapshot {
  const build = RawBuildResultSchema.parse(results.buildResult);
  const changes = RawChangeResultSchema.parse(results.changeResult);
  const context = RawContextResultSchema.parse(results.contextResult);
  const queries = results.queryResults.map((result) =>
    RawQueryResultSchema.parse(result),
  );
  const edgeWarnings: ReviewWarning[] = [];
  const changedSymbols: ChangedSymbol[] = changes.changed_functions.map(
    (node) => ({
      symbolId: symbolId(node.qualified_name, canonicalRepositoryRoot),
      name: symbolName(node),
      kind: normalizeSymbolKind(node.kind, node.parent_name),
      location: symbolLocation(
        node.file_path,
        canonicalRepositoryRoot,
        node.line_start,
        node.line_end,
      ),
    }),
  );
  const impactedById = new Map<string, ImpactedSymbol>();
  const relatedTestsByKey = new Map<string, RelatedTest>();
  const impactPathsById = new Map<string, ImpactPath>();

  const addRelatedTest = (node: z.infer<typeof RawNodeSchema>): void => {
    const path = normalizeRepositoryPath(
      node.file_path,
      canonicalRepositoryRoot,
    );
    const test: RelatedTest = {
      path,
      symbolName: symbolName(node),
      relation: "calls changed symbol",
    };
    relatedTestsByKey.set(`${path}\u0000${test.symbolName ?? ""}`, test);
  };

  const addImpacted = (
    node: z.infer<typeof RawNodeSchema>,
    reason: string,
  ): string => {
    const id = symbolId(node.qualified_name, canonicalRepositoryRoot);
    impactedById.set(id, {
      symbolId: id,
      name: symbolName(node),
      kind: normalizeSymbolKind(node.kind, node.parent_name),
      location: symbolLocation(
        node.file_path,
        canonicalRepositoryRoot,
        node.line_start,
        node.line_end,
      ),
      reason,
    });
    return id;
  };

  for (const node of context.context.graph.impacted_nodes) {
    if (isTestNode(node, canonicalRepositoryRoot)) {
      addRelatedTest(node);
    } else {
      addImpacted(node, "CRG review context marked this symbol as impacted.");
    }
  }

  for (const query of queries) {
    const targetId = symbolId(query.target, canonicalRepositoryRoot);
    const callSources = new Set<string>();
    for (const edge of query.edges) {
      const kind = KNOWN_EDGE_TYPES.get(edge.kind);
      if (kind === undefined) {
        edgeWarnings.push({
          code: "UNKNOWN_CRG_EDGE_TYPE",
          message:
            "CRG returned an unsupported edge type; the edge was omitted.",
        });
      } else {
        callSources.add(
          normalizeQualifiedName(edge.source, canonicalRepositoryRoot),
        );
      }
    }

    for (const node of query.results) {
      if (isTestNode(node, canonicalRepositoryRoot)) {
        addRelatedTest(node);
        continue;
      }
      const sourceId = addImpacted(node, "Calls a changed symbol.");
      if (
        callSources.has(
          normalizeQualifiedName(node.qualified_name, canonicalRepositoryRoot),
        )
      ) {
        const pathId = `callers_of:${sourceId}->${targetId}`;
        impactPathsById.set(pathId, {
          pathId,
          relations: [
            { fromSymbolId: sourceId, toSymbolId: targetId, kind: "calls" },
          ],
        });
      }
    }
  }

  const providerWarnings: ReviewWarning[] = [];
  if (build.errors.length > 0 || changes.functions_truncated) {
    providerWarnings.push({
      code: "CRG_INDEX_PARTIAL",
      message: "CRG reported partial index coverage.",
    });
  }
  if (changes.changed_functions.length === 0) {
    providerWarnings.push({
      code: "CRG_SYMBOL_EXTRACTION_UNSUPPORTED",
      message: "CRG could not extract symbols from the changed files.",
    });
  }

  return CodeIntelligenceSnapshotSchema.parse({
    schemaVersion: "1.0",
    provider: "crg",
    graphRevision: build._graph.built_at_sha,
    changedSymbols: sortChangedSymbols(changedSymbols),
    impactedSymbols: sortImpactedSymbols([...impactedById.values()]),
    impactPaths: sortImpactPaths([...impactPathsById.values()]),
    relatedTests: sortRelatedTests([...relatedTestsByKey.values()]),
    warnings: sortWarnings([
      ...upstreamWarnings,
      ...providerWarnings,
      ...edgeWarnings,
    ]),
  });
}

function isContained(root: string, target: string): boolean {
  const relativePath = relative(root, target);
  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`) &&
    !isAbsolute(relativePath)
  );
}

async function isAllowedSnapshotPath(
  path: string,
  canonicalRepositoryRoot: string,
  changedPaths: ReadonlySet<string>,
): Promise<boolean> {
  if (changedPaths.has(path)) {
    return true;
  }
  try {
    const canonicalPath = await realpath(join(canonicalRepositoryRoot, path));
    if (!isContained(canonicalRepositoryRoot, canonicalPath)) {
      return false;
    }
    return (await stat(canonicalPath)).isFile();
  } catch (error: unknown) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return false;
  }
}

async function validateSnapshotPaths(
  snapshot: CodeIntelligenceSnapshot,
  changeSet: ChangeSet,
  canonicalRepositoryRoot: string,
  signal: AbortSignal,
): Promise<CodeIntelligenceSnapshot> {
  const changedPaths = new Set<string>();
  for (const file of changeSet.files) {
    changedPaths.add(file.path);
    if (file.oldPath !== undefined) {
      changedPaths.add(file.oldPath);
    }
  }

  const invalidPaths = new Set<string>();
  const changedSymbols: ChangedSymbol[] = [];
  for (const symbol of snapshot.changedSymbols) {
    signal.throwIfAborted();
    if (
      await isAllowedSnapshotPath(
        symbol.location.path,
        canonicalRepositoryRoot,
        changedPaths,
      )
    ) {
      changedSymbols.push(symbol);
    } else {
      invalidPaths.add(symbol.location.path);
    }
  }

  const impactedSymbols: ImpactedSymbol[] = [];
  for (const symbol of snapshot.impactedSymbols) {
    signal.throwIfAborted();
    if (
      await isAllowedSnapshotPath(
        symbol.location.path,
        canonicalRepositoryRoot,
        changedPaths,
      )
    ) {
      impactedSymbols.push(symbol);
    } else {
      invalidPaths.add(symbol.location.path);
    }
  }

  const relatedTests: RelatedTest[] = [];
  for (const test of snapshot.relatedTests) {
    signal.throwIfAborted();
    if (
      await isAllowedSnapshotPath(
        test.path,
        canonicalRepositoryRoot,
        changedPaths,
      )
    ) {
      relatedTests.push(test);
    } else {
      invalidPaths.add(test.path);
    }
  }

  const pathWarnings: ReviewWarning[] = [...invalidPaths]
    .sort(compareText)
    .map((path) => ({
      code: "INVALID_CRG_PATH",
      message:
        "CRG referenced a path that is neither changed nor an existing repository file; the reference was omitted.",
      details: { path },
    }));

  return CodeIntelligenceSnapshotSchema.parse({
    ...snapshot,
    changedSymbols,
    impactedSymbols,
    relatedTests,
    warnings: sortWarnings([...snapshot.warnings, ...pathWarnings]),
  });
}

export class CrgCodeIntelligenceProvider implements CodeIntelligenceProvider {
  public readonly id = "crg";

  public constructor(
    private readonly repositoryRoot: string,
    private readonly client: CrgMcpClient,
  ) {}

  public async available(
    repositoryRoot: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    signal.throwIfAborted();
    try {
      const [boundRoot, requestedRoot] = await Promise.all([
        realpath(this.repositoryRoot),
        realpath(repositoryRoot),
      ]);
      signal.throwIfAborted();
      if (boundRoot !== requestedRoot) {
        return false;
      }
      return await this.client.available(boundRoot, signal);
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }

  public async analyze(
    changeSet: ChangeSet,
    signal: AbortSignal,
  ): Promise<CodeIntelligenceSnapshot> {
    const result = await this.client.analyze(
      this.repositoryRoot,
      changeSet,
      signal,
    );
    let normalized: CodeIntelligenceSnapshot;
    try {
      normalized = normalizeCrgToolResults(
        result.toolResults,
        result.canonicalRepositoryRoot,
        changeSet.warnings,
      );
    } catch (error: unknown) {
      if (error instanceof CrgMcpProtocolError) {
        throw error;
      }
      throw new CrgMcpProtocolError(
        "CRG 2.3.7 returned an unsupported tool result structure.",
        error,
      );
    }
    return validateSnapshotPaths(
      normalized,
      changeSet,
      result.canonicalRepositoryRoot,
      signal,
    );
  }
}
