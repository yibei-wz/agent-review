import { Command } from "commander";

import type { CliCommandContext } from "../output.js";

export function createFinalizeCommand(context: CliCommandContext): Command {
  return new Command("finalize")
    .description("Build and persist deterministic review reports.")
    .argument("<review-id>", "review identifier")
    .action(async (reviewId: string) => {
      const result = await context.application().finalizeReview(reviewId);
      context
        .output()
        .data(
          { report: result.report },
          `Finalized review ${result.report.reviewId}.`,
        );
    });
}
