import { describe, expect, it } from "vitest";

import { BasicCodeIntelligenceProvider } from "../../../../src/adapters/code-intelligence/basic-provider.js";
import { CrgMcpClient } from "../../../../src/adapters/code-intelligence/crg-mcp-client.js";
import {
  normalizeCrgToolResults,
  type CrgToolResults,
} from "../../../../src/adapters/code-intelligence/crg-provider.js";
import { selectCodeIntelligenceProvider } from "../../../../src/adapters/code-intelligence/provider-selector.js";
import type { CodeIntelligenceProvider } from "../../../../src/application/ports.js";
import {
  ChangeSetSchema,
  CodeIntelligenceSnapshotSchema,
  type ChangeSet,
  type CodeIntelligenceSnapshot,
} from "../../../../src/protocol/index.js";

const repositoryRoot = "/workspace/repository";

const changeSet = ChangeSetSchema.parse({
  schemaVersion: "1.0",
  scope: { kind: "working-tree" },
  workingTreeFingerprint: "sha256:crg-normalization",
  files: [
    {
      path: "src/OrderService.java",
      status: "modified",
      binary: false,
      patch: "@@ -11 +11 @@\n-old\n+new",
      patchTruncated: false,
    },
  ],
  warnings: [
    {
      code: "PATCH_TRUNCATED",
      message: "A source patch was truncated.",
      details: { path: "src/OrderService.java" },
    },
  ],
});

const validToolResults = {
  buildResult: {
    status: "ok",
    build_type: "full",
    errors: [
      "Authorization: Bearer build-secret at /workspace/repository/.env",
    ],
    _graph: { built_at_sha: "graph-42" },
  },
  changeResult: {
    status: "ok",
    changed_files: ["src/OrderService.java"],
    changed_functions: [
      {
        id: 7,
        name: "OrderService",
        kind: "Class",
        qualified_name: `${repositoryRoot}/src/OrderService.java::OrderService`,
        file_path: `${repositoryRoot}/src/OrderService.java`,
        line_start: 5,
        line_end: 24,
        language: "java",
        parent_name: null,
        is_test: false,
      },
      {
        id: 9,
        name: "placeOrder",
        kind: "Function",
        qualified_name: `${repositoryRoot}/src/OrderService.java::OrderService.placeOrder`,
        file_path: `${repositoryRoot}/src/OrderService.java`,
        line_start: 12,
        line_end: 24,
        language: "java",
        parent_name: "OrderService",
        is_test: false,
      },
    ],
    functions_truncated: false,
    _hints: { warnings: [] },
  },
  contextResult: {
    status: "ok",
    context: {
      changed_files: ["src/OrderService.java"],
      impacted_files: [],
      graph: { changed_nodes: [], impacted_nodes: [], edges: [] },
      source_snippets: {},
      review_guidance: "Review changed payment behavior.",
    },
  },
  queryResults: [
    {
      status: "ok",
      pattern: "callers_of",
      target: `${repositoryRoot}/src/OrderService.java::OrderService.placeOrder`,
      result_count: 2,
      results: [
        {
          id: 5,
          kind: "Function",
          name: "submit",
          qualified_name: `${repositoryRoot}/src/OrderController.java::OrderController.submit`,
          file_path: `${repositoryRoot}/src/OrderController.java`,
          line_start: 18,
          line_end: 21,
          language: "java",
          parent_name: "OrderController",
          is_test: false,
        },
        {
          id: 17,
          kind: "Function",
          name: "retries",
          qualified_name: `${repositoryRoot}/src/OrderServiceTest.java::OrderServiceTest.retries`,
          file_path: `${repositoryRoot}/src/OrderServiceTest.java`,
          line_start: 7,
          line_end: 16,
          language: "java",
          parent_name: "OrderServiceTest",
          is_test: false,
        },
      ],
      edges: [
        {
          id: 13,
          kind: "CALLS",
          source: `${repositoryRoot}/src/OrderController.java::OrderController.submit`,
          target: "placeOrder",
          file_path: `${repositoryRoot}/src/OrderController.java`,
          line: 18,
        },
        {
          id: 14,
          kind: "Authorization: Bearer edge-secret",
          source: `${repositoryRoot}/src/OrderController.java::OrderController.submit`,
          target: "placeOrder",
          file_path: `${repositoryRoot}/src/OrderController.java`,
          line: 19,
        },
      ],
    },
  ],
} satisfies CrgToolResults;

function snapshot(provider: string): CodeIntelligenceSnapshot {
  return CodeIntelligenceSnapshotSchema.parse({
    schemaVersion: "1.0",
    provider,
    changedSymbols: [],
    impactedSymbols: [],
    impactPaths: [],
    relatedTests: [],
    warnings: [],
  });
}

class StubCrgProvider implements CodeIntelligenceProvider {
  public readonly id = "crg";
  public analyzeCalls = 0;

  public constructor(
    private readonly isAvailable: boolean,
    private readonly analysis: CodeIntelligenceSnapshot | Error,
  ) {}

