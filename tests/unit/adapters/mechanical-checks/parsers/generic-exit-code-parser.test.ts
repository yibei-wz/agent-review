import { describe, expect, it } from "vitest";

import { GenericExitCodeParser } from "../../../../../src/adapters/mechanical-checks/parsers/generic-exit-code-parser.js";
import {
  EvidenceSchema,
  MechanicalSourceReferenceSchema,
  ResolvedCheckPlanEntrySchema,
  type Evidence,
  type ResolvedCheckPlanEntry,
} from "../../../../../src/protocol/index.js";

const source = MechanicalSourceReferenceSchema.parse({
  source: "BUILTIN",
  packId: "generic-core",
  packVersion: "1",
  contentHash: "sha256:generic-core",
});

function entry(): ResolvedCheckPlanEntry {
  return ResolvedCheckPlanEntrySchema.parse({
    checkId: "generic-exit",
    displayName: "Generic exit code",
    language: "generic",
    applicability: {
      scope: "whole-repository",
      globs: ["src/**/*"],
    },
    commandId: "generic-command",
    mode: "advisory",
    required: false,
    roles: ["correctness"],
    parser: {
      id: "generic-exit-code",
      outputFiles: ["missing/artifact-that-must-not-be-read.xml"],
    },
    applicable: true,
    commandAvailable: true,
    provenance: {
      winningSource: source,
      fieldSources: {
        applicability: source,
        checkId: source,
        commandId: source,
        displayName: source,
        language: source,
        mode: source,
        parser: source,
        required: source,
        roles: source,
      },
      replacedCheckIds: [],
      deduplicatedCheckIds: [],
    },
  });
}

function evidence(status: Evidence["status"]): Evidence {
  return EvidenceSchema.parse({
    schemaVersion: "1.0",
    evidenceId: `evidence-${status.toLowerCase()}`,
    reviewId: "review-generic-parser",
    type: "COMMAND",
    status,
    summary: `Generic command ${status}.`,
    source: "allowlisted-evidence-command",
    commandId: "generic-command",
    ...(status === "PASS"
      ? { exitCode: 0 }
      : status === "FAIL"
        ? { exitCode: 1 }
        : {}),
    durationMs: 5,
    stdout: "",
    stderr: "",
    outputTruncated: false,
    locations: [],
    relatedFindingIds: [],
  });
}

describe("GenericExitCodeParser", () => {
  it.each([
    {
      evidenceStatus: "PASS",
      observationStatus: "PASS",
      reasonCode: "CHECK_COMPLETED",
    },
    {
      evidenceStatus: "FAIL",
      observationStatus: "FAIL",
      reasonCode: "NON_ZERO_EXIT",
    },
    {
      evidenceStatus: "TIMEOUT",
      observationStatus: "ERROR",
      reasonCode: "COMMAND_TIMEOUT",
    },
    {
      evidenceStatus: "ERROR",
      observationStatus: "ERROR",
      reasonCode: "SAFE_EXECUTION_ERROR",
    },
  ] as const)(
    "maps $evidenceStatus Evidence without reading declared artifacts",
    async ({ evidenceStatus, observationStatus, reasonCode }) => {
      const commandEvidence = evidence(evidenceStatus);

      const output = await new GenericExitCodeParser().parse(
        { entry: entry(), evidence: commandEvidence },
        new AbortController().signal,
      );

      expect(output).toEqual({
        observation: {
          status: observationStatus,
          reasonCode,
          summary: commandEvidence.summary,
          diagnostics: [],
        },
      });
    },
  );

  it("rejects Evidence owned by another command", async () => {
    const mismatched = EvidenceSchema.parse({
      ...evidence("PASS"),
      commandId: "other-command",
    });

    await expect(
      new GenericExitCodeParser().parse(
        { entry: entry(), evidence: mismatched },
        new AbortController().signal,
      ),
    ).rejects.toThrow("does not belong to the Mechanical Check");
  });

  it("honors cancellation before parsing", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      new GenericExitCodeParser().parse(
        { entry: entry(), evidence: evidence("PASS") },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
