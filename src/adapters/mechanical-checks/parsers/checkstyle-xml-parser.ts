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

const CheckstyleErrorSchema = z.looseObject({
  line: z.coerce.number().int().positive(),
  message: z.string().min(1),
  source: z.string().min(1).optional(),
});

const CheckstyleFileSchema = z.looseObject({
  name: z.string().min(1),
  error: z.array(CheckstyleErrorSchema).readonly(),
});

interface CheckstyleXmlParserOptions {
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
  path: string,
): string | undefined {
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

function fingerprint(value: Readonly<Record<string, unknown>>): string {
  return `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
}

function redactedIdentifier(
  value: string,
  environment: RedactionEnvironment,
  repositoryRoot: string,
): string {
  const redacted = redactSensitiveText(
    value,
    environment,
    repositoryRoot,
  ).slice(0, MAX_MESSAGE_LENGTH);
  return redacted.trim().length === 0 ? "checkstyle" : redacted;
}

function attribute(element: Element, name: string): string | undefined {
  const value = element.getAttribute(name);
  return value === null || value.length === 0 ? undefined : value;
}

function checkstyleFiles(
  content: string,
): readonly z.infer<typeof CheckstyleFileSchema>[] {
  const document = new DOMParser({
    onError: onWarningStopParsing,
  }).parseFromString(content, "application/xml");
  const root = document.documentElement;
  if (root === null) {
    throw new TypeError("Expected Checkstyle XML document root");
  }
  const rootName = root.localName ?? root.tagName;
  if (rootName !== "checkstyle") {
    throw new TypeError("Expected Checkstyle root");
  }

  const files: z.infer<typeof CheckstyleFileSchema>[] = [];
  const elements = document.getElementsByTagName("file");
  for (let index = 0; index < elements.length; index += 1) {
    const element = elements.item(index);
    if (element === null) {
      continue;
    }
    const errors: unknown[] = [];
    const errorElements = element.getElementsByTagName("error");
    for (
      let errorIndex = 0;
      errorIndex < errorElements.length;
      errorIndex += 1
    ) {
      const errorElement = errorElements.item(errorIndex);
      if (errorElement !== null) {
        errors.push({
          line: attribute(errorElement, "line"),
          message: attribute(errorElement, "message"),
          source: attribute(errorElement, "source"),
        });
      }
    }
    const parsed = CheckstyleFileSchema.safeParse({
      name: attribute(element, "name"),
      error: errors,
    });
    if (!parsed.success) {
      throw new TypeError("Checkstyle file entry is invalid");
    }
    files.push(parsed.data);
  }
  return files;
}

function errorOutput(
  reasonCode: "PARSER_INVALID_OUTPUT" | "PARSER_OUTPUT_MISSING",
): MechanicalParserOutput {
  return Object.freeze({
    observation: MechanicalExecutionObservationSchema.parse({
      status: "ERROR",
      reasonCode,
      summary:
        "Checkstyle parser did not produce a valid required observation.",
      diagnostics: [],
    }),
  });
}

export class CheckstyleXmlParser implements MechanicalCheckParser {
  public readonly id = "checkstyle-xml";
  private readonly artifactReader: MechanicalArtifactReader;
  private readonly repositoryRoot: string;
  private readonly environment: RedactionEnvironment;

  public constructor(options: CheckstyleXmlParserOptions) {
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
      throw new Error("Checkstyle parser received a different parser ID");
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

      const diagnostics: MechanicalDiagnostic[] = [];
      for (const artifact of artifacts) {
        signal.throwIfAborted();
        if (FORBIDDEN_XML_DECLARATION.test(artifact.content)) {
          return errorOutput("PARSER_INVALID_OUTPUT");
        }
        const files = checkstyleFiles(artifact.content);
        for (const file of files) {
          const path = diagnosticPath(this.repositoryRoot, file.name);
          for (const violation of file.error) {
            const message = redactSensitiveText(
              violation.message,
              this.environment,
              this.repositoryRoot,
            ).slice(0, MAX_MESSAGE_LENGTH);
            const locations =
              path === undefined ? [] : [{ path, line: violation.line }];
            const ruleId = redactedIdentifier(
              violation.source ?? "checkstyle",
              this.environment,
              this.repositoryRoot,
            );
            diagnostics.push({
              fingerprint: fingerprint({
                artifact: artifact.path,
                line: violation.line,
                locations,
                message,
                ruleId,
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

      diagnostics.sort(
        (left, right) =>
          compareText(left.ruleId ?? "", right.ruleId ?? "") ||
          compareText(left.fingerprint, right.fingerprint),
      );
      return Object.freeze({
        observation: MechanicalExecutionObservationSchema.parse({
          status: diagnostics.length > 0 ? "FAIL" : "PASS",
          reasonCode:
            diagnostics.length > 0 ? "TOOL_VIOLATION" : "CHECK_COMPLETED",
          summary: `Checkstyle: ${String(diagnostics.length)} violation${diagnostics.length === 1 ? "" : "s"}.`,
          diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
        }),
      });
    } catch {
      signal.throwIfAborted();
      return errorOutput("PARSER_INVALID_OUTPUT");
    }
  }
}
