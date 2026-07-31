import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { execa } from "execa";

import type { EvidenceCommandRunner } from "../../application/ports.js";
import {
  EvidenceSchema,
  type Evidence,
  type EvidenceCommand,
  type EvidenceStatus,
} from "../../protocol/index.js";
import { redactOutput, type RedactionEnvironment } from "./redactor.js";

export const DEFAULT_EVIDENCE_OUTPUT_LIMIT_BYTES = 64 * 1024;
const EVIDENCE_CAPTURE_LIMIT_BYTES = 1024 * 1024;

export interface SafeCommandRunnerOptions {
  readonly environment?: RedactionEnvironment;
  readonly maxOutputBytes?: number;
}

interface BoundedOutput {
  readonly text: string;
  readonly truncated: boolean;
  readonly usedBytes: number;
}

interface CapturedOutput {
  readonly captureTruncated: boolean;
  readonly rawBytes: number;
  readonly text: string;
}

interface CapturedStreams {
  readonly stderr: CapturedOutput;
  readonly stdout: CapturedOutput;
}

function boundedUtf8(value: string, maximumBytes: number): BoundedOutput {
  const encoded = Buffer.from(value, "utf8");
  if (encoded.byteLength <= maximumBytes) {
    return { text: value, truncated: false, usedBytes: encoded.byteLength };
  }

  let boundary = maximumBytes;
  while (boundary > 0) {
    const boundaryByte = encoded[boundary];
    if (boundaryByte === undefined || (boundaryByte & 0xc0) !== 0x80) {
      break;
    }
    boundary -= 1;
  }
  const text = encoded.subarray(0, boundary).toString("utf8");
  return { text, truncated: true, usedBytes: Buffer.byteLength(text, "utf8") };
}

function evidenceStatus(result: {
  readonly exitCode?: number;
  readonly failed: boolean;
  readonly isCanceled: boolean;
  readonly isMaxBuffer: boolean;
  readonly timedOut: boolean;
}): EvidenceStatus {
  if (result.timedOut) {
    return "TIMEOUT";
  }
  if (result.isCanceled || result.isMaxBuffer) {
    return "ERROR";
  }
  if (!result.failed) {
    return "PASS";
  }
  return result.exitCode === undefined ? "ERROR" : "FAIL";
}

function evidenceSummary(
  command: EvidenceCommand,
  status: EvidenceStatus,
  exitCode: number | undefined,
): string {
  switch (status) {
    case "PASS":
      return `Evidence command ${command.id} passed.`;
    case "FAIL":
      return `Evidence command ${command.id} exited with code ${String(exitCode)}.`;
    case "TIMEOUT":
      return `Evidence command ${command.id} timed out after ${String(command.timeoutSeconds)} seconds.`;
    case "ERROR":
      return `Evidence command ${command.id} failed to execute safely.`;
  }
}

function decodeCapturedUtf8(
  output: Uint8Array,
  captureTruncated: boolean,
): string {
  const bytes = Buffer.from(output);
  if (!captureTruncated) {
    return bytes.toString("utf8");
  }

  return new StringDecoder("utf8").write(bytes);
}

function captureProcessOutput(result: {
  readonly isMaxBuffer: boolean;
  readonly stderr: Uint8Array;
  readonly stdout: Uint8Array;
}): CapturedStreams {
  // A max-buffer termination can interrupt either pipe before its natural EOF.
  const captureTruncated = result.isMaxBuffer;

  return {
    stdout: {
      captureTruncated,
      rawBytes: result.stdout.byteLength,
      text: decodeCapturedUtf8(result.stdout, captureTruncated),
    },
    stderr: {
      captureTruncated,
      rawBytes: result.stderr.byteLength,
      text: decodeCapturedUtf8(result.stderr, captureTruncated),
    },
  };
}

function redactProcessOutput(
  output: CapturedOutput,
  environment: RedactionEnvironment,
  repositoryRoot: string,
  canonicalRoot: string,
): string {
  const canonicalRedacted = redactOutput(
    output.text,
    environment,
    canonicalRoot,
    output.captureTruncated,
  );
  return repositoryRoot === canonicalRoot || !isAbsolute(repositoryRoot)
    ? canonicalRedacted
    : redactOutput(canonicalRedacted, {}, repositoryRoot);
}

async function canonicalRepositoryRoot(path: string): Promise<string> {
  const canonicalPath = await realpath(path);
  const metadata = await stat(canonicalPath);
  if (!metadata.isDirectory()) {
    throw new Error("Evidence repository root must be a directory.");
  }
  return canonicalPath;
}

export class SafeCommandRunner implements EvidenceCommandRunner {
  private readonly environment: RedactionEnvironment;
  private readonly maxOutputBytes: number;

  public constructor(options: SafeCommandRunnerOptions = {}) {
    this.environment = options.environment ?? process.env;
    this.maxOutputBytes =
      options.maxOutputBytes ?? DEFAULT_EVIDENCE_OUTPUT_LIMIT_BYTES;
    if (
      !Number.isSafeInteger(this.maxOutputBytes) ||
      this.maxOutputBytes <= 0
    ) {
      throw new RangeError("Evidence output limit must be a positive integer.");
    }
  }

  public async run(
    command: EvidenceCommand,
    repositoryRoot: string,
    signal: AbortSignal,
  ): Promise<Evidence> {
    signal.throwIfAborted();
    const canonicalRoot = await canonicalRepositoryRoot(repositoryRoot);
    const result = await execa(command.command, [...command.args], {
      cancelSignal: signal,
      cwd: canonicalRoot,
      encoding: "buffer",
      forceKillAfterDelay: 1_000,
      maxBuffer: Math.max(this.maxOutputBytes, EVIDENCE_CAPTURE_LIMIT_BYTES),
      reject: false,
      shell: false,
      timeout: command.timeoutSeconds * 1_000,
    });

    if (result.isCanceled && signal.aborted) {
      signal.throwIfAborted();
    }

    const captured = captureProcessOutput(result);
    const stdout = redactProcessOutput(
      captured.stdout,
      this.environment,
      repositoryRoot,
      canonicalRoot,
    );
    const stderr = redactProcessOutput(
      captured.stderr,
      this.environment,
      repositoryRoot,
      canonicalRoot,
    );
    const boundedStdout = boundedUtf8(stdout, this.maxOutputBytes);
    const boundedStderr = boundedUtf8(
      stderr,
      this.maxOutputBytes - boundedStdout.usedBytes,
    );
    const status = evidenceStatus(result);
    const rawOutputExceededLimit =
      captured.stdout.rawBytes + captured.stderr.rawBytes > this.maxOutputBytes;
    const outputTruncated =
      result.isMaxBuffer ||
      rawOutputExceededLimit ||
      boundedStdout.truncated ||
      boundedStderr.truncated;

    return EvidenceSchema.parse({
      schemaVersion: "1.0",
      evidenceId: `evidence-${globalThis.crypto.randomUUID()}`,
      reviewId: command.reviewId,
      type: "COMMAND",
      status,
      summary: evidenceSummary(command, status, result.exitCode),
      source: "allowlisted-evidence-command",
      commandId: command.id,
      ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
      durationMs: Math.max(0, Math.round(result.durationMs)),
      stdout: boundedStdout.text,
      stderr: boundedStderr.text,
      outputTruncated,
      locations: [],
      relatedFindingIds: [],
    });
  }
}