  public available(
    _repositoryRoot: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    return Promise.resolve().then(() => {
      signal.throwIfAborted();
      return this.isAvailable;
    });
  }

  public analyze(
    _changeSet: ChangeSet,
    signal: AbortSignal,
  ): Promise<CodeIntelligenceSnapshot> {
    this.analyzeCalls += 1;
    return Promise.resolve().then(() => {
      signal.throwIfAborted();
      if (this.analysis instanceof Error) {
        throw this.analysis;
      }
      return this.analysis;
    });
  }
}

class TrackingBasicProvider extends BasicCodeIntelligenceProvider {
  public analyzeCalls = 0;

  public override analyze(
    changeSet: ChangeSet,
    signal: AbortSignal,
  ): Promise<CodeIntelligenceSnapshot> {
    this.analyzeCalls += 1;
    return super.analyze(changeSet, signal);
  }
}

class AbortingCrgProvider implements CodeIntelligenceProvider {
  public readonly id = "crg";

  public constructor(private readonly controller: AbortController) {}

  public available(): Promise<boolean> {
    return Promise.resolve(true);
  }

  public analyze(): Promise<CodeIntelligenceSnapshot> {
    this.controller.abort();
    return Promise.reject(new Error("CRG request was interrupted."));
  }
}

describe("CRG result normalization", () => {
  it("validates unknown results, strips repository prefixes, and warns on unknown edges", () => {
    const normalized = normalizeCrgToolResults(
      validToolResults,
      repositoryRoot,
      changeSet.warnings,
    );

    expect(normalized).toEqual({
      schemaVersion: "1.0",
      provider: "crg",
      graphRevision: "graph-42",
      changedSymbols: [
        {
          symbolId: "crg:src/OrderService.java::OrderService",
          name: "OrderService",
          kind: "class",
          location: {
            path: "src/OrderService.java",
            line: 5,
            endLine: 24,
          },
        },
        {
          symbolId: "crg:src/OrderService.java::OrderService.placeOrder",
          name: "OrderService.placeOrder",
          kind: "method",
          location: {
            path: "src/OrderService.java",
            line: 12,
            endLine: 24,
          },
        },
      ],
      impactedSymbols: [
        {
          symbolId: "crg:src/OrderController.java::OrderController.submit",
          name: "OrderController.submit",
          kind: "method",
          location: {
            path: "src/OrderController.java",
            line: 18,
            endLine: 21,
          },
          reason: "Calls a changed symbol.",
        },
      ],
      impactPaths: [
        {
          pathId:
            "callers_of:crg:src/OrderController.java::OrderController.submit->crg:src/OrderService.java::OrderService.placeOrder",
          relations: [
            {
              fromSymbolId:
                "crg:src/OrderController.java::OrderController.submit",
              toSymbolId: "crg:src/OrderService.java::OrderService.placeOrder",
              kind: "calls",
            },
          ],
        },
      ],
      relatedTests: [
        {
          path: "src/OrderServiceTest.java",
          symbolName: "OrderServiceTest.retries",
          relation: "calls changed symbol",
        },
      ],
      warnings: [
        {
          code: "CRG_INDEX_PARTIAL",
          message: "CRG reported partial index coverage.",
        },
        ...changeSet.warnings,
        {
          code: "UNKNOWN_CRG_EDGE_TYPE",
          message:
            "CRG returned an unsupported edge type; the edge was omitted.",
        },
      ],
    });
    expect(JSON.stringify(normalized)).not.toContain(repositoryRoot);
    expect(JSON.stringify(normalized)).not.toContain("Bearer");
    expect(JSON.stringify(normalized)).not.toContain("build-secret");
    expect(JSON.stringify(normalized)).not.toContain("edge-secret");
  });

  it("rejects malformed tool results before they enter the protocol", () => {
    const malformed: CrgToolResults = {
      ...validToolResults,
      changeResult: {
        ...validToolResults.changeResult,
        changed_functions: [
          {
            ...validToolResults.changeResult.changed_functions[0],
            file_path: 42,
          },
        ],
      },
    };

    expect(() =>
      normalizeCrgToolResults(malformed, repositoryRoot, []),
    ).toThrow();
  });

  it("rejects absolute CRG paths outside the repository", () => {
    const query = validToolResults.queryResults.at(0);
    const testCaller = query?.results.at(1);
    if (query === undefined || testCaller === undefined) {
      throw new Error("Valid CRG test data must include a test caller.");
    }
    const outside: CrgToolResults = {
      ...validToolResults,
      queryResults: [
        {
          ...query,
          results: [
            {
              ...testCaller,
              qualified_name:
                "/another/repository/SecretTest.java::SecretTest.retries",
              file_path: "/another/repository/SecretTest.java",
            },
          ],
          edges: [],
        },
      ],
    };

    expect(() =>
      normalizeCrgToolResults(outside, repositoryRoot, []),
    ).toThrow();
  });

  it("canonicalizes unordered CRG collections deterministically", () => {
    const unordered = {
      ...validToolResults,
      buildResult: { ...validToolResults.buildResult, errors: [] },
    } satisfies CrgToolResults;
    const query = unordered.queryResults.at(0);
    if (query === undefined) {
      throw new Error("Valid CRG test data must include a caller query.");
    }
    const permuted = {
      ...unordered,
      buildResult: {
        ...unordered.buildResult,
      },
      changeResult: {
        ...unordered.changeResult,
        changed_functions: [
          ...unordered.changeResult.changed_functions,
        ].reverse(),
      },
      queryResults: [
        {
          ...query,
          results: [...query.results].reverse(),
          edges: [...query.edges].reverse(),
        },
      ],
    } satisfies CrgToolResults;

    const first = normalizeCrgToolResults(unordered, repositoryRoot, []);
    const second = normalizeCrgToolResults(permuted, repositoryRoot, []);

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });
});

