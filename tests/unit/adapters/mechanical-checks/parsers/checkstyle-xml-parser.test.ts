import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CheckstyleXmlParser } from "../../../../../src/adapters/mechanical-checks/parsers/checkstyle-xml-parser.js";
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

function entry(): ResolvedCheckPlanEntry {
  return ResolvedCheckPlanEntrySchema.parse({
    checkId: "checkstyle-check",
    displayName: "Checkstyle",
    language: "java",
    applicability: { scope: "whole-repository", globs: ["src/**/*.java"] },
    commandId: "checkstyle-command",
    mode: "advisory",
    required: true,
    roles: ["correctness", "architecture"],
    parser: { id: "checkstyle-xml", outputFiles: ["reports/*.xml"] },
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
    evidenceId: "evidence-checkstyle",
    reviewId: "review-checkstyle",
    type: "COMMAND",
    status: "PASS",
    summary: "Checkstyle command completed.",
    source: "allowlisted-evidence-command",
    commandId: "checkstyle-command",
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
  const repositoryRoot = await mkdtemp(
    join(tmpdir(), "agent-review-checkstyle-"),
  );
  temporaryPaths.push(repositoryRoot);
  await mkdir(join(repositoryRoot, "reports"), { recursive: true });
  await writeFile(join(repositoryRoot, "reports", "checkstyle.xml"), content);
  return repositoryRoot;
}

function parser(repositoryRoot: string): CheckstyleXmlParser {
  return new CheckstyleXmlParser({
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

describe("CheckstyleXmlParser", () => {
  it("maps violations, rule IDs, and contained locations deterministically", async () => {
    const content = await readFile(
      "tests/fixtures/mechanical-checks/parser/checkstyle.xml",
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
      summary: "Checkstyle: 3 violations.",
    });
    expect(
      observation?.diagnostics.map((diagnostic) => diagnostic.ruleId),
    ).toEqual(["example.ExternalRule", "example.RuleA", "example.RuleZ"]);
    expect(
      observation?.diagnostics.flatMap((diagnostic) => diagnostic.locations),
    ).toEqual([
      { path: "src/A.java", line: 3 },
      { path: "src/Z.java", line: 20 },
    ]);
    expect(JSON.stringify(observation)).not.toContain("parser-secret");
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("maps a valid empty report to PASS", async () => {
    const repositoryRoot = await repositoryWith(
      '<?xml version="1.0"?><checkstyle version="10.0"></checkstyle>',
    );
    const output = await parser(repositoryRoot).parse(
      { entry: entry(), evidence: evidence() },
      new AbortController().signal,
    );

    expect(validatedParserObservation(output)).toEqual({
      status: "PASS",
      reasonCode: "CHECK_COMPLETED",
      summary: "Checkstyle: 0 violations.",
      diagnostics: [],
    });
  });

  it("maps malformed output to ERROR rather than PASS", async () => {
    const repositoryRoot = await repositoryWith(
      '<checkstyle><file name="src/A.java"><error line="not-a-line" /></file></checkstyle>',
    );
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
      '<checkstyle><file name="src/A.java"><error line="1" message="failure" source="parser-secret" /></file></checkstyle>',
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
      '<checkstyle><file name="https://outside.example/A.java"><error line="1" message="failure" source="example.Rule" /></file></checkstyle>',
    );
    const output = await parser(repositoryRoot).parse(
      { entry: entry(), evidence: evidence() },
      new AbortController().signal,
    );

    expect(
      validatedParserObservation(output)?.diagnostics[0]?.locations,
    ).toEqual([]);
  });
});
