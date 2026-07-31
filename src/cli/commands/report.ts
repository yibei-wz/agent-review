import { Command } from "commander";

import type { CliCommandContext } from "../output.js";

interface ReportOptions {
  readonly path?: boolean;
}

export function createReportCommand(context: CliCommandContext): Command {
  return new Command("report")
    .description("Print a finalized Markdown report or its local path.")
    .argument("<review-id>", "review identifier")
    .option("--path", "print the repository-relative Markdown report path")
    .action(async (reviewId: string, options: ReportOptions) => {
      const stored = await context.application().getReviewReport(reviewId);
      if (options.path === true) {
        const path = context.application().reportPath(reviewId);
        context.output().data({ path }, path);
        return;
      }
      const output = context.output();
      if (context.output().isJson()) {
        output.data(stored.report, JSON.stringify(stored.report, undefined, 2));
        return;
      }
      output.document(stored.markdown);
    });
}
