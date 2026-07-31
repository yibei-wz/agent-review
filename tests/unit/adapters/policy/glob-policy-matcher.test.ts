import { describe, expect, it } from "vitest";

import { GlobPolicyMatcher } from "../../../../src/adapters/policy/glob-policy-matcher.js";
import {
  PolicyBundleSchema,
  type PolicyBundle,
  type Severity,
} from "../../../../src/protocol/index.js";

interface TestPolicyInput {
  readonly id: string;
  readonly severity: Severity;
  readonly globs: readonly string[];
}

function policyBundle(...policies: readonly TestPolicyInput[]): PolicyBundle {
  return PolicyBundleSchema.parse({
    schemaVersion: "1.0",
    rules: policies.map((policy) => ({
      id: policy.id,
      title: `Policy ${policy.id}`,
      categories: ["architecture"],
      severity: policy.severity,
      appliesTo: { globs: policy.globs },
      invariant: `Invariant for ${policy.id}`,
      safePath: `Safe path for ${policy.id}`,
      requiredEvidence: ["TEST"],
    })),
  });
}

describe("GlobPolicyMatcher", () => {
  it("matches repository-relative POSIX paths and excludes unrelated rules", () => {
    const bundle = policyBundle(
      {
        id: "PAYMENT-001",
        severity: "HIGH",
        globs: ["src/**/payment/**"],
      },
      {
        id: "DOCS-001",
        severity: "CRITICAL",
        globs: ["docs/**"],
      },
      {
        id: "TEST-001",
        severity: "MEDIUM",
        globs: ["tests/**/*.test.ts"],
      },
    );

    const matches = new GlobPolicyMatcher().match(bundle, [
      "src/services/payment/charge.ts",
      "tests/services/payment/charge.test.ts",
    ]);

    expect(matches.map((policy) => policy.id)).toEqual([
      "PAYMENT-001",
      "TEST-001",
    ]);
  });

  it("includes a policy once when several paths and globs match", () => {
    const bundle = policyBundle({
      id: "SOURCE-001",
      severity: "HIGH",
      globs: ["src/**", "src/**/*.ts"],
    });

    const matches = new GlobPolicyMatcher().match(bundle, [
      "src/a.ts",
      "src/nested/b.ts",
    ]);

    expect(matches.map((policy) => policy.id)).toEqual(["SOURCE-001"]);
  });

  it("normalizes repository-relative POSIX paths before matching", () => {
    const bundle = policyBundle({
      id: "PAYMENT-001",
      severity: "HIGH",
      globs: ["src/**/payment/**"],
    });

    const matches = new GlobPolicyMatcher().match(bundle, [
      "./src/services/payment/charge.ts",
    ]);

    expect(matches.map((policy) => policy.id)).toEqual(["PAYMENT-001"]);
  });

  it("sorts by descending severity and then ascending rule ID", () => {
    const bundle = policyBundle(
      { id: "LOW-001", severity: "LOW", globs: ["src/**"] },
      { id: "HIGH-Z", severity: "HIGH", globs: ["src/**"] },
      { id: "CRITICAL-001", severity: "CRITICAL", globs: ["src/**"] },
      { id: "HIGH-A", severity: "HIGH", globs: ["src/**"] },
      { id: "MEDIUM-001", severity: "MEDIUM", globs: ["src/**"] },
    );

    const matches = new GlobPolicyMatcher().match(bundle, ["src/index.ts"]);

    expect(matches.map((policy) => policy.id)).toEqual([
      "CRITICAL-001",
      "HIGH-A",
      "HIGH-Z",
      "MEDIUM-001",
      "LOW-001",
    ]);
  });

  it("returns no policies when there are no changed paths", () => {
    const bundle = policyBundle({
      id: "SOURCE-001",
      severity: "HIGH",
      globs: ["src/**"],
    });

    expect(new GlobPolicyMatcher().match(bundle, [])).toEqual([]);
  });
});
