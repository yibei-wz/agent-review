import {
  FindingSchema,
  MechanicalDiagnosticSchema,
  type Finding,
  type MechanicalDiagnostic,
} from "../protocol/index.js";

export interface MechanicalEvidenceAssociation {
  readonly findingId: string;
  readonly diagnosticFingerprints: readonly string[];
  readonly evidenceIds: readonly string[];
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizePath(value: string): string {
  const normalized = value
    .normalize("NFC")
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== ".")
    .join("/");
  return normalized.length > 0 ? normalized : ".";
}

function rangesOverlap(
  left: { readonly line: number; readonly endLine?: number | undefined },
  right: { readonly line: number; readonly endLine?: number | undefined },
): boolean {
  const leftEnd = left.endLine ?? left.line;
  const rightEnd = right.endLine ?? right.line;
  return left.line <= rightEnd && right.line <= leftEnd;
}

function diagnosticSupportsFinding(
  finding: Finding,
  diagnostic: MechanicalDiagnostic,
): boolean {
  const primaryLocation = finding.locations.at(0);
  if (primaryLocation === undefined || diagnostic.locations.length === 0) {
    return false;
  }
  const commandMatches = finding.proposedEvidence.some(
    (evidence) => evidence.commandId === diagnostic.commandId,
  );
  if (!commandMatches) {
    return false;
  }
  const primaryPath = normalizePath(primaryLocation.path);
  return diagnostic.locations.some(
    (location) =>
      normalizePath(location.path) === primaryPath &&
      rangesOverlap(primaryLocation, location),
  );
}

export function associateMechanicalEvidence(
  finding: Finding,
  diagnostics: readonly MechanicalDiagnostic[],
): MechanicalEvidenceAssociation {
  const validatedFinding = FindingSchema.parse(finding);
  const validatedDiagnostics =
    MechanicalDiagnosticSchema.array().parse(diagnostics);
  const supportingDiagnostics = validatedDiagnostics
    .filter((diagnostic) =>
      diagnosticSupportsFinding(validatedFinding, diagnostic),
    )
    .toSorted(
      (left, right) =>
        compareText(left.fingerprint, right.fingerprint) ||
        compareText(left.sourceEvidenceId, right.sourceEvidenceId),
    );

  return Object.freeze({
    findingId: validatedFinding.findingId,
    diagnosticFingerprints: Object.freeze([
      ...new Set(
        supportingDiagnostics.map((diagnostic) => diagnostic.fingerprint),
      ),
    ]),
    evidenceIds: Object.freeze([
      ...new Set(
        supportingDiagnostics
          .map((diagnostic) => diagnostic.sourceEvidenceId)
          .toSorted(compareText),
      ),
    ]),
  });
}
