import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { realpath } from "node:fs/promises";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  deserializeMessage,
  serializeMessage,
} from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { ChangeSet } from "../../protocol/index.js";

const TOOL_NAMES = [
  "build_or_update_graph_tool",
  "detect_changes_tool",
  "get_review_context_tool",
  "query_graph_tool",
] as const;

const MAX_MCP_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_CALLER_QUERY_TARGETS = 32;

const ArgsPrefixSchema = z
  .array(
    z
      .string()
      .refine(
        (argument) =>
          argument !== "--" &&
          argument !== "--repo" &&
          !argument.startsWith("--repo=") &&
          argument !== "--tools" &&
          !argument.startsWith("--tools="),
        "CRG argsPrefix must not override managed --repo or --tools arguments",
      ),
  )
  .readonly();

const CrgMcpClientOptionsSchema = z
  .strictObject({
    command: z.string().min(1).default("code-review-graph"),
    argsPrefix: ArgsPrefixSchema.default(["serve"]),
    startupTimeoutMs: z.number().int().positive().max(20_000).default(20_000),
    buildTimeoutMs: z.number().int().positive().max(60_000).default(60_000),
    queryTimeoutMs: z.number().int().positive().max(30_000).default(30_000),
    shutdownTimeoutMs: z.number().int().positive().max(5_000).default(5_000),
  })
  .readonly();

const ToolResultEnvelopeSchema = z.object({
  content: z.array(z.unknown()),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

const TextContentSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
});

const ToolListSchema = z.object({
  tools: z.array(z.object({ name: z.string().min(1) })),
});

const ChangedFunctionQuerySchema = z.object({
  changed_functions: z.array(
    z.object({
      name: z.string().min(1),
      parent_name: z.string().min(1).nullable(),
    }),
  ),
});

const ErrorMetadataSchema = z.object({
  code: z.string().optional(),
  cause: z.unknown().optional(),
});

type CrgMcpClientConfig = z.infer<typeof CrgMcpClientOptionsSchema>;
export type CrgMcpClientOptions = z.input<typeof CrgMcpClientOptionsSchema>;

export interface CrgToolResults {
  readonly buildResult: unknown;
  readonly changeResult: unknown;
  readonly contextResult: unknown;
  readonly queryResults: readonly unknown[];
}

export interface CrgAnalysisResult {
  readonly canonicalRepositoryRoot: string;
  readonly toolResults: CrgToolResults;
}

interface CrgProcessMetadata {
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
  readonly stderrTruncated: boolean;
}

type TransportMessageHandler = NonNullable<Transport["onmessage"]>;

export class CrgMcpUnavailableError extends Error {
  public readonly code = "CRG_UNAVAILABLE";

  public constructor(cause: unknown) {
    super("CRG executable is unavailable.", { cause });
    this.name = "CrgMcpUnavailableError";
  }
}

export class CrgMcpStartupError extends Error {
  public readonly code = "CRG_STARTUP_FAILED";

  public constructor(cause: unknown) {
    super("CRG MCP process failed to start.", { cause });
    this.name = "CrgMcpStartupError";
  }
}

export class CrgMcpProtocolError extends Error {
  public readonly code = "CRG_PROTOCOL_UNSUPPORTED";

  public constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "CrgMcpProtocolError";
  }
}

export class CrgMcpToolExecutionError extends Error {
  public readonly code = "CRG_TOOL_FAILED";

  public constructor(toolName: string) {
    super(`CRG tool ${toolName} reported an error.`);
    this.name = "CrgMcpToolExecutionError";
  }
}

function parseJson(text: string, toolName: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch (error: unknown) {
    throw new CrgMcpProtocolError(
      `CRG tool ${toolName} returned invalid JSON.`,
      error,
    );
  }
}

function parseToolResult(result: unknown, toolName: string): unknown {
  const parsedEnvelope = ToolResultEnvelopeSchema.safeParse(result);
  if (!parsedEnvelope.success) {
    throw new CrgMcpProtocolError(
      `CRG tool ${toolName} returned an unsupported MCP result envelope.`,
      parsedEnvelope.error,
    );
  }
  const envelope = parsedEnvelope.data;
  if (envelope.isError === true) {
    throw new CrgMcpToolExecutionError(toolName);
  }
  if (envelope.structuredContent !== undefined) {
    return envelope.structuredContent;
  }

  for (const content of envelope.content) {
    const textContent = TextContentSchema.safeParse(content);
    if (textContent.success) {
      return parseJson(textContent.data.text, toolName);
    }
  }
  throw new CrgMcpProtocolError(
    `CRG tool ${toolName} returned no structured JSON result.`,
  );
}

