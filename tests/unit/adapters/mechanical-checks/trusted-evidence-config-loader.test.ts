import { describe, expect, it } from "vitest";

import { TrustedEvidenceConfigLoaderAdapter } from "../../../../src/adapters/mechanical-checks/trusted-evidence-config-loader.js";
import type {
  TrustedExecutionConfigRef,
  TrustedExecutionConfigSource,
} from "../../../../src/application/ports.js";
import { DomainError } from "../../../../src/domain/errors.js";

const reference: TrustedExecutionConfigRef = Object.freeze({
  repositoryRoot: "/virtual/repository",
  commit: "c".repeat(40),
  baselineRule: "commit-parent",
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

function validEvidenceConfig(commandId = "trusted-command"): string {
  return `schemaVersion: "1.0"\nevidenceCommands:\n  - id: ${commandId}\n    command: pnpm\n    args: [test]\n    timeoutSeconds: 60\n`;
}

async function expectEvidenceConfigError(
  promise: Promise<unknown>,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof DomainError)) {
      throw error;
    }
    expect(error.code).toBe("INVALID_TRUSTED_EVIDENCE_CONFIG");
    return;
  }
  throw new Error("Expected invalid trusted Evidence config");
}

describe("TrustedEvidenceConfigLoaderAdapter", () => {
  it("preserves the V1 empty allowlist for an absent trusted config.yaml", async () => {
    const source = new MemoryTrustedSource(undefined);

    await expect(
      new TrustedEvidenceConfigLoaderAdapter().load(
        source,
        reference,
        new AbortController().signal,
      ),
    ).resolves.toEqual({ schemaVersion: "1.0", evidenceCommands: [] });
    expect(source.reads).toEqual([".agent-review/config.yaml"]);
  });

  it("loads the allowlist only from the trusted source", async () => {
    const source = new MemoryTrustedSource(bytes(validEvidenceConfig()));

    const loaded = await new TrustedEvidenceConfigLoaderAdapter().load(
      source,
      reference,
      new AbortController().signal,
    );

    expect(loaded.evidenceCommands.map((command) => command.id)).toEqual([
      "trusted-command",
    ]);
    expect(source.reads).toEqual([".agent-review/config.yaml"]);
  });

  it.each([
    ["invalid YAML", "schemaVersion: ["],
    ["unknown fields", `${validEvidenceConfig()}candidateFallback: true\n`],
    [
      "duplicate command IDs",
      `${validEvidenceConfig()}  - id: trusted-command\n    command: npm\n    args: [test]\n    timeoutSeconds: 60\n`,
    ],
  ])("rejects %s", async (_name, yaml) => {
    await expectEvidenceConfigError(
      new TrustedEvidenceConfigLoaderAdapter().load(
        new MemoryTrustedSource(bytes(yaml)),
        reference,
        new AbortController().signal,
      ),
    );
  });
});
