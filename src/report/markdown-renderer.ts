import {
  StoredReviewReportSchema,
  type ChangeScope,
  type CodeLocation,
  type Evidence,
  type Finding,
  type StoredReviewReport,
  type SymbolLocation,
} from "../protocol/index.js";
import { associateMechanicalEvidence } from "../domain/mechanical-evidence-association.js";
import { summarizeMechanicalCheckExecution } from "../domain/mechanical-check-result.js";

const INLINE_MARKDOWN_META = [
  "\\",
  "`",
  "*",
  "_",
  "[",
  "]",
  "{",
  "}",
  "(",
  ")",
  "#",
  "+",
  "!",
  "|",
  "~",
] as const;

function singleLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function escapeInlineMarkdown(value: string): string {
  let escaped = value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  for (const character of INLINE_MARKDOWN_META) {
    escaped = escaped.replaceAll(character, `\\${character}`);
  }
  return escaped;
}

function escapeLineStartBlockMarker(value: string): string {
  return value
    .replace(/^([ \t]{0,3})-(?=(?:[ \t]+|(?:[ \t]*-){2,}[ \t]*$))/u, "$1\\-")
    .replace(/^([ \t]{0,3}\d{1,9})\.(?=[ \t]+)/u, "$1\\.");
}

function inline(value: string): string {
  return value
    .split(/\r\n?|\n/gu)
    .map((line) => escapeLineStartBlockMarker(escapeInlineMarkdown(line)))
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
}

