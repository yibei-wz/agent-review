import { z } from "zod";

import type { AgentReviewApplication } from "../composition-root.js";
import { DomainError } from "../domain/errors.js";

export interface CliStreams {
  readonly stderr: Pick<NodeJS.WriteStream, "write">;
  readonly stdout: Pick<NodeJS.WriteStream, "write">;
}

export interface CliCommandContext {
  readonly application: () => AgentReviewApplication;
  readonly output: () => CliOutput;
  readonly repositoryRoot: () => string;
  readonly signal: AbortSignal;
}

const PUBLIC_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/u;

function unknownErrorCode(error: unknown): string | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    PUBLIC_ERROR_CODE.test(error.code)
  ) {
    return error.code;
  }
  return undefined;
}

export function publicErrorCode(error: unknown): string {
  if (error instanceof DomainError) {
    return error.code;
  }
  return unknownErrorCode(error) ?? "INTERNAL_ERROR";
}

function jsonLine(value: unknown): string {
  return `${JSON.stringify(z.json().parse(value))}\n`;
}

export class CliOutput {
  public constructor(
    private readonly json: boolean,
    private readonly streams: CliStreams = {
      stderr: process.stderr,
      stdout: process.stdout,
    },
  ) {}

  public isJson(): boolean {
    return this.json;
  }

  public data(value: unknown, human: string): void {
    this.streams.stdout.write(this.json ? jsonLine(value) : `${human}\n`);
  }

  public document(markdown: string): void {
    this.streams.stdout.write(
      markdown.endsWith("\n") ? markdown : `${markdown}\n`,
    );
  }

  public error(error: unknown): void {
    const code = publicErrorCode(error);
    this.streams.stderr.write(
      this.json
        ? jsonLine({ ok: false, error: { code } })
        : `Error [${code}]\n`,
    );
  }

  public usage(message: string): void {
    this.streams.stderr.write(
      this.json
        ? jsonLine({ ok: false, error: { code: "INVALID_INPUT" } })
        : `${message}\n`,
    );
  }
}
