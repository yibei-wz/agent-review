import { glob, lstat, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import type {
  MechanicalArtifact,
  MechanicalArtifactReader,
  MechanicalArtifactReadInput,
} from "../../application/ports.js";
import { MechanicalRepositoryPathSchema } from "../../protocol/index.js";

const DEFAULT_MAX_FILES = 64;
const DEFAULT_MAX_BYTES_PER_FILE = 2 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const GLOB_MAGIC = /[*?[\]{}()!+@]/u;

export type MechanicalArtifactReaderErrorCode =
  | "ARTIFACT_PATH_INVALID"
  | "ARTIFACT_PATH_ESCAPE"
  | "ARTIFACT_FILE_LIMIT"
  | "ARTIFACT_FILE_TOO_LARGE"
  | "ARTIFACT_TOTAL_TOO_LARGE"
  | "ARTIFACT_READ_FAILED";

export class MechanicalArtifactReaderError extends Error {
  public readonly code: MechanicalArtifactReaderErrorCode;

  public constructor(code: MechanicalArtifactReaderErrorCode) {
    super("Mechanical Check artifact input is unsafe or unreadable");
    this.name = "MechanicalArtifactReaderError";
    this.code = code;
  }
}

interface ArtifactReaderLimits {
  readonly maxFiles?: number;
  readonly maxBytesPerFile?: number;
  readonly maxTotalBytes?: number;
}

interface MatchedArtifact {
  readonly path: string;
  readonly canonicalPath: string;
  readonly byteLength: number;
}

function positiveInteger(value: number | undefined, fallback: number): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved <= 0) {
    throw new TypeError("Mechanical artifact limits must be positive integers");
  }
  return resolved;
}

function contained(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return (
    path === "" ||
    (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
  );
}

function staticPrefix(pattern: string): string {
  const segments = pattern.split("/");
  const firstMagic = segments.findIndex((segment) => GLOB_MAGIC.test(segment));
  if (firstMagic === -1) {
    return dirname(pattern);
  }
  return segments.slice(0, firstMagic).join("/") || ".";
}

function artifactError(
  error: unknown,
  fallback: MechanicalArtifactReaderErrorCode,
): MechanicalArtifactReaderError {
  return error instanceof MechanicalArtifactReaderError
    ? error
    : new MechanicalArtifactReaderError(fallback);
}

export class SafeMechanicalArtifactReader implements MechanicalArtifactReader {
  private readonly maxFiles: number;
  private readonly maxBytesPerFile: number;
  private readonly maxTotalBytes: number;

  public constructor(limits: ArtifactReaderLimits = {}) {
    this.maxFiles = positiveInteger(limits.maxFiles, DEFAULT_MAX_FILES);
    this.maxBytesPerFile = positiveInteger(
      limits.maxBytesPerFile,
      DEFAULT_MAX_BYTES_PER_FILE,
    );
    this.maxTotalBytes = positiveInteger(
      limits.maxTotalBytes,
      DEFAULT_MAX_TOTAL_BYTES,
    );
  }

  public async read(
    input: MechanicalArtifactReadInput,
    signal: AbortSignal,
  ): Promise<readonly MechanicalArtifact[]> {
    signal.throwIfAborted();
    const outputFiles = MechanicalRepositoryPathSchema.array()
      .readonly()
      .safeParse(input.outputFiles);
    if (!outputFiles.success) {
      throw new MechanicalArtifactReaderError("ARTIFACT_PATH_INVALID");
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = await realpath(input.repositoryRoot);
    } catch (error: unknown) {
      throw artifactError(error, "ARTIFACT_READ_FAILED");
    }

    for (const pattern of outputFiles.data) {
      signal.throwIfAborted();
      const prefix = resolve(canonicalRoot, staticPrefix(pattern));
      if (!contained(canonicalRoot, prefix)) {
        throw new MechanicalArtifactReaderError("ARTIFACT_PATH_ESCAPE");
      }
      try {
        const canonicalPrefix = await realpath(prefix);
        if (!contained(canonicalRoot, canonicalPrefix)) {
          throw new MechanicalArtifactReaderError("ARTIFACT_PATH_ESCAPE");
        }
      } catch (error: unknown) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          continue;
        }
        throw artifactError(error, "ARTIFACT_READ_FAILED");
      }
    }

    const relativePaths = new Set<string>();
    try {
      for await (const match of glob(outputFiles.data, {
        cwd: canonicalRoot,
      })) {
        signal.throwIfAborted();
        const normalized = match.replaceAll("\\", "/");
        const validated = MechanicalRepositoryPathSchema.safeParse(normalized);
        if (!validated.success) {
          throw new MechanicalArtifactReaderError("ARTIFACT_PATH_INVALID");
        }
        relativePaths.add(validated.data);
      }
    } catch (error: unknown) {
      throw artifactError(error, "ARTIFACT_READ_FAILED");
    }

    const sortedPaths = [...relativePaths].sort();
    if (sortedPaths.length > this.maxFiles) {
      throw new MechanicalArtifactReaderError("ARTIFACT_FILE_LIMIT");
    }

    const matched: MatchedArtifact[] = [];
    let totalBytes = 0;
    for (const path of sortedPaths) {
      signal.throwIfAborted();
      const lexicalPath = resolve(canonicalRoot, path);
      if (!contained(canonicalRoot, lexicalPath)) {
        throw new MechanicalArtifactReaderError("ARTIFACT_PATH_ESCAPE");
      }
      try {
        await lstat(lexicalPath);
        const canonicalPath = await realpath(lexicalPath);
        if (!contained(canonicalRoot, canonicalPath)) {
          throw new MechanicalArtifactReaderError("ARTIFACT_PATH_ESCAPE");
        }
        const metadata = await stat(canonicalPath);
        if (!metadata.isFile()) {
          continue;
        }
        if (metadata.size > this.maxBytesPerFile) {
          throw new MechanicalArtifactReaderError("ARTIFACT_FILE_TOO_LARGE");
        }
        totalBytes += metadata.size;
        if (totalBytes > this.maxTotalBytes) {
          throw new MechanicalArtifactReaderError("ARTIFACT_TOTAL_TOO_LARGE");
        }
        matched.push({
          path,
          canonicalPath,
          byteLength: metadata.size,
        });
      } catch (error: unknown) {
        throw artifactError(error, "ARTIFACT_READ_FAILED");
      }
    }

    const decoder = new TextDecoder("utf-8", { fatal: true });
    const artifacts: MechanicalArtifact[] = [];
    for (const artifact of matched) {
      signal.throwIfAborted();
      try {
        const bytes = await readFile(artifact.canonicalPath);
        if (bytes.byteLength > this.maxBytesPerFile) {
          throw new MechanicalArtifactReaderError("ARTIFACT_FILE_TOO_LARGE");
        }
        artifacts.push(
          Object.freeze({
            path: artifact.path,
            content: decoder.decode(bytes),
            byteLength: bytes.byteLength,
          }),
        );
      } catch (error: unknown) {
        throw artifactError(error, "ARTIFACT_READ_FAILED");
      }
    }
    return Object.freeze(artifacts);
  }
}
