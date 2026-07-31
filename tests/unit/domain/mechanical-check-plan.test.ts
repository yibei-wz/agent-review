import { describe, expect, it } from "vitest";

import {
  resolveMechanicalCheckPlan,
  type MechanicalCheckResolutionInput,
  type ResolutionPack,
} from "../../../src/domain/mechanical-check-plan.js";
import { DomainError } from "../../../src/domain/errors.js";
import {
  CheckPackSchema,
  MechanicalChecksConfigSchema,
  MechanicalSourceReferenceSchema,
  TrustedExecutionConfigProvenanceSchema,
  type CheckDefinition,
  type CheckPack,
  type MechanicalChecksConfig,
  type MechanicalSourceReference,
} from "../../../src/protocol/index.js";

const trustedExecutionConfig = TrustedExecutionConfigProvenanceSchema.parse({
  commit: "a".repeat(40),
  baselineRule: "branch-base",
  contentHashes: [
    {
      path: ".agent-review/checks.yaml",
      contentHash: "sha256:checks",
    },
    {
      path: ".agent-review/config.yaml",
      contentHash: "sha256:commands",
    },
  ],
});

function check(
  checkId: string,
  overrides: Partial<CheckDefinition> = {},
): CheckDefinition {
  return (
    CheckPackSchema.parse({
      schemaVersion: "1.0",
      packId: `fixture-${checkId}`,
      displayName: `Fixture ${checkId}`,
      packVersion: "1",
      languages: ["generic"],
      checks: [
        {
          checkId,
          displayName: "Shared check",
          description: "A deterministic fixture check.",
          capability: `capability-${checkId}`,
          language: "generic",
          applicability: {
            scope: "changed-files",
            globs: ["src/**/*"],
          },
          commandId: `command-${checkId}`,
          mode: "advisory",
          required: false,
          roles: ["correctness"],
          parser: { id: "generic-exit-code" },
          ...overrides,
        },
      ],
    }).checks[0] ??
    (() => {
      throw new Error("Fixture pack must contain one check");
    })()
  );
}

function pack(packId: string, checks: readonly CheckDefinition[]): CheckPack {
  return CheckPackSchema.parse({
    schemaVersion: "1.0",
    packId,
    displayName: `Pack ${packId}`,
    packVersion: "1",
    languages: ["generic"],
    checks,
  });
}

function checkWithoutOptionalFields(checkId: string): CheckDefinition {
  const parsed = CheckPackSchema.parse({
    schemaVersion: "1.0",
    packId: `minimal-${checkId}`,
    displayName: `Minimal ${checkId}`,
    packVersion: "1",
    languages: ["generic"],
    checks: [
      {
        checkId,
        displayName: "Higher minimal check",
        language: "generic",
        applicability: {
          scope: "changed-files",
          globs: ["packages/**/*"],
        },
        commandId: `higher-${checkId}`,
        mode: "blocking",
        required: true,
        roles: ["test"],
        parser: { id: "generic-exit-code" },
      },
    ],
  });
  const definition = parsed.checks[0];
  if (definition === undefined) {
    throw new Error("Minimal fixture pack must contain one check");
  }
  return definition;
}

function source(
  sourceKind: MechanicalSourceReference["source"],
  packId: string,
): MechanicalSourceReference {
  return MechanicalSourceReferenceSchema.parse({
    source: sourceKind,
    packId,
    packVersion: "1",
    contentHash: `sha256:${packId}`,
    ...(sourceKind === "TEAM"
      ? { sourcePath: `.agent-review/check-packs/${packId}.yaml` }
      : {}),
  });
}

function resolutionPack(
  sourceKind: MechanicalSourceReference["source"],
  packId: string,
  checks: readonly CheckDefinition[],
): ResolutionPack {
  return Object.freeze({
    pack: pack(packId, checks),
    source: source(sourceKind, packId),
  });
}