function code(value: string): string {
  const content = singleLine(value).replaceAll("|", "\\|");
  const longestBacktickRun = Math.max(
    0,
    ...(content.match(/`+/gu) ?? []).map((run) => run.length),
  );
  const delimiter = "`".repeat(longestBacktickRun + 1);
  return longestBacktickRun === 0
    ? `${delimiter}${content}${delimiter}`
    : `${delimiter} ${content} ${delimiter}`;
}

function optionalCode(value: string | undefined): string {
  return value === undefined ? "Not recorded" : code(value);
}

function scopeDescription(scope: ChangeScope): string {
  switch (scope.kind) {
    case "working-tree":
    case "staged":
      return scope.kind;
    case "branch":
      return `branch from ${scope.baseRef}`;
    case "commit":
      return `commit ${scope.commit}`;
  }
}

function codeLocation(location: CodeLocation): string {
  const end =
    location.endLine === undefined ? "" : `-${String(location.endLine)}`;
  return code(`${location.path}:${String(location.line)}${end}`);
}

function symbolLocation(location: SymbolLocation): string {
  return location.line === undefined
    ? code(location.path)
    : code(`${location.path}:${String(location.line)}`);
}

function bulletList(
  values: readonly string[],
  emptyMessage = "- None.",
): readonly string[] {
  return values.length === 0
    ? [emptyMessage]
    : values.map((value) => `- ${value}`);
}

function relatedEvidence(
  finding: Finding,
  report: StoredReviewReport,
): readonly Evidence[] {
  const associatedEvidenceIds =
    report.schemaVersion === "1.1"
      ? new Set(
          associateMechanicalEvidence(
            finding,
            report.mechanicalChecks.results.flatMap(
              (result) => result.diagnostics,
            ),
          ).evidenceIds,
        )
      : new Set<string>();
  return report.evidence.filter(
    (item) =>
      item.relatedFindingIds.includes(finding.findingId) ||
      associatedEvidenceIds.has(item.evidenceId),
  );
}

function renderFindingDetails(
  finding: Finding,
  report: StoredReviewReport,
): readonly string[] {
  const supportingEvidence = relatedEvidence(finding, report);
  return [
    `### ${inline(finding.findingId)} — ${inline(finding.title)}`,
    "",
    `- Severity: ${finding.severity}`,
    `- Status: ${finding.status}`,
    `- Role: ${finding.role}`,
    `- Confidence: ${String(finding.confidence)}`,
    "- Locations:",
    ...finding.locations.map((location) => `  - ${codeLocation(location)}`),
    `- Claim: ${inline(finding.claim)}`,
    `- Policy IDs: ${
      finding.policyIds.length === 0
        ? "None"
        : finding.policyIds.map((policyId) => code(policyId)).join(", ")
    }`,
    "- Related Evidence:",
    ...(supportingEvidence.length === 0
      ? ["  - None."]
      : supportingEvidence.map(
          (item) =>
            `  - ${code(item.evidenceId)} — ${item.type}/${item.status}: ${inline(item.summary)}`,
        )),
  ];
}

function candidateValidationStatus(warning: unknown): string | undefined {
  if (
    typeof warning === "object" &&
    warning !== null &&
    "details" in warning &&
    typeof warning.details === "object" &&
    warning.details !== null &&
    "status" in warning.details &&
    typeof warning.details.status === "string"
  ) {
    return warning.details.status;
  }
  return undefined;
}

function renderMechanicalChecks(report: StoredReviewReport): readonly string[] {
  if (report.schemaVersion === "1.0") {
    return [];
  }
  const snapshot = report.mechanicalChecks;
  const counts = summarizeMechanicalCheckExecution(
    snapshot.plan,
    snapshot.results,
  );
  const contentHashes = snapshot.trustedExecutionConfig.contentHashes;
  const candidateValidation =
    snapshot.candidateConfigWarnings.length === 0
      ? ["- None."]
      : snapshot.candidateConfigWarnings.map((warning) => {
          const status = candidateValidationStatus(warning);
          return `- ${inline(warning.code)}${status === undefined ? "" : ` [${inline(status)}]`}: ${inline(warning.message)}`;
        });
  const results =
    snapshot.results.length === 0
      ? ["No Mechanical Check results were recorded."]
      : snapshot.results.flatMap((result) => [
          `- ${code(result.checkId)} — ${result.status}`,
          `  - Command ID: ${code(result.commandId)}`,
          `  - Mode: ${result.mode}`,
          `  - Required: ${result.required ? "required" : "optional"}`,
          `  - Applicable: ${result.applicable ? "yes" : "no"}`,
          `  - Reason: ${code(result.reasonCode)}`,
          `  - Parser: ${code(result.parser.id)}`,
          `  - Summary: ${inline(result.summary)}`,
          `  - Evidence IDs: ${
            result.evidenceIds.length === 0
              ? "None"
              : result.evidenceIds
                  .map((evidenceId) => code(evidenceId))
                  .join(", ")
          }`,
          "  - Diagnostics:",
          ...(result.diagnostics.length === 0
            ? ["    - None."]
            : result.diagnostics.map((diagnostic) => {
                const locations =
                  diagnostic.locations.length === 0
                    ? "global context"
                    : diagnostic.locations.map(codeLocation).join(", ");
                return `    - ${code(diagnostic.fingerprint)} — ${inline(diagnostic.message)} (${locations})`;
              })),
        ]);
  const mechanicalWarnings =
    snapshot.warnings.length === 0
      ? ["- None."]
      : snapshot.warnings.map(
          (warning) => `- ${inline(warning.code)}: ${inline(warning.message)}`,
        );

  return [
    "## Mechanical Check Results",
    "",
    `- Outcome: ${inline(report.outcome)}`,
    `- Gate: ${snapshot.gate.status}`,
    `- Gate summary: ${inline(snapshot.gate.summary)}`,
    `- Configured checks: ${String(counts.configured)}`,
    `- Applicable checks: ${String(counts.applicable)}`,
    `- Runnable checks: ${String(counts.runnable)}`,
    `- Executed checks: ${String(counts.executed)}`,
    `- Skipped checks: ${String(counts.skipped)}`,
    `- Unavailable checks: ${String(counts.unavailable)}`,
    `- Blocking check IDs: ${
      snapshot.gate.blockingCheckIds.length === 0
        ? "None"
        : snapshot.gate.blockingCheckIds
            .map((checkId) => code(checkId))
            .join(", ")
    }`,
    "",
    "Trusted execution configuration:",
    "",
    `- Commit: ${code(snapshot.trustedExecutionConfig.commit)}`,
    `- Baseline rule: ${code(snapshot.trustedExecutionConfig.baselineRule)}`,
    "- Content hashes:",
    ...(contentHashes.length === 0
      ? ["  - None."]
      : contentHashes.map(
          (entry) => `  - ${code(entry.path)} — ${code(entry.contentHash)}`,
        )),
    "",
    "Candidate configuration validation:",
    "",
    ...candidateValidation,
    "",
    "Executable Plan results:",
    "",
    ...results,
    "",
    "Mechanical warnings:",
    "",
    ...mechanicalWarnings,
    "",
  ];
}

function renderEvidence(evidence: Evidence): readonly string[] {
  return [
    `- ${code(evidence.evidenceId)} — ${evidence.type}/${evidence.status} — ${inline(evidence.summary)}`,
    ...(evidence.commandId === undefined
      ? []
      : [`  - Command ID: ${code(evidence.commandId)}`]),
    ...(evidence.exitCode === undefined
      ? []
      : [`  - Exit code: ${String(evidence.exitCode)}`]),
    ...(evidence.durationMs === undefined
      ? []
      : [`  - Duration: ${String(evidence.durationMs)} ms`]),
    `  - Output truncated: ${evidence.outputTruncated ? "yes" : "no"}`,
    `  - Related findings: ${
      evidence.relatedFindingIds.length === 0
        ? "None"
        : evidence.relatedFindingIds
            .map((findingId) => code(findingId))
            .join(", ")
    }`,
  ];
}

function renderFindingsTable(findings: readonly Finding[]): readonly string[] {
  if (findings.length === 0) {
    return ["No findings were recorded."];
  }

  const headers = ["Severity", "Status", "Role", "Location", "Title"];
  const rows = findings.map((finding) => {
    const location = finding.locations[0];
    return [
      finding.severity,
      finding.status,
      finding.role,
      location === undefined ? "Not recorded" : codeLocation(location),
      inline(finding.title),
    ];
  });
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index]?.length ?? 0)),
  );
  const renderRow = (cells: readonly string[]): string =>
    `| ${cells
      .map((cell, index) => cell.padEnd(widths[index] ?? cell.length))
      .join(" | ")} |`;

  return [
    renderRow(headers),
    renderRow(widths.map((width) => "-".repeat(width))),
    ...rows.map((row) => renderRow(row)),
  ];
}

