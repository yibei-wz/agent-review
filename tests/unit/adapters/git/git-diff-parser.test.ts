import { describe, expect, it } from "vitest";

import {
  finalizeGitChanges,
  parseGitCommitParents,
  parseGitNameStatus,
  parseGitObjectId,
} from "../../../../src/adapters/git/git-diff-parser.js";

const HEAD_COMMIT = "a".repeat(40);
const FIRST_PARENT = "b".repeat(40);
const SECOND_PARENT = "c".repeat(40);

describe("parseGitNameStatus", () => {
  it("parses tracked statuses, renames, deletions, additions, and spaces", () => {
    const output = [
      "M",
      "src/modified.ts",
      "R100",
      "src/old name.ts",
      "src/new name.ts",
      "D",
      "src/deleted.ts",
      "A",
      "src/new file.ts",
      "",
    ].join("\0");

    expect(parseGitNameStatus(output)).toEqual([
      { path: "src/modified.ts", status: "modified" },
      {
        oldPath: "src/old name.ts",
        path: "src/new name.ts",
        status: "renamed",
      },
      { path: "src/deleted.ts", status: "deleted" },
      { path: "src/new file.ts", status: "added" },
    ]);
  });

  it("rejects paths that are not repository-relative POSIX paths", () => {
    expect(() => parseGitNameStatus("M\0../outside.ts\0")).toThrow();
    expect(() => parseGitNameStatus("M\0/absolute.ts\0")).toThrow();
    expect(() => parseGitNameStatus("M\0src\\windows.ts\0")).toThrow();
  });

  it.each(["MALFORMED", "R101", "R-1", "C999"])(
    "rejects malformed complete status token %s",
    (status) => {
      expect(() => parseGitNameStatus(`${status}\0src/file.ts\0`)).toThrow();
    },
  );
});

describe("Git object output parsing", () => {
  it("parses SHA-1 and SHA-256 object identifiers", () => {
    expect(parseGitObjectId(`${HEAD_COMMIT}\n`)).toBe(HEAD_COMMIT);
    expect(parseGitObjectId("d".repeat(64))).toBe("d".repeat(64));
  });

  it.each(["", "abc", "A".repeat(40), `${HEAD_COMMIT}\n${FIRST_PARENT}`])(
    "rejects malformed object identifier output %j",
    (output) => {
      expect(() => parseGitObjectId(output)).toThrow();
    },
  );

  it("parses and validates a commit's parent line", () => {
    expect(
      parseGitCommitParents(
        `${HEAD_COMMIT} ${FIRST_PARENT} ${SECOND_PARENT}\n`,
        HEAD_COMMIT,
      ),
    ).toEqual([FIRST_PARENT, SECOND_PARENT]);
  });

  it("rejects a mismatched head or malformed parent line", () => {
    expect(() =>
      parseGitCommitParents(`${FIRST_PARENT} ${SECOND_PARENT}\n`, HEAD_COMMIT),
    ).toThrow();
    expect(() =>
      parseGitCommitParents(`${HEAD_COMMIT} malformed\n`, HEAD_COMMIT),
    ).toThrow();
    expect(() =>
      parseGitCommitParents(
        `${HEAD_COMMIT} ${FIRST_PARENT}\n${SECOND_PARENT}\n`,
        HEAD_COMMIT,
      ),
    ).toThrow();
  });
});

