import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { YamlChecksConfigLoader } from "../../../../src/adapters/mechanical-checks/yaml-checks-config-loader.js";
import type {
  TrustedExecutionConfigRef,
  TrustedExecutionConfigSource,
} from "../../../../src/application/ports.js";
import { DomainError } from "../../../../src/domain/errors.js";

const FIXTURE_URL = new URL(
  "../../../fixtures/mechanical-checks/config/",
  import.meta.url,
);
const reference: TrustedExecutionConfigRef = Object.freeze({
  repositoryRoot: "/virtual/repository",
  commit: "a".repeat(40),
  baselineRule: "working-tree-head",
});

class MemoryTrustedSource implements TrustedExecutionConfigSource {
  public readonly reads: string[] = [];

  public constructor(private readonly files: ReadonlyMap<string, Uint8Array>) {}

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
    return Promise.resolve(this.files.get(repositoryRelativePath));
  }
}

function bytes(source: string): Uint8Array {
  return new TextEncoder().encode(source);
}

async function fixture(name: "conflict.yaml" | "valid.yaml"): Promise<string> {
  return readFile(fileURLToPath(new URL(name, FIXTURE_URL)), "utf8");
}

async function expectConfigError(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof DomainError)) {
      throw error;
    }
    expect(error.code).toBe("INVALID_MECHANICAL_CHECK_CONFIG");
    return;
  }
  throw new Error("Expected invalid Mechanical Check configuration");
}

describe("YamlChecksConfigLoader", () => {
  it("returns undefined only when the trusted tree proves checks.yaml absent", async () => {
    const source = new MemoryTrustedSource(new Map());

    await expect(
      new YamlChecksConfigLoader().load(
        source,
        reference,
        new AbortController().signal,
      ),
    ).resolves.toBeUndefined();
    expect(source.reads).toEqual([".agent-review/checks.yaml"]);
  });

  it("loads and strictly validates the trusted checks.yaml fixture", async () => {
    const source = new MemoryTrustedSource(
      new Map([
        [".agent-review/checks.yaml", bytes(await fixture("valid.yaml"))],
      ]),
    );

    const loaded = await new YamlChecksConfigLoader().load(
      source,
      reference,
      new AbortController().signal,
    );

    expect(loaded).toMatchObject({
      schemaVersion: "1.0",
      enabled: true,
      packs: [
        { source: "builtin", id: "generic-core" },
        {
          source: "path",
          path: ".agent-review/check-packs/team-override.yaml",
        },
      ],
    });
  });

  it.each([
    ["invalid YAML", "schemaVersion: ["],
    [
      "unknown fields",
      'schemaVersion: "1.0"\nenabled: true\npacks: []\noverrides: []\nextra: true\n',
    ],
    [
      "duplicate Pack references",
      'schemaVersion: "1.0"\nenabled: true\npacks:\n  - { source: builtin, id: generic-core }\n  - { source: builtin, id: generic-core }\noverrides: []\n',
    ],
    [
      "duplicate override targets",
      'schemaVersion: "1.0"\nenabled: true\npacks: []\noverrides:\n  - { checkId: shared-lint, mode: advisory }\n  - { checkId: shared-lint, mode: blocking }\n',
    ],
    [
      "a remote HTTPS Pack",
      'schemaVersion: "1.0"\nenabled: true\npacks:\n  - { source: path, path: "https://example.com/team.yaml" }\noverrides: []\n',
    ],
    [
      "a remote file URI Pack",
      'schemaVersion: "1.0"\nenabled: true\npacks:\n  - { source: path, path: "file://example/team.yaml" }\noverrides: []\n',
    ],
  ])("rejects %s", async (_name, yaml) => {
    const source = new MemoryTrustedSource(
      new Map([[".agent-review/checks.yaml", bytes(yaml)]]),
    );

    await expectConfigError(
      new YamlChecksConfigLoader().load(
        source,
        reference,
        new AbortController().signal,
      ),
    );
  });

  it("propagates unreadable trusted-object failures instead of treating them as absence", async () => {
    const source: TrustedExecutionConfigSource = {
      resolve(): Promise<TrustedExecutionConfigRef> {
        return Promise.resolve(reference);
      },
      read(): Promise<Uint8Array | undefined> {
        return Promise.reject(
          new DomainError(
            "TRUSTED_EXECUTION_CONFIG_ERROR",
            "Trusted Git object could not be read",
          ),
        );
      },
    };

    await expect(
      new YamlChecksConfigLoader().load(
        source,
        reference,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "TRUSTED_EXECUTION_CONFIG_ERROR" });
  });
});
