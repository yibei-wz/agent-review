import { transitionFinding } from "../domain/finding-state.js";
import { associateMechanicalEvidence } from "../domain/mechanical-evidence-association.js";
import {
  redactSensitiveText,
  type RedactionEnvironment,
} from "../domain/redaction.js";
import {
  EvidenceSchema,
  FindingSchema,
  MechanicalSourceReferenceSchema,
  ReviewReportV1_1Schema,
  ReviewReportSchema,
  StoredReviewBundleSchema,
  StoredReviewReportSchema,
  type CodeIntelligenceSnapshot,
  type Evidence,
  type Finding,
  type StoredReviewBundle,
  type ReviewPolicy,
  type StoredReviewReport,
  type ReviewWarning,
  type Severity,
} from "../protocol/index.js";

const CONCLUSION =
  "This report is bounded evidence; no findings does not mean the change is absolutely safe.";

const DETERMINISTIC_EVIDENCE_TYPES = new Set<Evidence["type"]>([
  "CODE_PATH",
  "POLICY",
  "COMMAND",
  "TEST",
  "STATIC_ANALYSIS",
]);

const SEVERITY_RANK = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
  CRITICAL: 3,
} satisfies Readonly<Record<Severity, number>>;

const PRESERVED_REPORT_FIELDS = new Set([
  "affectedPaths",
  "baselineRule",
  "baseCommit",
  "createdAt",
  "globs",
  "headCommit",
  "kind",
  "mode",
  "outcome",
  "path",
  "provider",
  "reasonCode",
  "requiredEvidence",
  "reviewId",
  "role",
  "roles",
  "schemaVersion",
  "severity",
  "snapshotHash",
  "scope",
  "status",
  "type",
  "vcs",
]);

const SCHEMA_IDENTIFIER_REPORT_FIELDS = new Set([
  "blockingCheckIds",
  "capability",
  "checkId",
  "deduplicatedCheckIds",
  "id",
  "language",
  "packId",
  "replacedCheckIds",
]);

function redactSchemaIdentifier(
  value: string,
  environment: RedactionEnvironment,
): string {
  return redactSensitiveText(value, environment).replaceAll(
    "[REDACTED]",
    "redacted",
  );
}

function isUnknownRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactReportValue(
  value: unknown,
  environment: RedactionEnvironment,
  fieldName?: string,
): unknown {
  if (typeof value === "string") {
    if (fieldName !== undefined) {
      if (PRESERVED_REPORT_FIELDS.has(fieldName)) {
        return value;
      }
      if (SCHEMA_IDENTIFIER_REPORT_FIELDS.has(fieldName)) {
        return redactSchemaIdentifier(value, environment);
      }
    }
    return redactSensitiveText(value, environment);
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      redactReportValue(entry, environment, fieldName),
    );
  }
  if (isUnknownRecord(value)) {
    const isMechanicalSourceReference =
      MechanicalSourceReferenceSchema.safeParse(value).success;
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        key === "source" && isMechanicalSourceReference
          ? entry
          : redactReportValue(entry, environment, key),
      ]),
    );
  }
  return value;
}

function redactReport(
  report: StoredReviewReport,
  environment: RedactionEnvironment,
): StoredReviewReport {
  return StoredReviewReportSchema.parse(redactReportValue(report, environment));
}

