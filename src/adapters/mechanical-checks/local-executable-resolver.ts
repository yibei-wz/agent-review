import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { LocalExecutableResolver } from "../../application/ports.js";

const REMOTE_REFERENCE_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u;
const SAFE_EXECUTABLE_SEGMENT_PATTERN = /^[A-Za-z0-9._+-]+$/u;

function isContainedPath(repositoryRoot: string, candidate: string): boolean {
  const repositoryRelativePath = relative(repositoryRoot, candidate);
  return (
    repositoryRelativePath.length > 0 &&
    !isAbsolute(repositoryRelativePath) &&
    repositoryRelativePath !== ".." &&
    !repositoryRelativePath.startsWith(`..${sep}`)
  );
}

function safeExecutableReference(executable: string): boolean {
  if (
    executable.length === 0 ||
    executable.includes("\0") ||
    executable.includes("\\") ||
    isAbsolute(executable) ||
    REMOTE_REFERENCE_PATTERN.test(executable)
  ) {
    return false;
  }
  const normalized = executable.startsWith("./")
    ? executable.slice(2)
    : executable;
  const segments = normalized.split("/");
  return (
    segments.length > 0 &&
    segments.every(
      (segment) =>
        segment.length > 0 &&
        segment !== "." &&
        segment !== ".." &&
        SAFE_EXECUTABLE_SEGMENT_PATTERN.test(segment),
    )
  );
}

async function executableFile(path: string): Promise<string | undefined> {
  try {
    const canonicalPath = await realpath(path);
    const metadata = await stat(canonicalPath);
    if (!metadata.isFile()) {
      return undefined;
    }
    await access(canonicalPath, constants.X_OK);
    return canonicalPath;
  } catch {
    return undefined;
  }
}

export class FileSystemLocalExecutableResolver implements LocalExecutableResolver {
  readonly #environment: Readonly<Record<string, string | undefined>>;

  public constructor(
    environment: Readonly<Record<string, string | undefined>> = process.env,
  ) {
    this.#environment = environment;
  }

  public async resolve(
    executable: string,
    repositoryRoot: string,
  ): Promise<string | undefined> {
    if (!safeExecutableReference(executable)) {
      return undefined;
    }
    let canonicalRoot: string;
    try {
      canonicalRoot = await realpath(repositoryRoot);
      if (!(await stat(canonicalRoot)).isDirectory()) {
        return undefined;
      }
    } catch {
      return undefined;
    }

    if (executable.includes("/")) {
      const relativeExecutable = executable.startsWith("./")
        ? executable.slice(2)
        : executable;
      const resolved = await executableFile(
        resolve(canonicalRoot, relativeExecutable),
      );
      return resolved !== undefined && isContainedPath(canonicalRoot, resolved)
        ? resolved
        : undefined;
    }

    const pathValue = this.#environment["PATH"];
    if (typeof pathValue !== "string" || pathValue.length === 0) {
      return undefined;
    }
    for (const directory of pathValue.split(delimiter)) {
      if (directory.length === 0 || !isAbsolute(directory)) {
        continue;
      }
      const resolved = await executableFile(join(directory, executable));
      if (resolved !== undefined) {
        return resolved;
      }
    }
    return undefined;
  }
}