function errorCode(error: unknown): string | undefined {
  let candidate: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    const parsed = ErrorMetadataSchema.safeParse(candidate);
    if (!parsed.success) {
      return undefined;
    }
    if (parsed.data.code !== undefined) {
      return parsed.data.code;
    }
    candidate = parsed.data.cause;
  }
  return undefined;
}

function classifyStartupError(error: Error): Error {
  return errorCode(error) === "ENOENT"
    ? new CrgMcpUnavailableError(error)
    : new CrgMcpStartupError(error);
}

function queryTargets(changeResult: unknown): readonly string[] {
  const parsed = ChangedFunctionQuerySchema.safeParse(changeResult);
  if (!parsed.success) {
    throw new CrgMcpProtocolError(
      "CRG detect_changes_tool returned an unsupported changed_functions result.",
      parsed.error,
    );
  }
  const targets = [
    ...new Set(
      parsed.data.changed_functions.flatMap((symbol) => {
        const parentName = symbol.parent_name;
        return parentName === null || symbol.name === parentName
          ? []
          : [`${parentName}.${symbol.name}`];
      }),
    ),
  ].sort();
  if (targets.length > MAX_CALLER_QUERY_TARGETS) {
    throw new CrgMcpProtocolError(
      `CRG detect_changes_tool exceeded the ${String(MAX_CALLER_QUERY_TARGETS)}-target caller-query budget.`,
    );
  }
  return targets;
}

function toError(error: unknown, message: string): Error {
  return error instanceof Error ? error : new Error(message, { cause: error });
}

function redactStderr(stderr: string, repositoryRoot: string): string {
  return stderr
    .split(repositoryRoot)
    .join("[REPOSITORY]")
    .replace(
      /Authorization:\s*Bearer\s+\S+/giu,
      "Authorization: Bearer [REDACTED]",
    )
    .replace(/\b(TOKEN|SECRET|PASSWORD|KEY)\b\s*[:=]\s*\S+/giu, "$1=[REDACTED]")
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gu,
      "[REDACTED PRIVATE KEY]",
    );
}

function processHasExited(child: ChildProcessWithoutNullStreams): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitForExit(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<boolean> {
  if (processHasExited(child)) {
    return true;
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      child.off("close", onClose);
      resolve(false);
    }, timeoutMs);
    timer.unref();
    const onClose = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("close", onClose);
  });
}

class BoundedStdioClientTransport implements Transport {
  public onclose?: () => void;
  public onerror?: (error: Error) => void;
  public onmessage?: TransportMessageHandler;

  private child: ChildProcessWithoutNullStreams | undefined;
  private stdoutBuffer = Buffer.alloc(0);
  private stderrBuffer = Buffer.alloc(0);
  private stderrTruncated = false;
  private startedAt = 0;
  private fatalErrorValue: Error | undefined;
  private metadataValue: CrgProcessMetadata | undefined;

  public constructor(
    private readonly command: string,
    private readonly args: readonly string[],
    private readonly cwd: string,
    private readonly shutdownTimeoutMs: number,
  ) {}

  public get fatalError(): Error | undefined {
    return this.fatalErrorValue;
  }

  public get metadata(): CrgProcessMetadata | undefined {
    return this.metadataValue;
  }

