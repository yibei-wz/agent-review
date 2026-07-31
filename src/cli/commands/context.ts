import { Command, InvalidArgumentError } from "commander";

import { ReviewerRoleSchema, type ReviewerRole } from "../../protocol/index.js";
import type { CliCommandContext } from "../output.js";

interface ContextOptions {
  readonly role: ReviewerRole;
}

function parseRole(value: string): ReviewerRole {
  const parsed = ReviewerRoleSchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidArgumentError(
      "Invalid role. Expected correctness, security, architecture, or test.",
    );
  }
  return parsed.data;
}

export function createContextCommand(context: CliCommandContext): Command {
  return new Command("context")
    .description("Print role-scoped reviewer context.")
    .argument("<review-id>", "review identifier")
    .requiredOption("--role <role>", "reviewer role", parseRole)
    .action(async (reviewId: string, options: ContextOptions) => {
      const result = await context
        .application()
        .getRoleContext(reviewId, options.role);
      context.output().data(result, JSON.stringify(result, undefined, 2));
    });
}
