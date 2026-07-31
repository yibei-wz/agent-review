import {
  ChangedFileSchema,
  type ChangedFile,
  type ChangedFileStatus,
} from "../../protocol/change-set.js";
import {
  RelativePathSchema,
  ReviewWarningSchema,
  type ReviewWarning,
} from "../../protocol/common.js";

export const DEFAULT_PATCH_LIMITS = Object.freeze({
  perFileBytes: 256 * 1024,
  totalBytes: 2 * 1024 * 1024,
});

export interface PatchLimits {
  readonly perFileBytes: number;
  readonly totalBytes: number;
}

export interface GitChange {
  readonly path: string;
  readonly status: ChangedFileStatus;
  readonly oldPath?: string;
  readonly patch?: string;
  readonly patchOmittedReason?: "sensitive";
  readonly patchOutputTruncated?: boolean;
}

export interface FinalizedGitChanges {
  readonly files: readonly ChangedFile[];
  readonly warnings: readonly ReviewWarning[];
}

const BINARY_PATCH_PATTERN =
  /(?:^|\n)(?:Binary files .* differ|GIT binary patch)(?:\n|$)/u;
const GIT_OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const SCORED_STATUS_PATTERN = /^(?:C|R)(?:100|[0-9]{1,2})$/u;
const UNMERGED_STATUS_PATTERN = /^(?:AA|AU|DD|DU|UA|UD|UU)$/u;

function stripSingleTrailingLineFeed(output: string): string {
  return output.endsWith("\n") ? output.slice(0, -1) : output;
}

export function parseGitObjectId(output: string): string {
  const objectId = stripSingleTrailingLineFeed(output);
  if (!GIT_OBJECT_ID_PATTERN.test(objectId)) {
    throw new Error("Git output does not contain exactly one valid object ID");
  }
  return objectId;
}

export function parseGitCommitParents(
  output: string,
  expectedHead: string,
): readonly string[] {
  const line = stripSingleTrailingLineFeed(output);
  if (line.includes("\n") || line.includes("\r")) {
    throw new Error("Git parent output must contain exactly one line");
  }
  const objectIds = line.split(" ");
  const returnedHead = objectIds[0];
  if (returnedHead === undefined || returnedHead !== expectedHead) {
    throw new Error("Git parent output does not match the requested commit");
  }
  for (const objectId of objectIds) {
    parseGitObjectId(objectId);
  }
  return Object.freeze(objectIds.slice(1));
}

function statusFromCode(statusCode: string): ChangedFileStatus {
  if (UNMERGED_STATUS_PATTERN.test(statusCode)) {
    return "unmerged";
  }
  if (
    !SCORED_STATUS_PATTERN.test(statusCode) &&
    !/^(?:A|D|M|T|U)$/u.test(statusCode)
  ) {
    throw new Error(`Unsupported Git name-status code: ${statusCode}`);
  }
  const statusPrefix = statusCode.charAt(0);

  switch (statusPrefix) {
    case "A":
      return "added";
    case "C":
      return "copied";
    case "D":
      return "deleted";
    case "M":
      return "modified";
    case "R":
      return "renamed";
    case "T":
      return "type-changed";
    case "U":
      return "unmerged";
    default:
      throw new Error(`Unsupported Git name-status code: ${statusCode}`);
  }
}

function requiredToken(
  tokens: readonly string[],
  index: number,
  field: string,
): string {
  const token = tokens[index];
  if (token === undefined || token.length === 0) {
    throw new Error(`Git name-status output is missing ${field}`);
  }
  return token;
}

function parseRelativePath(path: string): string {
  return RelativePathSchema.parse(path);
}

export function parseGitNameStatus(output: string): readonly GitChange[] {
  if (output.length === 0) {
    return Object.freeze([]);
  }

  const tokens = output.split("\0");
  if (tokens.at(-1) === "") {
    tokens.pop();
  }

  const changes: GitChange[] = [];
  let index = 0;

  while (index < tokens.length) {
    const statusCode = requiredToken(tokens, index, "a status code");
    const status = statusFromCode(statusCode);
    index += 1;

    if (status === "renamed" || status === "copied") {
      const oldPath = parseRelativePath(
        requiredToken(tokens, index, "a source path"),
      );
      const path = parseRelativePath(
        requiredToken(tokens, index + 1, "a destination path"),
      );
      changes.push(Object.freeze({ oldPath, path, status }));
      index += 2;
      continue;
    }

    const path = parseRelativePath(requiredToken(tokens, index, "a path"));
    changes.push(Object.freeze({ path, status }));
    index += 1;
  }

  return Object.freeze(changes);
}