describe("CrgMcpClient configuration", () => {
  it.each(["--repo", "--repo=/tmp/other", "--tools", "--tools=x", "--"])(
    "rejects reserved managed argument %s",
    (reservedArgument) => {
      expect(
        () => new CrgMcpClient({ argsPrefix: [reservedArgument] }),
      ).toThrow();
    },
  );

  it("rejects timeout overrides above the required maximums", () => {
    expect(() => new CrgMcpClient({ startupTimeoutMs: 20_001 })).toThrow();
    expect(() => new CrgMcpClient({ buildTimeoutMs: 60_001 })).toThrow();
    expect(() => new CrgMcpClient({ queryTimeoutMs: 30_001 })).toThrow();
    expect(() => new CrgMcpClient({ shutdownTimeoutMs: 5_001 })).toThrow();
  });
});

describe("selectCodeIntelligenceProvider", () => {
  it("uses Basic directly when explicitly requested", async () => {
    const crg = new StubCrgProvider(true, snapshot("crg"));

    const result = await selectCodeIntelligenceProvider(
      {
        requestedProvider: "basic",
        repositoryRoot,
        changeSet,
        basicProvider: new BasicCodeIntelligenceProvider(),
        crgProvider: crg,
      },
      new AbortController().signal,
    );

    expect(result.provider).toBe("basic");
    expect(crg.analyzeCalls).toBe(0);
  });

  it("fails with CRG_UNAVAILABLE when CRG is explicitly requested", async () => {
    await expect(
      selectCodeIntelligenceProvider(
        {
          requestedProvider: "crg",
          repositoryRoot,
          changeSet,
          basicProvider: new BasicCodeIntelligenceProvider(),
          crgProvider: new StubCrgProvider(false, snapshot("crg")),
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "CRG_UNAVAILABLE" });
  });

  it("uses CRG in auto mode when analysis succeeds", async () => {
    const result = await selectCodeIntelligenceProvider(
      {
        requestedProvider: "auto",
        repositoryRoot,
        changeSet,
        basicProvider: new BasicCodeIntelligenceProvider(),
        crgProvider: new StubCrgProvider(true, snapshot("crg")),
      },
      new AbortController().signal,
    );

    expect(result.provider).toBe("crg");
    expect(result.warnings).not.toContainEqual(
      expect.objectContaining({ code: "CRG_FALLBACK" }),
    );
  });

  it("falls back visibly when CRG is unavailable in auto mode", async () => {
    const result = await selectCodeIntelligenceProvider(
      {
        requestedProvider: "auto",
        repositoryRoot,
        changeSet,
        basicProvider: new BasicCodeIntelligenceProvider(),
        crgProvider: new StubCrgProvider(false, snapshot("crg")),
      },
      new AbortController().signal,
    );

    expect(result.provider).toBe("basic");
    expect(result.warnings).toContainEqual({
      code: "CRG_UNAVAILABLE",
      message: "CRG is unavailable; Basic code intelligence was selected.",
      details: { requestedProvider: "auto", selectedProvider: "basic" },
    });
  });

  it("falls back visibly when CRG analysis fails in auto mode", async () => {
    const result = await selectCodeIntelligenceProvider(
      {
        requestedProvider: "auto",
        repositoryRoot,
        changeSet,
        basicProvider: new BasicCodeIntelligenceProvider(),
        crgProvider: new StubCrgProvider(
          true,
          new Error("sensitive CRG process output"),
        ),
      },
      new AbortController().signal,
    );

    expect(result.provider).toBe("basic");
    expect(result.warnings).toContainEqual({
      code: "CRG_FALLBACK",
      message: "CRG analysis failed; Basic code intelligence was used.",
      details: { requestedProvider: "auto", selectedProvider: "basic" },
    });
    expect(JSON.stringify(result)).not.toContain(
      "sensitive CRG process output",
    );
  });

  it("propagates CRG cancellation without invoking Basic fallback", async () => {
    const controller = new AbortController();
    const basic = new TrackingBasicProvider();

    await expect(
      selectCodeIntelligenceProvider(
        {
          requestedProvider: "auto",
          repositoryRoot,
          changeSet,
          basicProvider: basic,
          crgProvider: new AbortingCrgProvider(controller),
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(basic.analyzeCalls).toBe(0);
  });
});
