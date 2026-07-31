import { createHash } from "node:crypto";
import { isAbsolute, posix, relative, sep } from "node:path";

import { DOMParser, onWarningStopParsing, type Element } from "@xmldom/xmldom";
import { z } from "zod";

import type {
  MechanicalCheckParser,
  MechanicalParserInput,
  MechanicalParserOutput,
} from "../../../application/mechanical-check-parser.js";
import type { MechanicalArtifactReader } from "../../../application/ports.js";
import {
  redactSensitiveText,
  type RedactionEnvironment,
} from "../../../domain/redaction.js";
import {
  EvidenceSchema,
  MechanicalExecutionObservationSchema,
  MechanicalRepositoryPathSchema,
  ResolvedCheckPlanEntrySchema,
  type MechanicalDiagnostic,
} from "../../../protocol/index.js";

const MAX_DIAGNOSTICS = 1_000;
const MAX_MESSAGE_LENGTH = 4_096;
const FORBIDDEN_XML_DECLARATION = /<!\s*(?:DOCTYPE|ENTITY)\b/iu;
const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/u;

const FailureDetailSchema = z.union([
  z.string(),
  z.looseObject({
    message: z.string().optional(),
    "#text": z.string().optional(),
  }),
]);

const TestCaseSchema = z.looseObject({
  name: z.string().optional(),
  classname: z.string().optional(),
  file: z.string().optional(),
  line: z.coerce.number().int().positive().optional(),
  failure: z.array(FailureDetailSchema).readonly(),
  error: z.array(FailureDetailSchema).readonly(),
  skipped: z.unknown().optional(),
});

const JUnitCountsSchema = z.strictObject({
  tests: z.coerce.number().int().nonnegative().optional(),
  failures: z.coerce.number().int().nonnegative().optional(),
  errors: z.coerce.number().int().nonnegative().optional(),
  skipped: z.coerce.number().int().nonnegative().optional(),
});