  public start(): Promise<void> {
    if (this.child !== undefined) {
      return Promise.reject(new Error("CRG MCP transport is already started."));
    }

    return new Promise<void>((resolve, reject) => {
      const child = spawn(this.command, [...this.args], {
        cwd: this.cwd,
        env: getDefaultEnvironment(),
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      this.child = child;
      this.startedAt = Date.now();
      let started = false;

      child.once("spawn", () => {
        started = true;
        resolve();
      });
      child.on("error", (error) => {
        const normalized = toError(error, "CRG MCP process failed.");
        this.setFatalError(normalized);
        if (!started) {
          reject(normalized);
        }
      });
      child.once("close", (exitCode, signal) => {
        this.metadataValue = {
          durationMs: Math.max(0, Date.now() - this.startedAt),
          exitCode,
          signal,
          stderr: redactStderr(this.stderrBuffer.toString("utf8"), this.cwd),
          stderrTruncated: this.stderrTruncated,
        };
        if (this.child === child) {
          this.child = undefined;
        }
        this.onclose?.();
      });
      child.stdin.on("error", (error) => {
        this.onerror?.(toError(error, "CRG MCP stdin failed."));
      });
      child.stdout.on("data", (chunk: Buffer) => {
        this.receiveStdout(chunk);
      });
      child.stdout.on("error", (error) => {
        this.setFatalError(toError(error, "CRG MCP stdout failed."));
      });
      child.stderr.on("data", (chunk: Buffer) => {
        this.receiveStderr(chunk);
      });
      child.stderr.on("error", (error) => {
        this.setFatalError(toError(error, "CRG MCP stderr failed."));
      });
    });
  }

  public async close(): Promise<void> {
    const child = this.child;
    if (child === undefined) {
      this.stdoutBuffer = Buffer.alloc(0);
      return;
    }

    child.stdin.end();
    const graceMs = Math.max(1, Math.floor(this.shutdownTimeoutMs * 0.4));
    const terminateMs = Math.max(1, Math.floor(this.shutdownTimeoutMs * 0.4));
    const killMs = Math.max(1, this.shutdownTimeoutMs - graceMs - terminateMs);
    if (await waitForExit(child, graceMs)) {
      this.stdoutBuffer = Buffer.alloc(0);
      return;
    }
    child.kill("SIGTERM");
    if (await waitForExit(child, terminateMs)) {
      this.stdoutBuffer = Buffer.alloc(0);
      return;
    }
    child.kill("SIGKILL");
    if (!(await waitForExit(child, killMs))) {
      throw new Error(
        "CRG MCP child process did not exit before shutdown timeout.",
      );
    }
    this.stdoutBuffer = Buffer.alloc(0);
  }

  public send(message: JSONRPCMessage): Promise<void> {
    const child = this.child;
    if (!child?.stdin.writable) {
      return Promise.reject(new Error("CRG MCP transport is not connected."));
    }
    const serialized = serializeMessage(message);
    if (Buffer.byteLength(serialized, "utf8") > MAX_MCP_FRAME_BYTES) {
      return Promise.reject(
        new Error(
          `CRG MCP request frame exceeded ${String(MAX_MCP_FRAME_BYTES)} bytes.`,
        ),
      );
    }
    return new Promise<void>((resolve) => {
      if (child.stdin.write(serialized)) {
        resolve();
      } else {
        child.stdin.once("drain", resolve);
      }
    });
  }

  private receiveStdout(chunk: Buffer): void {
    if (
      this.stdoutBuffer.length + chunk.length > MAX_MCP_FRAME_BYTES &&
      !chunk.includes(0x0a)
    ) {
      this.setFatalError(
        new Error(
          `CRG MCP response frame exceeded ${String(MAX_MCP_FRAME_BYTES)} bytes.`,
        ),
      );
      return;
    }
    this.stdoutBuffer = Buffer.concat([this.stdoutBuffer, chunk]);

    let newlineIndex = this.stdoutBuffer.indexOf(0x0a);
    while (newlineIndex >= 0) {
      if (newlineIndex > MAX_MCP_FRAME_BYTES) {
        this.setFatalError(
          new Error(
            `CRG MCP response frame exceeded ${String(MAX_MCP_FRAME_BYTES)} bytes.`,
          ),
        );
        return;
      }
      const line = this.stdoutBuffer.subarray(0, newlineIndex).toString("utf8");
      this.stdoutBuffer = this.stdoutBuffer.subarray(newlineIndex + 1);
      try {
        this.onmessage?.(deserializeMessage(line));
      } catch (error: unknown) {
        this.setFatalError(
          toError(error, "CRG MCP returned an invalid frame."),
        );
        return;
      }
      newlineIndex = this.stdoutBuffer.indexOf(0x0a);
    }

    if (this.stdoutBuffer.length > MAX_MCP_FRAME_BYTES) {
      this.setFatalError(
        new Error(
          `CRG MCP response frame exceeded ${String(MAX_MCP_FRAME_BYTES)} bytes.`,
        ),
      );
    }
  }

  private receiveStderr(chunk: Buffer): void {
    const remainingBytes = MAX_STDERR_BYTES - this.stderrBuffer.length;
    if (remainingBytes <= 0) {
      this.stderrTruncated = true;
      return;
    }
    this.stderrBuffer = Buffer.concat([
      this.stderrBuffer,
      chunk.subarray(0, remainingBytes),
    ]);
    if (chunk.length > remainingBytes) {
      this.stderrTruncated = true;
    }
  }

  private setFatalError(error: Error): void {
    if (this.fatalErrorValue === undefined) {
      this.fatalErrorValue = error;
      this.onerror?.(error);
      this.child?.kill("SIGKILL");
    }
  }
}

export class CrgMcpClient {
  private readonly config: CrgMcpClientConfig;

  public constructor(options: CrgMcpClientOptions = {}) {
    this.config = CrgMcpClientOptionsSchema.parse(options);
  }

  public async available(
    repositoryRoot: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    signal.throwIfAborted();
    try {
      const canonicalRepositoryRoot = await realpath(repositoryRoot);
      signal.throwIfAborted();
      return await this.withClient(
        canonicalRepositoryRoot,
        signal,
        async (client) => {
          const result: unknown = await client.listTools(undefined, {
            signal,
            timeout: this.config.queryTimeoutMs,
            maxTotalTimeout: this.config.queryTimeoutMs,
          });
          const toolList = ToolListSchema.parse(result);
          const names = new Set(toolList.tools.map((tool) => tool.name));
          return TOOL_NAMES.every((toolName) => names.has(toolName));
        },
      );
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }

  public async analyze(
    repositoryRoot: string,
    changeSet: ChangeSet,
    signal: AbortSignal,
  ): Promise<CrgAnalysisResult> {
    signal.throwIfAborted();
    const canonicalRepositoryRoot = await realpath(repositoryRoot);
    signal.throwIfAborted();

    const toolResults = await this.withClient(
      canonicalRepositoryRoot,
      signal,
      async (client) => {
        const base = changeSet.baseCommit ?? "HEAD";
        const changedFiles = changeSet.files.map((file) => file.path);
        const buildResult = await this.callTool(
          client,
          TOOL_NAMES[0],
          { full_rebuild: true, base, postprocess: "minimal" },
          this.config.buildTimeoutMs,
          signal,
        );
        const changeResult = await this.callTool(
          client,
          TOOL_NAMES[1],
          { changed_files: changedFiles, base },
          this.config.queryTimeoutMs,
          signal,
        );
        const contextResult = await this.callTool(
          client,
          TOOL_NAMES[2],
          { changed_files: changedFiles, base },
          this.config.queryTimeoutMs,
          signal,
        );
        const queryResults: unknown[] = [];
        for (const target of queryTargets(changeResult)) {
          queryResults.push(
            await this.callTool(
              client,
              TOOL_NAMES[3],
              { pattern: "callers_of", target },
              this.config.queryTimeoutMs,
              signal,
            ),
          );
        }
        return { buildResult, changeResult, contextResult, queryResults };
      },
    );

    return { canonicalRepositoryRoot, toolResults };
  }

  private async callTool(
    client: Client,
    name: (typeof TOOL_NAMES)[number],
    args: Readonly<Record<string, unknown>>,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<unknown> {
    const result: unknown = await client.callTool(
      { name, arguments: args },
      undefined,
      { signal, timeout: timeoutMs, maxTotalTimeout: timeoutMs },
    );
    return parseToolResult(result, name);
  }

  private async withClient<T>(
    canonicalRepositoryRoot: string,
    signal: AbortSignal,
    operation: (client: Client) => Promise<T>,
  ): Promise<T> {
    const transport = new BoundedStdioClientTransport(
      this.config.command,
      [
        ...this.config.argsPrefix,
        "--repo",
        canonicalRepositoryRoot,
        "--tools",
        TOOL_NAMES.join(","),
      ],
      canonicalRepositoryRoot,
      this.config.shutdownTimeoutMs,
    );
    const client = new Client({ name: "agent-review", version: "0.1.0" });

    let outcome:
      | { readonly ok: true; readonly value: T }
      | { readonly ok: false; readonly error: Error };
    let connected = false;
    try {
      await client.connect(transport, {
        signal,
        timeout: this.config.startupTimeoutMs,
        maxTotalTimeout: this.config.startupTimeoutMs,
      });
      connected = true;
      outcome = { ok: true, value: await operation(client) };
    } catch (error: unknown) {
      const normalized = toError(error, "CRG MCP operation failed.");
      outcome = {
        ok: false,
        error: connected ? normalized : classifyStartupError(normalized),
      };
    }

    let shutdownError: Error | undefined;
    try {
      await client.close();
    } catch (error: unknown) {
      shutdownError = toError(error, "CRG MCP shutdown failed.");
    }

    if (!outcome.ok) {
      signal.throwIfAborted();
      const processError = transport.fatalError;
      if (shutdownError !== undefined) {
        throw new AggregateError(
          [processError ?? outcome.error, shutdownError],
          "CRG MCP operation and shutdown both failed.",
        );
      }
      if (processError !== undefined) {
        if (
          outcome.error instanceof CrgMcpUnavailableError ||
          outcome.error instanceof CrgMcpStartupError
        ) {
          throw outcome.error;
        }
        throw processError;
      }
      if (
        outcome.error instanceof CrgMcpProtocolError ||
        outcome.error instanceof CrgMcpToolExecutionError ||
        outcome.error instanceof CrgMcpUnavailableError ||
        outcome.error instanceof CrgMcpStartupError
      ) {
        throw outcome.error;
      }
      const metadata = transport.metadata;
      if (
        metadata !== undefined &&
        (metadata.exitCode !== 0 || metadata.signal !== null)
      ) {
        throw new Error(
          `CRG MCP process ended unexpectedly after ${String(metadata.durationMs)}ms.`,
          { cause: outcome.error },
        );
      }
      throw outcome.error;
    }
    if (shutdownError !== undefined) {
      throw shutdownError;
    }
    return outcome.value;
  }
}
