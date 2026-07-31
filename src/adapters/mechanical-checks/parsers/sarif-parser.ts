import { createHash } from "node:crypto";
import { isAbsolute, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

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
const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/u;

const SarifRegionSchema = z.looseObject({
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive().optional(),
});

const SarifLocationSchema = z.looseObject({
  physicalLocation: z.looseObject({
    artifactLocation: z.looseObject({
      uri: z.string().min(1),
    }),
    region: SarifRegionSchema,
  }),
});

const SarifResultSchema = z.looseObject({
  ruleId: z.string().min(1).optional(),
  message: z
    .looseObject({
      text: z.string().min(1).optional(),
      markdown: z.string().min(1).optional(),
    })
    .refine(
      (message) => message.text !== undefined || message.markdown !== undefined,
      "Expected SARIF result message text",
    ),
  locations: z.array(SarifLocationSchema).readonly().optional(),
});

const SarifRunSchema = z.looseObject({
  tool: z.looseObject({
    driver: z.looseObject({ name: z.string().min(1) }),
  }),
  results: z.array(SarifResultSchema).readonly().optional(),
});

const SarifDocumentSchema = z.looseObject({
  version: z.literal("2.1.0"),
  runs: z.array(SarifRunSchema).readonly(),
});

interface SarifParserOptions {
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

function normalizedLocationPath(
  repositoryRoot: string,
  uri: string,
): string | undefined {
  let candidate: string;
  try {
    if (URI_SCHEME.test(uri) && !uri.startsWith("file:")) {
      return undefined;
    }
    candidate = uri.startsWith("file:")
      ? fileURLToPath(uri)
      : decodeURIComponent(uri);
  } catch {
    return undefined;
  }

  const repositoryRelative = isAbsolute(candidate)
    ? contained(repositoryRoot, candidate)
      ? relative(repositoryRoot, candidate).replaceAll(sep, "/")
      : undefined
    : posix.normalize(candidate).replace(/^\.\//u, "");
  if (repositoryRelative === undefined || URI_SCHEME.test(repositoryRelative)) {
    return undefined;
  }
  const parsed = MechanicalRepositoryPathSchema.safeParse(repositoryRelative);
  return parsed.success ? parsed.data : undefined;
}

function locationsFor(
  repositoryRoot: string,
  locations: readonly z.infer<typeof SarifLocationSchema>[] | undefined,
): readonly MechanicalDiagnostic["locations"][number][] {
  if (locations === undefined) {
    return [];
  }
  const normalized: MechanicalDiagnostic["locations"][number][] = [];
  for (const location of locations) {
    const path = normalizedLocationPath(
      repositoryRoot,
      location.physicalLocation.artifactLocation.uri,
    );
    if (path === undefined) {
      continue;
    }
    const { startLine, endLine } = location.physicalLocation.region;
    normalized.push({
      path,
      line: startLine,
      ...(endLine === undefined ? {} : { endLine }),
    });
  }
  return normalized.sort(
    (left, right) =>
      compareText(left.path, right.path) ||
      left.line - right.line ||
      (left.endLine ?? left.line) - (right.endLine ?? right.line),
  );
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
  return redacted.trim().length === 0 ? "sarif" : redacted;
}

function errorOutput(
  reasonCode: "PARSER_INVALID_OUTPUT" | "PARSER_OUTPUT_MISSING",
): MechanicalParserOutput {
  return Object.freeze({
    observation: MechanicalExecutionObservationSchema.parse({
      status: "ERROR",
      reasonCode,
      summary: "SARIF parser did not produce a valid required observation.",
      diagnostics: [],
    }),
  });
}

export class SarifParser implements MechanicalCheckParser {
  public readonly id = "sarif";
  private readonly artifactReader: MechanicalArtifactReader;
  private readonly repositoryRoot: string;
  private readonly environment: RedactionEnvironment;

  public constructor(options: SarifParserOptions) {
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
      throw new Error("SARIF parser received a different parser ID");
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

      let runCount = 0;
      let resultCount = 0;
      const diagnostics: MechanicalDiagnostic[] = [];
      for (const artifact of artifacts) {
        signal.throwIfAborted();
        let document: unknown;
        try {
          document = JSON.parse(artifact.content);
        } catch {
          return errorOutput("PARSER_INVALID_OUTPUT");
        }
        const parsed = SarifDocumentSchema.safeParse(document);
        if (!parsed.success) {
          return errorOutput("PARSER_INVALID_OUTPUT");
        }
        runCount += parsed.data.runs.length;
        for (const run of parsed.data.runs) {
          for (const result of run.results ?? []) {
            resultCount += 1;
            const locations = locationsFor(
              this.repositoryRoot,
              result.locations,
            );
            const ruleId = redactedIdentifier(
              result.ruleId ?? "sarif",
              this.environment,
              this.repositoryRoot,
            );
            const message = redactSensitiveText(
              result.message.text ?? result.message.markdown ?? "SARIF result",
              this.environment,
              this.repositoryRoot,
            ).slice(0, MAX_MESSAGE_LENGTH);
            diagnostics.push({
              fingerprint: fingerprint({
                artifact: artifact.path,
                locations,
                message,
                ruleId,
                tool: run.tool.driver.name,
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
          status: resultCount > 0 ? "FAIL" : "PASS",
          reasonCode: resultCount > 0 ? "TOOL_VIOLATION" : "CHECK_COMPLETED",
          summary: `SARIF: ${String(resultCount)} result${resultCount === 1 ? "" : "s"} across ${String(runCount)} run${runCount === 1 ? "" : "s"}.`,
          diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
        }),
      });
    } catch {
      signal.throwIfAborted();
      return errorOutput("PARSER_INVALID_OUTPUT");
    }
  }
}