interface JUnitXmlParserOptions {
  readonly artifactReader: MechanicalArtifactReader;
  readonly repositoryRoot: string;
  readonly environment?: RedactionEnvironment;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function contained(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return (
    path === "" ||
    (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
  );
}

function diagnosticPath(
  repositoryRoot: string,
  path: string | undefined,
): string | undefined {
  if (path === undefined || path.trim().length === 0) {
    return undefined;
  }
  const candidate = path.trim();
  if (URI_SCHEME.test(candidate)) {
    return undefined;
  }
  const repositoryRelative = isAbsolute(candidate)
    ? contained(repositoryRoot, candidate)
      ? relative(repositoryRoot, candidate).replaceAll(sep, "/")
      : undefined
    : posix.normalize(candidate).replace(/^\.\//u, "");
  if (repositoryRelative === undefined) {
    return undefined;
  }
  const parsed = MechanicalRepositoryPathSchema.safeParse(repositoryRelative);
  return parsed.success ? parsed.data : undefined;
}

function detailMessage(detail: z.infer<typeof FailureDetailSchema>): string {
  if (typeof detail === "string") {
    return detail;
  }
  return detail.message ?? detail["#text"] ?? "JUnit test failed";
}

function attribute(element: Element, name: string): string | undefined {
  const value = element.getAttribute(name);
  return value === null || value.length === 0 ? undefined : value;
}

function failureDetails(
  element: Element,
  name: "failure" | "error",
): readonly unknown[] {
  const details: unknown[] = [];
  const elements = element.getElementsByTagName(name);
  for (let index = 0; index < elements.length; index += 1) {
    const detail = elements.item(index);
    if (detail !== null) {
      details.push({
        message: attribute(detail, "message"),
        "#text": detail.textContent ?? undefined,
      });
    }
  }
  return details;
}

function parsedTestCase(element: Element): z.infer<typeof TestCaseSchema> {
  const parsed = TestCaseSchema.safeParse({
    name: attribute(element, "name"),
    classname: attribute(element, "classname"),
    file: attribute(element, "file"),
    line: attribute(element, "line"),
    failure: failureDetails(element, "failure"),
    error: failureDetails(element, "error"),
    ...(element.getElementsByTagName("skipped").length === 0
      ? {}
      : { skipped: true }),
  });
  if (!parsed.success) {
    throw new TypeError("JUnit testcase is invalid");
  }
  return parsed.data;
}

function validateAggregateCounts(
  element: Element,
  testCases: readonly z.infer<typeof TestCaseSchema>[],
): void {
  const parsed = JUnitCountsSchema.safeParse({
    tests: attribute(element, "tests"),
    failures: attribute(element, "failures"),
    errors: attribute(element, "errors"),
    skipped: attribute(element, "skipped"),
  });
  if (!parsed.success) {
    throw new TypeError("JUnit aggregate counts are invalid");
  }
  const actual = {
    tests: testCases.length,
    failures: testCases.filter((testCase) => testCase.failure.length > 0)
      .length,
    errors: testCases.filter((testCase) => testCase.error.length > 0).length,
    skipped: testCases.filter((testCase) => testCase.skipped !== undefined)
      .length,
  };
  for (const field of ["tests", "failures", "errors", "skipped"] as const) {
    const declared = parsed.data[field];
    if (declared !== undefined && declared !== actual[field]) {
      throw new TypeError("JUnit aggregate counts contradict testcase detail");
    }
  }
}

function junitTestCases(
  content: string,
): readonly z.infer<typeof TestCaseSchema>[] {
  const document = new DOMParser({
    onError: onWarningStopParsing,
  }).parseFromString(content, "application/xml");
  const root = document.documentElement;
  if (root === null) {
    throw new TypeError("Expected JUnit XML document root");
  }
  const rootName = root.localName ?? root.tagName;
  if (rootName !== "testsuite" && rootName !== "testsuites") {
    throw new TypeError("Expected JUnit testsuite or testsuites root");
  }

  const testCases: z.infer<typeof TestCaseSchema>[] = [];
  const byElement = new Map<Element, z.infer<typeof TestCaseSchema>>();
  const elements = document.getElementsByTagName("testcase");
  for (let index = 0; index < elements.length; index += 1) {
    const element = elements.item(index);
    if (element === null) {
      continue;
    }
    const testCase = parsedTestCase(element);
    testCases.push(testCase);
    byElement.set(element, testCase);
  }

  if (rootName === "testsuites") {
    validateAggregateCounts(root, testCases);
  }
  const suites = document.getElementsByTagName("testsuite");
  for (let suiteIndex = 0; suiteIndex < suites.length; suiteIndex += 1) {
    const suite = suites.item(suiteIndex);
    if (suite === null) {
      continue;
    }
    const suiteTestCases: z.infer<typeof TestCaseSchema>[] = [];
    const descendants = suite.getElementsByTagName("testcase");
    for (let index = 0; index < descendants.length; index += 1) {
      const element = descendants.item(index);
      if (element !== null) {
        const testCase = byElement.get(element);
        if (testCase !== undefined) {
          suiteTestCases.push(testCase);
        }
      }
    }
    validateAggregateCounts(suite, suiteTestCases);
  }
  return testCases;
}

function redactedIdentifier(
  value: string,
  fallback: string,
  environment: RedactionEnvironment,
  repositoryRoot: string,
): string {
  const redacted = redactSensitiveText(
    value,
    environment,
    repositoryRoot,
  ).slice(0, MAX_MESSAGE_LENGTH);
  return redacted.trim().length === 0 ? fallback : redacted;
}

function fingerprint(value: Readonly<Record<string, unknown>>): string {
  return `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
}

function errorOutput(
  reasonCode: "PARSER_INVALID_OUTPUT" | "PARSER_OUTPUT_MISSING",
): MechanicalParserOutput {
  return Object.freeze({
    observation: MechanicalExecutionObservationSchema.parse({
      status: "ERROR",
      reasonCode,
      summary: "JUnit parser did not produce a valid required observation.",
      diagnostics: [],
    }),
  });
}

export class JUnitXmlParser implements MechanicalCheckParser {
  public readonly id = "junit-xml";
  private readonly artifactReader: MechanicalArtifactReader;
  private readonly repositoryRoot: string;
  private readonly environment: RedactionEnvironment;

  public constructor(options: JUnitXmlParserOptions) {
    this.artifactReader = options.artifactReader;
    this.repositoryRoot = options.repositoryRoot;
    this.environment = options.environment ?? {};
  }

  public async parse(
    input: MechanicalParserInput,
    signal: AbortSignal,
  ): Promise<MechanicalParserOutput> {
    signal.throwIfAborted();
    const entry = ResolvedCheckPlanEntrySchema.parse(input.entry);
    const evidence = EvidenceSchema.parse(input.evidence);
    if (entry.parser.id !== this.id) {
      throw new Error("JUnit parser received a different parser ID");
    }
    if (evidence.commandId !== entry.commandId) {
      throw new Error("Evidence does not belong to the Mechanical Check");
    }

    try {
      const artifacts = await this.artifactReader.read(
        {
          repositoryRoot: this.repositoryRoot,
          outputFiles: entry.parser.outputFiles ?? [],
        },
        signal,
      );
      signal.throwIfAborted();
      if (artifacts.length === 0) {
        return errorOutput("PARSER_OUTPUT_MISSING");
      }

      let tests = 0;
      let failures = 0;
      let errors = 0;
      let skipped = 0;
      const diagnostics: MechanicalDiagnostic[] = [];
      for (const artifact of artifacts) {
        signal.throwIfAborted();
        if (FORBIDDEN_XML_DECLARATION.test(artifact.content)) {
          return errorOutput("PARSER_INVALID_OUTPUT");
        }
        const testCases = junitTestCases(artifact.content);
        for (const testCase of testCases) {
          tests += 1;
          if (testCase.skipped !== undefined) {
            skipped += 1;
          }
          const locationPath = diagnosticPath(
            this.repositoryRoot,
            testCase.file,
          );
          const locations =
            locationPath === undefined || testCase.line === undefined
              ? []
              : [{ path: locationPath, line: testCase.line }];
          for (const [kind, details] of [
            ["failure", testCase.failure],
            ["error", testCase.error],
          ] as const) {
            if (kind === "failure") {
              failures += details.length;
            } else {
              errors += details.length;
            }
            for (const detail of details) {
              const message = redactSensitiveText(
                detailMessage(detail),
                this.environment,
                this.repositoryRoot,
              ).slice(0, MAX_MESSAGE_LENGTH);
              const ruleId = redactedIdentifier(
                `${testCase.classname ?? "junit"}.${testCase.name ?? kind}`,
                "junit",
                this.environment,
                this.repositoryRoot,
              );
              diagnostics.push({
                fingerprint: fingerprint({
                  artifact: artifact.path,
                  className: testCase.classname ?? "",
                  kind,
                  locations,
                  message,
                  name: testCase.name ?? "",
                }),
                checkId: entry.checkId,
                commandId: entry.commandId,
                message: message.length === 0 ? "[REDACTED]" : message,
                ruleId,
                locations,
                sourceEvidenceId: evidence.evidenceId,
              });
            }
          }
        }
      }

      diagnostics.sort((left, right) =>
        compareText(left.fingerprint, right.fingerprint),
      );
      return Object.freeze({
        observation: MechanicalExecutionObservationSchema.parse({
          status: failures + errors > 0 ? "FAIL" : "PASS",
          reasonCode:
            failures + errors > 0 ? "TOOL_VIOLATION" : "CHECK_COMPLETED",
          summary: `JUnit: ${String(tests)} tests, ${String(failures)} failure${failures === 1 ? "" : "s"}, ${String(errors)} error${errors === 1 ? "" : "s"}, ${String(skipped)} skipped.`,
          diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
        }),
      });
    } catch {
      signal.throwIfAborted();
      return errorOutput("PARSER_INVALID_OUTPUT");
    }
  }
}
