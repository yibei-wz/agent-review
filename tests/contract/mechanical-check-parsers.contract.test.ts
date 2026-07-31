import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMechanicalCheckParserRegistry } from "../../src/adapters/mechanical-checks/parser-registry.js";
import { SafeMechanicalArtifactReader } from "../../src/adapters/mechanical-checks/safe-artifact-reader.js";
import {
  EvidenceSchema,
  MechanicalSourceReferenceSchema,
  ResolvedCheckPlanEntrySchema,
  type Evidence,
  type ResolvedCheckPlanEntry,
} from "../../src/protocol/index.js";
import {
  expectInvalidMechanicalParserOutputRejected,
  expectMechanicalCheckParserContract,
} from "./mechanical-check-parser.contract.js";

const source = MechanicalSourceReferenceSchema.parse({
  source: "BUILTIN",
  packId: "generic-core",
  packVersion: "1",
  contentHash: "sha256:generic-core",
});
let repositoryRoot = "";

function entry(
  parserId: string,
  outputFiles?: readonly string[],
): ResolvedCheckPlanEntry {
  return ResolvedCheckPlanEntrySchema.parse({
    checkId: `${parserId}-contract`,
    displayName: `${parserId} contract`,
    language: "generic",
    applicability: { scope: "whole-repository", globs: ["src/**/*"] },
    commandId: `${parserId}-command`,
    mode: "advisory",
    required: true,
    roles: ["correctness"],
    parser: {
      id: parserId,
      ...(outputFiles === undefined ? {} : { outputFiles }),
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

function evidence(parserId: string): Evidence {
  return EvidenceSchema.parse({
    schemaVersion: "1.0",
    evidenceId: `evidence-${parserId}`,
    reviewId: "review-parser-contract",
    type: "COMMAND",
    status: "PASS",
    summary: `${parserId} completed.`,
    source: "allowlisted-evidence-command",
    commandId: `${parserId}-command`,
    exitCode: 0,
    durationMs: 1,
    stdout: "",
    stderr: "",
    outputTruncated: false,
    locations: [],
    relatedFindingIds: [],
  });
}

beforeAll(async () => {
  repositoryRoot = await mkdtemp(
    join(tmpdir(), "agent-review-parser-contract-"),
  );
  await mkdir(join(repositoryRoot, "reports"));
  await writeFile(
    join(repositoryRoot, "reports", "junit.xml"),
    '<testsuite tests="0" failures="0" errors="0" skipped="0"></testsuite>',
  );
  await writeFile(
    join(repositoryRoot, "reports", "checkstyle.xml"),
    '<checkstyle version="10"></checkstyle>',
  );
  await writeFile(
    join(repositoryRoot, "reports", "results.sarif"),
    JSON.stringify({
      version: "2.1.0",
      runs: [{ tool: { driver: { name: "Contract" } }, results: [] }],
    }),
  );
});

afterAll(async () => {
  await rm(repositoryRoot, { recursive: true, force: true });
});

describe("Mechanical Check parser contract", () => {
  it.each([
    ["generic-exit-code", undefined],
    ["junit-xml", ["reports/junit.xml"]],
    ["checkstyle-xml", ["reports/checkstyle.xml"]],
    ["sarif", ["reports/results.sarif"]],
  ] as const)("runtime-validates %s output", async (parserId, outputFiles) => {
    const registry = createMechanicalCheckParserRegistry({
      artifactReader: new SafeMechanicalArtifactReader(),
      repositoryRoot,
      environment: {},
    });
    const parser = registry.get(parserId);

    expect(parser).toBeDefined();
    if (parser === undefined) {
      return;
    }
    await expectMechanicalCheckParserContract(parser, {
      entry: entry(parserId, outputFiles),
      evidence: evidence(parserId),
    });
  });

  it("rejects invalid parser output before result classification", () => {
    expectInvalidMechanicalParserOutputRejected({
      observation: {
        status: "PASS",
        reasonCode: "CHECK_COMPLETED",
        summary: "Invalid diagnostics must not enter MC4.",
        diagnostics: [{ unvalidated: true }],
      },
    });
  });
});
