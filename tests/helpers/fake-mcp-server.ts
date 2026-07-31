import { appendFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const FakeMcpModeSchema = z.enum([
  "normal",
  "incompatible",
  "invalid-paths",
  "warning-leak",
  "query-budget",
  "invalid-json",
  "tool-error",
  "missing-content",
  "malformed-structured",
  "stall-startup",
  "stall-build",
  "stall-detect",
  "stall-context",
  "stall-query",
  "stall-shutdown",
  "flood-output",
]);

type FakeMcpMode = z.infer<typeof FakeMcpModeSchema>;

const BuildInputSchema = {
  full_rebuild: z.literal(true),
  base: z.string().min(1),
  postprocess: z.literal("minimal"),
};

const ChangedFilesInputSchema = {
  changed_files: z.array(z.string().min(1)),
  base: z.string().min(1),
};

const QueryInputSchema = {
  pattern: z.literal("callers_of"),
  target: z.string().min(1),
};

function textResult(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function argumentValue(
  args: readonly string[],
  flag: string,
): string | undefined {
  const flagIndex = args.indexOf(flag);
  return flagIndex < 0 ? undefined : args[flagIndex + 1];
}

function repositoryRootFromArgs(args: readonly string[]): string {
  const repositoryRoot = argumentValue(args, "--repo");
  if (repositoryRoot === undefined) {
    throw new Error("Fake CRG MCP server requires --repo <path>.");
  }
  return repositoryRoot.replace(/\/$/u, "");
}

function modeFromArgs(args: readonly string[]): FakeMcpMode {
  return FakeMcpModeSchema.parse(argumentValue(args, "--mode") ?? "normal");
}

function recordEvent(args: readonly string[], event: string): Promise<void> {
  const eventFile = argumentValue(args, "--events-file");
  return eventFile === undefined
    ? Promise.resolve()
    : appendFile(eventFile, `${event}\n`, "utf8");
}

async function recordPid(args: readonly string[]): Promise<void> {
  const pidFile = argumentValue(args, "--pid-file");
  if (pidFile !== undefined) {
    await writeFile(pidFile, String(process.pid), "utf8");
  }
}

async function buildResult(
  mode: FakeMcpMode,
  args: readonly string[],
): Promise<CallToolResult> {
  await recordEvent(args, "build");
  if (mode === "stall-build") {
    await delay(60_000);
  }
  if (mode === "invalid-json") {
    return { content: [{ type: "text", text: "{invalid-json" }] };
  }
  if (mode === "tool-error") {
    return {
      content: [
        {
          type: "text",
          text: "Authorization: Bearer tool-error-secret",
        },
      ],
      isError: true,
    };
  }
  if (mode === "missing-content") {
    return { content: [] };
  }
  if (mode === "malformed-structured") {
    return {
      content: [{ type: "text", text: "ignored" }],
      structuredContent: { malformed: true },
    };
  }
  if (mode === "flood-output") {
    return textResult({ payload: "x".repeat(5 * 1024 * 1024) });
  }
  return textResult({
    status: "ok",
    build_type: "full",
    summary: "Full build complete: parsed 3 files.",
    files_parsed: 3,
    total_nodes: 6,
    total_edges: 4,
    errors:
      mode === "warning-leak"
        ? ["Authorization: Bearer warning-secret at /tmp/repository/.env"]
        : [],
    postprocess_level: "minimal",
    _graph: {
      updated_at: "2026-07-25T00:00:00",
      built_at_sha: "fake-graph-revision",
    },
  });
}

export async function runFakeMcpServer(
  args: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const repositoryRoot = repositoryRootFromArgs(args);
  const mode = modeFromArgs(args);
  await recordPid(args);
  if (mode === "stall-startup") {
    await delay(60_000);
    return;
  }

  const server = new McpServer({ name: "fake-crg", version: "2.3.7" });
  let unsupportedExtraction = false;

  server.registerTool(
    "build_or_update_graph_tool",
    { inputSchema: BuildInputSchema },
    () => buildResult(mode, args),
  );

  server.registerTool(
    "detect_changes_tool",
    { inputSchema: ChangedFilesInputSchema },
    async ({ changed_files: changedFiles }) => {
      await recordEvent(args, "detect");
      if (mode === "stall-detect") {
        await delay(60_000);
      }
      unsupportedExtraction = changedFiles.every((file) =>
        file.endsWith(".bin"),
      );
      return textResult({
        status: "ok",
        changed_files: changedFiles,
        changed_functions: unsupportedExtraction
          ? []
          : mode === "query-budget"
            ? Array.from({ length: 33 }, (_, index) => ({
                id: 100 + index,
                kind: "Function",
                name: `method${String(index)}`,
                qualified_name: `${repositoryRoot}/src/OrderService.java::OrderService.method${String(index)}`,
                file_path: `${repositoryRoot}/src/OrderService.java`,
                line_start: 12,
                line_end: 24,
                language: "java",
                parent_name: "OrderService",
                is_test: false,
              }))
            : [
                {
                  id: 7,
                  kind: "Class",
                  name: "OrderService",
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
                  kind: "Function",
                  name: "placeOrder",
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
        _hints: {
          warnings: unsupportedExtraction
            ? ["Raw unsupported extraction message."]
            : [],
        },
        _graph: { built_at_sha: "fake-graph-revision" },
      });
    },
  );

  server.registerTool(
    "get_review_context_tool",
    { inputSchema: ChangedFilesInputSchema },
    async ({ changed_files: changedFiles }) => {
      await recordEvent(args, "context");
      if (mode === "stall-context") {
        await delay(60_000);
      }
      return textResult({
        status: "ok",
        context: {
          changed_files: changedFiles,
          impacted_files: [],
          graph: {
            changed_nodes: [],
            impacted_nodes: [],
            edges: [],
          },
          source_snippets: {},
          review_guidance: "Fake CRG review guidance.",
        },
        _graph: { built_at_sha: "fake-graph-revision" },
      });
    },
  );

  if (mode !== "incompatible") {
    server.registerTool(
      "query_graph_tool",
      { inputSchema: QueryInputSchema },
      async ({ target }) => {
        await recordEvent(args, `query:${target}`);
        if (mode === "stall-query") {
          await delay(60_000);
        }
        const changedTarget = `${repositoryRoot}/src/OrderService.java::${target}`;
        return textResult({
          status: "ok",
          pattern: "callers_of",
          target: changedTarget,
          result_count: mode === "invalid-paths" ? 4 : 2,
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
            ...(mode === "invalid-paths"
              ? [
                  {
                    id: 20,
                    kind: "Function",
                    name: "run",
                    qualified_name: `${repositoryRoot}/ghost/Missing.java::Ghost.run`,
                    file_path: `${repositoryRoot}/ghost/Missing.java`,
                    line_start: 1,
                    line_end: 2,
                    language: "java",
                    parent_name: "Ghost",
                    is_test: false,
                  },
                  {
                    id: 21,
                    kind: "Function",
                    name: "outside",
                    qualified_name: `${repositoryRoot}/linked/OutsideTest.java::OutsideTest.outside`,
                    file_path: `${repositoryRoot}/linked/OutsideTest.java`,
                    line_start: 1,
                    line_end: 2,
                    language: "java",
                    parent_name: "OutsideTest",
                    is_test: false,
                  },
                ]
              : []),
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
          ],
          _graph: { built_at_sha: "fake-graph-revision" },
        });
      },
    );
  }

  await server.connect(new StdioServerTransport());
  await recordEvent(args, "connected");
  if (mode === "stall-shutdown") {
    process.on("SIGTERM", () => process.stderr.write(""));
    await delay(60_000);
  }
}

function isMainModule(): boolean {
  const entryPath = process.argv[1];
  return (
    entryPath !== undefined && pathToFileURL(entryPath).href === import.meta.url
  );
}

export function fakeMcpServerPath(): string {
  return fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  try {
    await runFakeMcpServer();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    process.stderr.write(`Fake CRG MCP server failed: ${message}\n`);
    process.exitCode = 1;
  }
}
