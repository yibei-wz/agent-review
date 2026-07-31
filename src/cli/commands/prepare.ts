import { Command, InvalidArgumentError } from "commander";

import {
  ReviewRequestSchema,
  type ChangeScope,
  type ReviewRequest,
} from "../../protocol/index.js";
import type { CliCommandContext } from "../output.js";

type ScopeKind = ChangeScope["kind"];
type Provider = ReviewRequest["provider"];

interface PrepareOptions {
  readonly acceptanceCriterion: readonly string[];
  readonly baseRef?: string;
  readonly changeDescription?: string;
  readonly commit?: string;
  readonly issue: readonly string[];
  readonly provider: Provider;
  readonly requirement?: string;
  readonly scope: ScopeKind;
}

function collect(
  value: string,
  previous: readonly string[],
): readonly string[] {
  return [...previous, value];
}

function parseScope(value: string): ScopeKind {
  if (
    value === "working-tree" ||
    value === "staged" ||
    value === "branch" ||
    value === "commit"
  ) {
    return value;
  }
  throw new InvalidArgumentError(
    "Invalid scope. Expected working-tree, staged, branch, or commit.",
  );
}

function parseProvider(value: string): Provider {
  if (value === "auto" || value === "crg" || value === "basic") {
    return value;
  }
  throw new InvalidArgumentError(
    "Invalid provider. Expected auto, crg, or basic.",
  );
}

function changeScope(options: PrepareOptions): ChangeScope {
  switch (options.scope) {
    case "working-tree":
    case "staged":
      return { kind: options.scope };
    case "branch":
      if (options.baseRef === undefined) {
        throw new InvalidArgumentError(
          "Branch scope requires the --base-ref option.",
        );
      }
      return { kind: "branch", baseRef: options.baseRef };
    case "commit":
      if (options.commit === undefined) {
        throw new InvalidArgumentError(
          "Commit scope requires the --commit option.",
        );
      }
      return { kind: "commit", commit: options.commit };
  }
}

export function createPrepareCommand(context: CliCommandContext): Command {
  return new Command("prepare")
    .description("Freeze selected Git changes into an immutable review.")
    .option(
      "--scope <scope>",
      "working-tree, staged, branch, or commit",
      parseScope,
      "working-tree",
    )
    .option("--base-ref <reference>", "base reference for branch scope")
    .option("--commit <reference>", "commit reference for commit scope")
    .option(
      "--provider <provider>",
      "auto, crg, or basic",
      parseProvider,
      "auto",
    )
    .option("--requirement <text>", "review requirement")
    .option(
      "--acceptance-criterion <text>",
      "acceptance criterion; may be repeated",
      collect,
      [],
    )
    .option("--change-description <text>", "normalized change description")
    .option(
      "--issue <reference>",
      "issue reference; may be repeated",
      collect,
      [],
    )
    .action(async (options: PrepareOptions) => {
      const request = ReviewRequestSchema.parse({
        schemaVersion: "1.0",
        repositoryRoot: context.repositoryRoot(),
        scope: changeScope(options),
        provider: options.provider,
        ...(options.requirement === undefined
          ? {}
          : { requirement: options.requirement }),
        acceptanceCriteria: options.acceptanceCriterion,
        ...(options.changeDescription === undefined
          ? {}
          : { changeDescription: options.changeDescription }),
        issueReferences: options.issue,
      });
      const result = await context
        .application()
        .prepareReview(request, context.signal);
      context
        .output()
        .data(
          result,
          `Prepared review ${result.reviewId} with ${result.provider}; ${String(result.warnings.length)} warning(s).`,
        );
    });
}
