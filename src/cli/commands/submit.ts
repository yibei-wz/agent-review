import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { Command, InvalidArgumentError } from "commander";

import type { SubmitFindingsInput } from "../../application/submit-findings.js";
import { DomainError } from "../../domain/errors.js";
import {
  FindingSchema,
  ReviewerRoleSchema,
  type ReviewerRole,
} from "../../protocol/index.js";
import type { CliCommandContext } from "../output.js";

interface SubmitOptions {
  readonly findings: string;
  readonly role: ReviewerRole;
  readonly snapshotHash: string;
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

function containedPath(root: string, path: string): boolean {
  const repositoryRelative = relative(root, path);
  return (
    repositoryRelative.length > 0 &&
    !isAbsolute(repositoryRelative) &&
    repositoryRelative !== ".." &&
    !repositoryRelative.startsWith(`..${sep}`)
  );
}

async function readFindings(repositoryRoot: string, path: string) {
  try {
    const canonicalRoot = await realpath(repositoryRoot);
    const canonicalPath = await realpath(resolve(canonicalRoot, path));
    const metadata = await stat(canonicalPath);
    if (!containedPath(canonicalRoot, canonicalPath) || !metadata.isFile()) {
      throw new DomainError(
        "INVALID_REVIEW_PATH",
        "The findings input path is invalid.",
      );
    }
    const source = await readFile(canonicalPath, "utf8");
    const parsed: unknown = JSON.parse(source);
    return FindingSchema.array().readonly().parse(parsed);
  } catch (error: unknown) {
    if (error instanceof DomainError) {
      throw error;
    }
    throw new DomainError(
      "INVALID_FINDING",
      "The findings input file is invalid.",
    );
  }
}

export function createSubmitCommand(context: CliCommandContext): Command {
  return new Command("submit")
    .description("Validate and persist structured reviewer findings.")
    .argument("<review-id>", "review identifier")
    .requiredOption("--role <role>", "reviewer role", parseRole)
    .requiredOption("--snapshot-hash <hash>", "immutable review snapshot hash")
    .requiredOption(
      "--findings <path>",
      "repository-contained JSON file containing a findings array",
    )
    .action(async (reviewId: string, options: SubmitOptions) => {
      const input: SubmitFindingsInput = {
        reviewId,
        snapshotHash: options.snapshotHash,
        role: options.role,
        findings: await readFindings(
          context.repositoryRoot(),
          options.findings,
        ),
      };
      const result = await context.application().submitFindings(input);
      context
        .output()
        .data(
          result,
          `Stored ${String(result.findings.length)} finding(s) for ${result.reviewId}.`,
        );
    });
}
