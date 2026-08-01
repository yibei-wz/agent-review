#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Command, CommanderError, InvalidArgumentError } from "commander";

import {
  createAgentReviewApplication,
  type AgentReviewApplication,
} from "../composition-root.js";
import { createContextCommand } from "./commands/context.js";
import { CliStatusError, createChecksCommand } from "./commands/checks.js";
import { createDoctorCommand } from "./commands/doctor.js";
import { createEvidenceCommand } from "./commands/evidence.js";
import { createFinalizeCommand } from "./commands/finalize.js";
import { createInitCommand } from "./commands/init.js";
import { createMcpCommand } from "./commands/mcp.js";
import { createPrepareCommand } from "./commands/prepare.js";
import { createReportCommand } from "./commands/report.js";
import { createSetupCommand } from "./commands/setup.js";
import { createSubmitCommand } from "./commands/submit.js";
import { CliOutput, type CliCommandContext } from "./output.js";

interface GlobalOptions {
  readonly json?: boolean;
  readonly repository: string;
}

export type AgentReviewApplicationFactory = (
  repositoryRoot: string,
) => AgentReviewApplication;

function mainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  try {
    return (
      realpathSync(resolve(entry)) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

function jsonOutputRequested(program: Command): boolean {
  const options: unknown = program.opts();
  return (
    typeof options === "object" &&
    options !== null &&
    "json" in options &&
    options.json === true
  );
}

function discardRawUsageError(): void {
  return;
}

function suppressRawUsageErrors(command: Command): Command {
  command.configureOutput({
    writeErr: discardRawUsageError,
  });
  return command.exitOverride();
}

function globalOptions(program: Command): GlobalOptions {
  const options = program.opts<GlobalOptions>();
  if (
    typeof options.repository !== "string" ||
    options.repository.length === 0
  ) {
    throw new InvalidArgumentError("Repository path must not be empty.");
  }
  return options;
}

export function createProgram(
  signal: AbortSignal,
  applicationFactory: AgentReviewApplicationFactory = createAgentReviewApplication,
): Command {
  const program = new Command()
    .name("agent-review")
    .description("Local-first, evidence-bounded agent review.")
    .version("0.1.0")
    .option("--repository <path>", "selected repository root", process.cwd())
    .option("--json", "emit machine-readable JSON without ANSI codes")
    .showHelpAfterError(false)
    .exitOverride()
    .configureOutput({
      writeErr: discardRawUsageError,
    });

  const context: CliCommandContext = {
    application: () => applicationFactory(globalOptions(program).repository),
    output: () =>
      new CliOutput(globalOptions(program).json === true, {
        stderr: process.stderr,
        stdout: process.stdout,
      }),
    repositoryRoot: () => globalOptions(program).repository,
    signal,
  };

  const commands = [
    createSetupCommand(context),
    createInitCommand(context),
    createChecksCommand(context),
    createPrepareCommand(context),
    createContextCommand(context),
    createSubmitCommand(context),
    createEvidenceCommand(context),
    createFinalizeCommand(context),
    createReportCommand(context),
    createMcpCommand(context),
    createDoctorCommand(context),
  ];
  for (const command of commands) {
    program.addCommand(suppressRawUsageErrors(command));
  }
  return program;
}

export async function runCli(
  argv: readonly string[],
  signal: AbortSignal,
  applicationFactory: AgentReviewApplicationFactory = createAgentReviewApplication,
): Promise<number> {
  const program = createProgram(signal, applicationFactory);
  try {
    await program.parseAsync([...argv]);
    return 0;
  } catch (error: unknown) {
    if (error instanceof CliStatusError) {
      process.exitCode = error.exitCode;
      return error.exitCode;
    }
    if (error instanceof CommanderError) {
      if (error.exitCode === 0) {
        return 0;
      }
      new CliOutput(jsonOutputRequested(program)).usage(
        "Invalid command input.",
      );
      process.exitCode = 2;
      return 2;
    }
    new CliOutput(jsonOutputRequested(program)).error(error);
    process.exitCode = 1;
    return 1;
  }
}

if (mainModule()) {
  const controller = new AbortController();
  const abort = (): void => {
    controller.abort();
  };
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  process.exitCode = await runCli(process.argv, controller.signal);
  process.off("SIGINT", abort);
  process.off("SIGTERM", abort);
}