describe("finalizeGitChanges", () => {
  it("preserves text patches, emits untracked additions, and omits binary patches", () => {
    const textPatch = [
      "diff --git a/src/modified.ts b/src/modified.ts",
      "@@ -1 +1 @@",
      "-before",
      "+after",
    ].join("\n");
    const untrackedPatch = [
      "diff --git a/src/new file.ts b/src/new file.ts",
      "new file mode 100644",
      "@@ -0,0 +1 @@",
      "+new content",
    ].join("\n");
    const binaryPatch = [
      "diff --git a/assets/image.bin b/assets/image.bin",
      "Binary files a/assets/image.bin and b/assets/image.bin differ",
    ].join("\n");
    const gitBinaryPatch = [
      "diff --git a/assets/archive.bin b/assets/archive.bin",
      "GIT binary patch",
      "literal 3",
      "KcmZQzWC8#H2mk;8",
    ].join("\n");

    const result = finalizeGitChanges([
      { path: "src/modified.ts", status: "modified", patch: textPatch },
      { path: "src/new file.ts", status: "untracked", patch: untrackedPatch },
      { path: "assets/image.bin", status: "modified", patch: binaryPatch },
      {
        path: "assets/archive.bin",
        status: "modified",
        patch: gitBinaryPatch,
      },
    ]);

    expect(result.files).toEqual([
      {
        path: "src/modified.ts",
        status: "modified",
        binary: false,
        patch: textPatch,
        patchTruncated: false,
      },
      {
        path: "src/new file.ts",
        status: "untracked",
        binary: false,
        patch: untrackedPatch,
        patchTruncated: false,
      },
      {
        path: "assets/image.bin",
        status: "modified",
        binary: true,
        patchTruncated: false,
      },
      {
        path: "assets/archive.bin",
        status: "modified",
        binary: true,
        patchTruncated: false,
      },
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("warns and omits a patch larger than the per-file limit", () => {
    const patch = "x".repeat(256 * 1024 + 1);

    const result = finalizeGitChanges([
      { path: "src/large.ts", status: "modified", patch },
    ]);

    expect(result.files).toEqual([
      {
        path: "src/large.ts",
        status: "modified",
        binary: false,
        patchTruncated: true,
      },
    ]);
    expect(result.warnings).toEqual([
      {
        code: "PATCH_TRUNCATED",
        message: "Patch omitted because it exceeds the per-file byte limit.",
        details: {
          actualBytes: String(256 * 1024 + 1),
          limitBytes: String(256 * 1024),
          path: "src/large.ts",
          reason: "PER_FILE_LIMIT",
        },
      },
    ]);
  });

  it("warns and omits patches that would exceed the total limit", () => {
    const result = finalizeGitChanges(
      [
        { path: "src/first.ts", status: "modified", patch: "123456" },
        { path: "src/second.ts", status: "modified", patch: "abcdef" },
      ],
      { perFileBytes: 10, totalBytes: 10 },
    );

    expect(result.files).toEqual([
      {
        path: "src/first.ts",
        status: "modified",
        binary: false,
        patch: "123456",
        patchTruncated: false,
      },
      {
        path: "src/second.ts",
        status: "modified",
        binary: false,
        patchTruncated: true,
      },
    ]);
    expect(result.warnings).toEqual([
      {
        code: "PATCH_TRUNCATED",
        message: "Patch omitted because it exceeds the total patch byte limit.",
        details: {
          actualBytes: "6",
          limitBytes: "10",
          path: "src/second.ts",
          reason: "TOTAL_LIMIT",
        },
      },
    ]);
  });

  it("warns when the Git process stops buffering an oversized patch", () => {
    const result = finalizeGitChanges([
      {
        path: "src/process-limited.ts",
        status: "modified",
        patch: "partial patch",
        patchOutputTruncated: true,
      },
    ]);

    expect(result.files).toEqual([
      {
        path: "src/process-limited.ts",
        status: "modified",
        binary: false,
        patchTruncated: true,
      },
    ]);
    expect(result.warnings).toEqual([
      {
        code: "PATCH_TRUNCATED",
        message: "Patch omitted because Git output exceeded its byte limit.",
        details: {
          capturedBytes: String(Buffer.byteLength("partial patch", "utf8")),
          path: "src/process-limited.ts",
          reason: "PROCESS_OUTPUT_LIMIT",
        },
      },
    ]);
  });

  it("omits sensitive patches with an explicit warning", () => {
    const result = finalizeGitChanges([
      {
        path: ".env",
        status: "modified",
        patchOmittedReason: "sensitive",
      },
    ]);

    expect(result.files).toEqual([
      {
        path: ".env",
        status: "modified",
        binary: false,
        patchTruncated: true,
      },
    ]);
    expect(result.warnings).toEqual([
      {
        code: "SENSITIVE_FILE_OMITTED",
        message: "Patch omitted because the file may contain sensitive data.",
        details: { path: ".env", reason: "SENSITIVE_PATH" },
      },
    ]);
  });
});