export function renderMarkdownReport(input: StoredReviewReport): string {
  const report = StoredReviewReportSchema.parse(input);
  const findingsTable = renderFindingsTable(report.findings);
  const findingDetails =
    report.findings.length === 0
      ? ["No finding details were recorded."]
      : report.findings.flatMap((finding, index) => [
          ...(index === 0 ? [] : [""]),
          ...renderFindingDetails(finding, report),
        ]);
  const questions = bulletList(
    report.unverifiedQuestions.map((finding) => {
      const location = finding.locations[0];
      const suffix =
        location === undefined ? "" : ` (${codeLocation(location)})`;
      return `${code(finding.findingId)} [${finding.severity}] ${inline(finding.title)} — ${inline(finding.claim)}${suffix}`;
    }),
    "- No unverified questions.",
  );
  const deterministicChecks =
    report.evidence.length === 0
      ? ["No deterministic checks were recorded."]
      : report.evidence.flatMap((evidence) => renderEvidence(evidence));

  const lines = [
    "# Agent Review Report",
    "",
    `Review ID: ${code(report.reviewId)}`,
    `Created: ${code(report.createdAt)}`,
    `Snapshot: ${code(report.snapshotHash)}`,
    "",
    "## Review Scope",
    "",
    `- Repository: ${code(report.repository.name)}`,
    `- VCS: ${report.repository.vcs}`,
    `- Scope: ${inline(scopeDescription(report.changeSet.scope))}`,
    `- Base: ${optionalCode(report.repository.baseCommit)}`,
    `- Head: ${optionalCode(report.repository.headCommit)}`,
    "",
    "## Requirement / Acceptance Criteria",
    "",
    `Requirement: ${inline(report.requestContext.requirement ?? "Not provided.")}`,
    "",
    "Acceptance criteria:",
    "",
    ...bulletList(
      report.requestContext.acceptanceCriteria.map((criterion) =>
        inline(criterion),
      ),
    ),
    "",
    "Issue references:",
    "",
    ...bulletList(
      report.requestContext.issueReferences.map((reference) => code(reference)),
    ),
    "",
    "## Change Summary",
    "",
    inline(report.requestContext.changeDescription ?? "Not provided."),
    "",
    "Changed files:",
    "",
    ...bulletList(
      report.changeSet.files.map(
        (file) => `${code(file.path)} — ${file.status}`,
      ),
    ),
    "",
    "## Code Intelligence Provider and Provenance",
    "",
    `- Provider: ${code(report.codeIntelligence.provider)}`,
    `- Provider version: ${optionalCode(report.codeIntelligence.providerVersion)}`,
    `- Graph revision: ${optionalCode(report.codeIntelligence.graphRevision)}`,
    `- Change provider: ${code(report.provenance.changeProvider)}`,
    `- Policy content hash: ${code(report.provenance.policyContentHash)}`,
    `- Tool version: ${code(report.provenance.toolVersion)}`,
    "",
    "## Affected Symbols / Paths / Tests",
    "",
    "Changed symbols:",
    "",
    ...bulletList(
      report.codeIntelligence.changedSymbols.map(
        (symbol) =>
          `${symbolLocation(symbol.location)} — ${symbol.kind} ${code(symbol.name)}`,
      ),
    ),
    "",
    "Impacted symbols:",
    "",
    ...bulletList(
      report.codeIntelligence.impactedSymbols.map(
        (symbol) =>
          `${symbolLocation(symbol.location)} — ${symbol.kind} ${code(symbol.name)}: ${inline(symbol.reason)}`,
      ),
    ),
    "",
    "Impact paths:",
    "",
    ...bulletList(
      report.codeIntelligence.impactPaths.map(
        (path) =>
          `${code(path.pathId)}: ${path.relations
            .map(
              (relation) =>
                `${code(relation.fromSymbolId)} → ${code(relation.toSymbolId)} (${inline(relation.kind)})`,
            )
            .join(", ")}`,
      ),
    ),
    "",
    "Related tests:",
    "",
    ...bulletList(
      report.codeIntelligence.relatedTests.map(
        (test) =>
          `${code(test.path)}${
            test.symbolName === undefined ? "" : ` — ${code(test.symbolName)}`
          } (${inline(test.relation)})`,
      ),
    ),
    "",
    "## Applicable Policies",
    "",
    ...(report.applicablePolicies.length === 0
      ? ["No applicable policies."]
      : report.applicablePolicies.flatMap((policy) => [
          `- ${code(policy.id)} [${policy.severity}] ${inline(policy.title)}`,
          `  - Invariant: ${inline(policy.invariant)}`,
          `  - Safe path: ${inline(policy.safePath)}`,
          `  - Required evidence: ${
            policy.requiredEvidence.length === 0
              ? "None"
              : policy.requiredEvidence.join(", ")
          }`,
        ])),
    "",
    "## Findings",
    "",
    ...findingsTable,
    "",
    "## Finding Details",
    "",
    ...findingDetails,
    "",
    "## Unverified Questions",
    "",
    ...questions,
    "",
    "## Deterministic Check Results",
    "",
    ...deterministicChecks,
    "",
    ...renderMechanicalChecks(report),
    "## Warnings / Blind Spots",
    "",
    ...bulletList(
      report.warnings.map(
        (warning) => `${code(warning.code)}: ${inline(warning.message)}`,
      ),
      "- No warnings or blind spots were recorded.",
    ),
    "",
    "## Conclusion",
    "",
    inline(report.conclusion),
    "",
  ];

  return lines.join("\n");
}