function config(
  overrides: MechanicalChecksConfig["overrides"],
): MechanicalChecksConfig {
  return MechanicalChecksConfigSchema.parse({
    schemaVersion: "1.0",
    enabled: true,
    packs: [],
    overrides,
  });
}

function input(
  packs: readonly ResolutionPack[],
  overrides: MechanicalChecksConfig["overrides"] = [],
): MechanicalCheckResolutionInput {
  const overrideSource = source("TEAM", "team-overrides");
  return Object.freeze({
    packs,
    overrides: config(overrides).overrides.map((override) =>
      Object.freeze({ override, source: overrideSource }),
    ),
    states: Object.freeze({}),
    trustedExecutionConfig,
  });
}

function expectPlanConflict(action: () => unknown, reason: string): void {
  try {
    action();
  } catch (error) {
    if (!(error instanceof DomainError)) {
      throw error;
    }
    expect(error.code).toBe("MECHANICAL_CHECK_PLAN_CONFLICT");
    expect(error.details["reason"]).toBe(reason);
    return;
  }
  throw new Error("Expected a Mechanical Check Plan conflict");
}

describe("resolveMechanicalCheckPlan", () => {
  it("applies all four precedence layers and replaces array fields as whole values", () => {
    const builtin = resolutionPack("BUILTIN", "builtin", [
      check("shared", {
        commandId: "builtin-command",
        roles: ["correctness", "architecture"],
      }),
    ]);
    const native = resolutionPack("REPOSITORY_NATIVE", "native", [
      check("shared", {
        commandId: "native-command",
        roles: ["architecture"],
      }),
    ]);
    const team = resolutionPack("TEAM", "team", [
      check("shared", {
        applicability: {
          scope: "changed-files",
          globs: ["packages/**/*.ts"],
          requiresFiles: ["team-lint.yaml"],
        },
        commandId: "team-command",
        roles: ["test"],
      }),
    ]);

    const plan = resolveMechanicalCheckPlan(
      input(
        [team, builtin, native],
        [
          {
            checkId: "shared",
            mode: "blocking",
            required: true,
            roles: ["security"],
          },
        ],
      ),
    );

    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({
      checkId: "shared",
      commandId: "team-command",
      mode: "blocking",
      required: true,
      roles: ["security"],
      applicability: {
        globs: ["packages/**/*.ts"],
        requiresFiles: ["team-lint.yaml"],
      },
    });
    expect(plan.entries[0]?.provenance.fieldSources["commandId"]?.packId).toBe(
      "team",
    );
    expect(plan.entries[0]?.provenance.fieldSources["roles"]?.packId).toBe(
      "team-overrides",
    );
    expect(plan.trustedExecutionConfig).toEqual(trustedExecutionConfig);
  });

  it("inherits omitted optional fields across Pack precedence with winning-field provenance", () => {
    const builtin = resolutionPack("BUILTIN", "builtin-inheritance", [
      check("fallback"),
      check("shared", {
        description: "Inherited description",
        capability: "inherited-capability",
        replaces: ["fallback"],
      }),
    ]);
    const team = resolutionPack("TEAM", "team-inheritance", [
      checkWithoutOptionalFields("shared"),
    ]);

    const plan = resolveMechanicalCheckPlan(input([team, builtin]));

    expect(plan.entries.map((entry) => entry.checkId)).toEqual(["shared"]);
    expect(plan.entries[0]).toMatchObject({
      description: "Inherited description",
      capability: "inherited-capability",
      replaces: ["fallback"],
      applicability: { globs: ["packages/**/*"] },
      roles: ["test"],
    });
    expect(
      plan.entries[0]?.provenance.fieldSources["description"]?.packId,
    ).toBe("builtin-inheritance");
    expect(plan.entries[0]?.provenance.fieldSources["capability"]?.packId).toBe(
      "builtin-inheritance",
    );
    expect(plan.entries[0]?.provenance.fieldSources["replaces"]?.packId).toBe(
      "builtin-inheritance",
    );
    expect(plan.entries[0]?.provenance.fieldSources["roles"]?.packId).toBe(
      "team-inheritance",
    );
  });

  it("produces byte-identical output when Pack and override inputs are shuffled", () => {
    const packs = [
      resolutionPack("TEAM", "team", [check("shared")]),
      resolutionPack("BUILTIN", "builtin-b", [check("second")]),
      resolutionPack("BUILTIN", "builtin-a", [check("shared")]),
    ] as const;
    const overrides = [
      { checkId: "shared", roles: ["test"] as const },
      { checkId: "second", mode: "off" as const, required: false as const },
    ] as const;

    const first = resolveMechanicalCheckPlan(input(packs, overrides));
    const shuffled = resolveMechanicalCheckPlan(
      input([packs[1], packs[0], packs[2]], [overrides[1], overrides[0]]),
    );

    expect(JSON.stringify(shuffled)).toBe(JSON.stringify(first));
  });

  it("fails incompatible definitions at the same precedence", () => {
    const left = resolutionPack("TEAM", "alpha", [
      check("shared", { commandId: "left" }),
    ]);
    const right = resolutionPack("TEAM", "beta", [
      check("shared", { commandId: "right" }),
    ]);

    expectPlanConflict(
      () => resolveMechanicalCheckPlan(input([right, left])),
      "SAME_PRECEDENCE_CONFLICT",
    );
  });

  it("fails replacement cycles and unknown replacement targets", () => {
    const cycle = resolutionPack("TEAM", "cycle", [
      check("alpha", { replaces: ["beta"] }),
      check("beta", { replaces: ["alpha"] }),
    ]);
    expectPlanConflict(
      () => resolveMechanicalCheckPlan(input([cycle])),
      "REPLACEMENT_CYCLE",
    );

    const unknown = resolutionPack("TEAM", "unknown", [
      check("alpha", { replaces: ["missing"] }),
    ]);
    expectPlanConflict(
      () => resolveMechanicalCheckPlan(input([unknown])),
      "UNKNOWN_REPLACEMENT_TARGET",
    );
  });

  it("collapses only exact semantic and execution duplicates", () => {
    const duplicateFields: Partial<CheckDefinition> = {
      capability: "same-capability",
      commandId: "same-command",
      displayName: "Same definition",
    };
    const definitions = resolutionPack("TEAM", "duplicates", [
      check("alpha", duplicateFields),
      check("beta", duplicateFields),
    ]);

    const plan = resolveMechanicalCheckPlan(input([definitions]));

    expect(plan.entries.map((entry) => entry.checkId)).toEqual(["alpha"]);
    expect(plan.entries[0]?.provenance.deduplicatedCheckIds).toEqual(["beta"]);

    const incompatible = resolutionPack("TEAM", "incompatible", [
      check("alpha", duplicateFields),
      check("beta", { ...duplicateFields, roles: ["test"] }),
    ]);
    expectPlanConflict(
      () => resolveMechanicalCheckPlan(input([incompatible])),
      "SAME_COMMAND_CONFLICT",
    );
  });

  it("lets a repository-native capability suppress its generic built-in fallback", () => {
    const builtin = resolutionPack("BUILTIN", "generic", [
      check("generic-lint", {
        capability: "source-style",
        commandId: "generic-command",
      }),
    ]);
    const native = resolutionPack("REPOSITORY_NATIVE", "native", [
      check("native-lint", {
        capability: "source-style",
        commandId: "native-command",
      }),
    ]);

    const plan = resolveMechanicalCheckPlan(input([builtin, native]));

    expect(plan.entries.map((entry) => entry.checkId)).toEqual(["native-lint"]);
    expect(plan.entries[0]?.provenance.replacedCheckIds).toEqual([
      "generic-lint",
    ]);
  });
});