function compareStrings(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function compareFindings(left: Finding, right: Finding): number {
  const leftLocation = left.locations[0];
  const rightLocation = right.locations[0];
  if (leftLocation === undefined || rightLocation === undefined) {
    return left.locations.length - right.locations.length;
  }

  return (
    SEVERITY_RANK[right.severity] - SEVERITY_RANK[left.severity] ||
    compareStrings(leftLocation.path, rightLocation.path) ||
    leftLocation.line - rightLocation.line ||
    compareStrings(left.title, right.title) ||
    compareStrings(left.findingId, right.findingId)
  );
}

function compareEvidence(left: Evidence, right: Evidence): number {
  return (
    compareStrings(left.type, right.type) ||
    compareStrings(left.commandId ?? "", right.commandId ?? "") ||
    compareStrings(left.source, right.source) ||
    compareStrings(left.evidenceId, right.evidenceId)
  );
}

function comparePolicies(left: ReviewPolicy, right: ReviewPolicy): number {
  return compareStrings(left.id, right.id);
}

function compareWarnings(left: ReviewWarning, right: ReviewWarning): number {
  return (
    compareStrings(left.code, right.code) ||
    compareStrings(left.message, right.message)
  );
}

function findingPaths(finding: Finding): ReadonlySet<string> {
  return new Set([
    ...finding.affectedPaths,
    ...finding.locations.map((location) => location.path),
  ]);
}

function graphPathSupportsFinding(
  finding: Finding,
  intelligence: CodeIntelligenceSnapshot,
): boolean {
  const paths = findingPaths(finding);
  const pathSymbolIds = new Set(
    intelligence.impactPaths.flatMap((path) =>
      path.relations.flatMap((relation) => [
        relation.fromSymbolId,
        relation.toSymbolId,
      ]),
    ),
  );

  return [...intelligence.changedSymbols, ...intelligence.impactedSymbols].some(
    (symbol) =>
      pathSymbolIds.has(symbol.symbolId) && paths.has(symbol.location.path),
  );
}

function policySupportsFinding(
  finding: Finding,
  policies: readonly ReviewPolicy[],
): boolean {
  const applicablePolicyIds = new Set(policies.map((policy) => policy.id));
  return finding.policyIds.some((policyId) =>
    applicablePolicyIds.has(policyId),
  );
}

function evidenceSupportsFinding(
  finding: Finding,
  evidence: readonly Evidence[],
): boolean {
  return evidence.some(
    (item) =>
      item.relatedFindingIds.includes(finding.findingId) &&
      DETERMINISTIC_EVIDENCE_TYPES.has(item.type) &&
      (item.status === "PASS" || item.status === "FAIL"),
  );
}

function classifyFinding(
  finding: Finding,
  bundle: StoredReviewBundle,
  reportEvidence: readonly Evidence[],
  explicitlyRelatedEvidence: readonly Evidence[],
): Finding {
  const mechanicalEvidenceIds =
    bundle.schemaVersion === "1.1"
      ? associateMechanicalEvidence(
          finding,
          bundle.mechanicalChecks.results.flatMap(
            (result) => result.diagnostics,
          ),
        ).evidenceIds
      : [];
  const reportEvidenceIds = new Set(
    reportEvidence.map((item) => item.evidenceId),
  );
  const mechanicallySupported = mechanicalEvidenceIds.some((evidenceId) =>
    reportEvidenceIds.has(evidenceId),
  );
  const supported =
    policySupportsFinding(finding, bundle.applicablePolicies) ||
    graphPathSupportsFinding(finding, bundle.codeIntelligence) ||
    evidenceSupportsFinding(finding, explicitlyRelatedEvidence) ||
    mechanicallySupported;

  if (finding.status === "PROPOSED") {
    return transitionFinding(finding, supported ? "SUPPORTED" : "QUESTION");
  }
  if (finding.status === "QUESTION" && supported) {
    return transitionFinding(finding, "SUPPORTED");
  }
  return finding;
}

function assertReviewOwnership(
  bundle: StoredReviewBundle,
  findings: readonly Finding[],
  evidence: readonly Evidence[],
): void {
  const mismatchedFinding = findings.find(
    (finding) => finding.reviewId !== bundle.reviewId,
  );
  if (mismatchedFinding !== undefined) {
    throw new Error("A finding belongs to a different review.");
  }
  const mismatchedEvidence = evidence.find(
    (item) => item.reviewId !== bundle.reviewId,
  );
  if (mismatchedEvidence !== undefined) {
    throw new Error("Evidence belongs to a different review.");
  }
}

export function buildReviewReport(
  bundle: StoredReviewBundle,
  findings: readonly Finding[],
  evidence: readonly Evidence[],
  environment: RedactionEnvironment = {},
): StoredReviewReport {
  const parsedBundle = StoredReviewBundleSchema.parse(bundle);
  const parsedFindings = FindingSchema.array().readonly().parse(findings);
  const storedEvidence = EvidenceSchema.array().readonly().parse(evidence);
  const reportEvidence = EvidenceSchema.array()
    .readonly()
    .parse([...parsedBundle.preflightEvidence, ...storedEvidence])
    .toSorted(compareEvidence);
  assertReviewOwnership(parsedBundle, parsedFindings, reportEvidence);

  const classifiedFindings = parsedFindings
    .map((finding) =>
      classifyFinding(
        finding,
        parsedBundle,
        reportEvidence,
        parsedBundle.schemaVersion === "1.0" ? reportEvidence : storedEvidence,
      ),
    )
    .toSorted(compareFindings);

  const reportFields = {
    schemaVersion: "1.0",
    reviewId: parsedBundle.reviewId,
    createdAt: parsedBundle.createdAt,
    snapshotHash: parsedBundle.snapshotHash,
    repository: parsedBundle.repository,
    requestContext: parsedBundle.requestContext,
    changeSet: parsedBundle.changeSet,
    codeIntelligence: parsedBundle.codeIntelligence,
    applicablePolicies:
      parsedBundle.applicablePolicies.toSorted(comparePolicies),
    findings: classifiedFindings,
    unverifiedQuestions: classifiedFindings.filter(
      (finding) => finding.status === "QUESTION",
    ),
    evidence: reportEvidence,
    warnings: parsedBundle.warnings.toSorted(compareWarnings),
    provenance: parsedBundle.provenance,
    conclusion: CONCLUSION,
  } as const;
  const report =
    parsedBundle.schemaVersion === "1.0"
      ? ReviewReportSchema.parse(reportFields)
      : ReviewReportV1_1Schema.parse({
          ...reportFields,
          schemaVersion: "1.1",
          mechanicalChecks: parsedBundle.mechanicalChecks,
          outcome:
            parsedBundle.mechanicalChecks.gate.status === "BLOCKED"
              ? "BLOCKED_BY_MECHANICAL_CHECKS"
              : "REVIEW_COMPLETED",
        });
  return redactReport(report, environment);
}