function createWarning(
  code: string,
  message: string,
  path: string,
  actualBytes: number,
  limitBytes: number,
  reason: "PER_FILE_LIMIT" | "TOTAL_LIMIT",
): ReviewWarning {
  return ReviewWarningSchema.parse({
    code,
    message,
    details: {
      actualBytes: String(actualBytes),
      limitBytes: String(limitBytes),
      path,
      reason,
    },
  });
}

function createChangedFile(
  change: GitChange,
  patch: string | undefined,
  binary: boolean,
  patchTruncated: boolean,
): ChangedFile {
  return ChangedFileSchema.parse({
    path: parseRelativePath(change.path),
    status: change.status,
    ...(change.oldPath === undefined
      ? {}
      : { oldPath: parseRelativePath(change.oldPath) }),
    binary,
    ...(patch === undefined ? {} : { patch }),
    patchTruncated,
  });
}

function createProcessLimitWarning(
  path: string,
  capturedBytes: number,
): ReviewWarning {
  return ReviewWarningSchema.parse({
    code: "PATCH_TRUNCATED",
    message: "Patch omitted because Git output exceeded its byte limit.",
    details: {
      capturedBytes: String(capturedBytes),
      path,
      reason: "PROCESS_OUTPUT_LIMIT",
    },
  });
}

function createSensitiveFileWarning(path: string): ReviewWarning {
  return ReviewWarningSchema.parse({
    code: "SENSITIVE_FILE_OMITTED",
    message: "Patch omitted because the file may contain sensitive data.",
    details: { path, reason: "SENSITIVE_PATH" },
  });
}

export function finalizeGitChanges(
  changes: readonly GitChange[],
  limits: PatchLimits = DEFAULT_PATCH_LIMITS,
): FinalizedGitChanges {
  const files: ChangedFile[] = [];
  const warnings: ReviewWarning[] = [];
  let totalPatchBytes = 0;

  for (const change of changes) {
    const binary =
      change.patch !== undefined && BINARY_PATCH_PATTERN.test(change.patch);
    if (binary) {
      files.push(createChangedFile(change, undefined, true, false));
      continue;
    }

    if (change.patchOmittedReason === "sensitive") {
      files.push(createChangedFile(change, undefined, false, true));
      warnings.push(createSensitiveFileWarning(change.path));
      continue;
    }

    if (change.patchOutputTruncated === true) {
      files.push(createChangedFile(change, undefined, false, true));
      warnings.push(
        createProcessLimitWarning(
          change.path,
          Buffer.byteLength(change.patch ?? "", "utf8"),
        ),
      );
      continue;
    }

    if (change.patch === undefined) {
      files.push(createChangedFile(change, undefined, false, false));
      continue;
    }

    const patchBytes = Buffer.byteLength(change.patch, "utf8");
    if (patchBytes > limits.perFileBytes) {
      files.push(createChangedFile(change, undefined, false, true));
      warnings.push(
        createWarning(
          "PATCH_TRUNCATED",
          "Patch omitted because it exceeds the per-file byte limit.",
          change.path,
          patchBytes,
          limits.perFileBytes,
          "PER_FILE_LIMIT",
        ),
      );
      continue;
    }

    if (totalPatchBytes + patchBytes > limits.totalBytes) {
      files.push(createChangedFile(change, undefined, false, true));
      warnings.push(
        createWarning(
          "PATCH_TRUNCATED",
          "Patch omitted because it exceeds the total patch byte limit.",
          change.path,
          patchBytes,
          limits.totalBytes,
          "TOTAL_LIMIT",
        ),
      );
      continue;
    }

    files.push(createChangedFile(change, change.patch, false, false));
    totalPatchBytes += patchBytes;
  }

  return Object.freeze({
    files: Object.freeze(files),
    warnings: Object.freeze(warnings),
  });
}
