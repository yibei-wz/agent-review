import { FindingSchema } from "../protocol/finding.js";
import type { Finding } from "../protocol/finding.js";
import type { ProposedEvidence } from "../protocol/evidence.js";
import type { Severity } from "../protocol/common.js";
import { DomainError } from "./errors.js";

function normalizeClaim(claim: string): string {
  return claim.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function normalizePath(path: string): string {
  const normalized = path
    .normalize("NFC")
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== ".")
    .join("/");

  return normalized.length > 0 ? normalized : ".";
}

function serializeKey(parts: readonly (null | number | string)[]): string {
  return JSON.stringify(parts);
}

function findingKey(finding: Finding): string {
  const primaryLocation = finding.locations.at(0);

  if (primaryLocation === undefined) {
    throw new DomainError(
      "INVALID_FINDING",
      "A finding must contain a primary location before deduplication",
      { findingId: finding.findingId },
    );
  }

  return serializeKey([
    normalizeClaim(finding.claim),
    normalizePath(primaryLocation.path),
    primaryLocation.line,
    primaryLocation.endLine ?? null,
  ]);
}

function roleProvenanceEvidence(finding: Finding): ProposedEvidence {
  const primaryLocation = finding.locations.at(0);

  if (primaryLocation === undefined) {
    throw new DomainError(
      "INVALID_FINDING",
      "A finding must contain a primary location before preserving provenance",
      { findingId: finding.findingId },
    );
  }

  return {
    type: "CODE_PATH",
    description: `Finding also proposed by reviewer role: ${finding.role}.`,
    location: primaryLocation,
  };
}

function evidenceKey(evidence: ProposedEvidence): string {
  const location = evidence.location;

  return serializeKey([
    evidence.type,
    evidence.description,
    evidence.commandId ?? null,
    evidence.policyId ?? null,
    location === undefined ? null : normalizePath(location.path),
    location?.line ?? null,
    location?.endLine ?? null,
  ]);
}

function severityRank(severity: Severity): number {
  switch (severity) {
    case "LOW":
      return 0;
    case "MEDIUM":
      return 1;
    case "HIGH":
      return 2;
    case "CRITICAL":
      return 3;
  }
}

function choosePreferred(current: Finding, candidate: Finding): Finding {
  const currentRank = severityRank(current.severity);
  const candidateRank = severityRank(candidate.severity);

  if (candidateRank > currentRank) {
    return candidate;
  }

  if (
    candidateRank === currentRank &&
    candidate.confidence > current.confidence
  ) {
    return candidate;
  }

  return current;
}

function mergeUniqueStrings(
  current: readonly string[],
  candidate: readonly string[],
): readonly string[] {
  return [...new Set([...current, ...candidate])];
}

function mergeUniqueEvidence(
  current: readonly ProposedEvidence[],
  candidate: readonly ProposedEvidence[],
): readonly ProposedEvidence[] {
  const seen = new Set<string>();
  const merged: ProposedEvidence[] = [];

  for (const evidence of [...current, ...candidate]) {
    const key = evidenceKey(evidence);

    if (!seen.has(key)) {
      seen.add(key);
      merged.push(evidence);
    }
  }

  return merged;
}

function mergeFindings(current: Finding, candidate: Finding): Finding {
  const preferred = choosePreferred(current, candidate);
  const nonPreferred = preferred === current ? candidate : current;
  const roleProvenance =
    current.role === candidate.role
      ? []
      : [roleProvenanceEvidence(nonPreferred)];

  return FindingSchema.parse({
    ...preferred,
    policyIds: mergeUniqueStrings(current.policyIds, candidate.policyIds),
    proposedEvidence: mergeUniqueEvidence(current.proposedEvidence, [
      ...candidate.proposedEvidence,
      ...roleProvenance,
    ]),
  });
}

export function deduplicateFindings(
  findings: readonly Finding[],
): readonly Finding[] {
  const findingsByKey = new Map<string, Finding>();

  for (const finding of findings) {
    const key = findingKey(finding);
    const current = findingsByKey.get(key);

    findingsByKey.set(
      key,
      current === undefined ? finding : mergeFindings(current, finding),
    );
  }

  return Object.freeze([...findingsByKey.values()]);
}
