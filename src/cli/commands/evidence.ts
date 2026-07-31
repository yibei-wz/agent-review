import { Command } from "commander";

import type { RunEvidenceChecksInput } from "../../application/run-evidence-checks.js";
import type { CliCommandContext } from "../output.js";

export function createEvidenceCommand(context: CliCommandContext): Command {
  return new Command("evidence")
    .description("Run selected allowlisted deterministic evidence checks.")
    .argument("<review-id>", "review identifier")
    .argument("[command-ids...]", "allowlisted evidence command identifiers")
    .action(async (reviewId: string, commandIds: readonly string[]) => {
      const input: RunEvidenceChecksInput = { reviewId, commandIds };
      const result = await context
        .application()
        .runEvidenceChecks(input, context.signal);
      context
        .output()
        .data(
          result,
          `Completed ${String(result.length)} evidence check(s) for ${reviewId}.`,
        );
    });
}
