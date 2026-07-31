import { Command } from "commander";

import type { CliCommandContext } from "../output.js";

export function createDoctorCommand(context: CliCommandContext): Command {
  return new Command("doctor")
    .description("Check local Agent Review dependencies and configuration.")
    .action(async () => {
      const result = await context.application().doctor(context.signal);
      const human = result.checks
        .map(
          (check) =>
            `${check.ok ? "PASS" : "FAIL"} ${check.id}: ${check.summary}`,
        )
        .join("\n");
      context.output().data(result, human);
    });
}
