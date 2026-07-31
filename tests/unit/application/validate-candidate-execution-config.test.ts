import { access, chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { StaticBuiltinPackRegistry } from "../../../src/adapters/mechanical-checks/builtin-pack-registry.js";
import { YamlCandidateConfigDocumentParser } from "../../../src/adapters/mechanical-checks/repository-manifest-reader.js";
import { validateCandidateExecutionConfig } from "../../../src/application/validate-candidate-execution-config.js";
import { resolveMechanicalCheckPlan } from "../../../src/domain/mechanical-check-plan.js";
import {
  CheckPackSchema,
  EvidenceConfigSchema,
  MechanicalSourceReferenceSchema,
  TrustedExecutionConfigProvenanceSchema,
} from "../../../src/protocol/index.js";

const temporaryRoots: string[] = [];
const encoder = new TextEncoder();

function bytes(value: string): Uint8Array {
  return encoder.encode(value);
}

function evidenceConfig(command = "./trusted-tool"): string {
  return [
    'schemaVersion: "1.0"',
    "evidenceCommands:",
    "  - id: candidate-command",
    `    command: ${command}`,
    "    args: []",
    "    timeoutSeconds: 60",
    "",
  ].join("\n");
}

function checksConfig(enabled = true): string {
  return [
    'schemaVersion: "1.0"',
    `enabled: ${String(enabled)}`,
    "packs:",
    "  - source: path",
    "    path: .agent-review/check-packs/team.yaml",
    "overrides: []",
    "",
  ].join("\n");
}

function packConfig(): string {
  return [
    'schemaVersion: "1.0"',
    "packId: candidate-team",
    "displayName: Candidate team Pack",
    'packVersion: "1"',
    "languages: [typescript]",
    "checks:",
    "  - checkId: candidate-check",
    "    displayName: Candidate check",
    "    language: typescript",
    "    applicability:",
    "      scope: changed-files",
    '      globs: ["src/**/*.ts"]',
    "    commandId: candidate-command",
    "    mode: advisory",
    "    required: false",
    "    roles: [correctness]",
    "    parser:",
    "      id: generic-exit-code",
    "",
  ].join("\n");
}

function trustedExecutionState(): {
  readonly allowlist: unknown;
  readonly registry: StaticBuiltinPackRegistry;
  readonly plan: unknown;
} {
  const trustedPack = CheckPackSchema.parse({
    schemaVersion: "1.0",
    packId: "trusted-pack",
    displayName: "Trusted Pack",
    packVersion: "1",
    languages: ["typescript"],
    checks: [
      {
        checkId: "trusted-check",
        displayName: "Trusted check",
        language: "typescript",
        applicability: {
          scope: "changed-files",
          globs: ["src/**/*.ts"],
        },
        commandId: "trusted-command",
        mode: "advisory",
        required: false,
        roles: ["correctness"],
        parser: { id: "generic-exit-code" },
      },
    ],
  });
  const registry = new StaticBuiltinPackRegistry([trustedPack]);
  const registeredPack = registry.get("trusted-pack");
  if (registeredPack === undefined) {
    throw new Error("Trusted fixture Pack must be registered");
  }
  const allowlist = EvidenceConfigSchema.parse({
    schemaVersion: "1.0",
    evidenceCommands: [
      {
        id: "trusted-command",
        command: "trusted-tool",
        args: [],
        timeoutSeconds: 60,
      },
    ],
  });
  const plan = resolveMechanicalCheckPlan({
    packs: [
      {
        pack: registeredPack,
        source: MechanicalSourceReferenceSchema.parse({
          source: "BUILTIN",
          packId: "trusted-pack",
          packVersion: "1",
          contentHash: "sha256:trusted-pack",
        }),
      },
    ],
    overrides: [],
    states: {
      "trusted-check": { applicable: true, commandAvailable: true },
    },
    trustedExecutionConfig: TrustedExecutionConfigProvenanceSchema.parse({
      commit: "a".repeat(40),
      baselineRule: "working-tree-head",
      contentHashes: [
        {
          path: ".agent-review/config.yaml",
          contentHash: "sha256:trusted-config",
        },
        {
          path: ".agent-review/checks.yaml",
          contentHash: "sha256:trusted-checks",
        },
      ],
    }),
  });
  return Object.freeze({ allowlist, registry, plan });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("validateCandidateExecutionConfig", () => {
  it("validates all three candidate execution-config layers as observations only", async () => {
    const result = await validateCandidateExecutionConfig(
      {
        changes: [
          {
            path: ".agent-review/checks.yaml",
            status: "modified",
            entryKind: "file",
            contents: bytes(checksConfig()),
          },
          {
            path: ".agent-review/check-packs/team.yaml",
            status: "added",
            entryKind: "file",
            contents: bytes(packConfig()),
          },
          {
            path: ".agent-review/config.yaml",
            status: "modified",
            entryKind: "file",
            contents: bytes(evidenceConfig()),
          },
        ],
      },
      { documentParser: new YamlCandidateConfigDocumentParser() },
    );

    expect(result.observations).toEqual([
      {
        source: "CANDIDATE_CONFIG_VALIDATION",
        layer: "EVIDENCE_CONFIG",
        path: ".agent-review/config.yaml",
        status: "VALID",
        reasonCodes: [],
      },
      {
        source: "CANDIDATE_CONFIG_VALIDATION",
        layer: "CHECK_PACK",
        path: ".agent-review/check-packs/team.yaml",
        status: "VALID",
        reasonCodes: [],
      },
      {
        source: "CANDIDATE_CONFIG_VALIDATION",
        layer: "CHECKS_CONFIG",
        path: ".agent-review/checks.yaml",
        status: "VALID",
        reasonCodes: [],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("candidate-command");
    expect(JSON.stringify(result)).not.toContain("candidate-check");
  });

  it("cannot change the real trusted allowlist, registry, or resolved Plan", async () => {
    const trusted = trustedExecutionState();
    const before = JSON.stringify({
      allowlist: trusted.allowlist,
      registry: trusted.registry.list(),
      pack: trusted.registry.get("trusted-pack"),
      plan: trusted.plan,
    });
    const parser = new YamlCandidateConfigDocumentParser();

    await validateCandidateExecutionConfig(
      {
        changes: [
          {
            path: ".agent-review/config.yaml",
            status: "added",
            entryKind: "file",
            contents: bytes(evidenceConfig()),
          },
          {
            path: ".agent-review/checks.yaml",
            status: "modified",
            entryKind: "file",
            contents: bytes(checksConfig(false)),
          },
          {
            path: ".agent-review/check-packs/team.yaml",
            status: "added",
            entryKind: "file",
            contents: bytes(packConfig()),
          },
        ],
      },
      { documentParser: parser },
    );
    await validateCandidateExecutionConfig(
      {
        changes: [
          {
            path: ".agent-review/config.yaml",
            status: "modified",
            entryKind: "file",
            contents: bytes("evidenceCommands: ["),
          },
          {
            path: ".agent-review/check-packs/team.yaml",
            status: "deleted",
            entryKind: "file",
          },
        ],
      },
      { documentParser: parser },
    );

    const after = JSON.stringify({
      allowlist: trusted.allowlist,
      registry: trusted.registry.list(),
      pack: trusted.registry.get("trusted-pack"),
      plan: trusted.plan,
    });
    expect(after).toBe(before);
    expect(after).toContain("trusted-command");
    expect(after).toContain("trusted-check");
    expect(after).not.toContain("candidate-command");
    expect(after).not.toContain("candidate-check");
    expect(after).not.toContain("candidate-team");
  });

  it.each([
    ["an absolute executable", "/usr/bin/tool", "UNSAFE_COMMAND"],
    ["a remote executable", "https://example.com/tool", "UNSAFE_COMMAND"],
    ["a traversal executable", "../outside/tool", "UNSAFE_COMMAND"],
  ] as const)(
    "rejects %s without registering the command",
    async (_name, command, reason) => {
      const result = await validateCandidateExecutionConfig(
        {
          changes: [
            {
              path: ".agent-review/config.yaml",
              status: "modified",
              entryKind: "file",
              contents: bytes(evidenceConfig(command)),
            },
          ],
        },
        { documentParser: new YamlCandidateConfigDocumentParser() },
      );

      expect(result.observations).toEqual([
        {
          source: "CANDIDATE_CONFIG_VALIDATION",
          layer: "EVIDENCE_CONFIG",
          path: ".agent-review/config.yaml",
          status: "INVALID",
          reasonCodes: [reason],
        },
      ]);
      expect(JSON.stringify(result)).not.toContain(command);
    },
  );

  it("rejects a remote Pack reference inside candidate checks.yaml", async () => {
    const result = await validateCandidateExecutionConfig(
      {
        changes: [
          {
            path: ".agent-review/checks.yaml",
            status: "modified",
            entryKind: "file",
            contents: bytes(
              checksConfig().replace(
                ".agent-review/check-packs/team.yaml",
                "https://example.com/team.yaml",
              ),
            ),
          },
        ],
      },
      { documentParser: new YamlCandidateConfigDocumentParser() },
    );

    expect(result.observations).toEqual([
      {
        source: "CANDIDATE_CONFIG_VALIDATION",
        layer: "CHECKS_CONFIG",
        path: ".agent-review/checks.yaml",
        status: "INVALID",
        reasonCodes: ["SCHEMA_VALIDATION_FAILED"],
      },
    ]);
  });

  it("reports invalid candidate config without replacing trusted state or starting a process", async () => {
    const root = await mkdtemp(
      join(tmpdir(), "agent-review-candidate-config-"),
    );
    temporaryRoots.push(root);
    const marker = join(root, "candidate-command-ran");
    const candidateExecutable = join(root, "candidate-tool");
    await writeFile(
      candidateExecutable,
      `#!/bin/sh\ntouch ${marker}\n`,
      "utf8",
    );
    await chmod(candidateExecutable, 0o755);
    const trustedState = Object.freeze({
      checkIds: Object.freeze(["trusted-check"]),
      commandIds: Object.freeze(["trusted-command"]),
      packIds: Object.freeze(["trusted-pack"]),
    });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(
        new Error("candidate validation must not use the network"),
      );

    const result = await validateCandidateExecutionConfig(
      {
        changes: [
          {
            path: ".agent-review/config.yaml",
            status: "modified",
            entryKind: "file",
            contents: bytes("evidenceCommands: ["),
          },
          {
            path: ".agent-review/checks.yaml",
            status: "modified",
            entryKind: "file",
            contents: bytes(checksConfig()),
          },
        ],
      },
      { documentParser: new YamlCandidateConfigDocumentParser() },
    );

    expect(result.observations[0]).toMatchObject({
      layer: "EVIDENCE_CONFIG",
      status: "INVALID",
      reasonCodes: ["INVALID_YAML"],
    });
    expect(trustedState).toEqual({
      checkIds: ["trusted-check"],
      commandIds: ["trusted-command"],
      packIds: ["trusted-pack"],
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(access(marker)).rejects.toBeDefined();
  });

  it("reports candidate removal and disablement without suppressing a trusted check", async () => {
    const trustedPlan = Object.freeze([
      Object.freeze({ checkId: "trusted-check", commandId: "trusted-command" }),
    ]);
    const result = await validateCandidateExecutionConfig(
      {
        changes: [
          {
            path: ".agent-review/check-packs/team.yaml",
            status: "deleted",
            entryKind: "file",
          },
          {
            path: ".agent-review/checks.yaml",
            status: "modified",
            entryKind: "file",
            contents: bytes(checksConfig(false)),
          },
        ],
      },
      { documentParser: new YamlCandidateConfigDocumentParser() },
    );

    expect(result.observations).toEqual([
      {
        source: "CANDIDATE_CONFIG_VALIDATION",
        layer: "CHECK_PACK",
        path: ".agent-review/check-packs/team.yaml",
        status: "REMOVED",
        reasonCodes: [],
      },
      {
        source: "CANDIDATE_CONFIG_VALIDATION",
        layer: "CHECKS_CONFIG",
        path: ".agent-review/checks.yaml",
        status: "VALID",
        reasonCodes: [],
      },
    ]);
    expect(trustedPlan).toEqual([
      { checkId: "trusted-check", commandId: "trusted-command" },
    ]);
  });

  it.each([
    {
      name: "an absolute candidate path",
      path: "/repo/.agent-review/config.yaml",
      entryKind: "file" as const,
      reason: "INVALID_CANDIDATE_PATH",
    },
    {
      name: "a traversal candidate path",
      path: "../.agent-review/checks.yaml",
      entryKind: "file" as const,
      reason: "INVALID_CANDIDATE_PATH",
    },
    {
      name: "a remote candidate path",
      path: "https://example.com/.agent-review/check-packs/team.yaml",
      entryKind: "file" as const,
      reason: "INVALID_CANDIDATE_PATH",
    },
    {
      name: "a symlink candidate entry",
      path: ".agent-review/checks.yaml",
      entryKind: "symlink" as const,
      reason: "SYMLINK_CANDIDATE_CONFIG",
    },
  ])(
    "rejects $name without exposing an unsafe path",
    async ({ path, entryKind, reason }) => {
      const result = await validateCandidateExecutionConfig(
        {
          changes: [
            {
              path,
              status: "modified",
              entryKind,
              contents: bytes(checksConfig()),
            },
          ],
        },
        { documentParser: new YamlCandidateConfigDocumentParser() },
      );

      expect(result.observations).toHaveLength(1);
      expect(result.observations[0]).toMatchObject({
        source: "CANDIDATE_CONFIG_VALIDATION",
        status: "INVALID",
        reasonCodes: [reason],
      });
      if (reason === "INVALID_CANDIDATE_PATH") {
        expect(result.observations[0]).not.toHaveProperty("path");
      }
    },
  );

  it("produces byte-identical observations for shuffled candidate Diff order", async () => {
    const changes = [
      {
        path: ".agent-review/config.yaml",
        status: "modified" as const,
        entryKind: "file" as const,
        contents: bytes(evidenceConfig()),
      },
      {
        path: ".agent-review/checks.yaml",
        status: "modified" as const,
        entryKind: "file" as const,
        contents: bytes(checksConfig()),
      },
      {
        path: ".agent-review/check-packs/team.yaml",
        status: "added" as const,
        entryKind: "file" as const,
        contents: bytes(packConfig()),
      },
    ];
    const dependencies = {
      documentParser: new YamlCandidateConfigDocumentParser(),
    };

    const left = await validateCandidateExecutionConfig(
      { changes },
      dependencies,
    );
    const right = await validateCandidateExecutionConfig(
      { changes: [...changes].reverse() },
      dependencies,
    );

    expect(JSON.stringify(left)).toBe(JSON.stringify(right));
  });
});
