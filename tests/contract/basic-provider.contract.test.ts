import { describe, expect, it } from "vitest";

import { BasicCodeIntelligenceProvider } from "../../src/adapters/code-intelligence/basic-provider.js";
import { ChangeSetSchema } from "../../src/protocol/index.js";
import { defineCodeIntelligenceProviderContract } from "./code-intelligence-provider.contract.js";

const truncationWarning = {
  code: "PATCH_TRUNCATED",
  message: "Patch omitted because it exceeds the per-file byte limit.",
  details: { path: "src/OrderService.java" },
};

const binaryWarning = {
  code: "BINARY_FILE_SKIPPED",
  message: "Binary content is unavailable for analysis.",
  details: { path: "assets/logo.png" },
};

const changeSet = ChangeSetSchema.parse({
  schemaVersion: "1.0",
  scope: { kind: "working-tree" },
  baseCommit: "a".repeat(40),
  headCommit: "a".repeat(40),
  workingTreeFingerprint: "sha256:basic-provider-contract",
  files: [
    {
      path: "src/service.ts",
      status: "modified",
      binary: false,
      patch: "@@ -1 +1 @@\n-before\n+after",
      patchTruncated: false,
    },
    {
      path: "src/OrderService.java",
      status: "modified",
      binary: false,
      patchTruncated: true,
    },
    {
      path: "src/index.mjs",
      status: "added",
      binary: false,
      patch: "@@ -0,0 +1 @@\n+export const esm = true;",
      patchTruncated: false,
    },
    {
      path: "src/config.cjs",
      status: "added",
      binary: false,
      patch: "@@ -0,0 +1 @@\n+exports.config = true;",
      patchTruncated: false,
    },
    {
      path: "src/types.mts",
      status: "added",
      binary: false,
      patch: "@@ -0,0 +1 @@\n+export type Value = string;",
      patchTruncated: false,
    },
    {
      path: "src/runtime.cts",
      status: "added",
      binary: false,
      patch: "@@ -0,0 +1 @@\n+export = {};",
      patchTruncated: false,
    },
    {
      path: "src/Utf16Service.cs",
      status: "modified",
      binary: true,
      patchTruncated: false,
    },
    {
      path: "src/legacy.ts",
      status: "deleted",
      binary: false,
      patch: "@@ -1 +0,0 @@\n-export const legacy = true;",
      patchTruncated: false,
    },
    {
      path: "assets/logo.png",
      status: "modified",
      binary: true,
      patchTruncated: false,
    },
    {
      path: "README.md",
      status: "modified",
      binary: false,
      patch: "@@ -1 +1 @@\n-old\n+new",
      patchTruncated: false,
    },
  ],
  warnings: [truncationWarning, binaryWarning],
});

const unsupportedChangeSet = ChangeSetSchema.parse({
  schemaVersion: "1.0",
  scope: { kind: "working-tree" },
  workingTreeFingerprint: "sha256:unsupported-basic-provider-contract",
  files: [
    {
      path: "assets/archive.bin",
      status: "modified",
      binary: true,
      patchTruncated: false,
    },
  ],
  warnings: [
    {
      code: "BINARY_FILE_SKIPPED",
      message: "Binary content is unavailable for analysis.",
      details: { path: "assets/archive.bin" },
    },
  ],
});

defineCodeIntelligenceProviderContract({
  name: "Basic",
  createProvider: () => new BasicCodeIntelligenceProvider(),
  expectedProviderId: "basic",
  expectedUnsupportedWarningCode: "LIMITED_CODE_INTELLIGENCE",
  changeSet,
  repositoryRoot: process.cwd(),
  repositoryExistingPaths: [],
  unsupportedChangeSet,
});

describe("BasicCodeIntelligenceProvider", () => {
  it("is always available without repository tooling", async () => {
    await expect(
      new BasicCodeIntelligenceProvider().available(
        "/repository/does-not-need-to-exist",
        new AbortController().signal,
      ),
    ).resolves.toBe(true);
  });

  it("creates only file-level symbols for changed source files", async () => {
    const snapshot = await new BasicCodeIntelligenceProvider().analyze(
      changeSet,
      new AbortController().signal,
    );

    expect(snapshot.changedSymbols).toEqual([
      {
        symbolId: "file:src/service.ts",
        name: "src/service.ts",
        kind: "file",
        location: { path: "src/service.ts" },
      },
      {
        symbolId: "file:src/OrderService.java",
        name: "src/OrderService.java",
        kind: "file",
        location: { path: "src/OrderService.java" },
      },
      {
        symbolId: "file:src/index.mjs",
        name: "src/index.mjs",
        kind: "file",
        location: { path: "src/index.mjs" },
      },
      {
        symbolId: "file:src/config.cjs",
        name: "src/config.cjs",
        kind: "file",
        location: { path: "src/config.cjs" },
      },
      {
        symbolId: "file:src/types.mts",
        name: "src/types.mts",
        kind: "file",
        location: { path: "src/types.mts" },
      },
      {
        symbolId: "file:src/runtime.cts",
        name: "src/runtime.cts",
        kind: "file",
        location: { path: "src/runtime.cts" },
      },
      {
        symbolId: "file:src/Utf16Service.cs",
        name: "src/Utf16Service.cs",
        kind: "file",
        location: { path: "src/Utf16Service.cs" },
      },
      {
        symbolId: "file:src/legacy.ts",
        name: "src/legacy.ts",
        kind: "file",
        location: { path: "src/legacy.ts" },
      },
    ]);
    expect(snapshot.impactedSymbols).toEqual([]);
    expect(snapshot.impactPaths).toEqual([]);
    expect(snapshot.relatedTests).toEqual([]);
  });

  it("reports limited intelligence and preserves upstream warnings", async () => {
    const snapshot = await new BasicCodeIntelligenceProvider().analyze(
      changeSet,
      new AbortController().signal,
    );

    expect(snapshot.provider).toBe("basic");
    expect(snapshot.warnings).toContainEqual(truncationWarning);
    expect(snapshot.warnings).toContainEqual(binaryWarning);
    expect(snapshot.warnings).toContainEqual({
      code: "LIMITED_CODE_INTELLIGENCE",
      message:
        "Basic code intelligence reports changed files only; symbol extraction and impact analysis are unavailable.",
      details: { provider: "basic" },
    });
  });

  it("propagates cancellation before availability or analysis", async () => {
    const provider = new BasicCodeIntelligenceProvider();
    const controller = new AbortController();
    controller.abort();

    await expect(
      provider.available("/repository", controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(
      provider.analyze(changeSet, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
