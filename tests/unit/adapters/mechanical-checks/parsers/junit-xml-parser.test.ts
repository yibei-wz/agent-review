import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { JUnitXmlParser } from "../../../../../src/adapters/mechanical-checks/parsers/junit-xml-parser.js";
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
  packId: "java-core",
  packVersion: "1",
  contentHash: "sha256:java-core",
});

function entry(outputFiles: readonly string[]): ResolvedCheckPlanEntry {
  return ResolvedCheckPlanEntrySchema.parse({
    checkId: "junit-check",
    displayName: "JUnit",
    language: "java",
    applicability: { scope: "whole-repository", globs: ["src/**/*.java"] },
    commandId: "test-command",
    mode: "advisory",
    required: true,
    roles: ["correctness", "test"],
    parser: { id: "junit-xml", outputFiles },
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
    evidenceId: "evidence-junit",
    reviewId: "review-junit",
    type: "COMMAND",
    status: "PASS",
    summary: "JUnit command completed.",
    source: "allowlisted-evidence-command",
    commandId: "test-command",
    exitCode: 0,
    durationMs: 10,
    stdout: "",
    stderr: "",
    outputTruncated: false,
    locations: [],
    relatedFindingIds: [],
  });
}

async function repositoryWith(
  content: string,
  fileName = "reports/junit.xml",
): Promise<string> {
  const repositoryRoot = await mkdtemp(join(tmpdir(), "agent-review-junit-"));
  temporaryPaths.push(repositoryRoot);
  await mkdir(join(repositoryRoot, "reports"), { recursive: true });
  await writeFile(join(repositoryRoot, fileName), content);
  return repositoryRoot;
}

function parser(repositoryRoot: string): JUnitXmlParser {
  return new JUnitXmlParser({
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

describe("JUnitXmlParser", () => {
  it("maps suite counts and failures to shared deterministic diagnostics", async () => {
    const content = await readFile(
      "tests/fixtures/mechanical-checks/parser/junit.xml",
      "utf8",
    );
    const repositoryRoot = await repositoryWith(content);
    const input = {
      entry: entry(["reports/*.xml"]),
      evidence: evidence(),
    };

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
      summary: "JUnit: 4 tests, 1 failure, 1 error, 1 skipped.",
    });
    expect(observation?.diagnostics).toHaveLength(2);
    expect(observation?.diagnostics[0]).toMatchObject({
      checkId: "junit-check",
      commandId: "test-command",
      sourceEvidenceId: "evidence-junit",
    });
    expect(
      observation?.diagnostics.flatMap((diagnostic) => diagnostic.locations),
    ).toEqual([{ path: "src/failing.ts", line: 12 }]);
    expect(JSON.stringify(observation)).not.toContain("parser-secret");
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it.each([
    ["malformed XML", "<testsuite><testcase>", "PARSER_INVALID_OUTPUT"],
    [
      "DOCTYPE/entity input",
      '<!DOCTYPE testsuite [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><testsuite tests="1"><testcase name="x"><failure message="&xxe;" /></testcase></testsuite>',
      "PARSER_INVALID_OUTPUT",
    ],
  ] as const)("returns ERROR for %s", async (_label, content, reasonCode) => {
    const repositoryRoot = await repositoryWith(content);
    const output = await parser(repositoryRoot).parse(
      { entry: entry(["reports/*.xml"]), evidence: evidence() },
      new AbortController().signal,
    );

    expect(validatedParserObservation(output)).toMatchObject({
      status: "ERROR",
      reasonCode,
      diagnostics: [],
    });
    expect(JSON.stringify(output)).not.toContain("/etc/passwd");
  });

  it("returns ERROR rather than PASS when required output is missing", async () => {
    const repositoryRoot = await repositoryWith("ignored", "reports/other.txt");
    const output = await parser(repositoryRoot).parse(
      { entry: entry(["reports/*.xml"]), evidence: evidence() },
      new AbortController().signal,
    );

    expect(validatedParserObservation(output)).toMatchObject({
      status: "ERROR",
      reasonCode: "PARSER_OUTPUT_MISSING",
      diagnostics: [],
    });
  });

  it("rejects aggregate failures that have no matching testcase detail", async () => {
    const repositoryRoot = await repositoryWith(
      '<testsuite tests="1" failures="1" errors="0" skipped="0"></testsuite>',
    );
    const output = await parser(repositoryRoot).parse(
      { entry: entry(["reports/*.xml"]), evidence: evidence() },
      new AbortController().signal,
    );

    expect(validatedParserObservation(output)).toMatchObject({
      status: "ERROR",
      reasonCode: "PARSER_INVALID_OUTPUT",
      diagnostics: [],
    });
  });

  it("redacts external identifiers before emitting a diagnostic rule ID", async () => {
    const repositoryRoot = await repositoryWith(
      '<testsuite tests="1" failures="1"><testcase classname="parser-secret" name="fails"><failure message="failure" /></testcase></testsuite>',
    );
    const output = await parser(repositoryRoot).parse(
      { entry: entry(["reports/*.xml"]), evidence: evidence() },
      new AbortController().signal,
    );

    const observation = validatedParserObservation(output);
    expect(observation?.diagnostics).toHaveLength(1);
    expect(observation?.diagnostics[0]?.ruleId).not.toContain("parser-secret");
    expect(JSON.stringify(observation)).not.toContain("parser-secret");
  });

  it("does not emit a remote URI as a repository-relative location", async () => {
    const repositoryRoot = await repositoryWith(
      '<testsuite tests="1" failures="1"><testcase name="fails" file="https://outside.example/fails.ts" line="7"><failure message="failure" /></testcase></testsuite>',
    );
    const output = await parser(repositoryRoot).parse(
      { entry: entry(["reports/*.xml"]), evidence: evidence() },
      new AbortController().signal,
    );

    expect(
      validatedParserObservation(output)?.diagnostics[0]?.locations,
    ).toEqual([]);
  });
});
