import { FindingSchema } from "../protocol/finding.js";
import type { Finding, FindingStatus } from "../protocol/finding.js";
import { DomainError } from "./errors.js";

function isAllowedTransition(
  current: FindingStatus,
  target: FindingStatus,
): boolean {
  switch (current) {
    case "PROPOSED":
      return (
        target === "SUPPORTED" ||
        target === "QUESTION" ||
        target === "DISMISSED"
      );
    case "QUESTION":
      return target === "SUPPORTED" || target === "DISMISSED";
    case "SUPPORTED":
      return target === "FIXED" || target === "DISMISSED";
    case "FIXED":
      return target === "VERIFIED" || target === "SUPPORTED";
    case "VERIFIED":
    case "DISMISSED":
      return false;
  }
}

export function transitionFinding(
  current: Finding,
  target: FindingStatus,
): Finding {
  if (!isAllowedTransition(current.status, target)) {
    throw new DomainError(
      "INVALID_FINDING_TRANSITION",
      `Cannot transition a finding from ${current.status} to ${target}`,
      { currentStatus: current.status, targetStatus: target },
    );
  }

  return FindingSchema.parse({ ...current, status: target });
}
