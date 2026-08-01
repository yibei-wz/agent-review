import { createInterface } from "node:readline/promises";

import { Command, InvalidArgumentError } from "commander";

import type { SetupCodexRepositoryResult } from "../../application/setup-codex-repository.js";
import type { AgentReviewApplication } from "../../composition-root.js";
import type { CliCommandContext, CliOutput } from "../output.js";

export interface SetupActionOptions {
  readonly checks: string;
  readonly host: string;
  readonly yes?: boolean;
}

export interface SetupActionContext {
  readonly application: () => Pick<
    AgentReviewApplication,
    "doctor" | "setupCodexRepository"
  >;
  readonly output: () => Pick<CliOutput, "data" | "isJson">;
  readonly signal: AbortSignal;
}

export type SetupConfirmation = () => Promise<boolean>;

async function confirmSetup(): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new InvalidArgumentError(
      "Interactive confirmation requires a terminal; pass --yes to apply the setup plan.",
    );
  }
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = await prompt.question("Apply this setup plan? [y/N] ");
    return /^(?:y|yes)$/iu.test(answer.trim());
  } finally {
    prompt.close();
  }
}

function planSummary(result: SetupCodexRepositoryResult): string {
  return [
    "Agent Review setup plan:",
    `Host: ${result.host}`,
    `Detected languages: ${result.detectedLanguages.join(", ") || "none"}`,
    `Mechanical Packs: ${result.selectedPacks.join(", ")}`,
    "Files:",
    ...result.files.map((file) => `- ${file.path} (${file.status})`),
    "No candidate repository command will run during setup.",
  ].join("\n");
}

export function createSetupCommand(context: CliCommandContext): Command {
  return new Command("setup")
    .description(
      "Set up Agent Review, Codex integration, and pending Mechanical Checks.",
    )
    .option("--host <host>", "host integration to install", "codex")
    .option("--checks <mode>", "Mechanical Check selection mode", "auto")
    .option("-y, --yes", "apply the setup plan without an interactive prompt")
    .action((options: SetupActionOptions) =>
      runSetupAction(context, options, confirmSetup),
    );
}

export async function runSetupAction(
  context: SetupActionContext,
  options: SetupActionOptions,
  confirm: SetupConfirmation,
): Promise<void> {
  if (options.host !== "codex" || options.checks !== "auto") {
    throw new InvalidArgumentError(
      "Only --host codex and --checks auto are currently supported.",
    );
  }
  if (context.output().isJson() && options.yes !== true) {
    throw new InvalidArgumentError("JSON setup requires --yes.");
  }
  const application = context.application();
  const plan = await application.setupCodexRepository(false);
  if (options.yes !== true) {
    context.output().data(plan, planSummary(plan));
    if (!(await confirm())) {
      context
        .output()
        .data(
          { ...plan, cancelled: true },
          "Setup cancelled; no files were written.",
        );
      return;
    }
  }
  const result = await application.setupCodexRepository(true);
  const doctor = await application.doctor(context.signal);
  context
    .output()
    .data(
      { ...result, doctor },
      [
        `Set up ${String(result.files.length)} repository file(s).`,
        `Mechanical Packs remain ${result.activation} until the configuration is reviewed and committed.`,
        `Doctor: ${doctor.ok ? "PASS" : "completed with optional or required checks unavailable"}.`,
      ].join("\n"),
    );
}
