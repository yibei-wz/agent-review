import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { StaticBuiltinPackRegistry } from "../../../../src/adapters/mechanical-checks/builtin-pack-registry.js";
import { YamlCheckPackLoader } from "../../../../src/adapters/mechanical-checks/yaml-check-pack-loader.js";
import type {
  TrustedExecutionConfigRef,
  TrustedExecutionConfigSource,
} from "../../../../src/application/ports.js";
import { DomainError } from "../../../../src/domain/errors.js";
import { CheckPackReferenceSchema } from "../../../../src/protocol/index.js";

const FIXTURE_URL = new URL(
  "../../../fixtures/mechanical-checks/packs/",
  import.meta.url,
);
const reference: TrustedExecutionConfigRef = Object.freeze({
  repositoryRoot: "/virtual/repository",
  commit: "b".repeat(40),
  baselineRule: "branch-base",
});

class MemoryTrustedSource implements TrustedExecutionConfigSource {
  public readonly reads: string[] = [];

  public constructor(private readonly contents: Uint8Array | undefined) {}

  public resolve(): Promise<TrustedExecutionConfigRef> {
    return Promise.resolve(reference);
  }

  public read(
    _reference: TrustedExecutionConfigRef,
    repositoryRelativePath: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | undefined> {
    signal.throwIfAborted();
    this.reads.push(repositoryRelativePath);
    return Promise.resolve(this.contents);
  }
}

function bytes(source: string): Uint8Array {
  return new TextEncoder().encode(source);
}

async function packFixture(
  name: "base.yaml" | "team-override.yaml",
): Promise<string> {
  return readFile(fileURLToPath(new URL(name, FIXTURE_URL)), "utf8");
}

async function expectPackError(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof DomainError)) {
      throw error;
    }
    expect(error.code).toBe("INVALID_CHECK_PACK");
    return;
  }
  throw new Error("Expected invalid Check Pack");
}

describe("YamlCheckPackLoader", () => {
  it("loads only the explicitly referenced local Pack", async () => {
    const source = new MemoryTrustedSource(
      bytes(await packFixture("base.yaml")),
    );
    const packReference = CheckPackReferenceSchema.parse({
      source: "path",
      path: ".agent-review/check-packs/base.yaml",
    });

    const loaded = await new YamlCheckPackLoader().load(
      source,
      reference,
      packReference,
      new AbortController().signal,
    );

    expect(loaded.packId).toBe("generic-core");
    expect(source.reads).toEqual([".agent-review/check-packs/base.yaml"]);
  });

  it.each([
    ["an absent referenced Pack", undefined],
    ["invalid YAML", bytes("schemaVersion: [")],
    [
      "unknown fields",
      bytes(
        'schemaVersion: "1.0"\npackId: invalid\ndisplayName: Invalid\npackVersion: "1"\nlanguages: [generic]\nchecks: []\nunknown: true\n',
      ),
    ],
    [
      "duplicate check IDs",
      bytes(
        'schemaVersion: "1.0"\npackId: duplicate\ndisplayName: Duplicate\npackVersion: "1"\nlanguages: [generic]\nchecks:\n  - &check\n    checkId: repeated\n    displayName: Repeated\n    language: generic\n    applicability: { scope: changed-files, globs: ["src/**/*"] }\n    commandId: duplicate\n    mode: advisory\n    required: false\n    roles: [test]\n    parser: { id: generic-exit-code }\n  - *check\n',
      ),
    ],
  ])("rejects %s", async (_name, contents) => {
    const source = new MemoryTrustedSource(contents);
    const packReference = CheckPackReferenceSchema.parse({
      source: "path",
      path: ".agent-review/check-packs/base.yaml",
    });

    await expectPackError(
      new YamlCheckPackLoader().load(
        source,
        reference,
        packReference,
        new AbortController().signal,
      ),
    );
  });

  it.each([
    ".agent-review/team.yaml",
    ".agent-review/check-packs/nested/team.yaml",
    ".agent-review/check-packs/team.yml",
  ])(
    "rejects a Pack path outside the approved local namespace: %s",
    async (path) => {
      const source = new MemoryTrustedSource(
        bytes(await packFixture("base.yaml")),
      );
      const packReference = CheckPackReferenceSchema.parse({
        source: "path",
        path,
      });

      await expectPackError(
        new YamlCheckPackLoader().load(
          source,
          reference,
          packReference,
          new AbortController().signal,
        ),
      );
      expect(source.reads).toEqual([]);
    },
  );
});

describe("StaticBuiltinPackRegistry", () => {
  it("validates, sorts, and returns immutable built-in fixture Packs", async () => {
    const loader = new YamlCheckPackLoader();
    const base = await loader.load(
      new MemoryTrustedSource(bytes(await packFixture("base.yaml"))),
      reference,
      CheckPackReferenceSchema.parse({
        source: "path",
        path: ".agent-review/check-packs/base.yaml",
      }),
      new AbortController().signal,
    );
    const team = await loader.load(
      new MemoryTrustedSource(bytes(await packFixture("team-override.yaml"))),
      reference,
      CheckPackReferenceSchema.parse({
        source: "path",
        path: ".agent-review/check-packs/team-override.yaml",
      }),
      new AbortController().signal,
    );
    const registry = new StaticBuiltinPackRegistry([team, base]);

    expect(registry.list().map((summary) => summary.packId)).toEqual([
      "generic-core",
      "team-core",
    ]);
    expect(registry.get("generic-core")).toEqual(base);
    expect(registry.get("missing")).toBeUndefined();
  });

  it("rejects duplicate or invalid built-in Pack IDs", async () => {
    const parsedPack = await new YamlCheckPackLoader().load(
      new MemoryTrustedSource(bytes(await packFixture("base.yaml"))),
      reference,
      CheckPackReferenceSchema.parse({
        source: "path",
        path: ".agent-review/check-packs/base.yaml",
      }),
      new AbortController().signal,
    );

    expect(
      () => new StaticBuiltinPackRegistry([parsedPack, parsedPack]),
    ).toThrow(DomainError);
    expect(() => new StaticBuiltinPackRegistry([{ invalid: true }])).toThrow(
      DomainError,
    );
  });
});
