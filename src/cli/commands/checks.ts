import { Command } from "commander";

import {
  MECHANICAL_CHECKS_EXECUTION_WARNING_CODE,
  MECHANICAL_CHECKS_EXECUTION_WARNING_MESSAGE,
} from "../../application/initialize-check-pack.js";
import type {
  MechanicalNonRunnableReason,
  TrustedMechanicalCheckDetection,
} from "../../application/detect-mechanical-checks.js";
import type { CliCommandContext } from "../output.js";

export const MECHANICAL_CHECKS_BLOCKED_EXIT_CODE = 3;

export class CliStatusError extends Error {
  public readonly exitCode: number;

  public constructor(exitCode: number) {
    super("The CLI command completed with a documented non-zero status.");
    this.name = "CliStatusError";
    this.exitCode = exitCode;
  }
}

function writeExecutionWarning(context: CliCommandContext): void {
  context.output().data(
    {
      warning: {
        code: MECHANICAL_CHECKS_EXECUTION_WARNING_CODE,
        message: MECHANICAL_CHECKS_EXECUTION_WARNING_MESSAGE,
      },
    },
    `Warning [${MECHANICAL_CHECKS_EXECUTION_WARNING_CODE}]: ${MECHANICAL_CHECKS_EXECUTION_WARNING_MESSAGE}`,
  );
}

function formatDetectionReason(
  checkId: string,
  reason: MechanicalNonRunnableReason,
): string {
  switch (reason.code) {
    case "MODE_OFF":
      return `${checkId}: mode is off`;
    case "LANGUAGE_NOT_DETECTED":
      return `${checkId}: language not detected: ${reason.language}`;
    case "CHANGED_PATHS_NOT_MATCHED":
      return `${checkId}: changed paths do not match ${reason.globs.join(", ")}`;
    case "REPOSITORY_PATHS_NOT_MATCHED":
      return `${checkId}: repository paths do not match ${reason.globs.join(", ")}`;
    case "REQUIRED_FILES_MISSING":
      return `${checkId}: required files missing: ${reason.paths.join(", ")}`;
    case "COMMAND_NOT_ALLOWLISTED":
      return `${checkId}: command ${reason.commandId} is not allowlisted`;
    case "EXECUTABLE_NOT_FOUND":
      return `${checkId}: executable for command ${reason.commandId} not found`;
  }
}

function detectionReasons(
  checks: readonly TrustedMechanicalCheckDetection[],
): readonly string[] {
  return checks.flatMap((check) =>
    check.nonRunnableReasons.map((reason) =>
      formatDetectionReason(check.checkId, reason),
    ),
  );
}

export function createChecksCommand(context: CliCommandContext): Command {
  const command = new Command("checks").description(
    "Inspect or run trusted-baseline Mechanical Checks.",
  );

  command
    .command("list")
    .description("List trusted and packaged Mechanical Check Packs.")
    .action(async () => {
      const result = await context
        .application()
        .listMechanicalChecks(context.signal);
      context
        .output()
        .data(
          result,
          `Listed ${String(result.packs.length)} Mechanical Check Pack(s) from trusted commit ${result.trustedCommit}.`,
        );
    });

  command
    .command("detect")
    .description(
      "Detect applicable trusted Mechanical Checks without execution.",
    )
    .action(async () => {
      const result = await context
        .application()
        .detectMechanicalChecks(context.signal);
      const reasons = detectionReasons(result.checks);
      context
        .output()
        .data(
          result,
          `Detected ${String(result.summary.configured)} trusted Mechanical Check(s): ${String(result.summary.applicable)} applicable, ${String(result.summary.runnable)} runnable, ${String(result.summary.unavailable)} unavailable; no commands executed.${reasons.length === 0 ? "" : `\n${reasons.map((reason) => `- ${reason}`).join("\n")}`}`,
        );
    });

  command
    .command("explain")
    .description("Explain one trusted resolved Mechanical Check.")
    .argument("<id>", "Mechanical Check identifier")
    .action(async (checkId: string) => {
      const result = await context
        .application()
        .explainMechanicalCheck(checkId, context.signal);
      context
        .output()
        .data(
          result,
          `Explained Mechanical Check ${result.resolved.checkId} from trusted commit ${result.trustedCommit}.`,
        );
    });

  command
    .command("validate")
    .description("Validate trusted and pending Mechanical Check configuration.")
    .action(async () => {
      const result = await context
        .application()
        .validateMechanicalChecks(context.signal);
      context
        .output()
        .data(
          result,
          `Validated ${String(result.plan.entries.length)} trusted Mechanical Check(s); no commands executed.`,
        );
    });

  command
    .command("run")
    .description(
      "Run trusted-baseline Mechanical Checks through the controlled runner (not an OS sandbox).",
    )
    .action(async () => {
      if (!context.output().isJson()) {
        writeExecutionWarning(context);
      }
      const result = await context
        .application()
        .runMechanicalChecks(context.signal);
      context
        .output()
        .data(
          result,
          `Mechanical Check review ${result.reviewId} finished with gate ${result.gate.status}: ${String(result.counts.applicable)} applicable, ${String(result.counts.runnable)} runnable, ${String(result.counts.executed)} executed, ${String(result.counts.skipped)} skipped, ${String(result.counts.unavailable)} unavailable.`,
        );
      if (result.gate.status === "BLOCKED") {
        throw new CliStatusError(MECHANICAL_CHECKS_BLOCKED_EXIT_CODE);
      }
    });

  return command;
}
