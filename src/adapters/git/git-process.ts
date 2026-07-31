import { execa } from "execa";

const GIT_TIMEOUT_MS = 30_000;
export const GIT_METADATA_OUTPUT_LIMIT_BYTES = 8 * 1024 * 1024;

export interface GitProcessResult {
  readonly exitCode: number | null;
  readonly failed: boolean;
  readonly isMaxBuffer: boolean;
  readonly stderr: string;
  readonly stdout: string;
}

export async function runGit(
  repositoryRoot: string,
  arguments_: readonly string[],
  signal: AbortSignal,
  maxBuffer: number = GIT_METADATA_OUTPUT_LIMIT_BYTES,
): Promise<GitProcessResult> {
  signal.throwIfAborted();
  const cancelSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(GIT_TIMEOUT_MS),
  ]);
  const result = await execa("git", arguments_, {
    cancelSignal,
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer,
    reject: false,
    shell: false,
  });

  if (result.isCanceled) {
    cancelSignal.throwIfAborted();
    throw new Error("Git process was canceled");
  }

  return Object.freeze({
    exitCode: result.exitCode ?? null,
    failed: result.failed,
    isMaxBuffer: result.isMaxBuffer,
    stderr: result.stderr,
    stdout: result.stdout,
  });
}
