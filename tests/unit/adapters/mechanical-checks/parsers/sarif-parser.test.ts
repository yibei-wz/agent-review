import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { SarifParser } from "../../../../../src/adapters/mechanical-checks/parsers/sarif-parser.js";
import { SafeMechanicalArtifactReader } from "../../../../../src/adapters/mechanical-checks/safe-artifact-reader.js";
import { validatedParserObservation } from "../../../../../src/application/mechanical-check-parser.js";
import {
  EvidenceSchema,
  MechanicalSourceReferenceSchema,
  ResolvedCheckPlanEntrySchema,
  type Evidence,
  type ResolvedCheckPlanEntry,
} from "../../../../../src/protocol/index.js";

const temporaryPaths: string[] = [];
const source = MechanicalSourceReferenceSchema.parse({
  source: "BUILTIN",
  packId: "generic-core",
  packVersion: "1",
  contentHash: "sha256:generic-core",
});

function entry(): ResolvedCheckPlanEntry {
  return ResolvedCheckPlanEntrySchema.parse({
    checkId: "sarif-check",
    displayName: "SARIF",
    language: "generic",
    applicability: { scope: "whole-repository", globs: ["src/**/*"] },
    commandId: "sarif-command",
    mode: "advisory",
    required: true,
    roles: ["correctness", "security", "architecture"],
    parser: { id: "sarif", outputFiles: ["reports/*.sarif"] },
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

function evidence(): Evidence {
  return EvidenceSchema.parse({
    schemaVersion: "1.0",
    evidenceId: "evidence-sarif",
    reviewId: "review-sarif",
    type: "COMMAND",
    status: "PASS",
    summary: "SARIF command completed.",
    source: "allowlisted-evidence-command",
    commandId: "sarif-command",
    exitCode: 0,
    durationMs: 10,
    stdout: "",
    stderr: "",
    outputTruncated: false,
    locations: [],
    relatedFindingIds: [],
  });
}

async function repositoryWith(content: string): Promise<string> {
  const repositoryRoot = await mkdtemp(join(tmpdir(), "agent-review-sarif-"));
  temporaryPaths.push(repositoryRoot);
  await mkdir(join(repositoryRoot, "reports"), { recursive: true });
  await writeFile(join(repositoryRoot, "reports", "results.sarif"), content);
  return repositoryRoot;
}

function parser(repositoryRoot: string): SarifParser {
  return new SarifParser({
    artifactReader: new SafeMechanicalArtifactReader(),
    repositoryRoot,
    environment: { PARSER_SECRET: "parser-secret" },
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryPaths
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("SarifParser", () => {
  it("maps multiple runs, URI locations, and messages deterministically", async () => {
    const content = await readFile(
      "tests/fixtures/mechanical-checks/parser/results.sarif",
      "utf8",
    );
    const repositoryRoot = await repositoryWith(content);
    const input = { entry: entry(), evidence: evidence() };

    const first = await parser(repositoryRoot).parse(
      input,
      new AbortController().signal,
    );
    const second = await parser(repositoryRoot).parse(
      input,
      new AbortController().signal,
    );
    const observation = validatedParserObservation(first);

    expect(observation).toMatchObject({
      status: "FAIL",
      reasonCode: "TOOL_VIOLATION",
      summary: "SARIF: 3 results across 2 runs.",
    });
    expect(
      observation?.diagnostics.map((diagnostic) => diagnostic.ruleId),
    ).toEqual(["outside-rule", "rule-a", "rule-z"]);
    expect(
      observation?.diagnostics.flatMap((diagnostic) => diagnostic.locations),
    ).toEqual([
      { path: "src/a.ts", line: 3 },
      { path: "src/z file.ts", line: 8, endLine: 9 },
    ]);
    expect(JSON.stringify(observation)).not.toContain("parser-secret");
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("normalizes an absolute file URI only when it remains inside the repository", async () => {
    const repositoryRoot = await repositoryWith("{}");
    const insideUri = pathToFileURL(join(repositoryRoot, "src", "inside.ts"));
    await writeFile(
      join(repositoryRoot, "reports", "results.sarif"),
      JSON.stringify({
        version: "2.1.0",
        runs: [
          {
            tool: { driver: { name: "Analyzer" } },
            results: [
              {
                ruleId: "inside",
                message: { text: "Inside" },
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri: insideUri.href },
                      region: { startLine: 4 },
                    },
                  },
                ],
              },
            ],
          },
        ],
      }),
    );

    const output = await parser(repositoryRoot).parse(
      { entry: entry(), evidence: evidence() },
      new AbortController().signal,
    );

    expect(
      validatedParserObservation(output)?.diagnostics[0]?.locations,
    ).toEqual([{ path: "src/inside.ts", line: 4 }]);
  });

  it.each([
    ["invalid JSON", "{not-json"],
    ["invalid SARIF shape", '{"version":"2.1.0","runs":"not-an-array"}'],
    [
      "unsupported SARIF version",
      '{"version":"not-sarif","runs":[{"tool":{"driver":{"name":"Analyzer"}},"results":[]}]}',
    ],
  ])("returns ERROR for %s", async (_label, content) => {
    const repositoryRoot = await repositoryWith(content);
    const output = await parser(repositoryRoot).parse(
      { entry: entry(), evidence: evidence() },
      new AbortController().signal,
    );

    expect(validatedParserObservation(output)).toMatchObject({
      status: "ERROR",
      reasonCode: "PARSER_INVALID_OUTPUT",
      diagnostics: [],
    });
  });

  it("redacts external rule identifiers", async () => {
    const repositoryRoot = await repositoryWith(
      JSON.stringify({
        version: "2.1.0",
        runs: [
          {
            tool: { driver: { name: "Analyzer" } },
            results: [
              { ruleId: "parser-secret", message: { text: "failure" } },
            ],
          },
        ],
      }),
    );
    const output = await parser(repositoryRoot).parse(
      { entry: entry(), evidence: evidence() },
      new AbortController().signal,
    );

    const observation = validatedParserObservation(output);
    expect(observation?.diagnostics).toHaveLength(1);
    expect(observation?.diagnostics[0]?.ruleId).not.toContain("parser-secret");
    expect(JSON.stringify(observation)).not.toContain("parser-secret");
  });

  it("does not emit a remote URI as a repository-relative location", async () => {
    const repositoryRoot = await repositoryWith(
      JSON.stringify({
        version: "2.1.0",
        runs: [
          {
            tool: { driver: { name: "Analyzer" } },
            results: [
              {
                ruleId: "remote",
                message: { text: "failure" },
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: {
                        uri: "https://outside.example/src/a.ts",
                      },
                      region: { startLine: 7 },
                    },
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    const output = await parser(repositoryRoot).parse(
      { entry: entry(), evidence: evidence() },
      new AbortController().signal,
    );

    expect(
      validatedParserObservation(output)?.diagnostics[0]?.locations,
    ).toEqual([]);
  });

  it.each([
    ["HTTPS", "https%3A%2F%2Foutside.example%2Fsrc%2Fa.ts"],
    ["HTTP", "http%3A%2F%2Foutside.example%2Fsrc%2Fa.ts"],
    ["another scheme", "ssh%3A%2F%2Foutside.example%2Fsrc%2Fa.ts"],
  ])(
    "does not emit a percent-encoded %s URI after decoding",
    async (_label, uri) => {
      const repositoryRoot = await repositoryWith(
        JSON.stringify({
          version: "2.1.0",
          runs: [
            {
              tool: { driver: { name: "Analyzer" } },
              results: [
                {
                  ruleId: "encoded-remote",
                  message: { text: "failure" },
                  locations: [
                    {
                      physicalLocation: {
                        artifactLocation: { uri },
                        region: { startLine: 7 },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        }),
      );
      const output = await parser(repositoryRoot).parse(
        { entry: entry(), evidence: evidence() },
        new AbortController().signal,
      );

      expect(
        validatedParserObservation(output)?.diagnostics[0]?.locations,
      ).toEqual([]);
    },
  );

  it("maps a valid report with no results to PASS", async () => {
    const repositoryRoot = await repositoryWith(
      JSON.stringify({
        version: "2.1.0",
        runs: [{ tool: { driver: { name: "Analyzer" } }, results: [] }],
      }),
    );
    const output = await parser(repositoryRoot).parse(
      { entry: entry(), evidence: evidence() },
      new AbortController().signal,
    );

    expect(validatedParserObservation(output)).toEqual({
      status: "PASS",
      reasonCode: "CHECK_COMPLETED",
      summary: "SARIF: 0 results across 1 run.",
      diagnostics: [],
    });
  });
});
