import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

import type { CodeIntelligenceProvider } from "../../src/application/ports.js";
import {
  CodeIntelligenceSnapshotSchema,
  RelativePathSchema,
  type ChangeSet,
  type CodeIntelligenceSnapshot,
} from "../../src/protocol/index.js";

export interface CodeIntelligenceProviderContractOptions {
  readonly changeSet: ChangeSet;
  readonly createProvider: () => CodeIntelligenceProvider;
  readonly expectedProviderId: string;
  readonly expectedUnsupportedWarningCode: string;
  readonly name: string;
  readonly repositoryRoot: string;
  readonly repositoryExistingPaths: readonly string[];
  readonly unsupportedChangeSet: ChangeSet;
}

function isContained(root: string, target: string): boolean {
  const relativePath = relative(root, target);
  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`) &&
    !isAbsolute(relativePath)
  );
}

function referencedPaths(
  snapshot: CodeIntelligenceSnapshot,
): readonly string[] {
  return [
    ...snapshot.changedSymbols.map((symbol) => symbol.location.path),
    ...snapshot.impactedSymbols.map((symbol) => symbol.location.path),
    ...snapshot.relatedTests.map((test) => test.path),
  ];
}

function allowedPaths(
  changeSet: ChangeSet,
  repositoryExistingPaths: readonly string[],
): ReadonlySet<string> {
  const paths = new Set(repositoryExistingPaths);
  for (const file of changeSet.files) {
    paths.add(file.path);
    if (file.oldPath !== undefined) {
      paths.add(file.oldPath);
    }
  }
  return paths;
}

export function defineCodeIntelligenceProviderContract(
  options: CodeIntelligenceProviderContractOptions,
): void {
  describe(`${options.name} CodeIntelligenceProvider contract`, () => {
    it("returns its own provider ID", async () => {
      const provider = options.createProvider();
      const snapshot = CodeIntelligenceSnapshotSchema.parse(
        await provider.analyze(options.changeSet, new AbortController().signal),
      );

      expect(provider.id).toBe(options.expectedProviderId);
      expect(snapshot.provider).toBe(provider.id);
    });

    it("returns only repository-relative paths that are changed or known to exist", async () => {
      const canonicalRoot = await realpath(options.repositoryRoot);
      for (const path of options.repositoryExistingPaths) {
        const canonicalPath = await realpath(join(canonicalRoot, path));
        expect(isContained(canonicalRoot, canonicalPath)).toBe(true);
      }

      const snapshot = await options
        .createProvider()
        .analyze(options.changeSet, new AbortController().signal);
      const allowed = allowedPaths(
        options.changeSet,
        options.repositoryExistingPaths,
      );

      for (const path of referencedPaths(snapshot)) {
        expect(RelativePathSchema.safeParse(path).success).toBe(true);
        expect(allowed.has(path)).toBe(true);
      }
    });

    it("returns deterministic output for equal input", async () => {
      const provider = options.createProvider();
      const first = await provider.analyze(
        options.changeSet,
        new AbortController().signal,
      );
      const repeated = await provider.analyze(
        options.changeSet,
        new AbortController().signal,
      );
      const fresh = await options
        .createProvider()
        .analyze(options.changeSet, new AbortController().signal);

      expect(repeated).toEqual(first);
      expect(fresh).toEqual(first);
      expect(JSON.stringify(repeated)).toBe(JSON.stringify(first));
      expect(JSON.stringify(fresh)).toBe(JSON.stringify(first));
    });

    it("warns instead of throwing when symbol extraction is unsupported", async () => {
      const snapshot = await options
        .createProvider()
        .analyze(options.unsupportedChangeSet, new AbortController().signal);

      expect(snapshot.warnings.map((warning) => warning.code)).toContain(
        options.expectedUnsupportedWarningCode,
      );
    });
  });
}
