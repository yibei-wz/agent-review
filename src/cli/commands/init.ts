import { lstat, mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Command, InvalidArgumentError } from "commander";
import { z } from "zod";

import {
  MECHANICAL_CHECKS_EXECUTION_WARNING_CODE,
  MECHANICAL_CHECKS_EXECUTION_WARNING_MESSAGE,
} from "../../application/initialize-check-pack.js";
import { DomainError } from "../../domain/errors.js";
import type { CliCommandContext } from "../output.js";

const CONFIG_CONTENT = 'schemaVersion: "1.0"\nevidenceCommands: []\n';
const POLICY_CONTENT = 'schemaVersion: "1.0"\nrules: []\n';
const FileSystemErrorSchema = z.object({ code: z.string() });

interface InitOptions {
  readonly checkPack?: string;
  readonly force?: boolean;
}

interface InitializedFile {
  readonly path: string;
  readonly status: "created" | "overwritten" | "preserved";
}

function missingFile(error: unknown): boolean {
  const parsed = FileSystemErrorSchema.safeParse(error);
  return parsed.success && parsed.data.code === "ENOENT";
}

async function existingEntry(
  path: string,
): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(path);
  } catch (error: unknown) {
    if (missingFile(error)) {
      return undefined;
    }
    throw new DomainError(
      "REVIEW_STORAGE_ERROR",
      "The repository configuration path could not be inspected.",
    );
  }
}

async function configurationDirectory(repositoryRoot: string): Promise<string> {
  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(repositoryRoot);
    const metadata = await stat(canonicalRoot);
    if (!metadata.isDirectory()) {
      throw new Error("Not a directory.");
    }
  } catch {
    throw new DomainError(
      "INVALID_REVIEW_PATH",
      "The selected repository path is invalid.",
    );
  }

  const path = join(canonicalRoot, ".agent-review");
  const entry = await existingEntry(path);
  if (entry === undefined) {
    try {
      await mkdir(path, { mode: 0o700 });
      return path;
    } catch {
      throw new DomainError(
        "REVIEW_STORAGE_ERROR",
        "The repository configuration directory could not be created.",
      );
    }
  }
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    throw new DomainError(
      "INVALID_REVIEW_PATH",
      "The repository configuration directory is unsafe.",
    );
  }
  return path;
}

async function initializeFile(
  directory: string,
  fileName: string,
  content: string,
  force: boolean,
): Promise<InitializedFile> {
  const path = join(directory, fileName);
  const entry = await existingEntry(path);
  if (entry !== undefined) {
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new DomainError(
        "INVALID_REVIEW_PATH",
        "A repository configuration file path is unsafe.",
      );
    }
    if (!force) {
      return { path: `.agent-review/${fileName}`, status: "preserved" };
    }
  }

  try {
    await writeFile(path, content, {
      encoding: "utf8",
      flag: entry === undefined ? "wx" : "w",
      mode: 0o600,
    });
  } catch {
    throw new DomainError(
      "REVIEW_STORAGE_ERROR",
      "A repository configuration file could not be written.",
    );
  }
  return {
    path: `.agent-review/${fileName}`,
    status: entry === undefined ? "created" : "overwritten",
  };
}

export function createInitCommand(context: CliCommandContext): Command {
  return new Command("init")
    .description("Create the local Agent Review configuration files.")
    .option("--force", "overwrite existing configuration files")
    .option(
      "--check-pack <pack>",
      "enable a built-in Pack as pending trusted-baseline configuration",
    )
    .action(async (options: InitOptions) => {
      if (options.checkPack !== undefined) {
        if (options.force === true) {
          throw new InvalidArgumentError(
            "--force cannot be combined with --check-pack.",
          );
        }
        if (!context.output().isJson()) {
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
        const result = await context
          .application()
          .initializeCheckPack(options.checkPack);
        context
          .output()
          .data(
            result,
            `Initialized Pack ${result.packId} as pending configuration; commit it before a later trusted-baseline Review can activate it.`,
          );
        return;
      }
      const directory = await configurationDirectory(context.repositoryRoot());
      const files = await Promise.all([
        initializeFile(
          directory,
          "config.yaml",
          CONFIG_CONTENT,
          options.force === true,
        ),
        initializeFile(
          directory,
          "policies.yaml",
          POLICY_CONTENT,
          options.force === true,
        ),
      ]);
      const changed = files.filter((file) => file.status !== "preserved");
      context
        .output()
        .data(
          { files },
          `Initialized ${String(changed.length)} file(s); preserved ${String(files.length - changed.length)}.`,
        );
    });
}
