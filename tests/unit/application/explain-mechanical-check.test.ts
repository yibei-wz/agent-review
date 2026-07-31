import { describe, expect, it } from "vitest";

import { explainMechanicalCheck } from "../../../src/application/explain-mechanical-check.js";
import { resolveMechanicalCheckPlan } from "../../../src/domain/mechanical-check-plan.js";
import {
  CheckPackSchema,
  MechanicalSourceReferenceSchema,
  TrustedExecutionConfigProvenanceSchema,
} from "../../../src/protocol/index.js";

function check(displayName: string, mode: "advisory" | "blocking") {
  return {
    checkId: "overlay-check",
    displayName,
    language: "typescript",
    applicability: { scope: "changed-files", globs: ["src/**/*.ts"] },
    commandId: "overlay-command",
    mode,
    required: mode === "blocking",
    roles: ["correctness"],
    parser: { id: "generic-exit-code" },
  } as const;
}

function pack(
  packId: string,
  displayName: string,
  mode: "advisory" | "blocking",
) {
  return CheckPackSchema.parse({
    schemaVersion: "1.0",
    packId,
    displayName: packId,
    packVersion: "1.0.0",
    languages: ["typescript"],
    checks: [check(displayName, mode)],
  });
}

const builtinSource = MechanicalSourceReferenceSchema.parse({
  source: "BUILTIN",
  packId: "builtin-pack",
  packVersion: "1.0.0",
  contentHash: "sha256:builtin",
});
const teamSource = MechanicalSourceReferenceSchema.parse({
  source: "TEAM",
  packId: "team-pack",
  packVersion: "1.0.0",
  contentHash: "sha256:team",
  sourcePath: ".agent-review/check-packs/team.yaml",
});
const trustedExecutionConfig = TrustedExecutionConfigProvenanceSchema.parse({
  commit: "trusted-head",
  baselineRule: "working-tree-head",
  contentHashes: [
    {
      path: ".agent-review/check-packs/team.yaml",
      contentHash: "sha256:team",
    },
  ],
});

describe("explainMechanicalCheck", () => {
  it("shows the deterministic overlay and winning-value provenance chain", () => {
    const packs = [
      {
        pack: pack("builtin-pack", "Built-in", "advisory"),
        source: builtinSource,
      },
      { pack: pack("team-pack", "Team", "blocking"), source: teamSource },
    ];
    const overrides = [
      {
        override: { checkId: "overlay-check", displayName: "Team override" },
        source: MechanicalSourceReferenceSchema.parse({
          ...teamSource,
          packId: "team-overrides",
          sourcePath: ".agent-review/checks.yaml",
          contentHash: "sha256:checks",
        }),
      },
    ];
    const plan = resolveMechanicalCheckPlan({
      packs,
      overrides,
      states: { "overlay-check": { applicable: true, commandAvailable: true } },
      trustedExecutionConfig,
    });

    const explanation = explainMechanicalCheck({
      checkId: "overlay-check",
      plan,
      packs,
      overrides,
      candidateConfigValidation: { observations: [] },
    });

    expect(explanation.resolved.displayName).toBe("Team override");
    expect(
      explanation.overlayChain.map((layer) => layer.source.source),
    ).toEqual(["BUILTIN", "TEAM", "TEAM"]);
    expect(
      explanation.winningFields.some(
        (field) =>
          field.field === "displayName" &&
          field.source.packId === "team-overrides",
      ),
    ).toBe(true);
    expect(
      explanation.winningFields.some(
        (field) =>
          field.field === "mode" && field.source.packId === "team-pack",
      ),
    ).toBe(true);
    expect(JSON.stringify(explanation)).not.toContain("/Users/");
  });

  it("rejects an unknown check ID without exposing repository paths", () => {
    expect(() =>
      explainMechanicalCheck({
        checkId: "missing-check",
        plan: { entries: [], trustedExecutionConfig },
        packs: [],
        overrides: [],
        candidateConfigValidation: { observations: [] },
      }),
    ).toThrow(
      expect.objectContaining({ details: { reason: "UNKNOWN_CHECK_ID" } }),
    );
  });
});
