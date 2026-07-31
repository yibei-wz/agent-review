import { posix } from "node:path";

import { minimatch } from "minimatch";

import type { PolicyMatcher } from "../../application/ports.js";
import {
  RelativePathSchema,
  type PolicyBundle,
  type ReviewPolicy,
  type Severity,
} from "../../protocol/index.js";

const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
  CRITICAL: 3,
};

function comparePolicies(left: ReviewPolicy, right: ReviewPolicy): number {
  const severityDifference =
    SEVERITY_RANK[right.severity] - SEVERITY_RANK[left.severity];
  if (severityDifference !== 0) {
    return severityDifference;
  }
  if (left.id === right.id) {
    return 0;
  }
  return left.id < right.id ? -1 : 1;
}

function matchesChangedPath(
  policy: ReviewPolicy,
  changedPaths: readonly string[],
): boolean {
  return changedPaths.some((path) =>
    policy.appliesTo.globs.some((glob) =>
      minimatch(path, glob, { dot: true, nocase: false }),
    ),
  );
}

export class GlobPolicyMatcher implements PolicyMatcher {
  public match(
    bundle: PolicyBundle,
    changedPaths: readonly string[],
  ): readonly ReviewPolicy[] {
    const normalizedPaths = changedPaths.flatMap((path) => {
      const parsed = RelativePathSchema.safeParse(path);
      if (!parsed.success) {
        return [];
      }
      const normalized = RelativePathSchema.safeParse(
        posix.normalize(parsed.data),
      );
      return normalized.success ? [normalized.data] : [];
    });

    return bundle.rules
      .filter((policy) => matchesChangedPath(policy, normalizedPaths))
      .toSorted(comparePolicies);
  }
}
