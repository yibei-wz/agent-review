import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  loadPackagedBuiltinPacks,
  StaticBuiltinPackRegistry,
} from "../../src/adapters/mechanical-checks/builtin-pack-registry.js";
import { loadPackagedCommandTemplates } from "../../src/adapters/mechanical-checks/command-template-loader.js";
import { createMechanicalCheckParserRegistry } from "../../src/adapters/mechanical-checks/parser-registry.js";
import { resolveMechanicalCheckPlan } from "../../src/domain/mechanical-check-plan.js";
import {
  CheckPackSchema,
  MechanicalSourceReferenceSchema,
  type CheckPack,
} from "../../src/protocol/index.js";

function source(pack: CheckPack, kind: "BUILTIN" | "REPOSITORY_NATIVE") {
  return MechanicalSourceReferenceSchema.parse({
    source: kind,
    packId: pack.packId,
    packVersion: pack.packVersion,
    contentHash: `sha256:${kind.toLowerCase()}:${pack.packId}`,
  });
}

describe("packaged Mechanical Check Packs", () => {
  it("strictly parses three unique Packs whose parsers and commands exist", () => {
    const packs = loadPackagedBuiltinPacks();
    const registry = new StaticBuiltinPackRegistry(packs);
    const parsers = createMechanicalCheckParserRegistry({
      repositoryRoot: process.cwd(),
      environment: {},
    });
    const commands = new Set(
      loadPackagedCommandTemplates().map((command) => command.id),
    );

    expect(registry.list().map((pack) => pack.packId)).toEqual([
      "generic-core",
      "java-core",
      "typescript-core",
    ]);
    expect(
      new Set(
        packs.flatMap((pack) => pack.checks.map((check) => check.checkId)),
      ).size,
    ).toBe(packs.flatMap((pack) => pack.checks).length);
    for (const pack of packs) {
      expect(CheckPackSchema.parse(pack)).toEqual(pack);
      for (const check of pack.checks) {
        expect(commands.has(check.commandId), check.commandId).toBe(true);
        expect(parsers.get(check.parser.id), check.parser.id).toBeDefined();
      }
    }
  });

  it("contains definitions only and keeps native rule libraries out of Policy", async () => {
    const packs = loadPackagedBuiltinPacks();
    const serialized = JSON.stringify(packs);
    const policies = await readFile(resolve("src/protocol/policy.ts"), "utf8");

    expect(serialized).not.toMatch(/"(?:command|args|timeoutSeconds)":/u);
    expect(serialized).not.toContain("policies.yaml");
    expect(policies).not.toMatch(/checkstyle|spotbugs|typescript-eslint/iu);
  });

  it("ships conservative generic fallbacks and Maven and Gradle wrapper definitions", () => {
    const packs = new Map(
      loadPackagedBuiltinPacks().map((pack) => [pack.packId, pack]),
    );
    expect(
      packs.get("generic-core")?.checks.map((check) => check.checkId),
    ).toEqual(
      expect.arrayContaining([
        "generic-build",
        "generic-test",
        "generic-lint",
        "generic-static-analysis",
        "generic-secret-scan",
      ]),
    );
    expect(
      packs.get("java-core")?.checks.map((check) => check.checkId),
    ).toEqual(
      expect.arrayContaining([
        "java-checkstyle",
        "java-test",
        "java-gradle-checkstyle",
        "java-gradle-test",
      ]),
    );
    const commands = loadPackagedCommandTemplates();
    expect(
      commands.filter((command) => command.id.startsWith("java-")),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ command: "./mvnw" }),
        expect.objectContaining({ command: "./gradlew" }),
      ]),
    );
    for (const command of commands.filter(
      (entry) => entry.command === "./mvnw" || entry.command === "./gradlew",
    )) {
      expect(command.args).toContain("--offline");
    }
  });

  it("lets a repository-native capability suppress its generic fallback", () => {
    const generic = loadPackagedBuiltinPacks().find(
      (pack) => pack.packId === "generic-core",
    );
    if (generic === undefined) {
      throw new Error("Expected generic-core Pack");
    }
    const fallback = generic.checks[0];
    if (fallback?.capability === undefined) {
      throw new Error("Expected a generic fallback capability");
    }
    const native = CheckPackSchema.parse({
      schemaVersion: "1.0",
      packId: "repository-native",
      displayName: "Repository native",
      packVersion: "1",
      languages: [fallback.language],
      checks: [
        {
          ...fallback,
          checkId: "repository-native-check",
          displayName: "Repository native check",
        },
      ],
    });

    const plan = resolveMechanicalCheckPlan({
      packs: [
        { pack: generic, source: source(generic, "BUILTIN") },
        { pack: native, source: source(native, "REPOSITORY_NATIVE") },
      ],
      overrides: [],
      states: {},
      trustedExecutionConfig: {
        commit: "trusted-head",
        baselineRule: "working-tree-head",
        contentHashes: [],
      },
    });

    expect(plan.entries.map((entry) => entry.checkId)).toContain(
      "repository-native-check",
    );
    expect(plan.entries.map((entry) => entry.checkId)).not.toContain(
      fallback.checkId,
    );
    expect(
      plan.entries.find((entry) => entry.checkId === "repository-native-check")
        ?.provenance.replacedCheckIds,
    ).toContain(fallback.checkId);
  });
});
