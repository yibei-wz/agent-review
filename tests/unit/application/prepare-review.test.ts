import { describe, expect, it } from "vitest";

import {
  prepareReview,
  type PrepareReviewMechanicalDependencies,
  type PrepareReviewDependencies,
  type PrepareReviewResult,
} from "../../../src/application/prepare-review.js";
import { resolveMechanicalCheckPlan } from "../../../src/domain/mechanical-check-plan.js";
import { computeSnapshotHash } from "../../../src/domain/snapshot-hash.js";
import {
  CheckPackSchema,
  ChangeSetSchema,
  CodeIntelligenceSnapshotSchema,
  EvidenceConfigSchema,
  EvidenceSchema,
  MechanicalCheckResultSchema,
  MechanicalChecksConfigSchema,
  MechanicalGateSchema,
  PolicyBundleSchema,
  ReviewBundleV1_1Schema,
  ReviewRequestSchema,
  type CheckPack,
  type ChangeSet,
  type CodeIntelligenceSnapshot,
  type Evidence,
  type MechanicalCheckSnapshot,
  type PolicyBundle,
  type ReviewBundle,
  type ReviewRequest,
  type StoredReviewBundle,
} from "../../../src/protocol/index.js";

const CREATED_AT = new Date("2026-07-24T12:00:00.000Z");

function disabledMechanicalDependencies(
  events: string[] = [],
): PrepareReviewMechanicalDependencies {
  return {
    trustedExecutionConfigSource: {
      resolve(input) {
        events.push("resolve-trusted");
        return Promise.resolve({
          repositoryRoot: input.repositoryRoot,
          commit: input.changeSet.headCommit ?? "trusted-head",
          baselineRule: "working-tree-head",
        });
      },
      read() {
        return Promise.resolve(undefined);
      },
    },
    checksConfigLoader: {
      load() {
        events.push("read-trusted");
        return Promise.resolve(undefined);
      },
    },
    trustedEvidenceConfigLoader: {
      load() {
        throw new Error("Disabled Mechanical Checks must not load commands");
      },
    },
    checkPackLoader: {
      load() {
        throw new Error("Disabled Mechanical Checks must not load Packs");
      },
    },
    builtinPackRegistry: {
      list() {
        return [];
      },
      get() {
        return undefined;
      },
    },
    validateCandidateConfig() {
      events.push("validate-candidate");
      return Promise.resolve({ observations: [] });
    },
    detectChecks() {
      throw new Error("Disabled Mechanical Checks must not run detection");
    },
    resolvePlan() {
      throw new Error("Disabled Mechanical Checks must not resolve a Plan");
    },
    runPreflight() {
      throw new Error("Disabled Mechanical Checks must not run preflight");
    },
    snapshotVerifier: {
      verify() {
        events.push("verify");
        return Promise.resolve(true);
      },
    },
  };
}

function reviewRequest(
  requirement = "Preserve payment idempotency.",
  acceptanceCriterion = "A retry does not create a second charge.",
): ReviewRequest {
  return ReviewRequestSchema.parse({
    schemaVersion: "1.0",
    repositoryRoot: "/work/payment-service",
    scope: { kind: "working-tree" },
    provider: "auto",
    requirement,
    acceptanceCriteria: [
      acceptanceCriterion,
      "Existing callers remain compatible.",
    ],
    changeDescription: "Make payment retries idempotent.",
    issueReferences: ["PAY-42"],
  });
}

interface ChangeSetOptions {
  readonly reverse?: boolean;
  readonly patch?: string;
  readonly baseCommit?: string;
  readonly headCommit?: string;
  readonly collidingWarningDetails?: boolean;
}

function changeSet(options: ChangeSetOptions = {}): ChangeSet {
  const reverse = options.reverse ?? false;
  const files = [
    {
      path: "src/z-payment.ts",
      status: "modified",
      binary: false,
      patch: options.patch ?? "+export const z = true;",
      patchTruncated: false,
    },
    {
      path: "src/a-payment.ts",
      status: "modified",
      binary: false,
      patch: "+export const a = true;",
      patchTruncated: false,
    },
  ];
  const warnings =
    options.collidingWarningDetails === true
      ? [
          {
            code: "COLLISION",
            message: "Details must determine order.",
            details: { a: "b\u0001c\u0000d" },
          },
          {
            code: "COLLISION",
            message: "Details must determine order.",
            details: { a: "b", c: "d" },
          },
        ]
      : [
          { code: "Z_WARNING", message: "A later warning." },
          { code: "A_WARNING", message: "An earlier warning." },
        ];
  return ChangeSetSchema.parse({
    schemaVersion: "1.0",
    scope: { kind: "working-tree" },
    baseCommit: options.baseCommit ?? "base-commit",
    headCommit: options.headCommit ?? "head-commit",
    workingTreeFingerprint: "tree-fingerprint",
    files: reverse ? files.toReversed() : files,
    warnings: reverse ? warnings.toReversed() : warnings,
  });
}

function codeIntelligence(
  reverse = false,
  graphRevision = "graph-revision-1",
  provider = "crg",
  fallbackWarning = false,
): CodeIntelligenceSnapshot {
  const changedSymbols = [
    {
      symbolId: "symbol-z",
      name: "zPayment",
      kind: "function",
      location: { path: "src/z-payment.ts", line: 20 },
    },
    {
      symbolId: "symbol-a-late",
      name: "aPaymentLater",
      kind: "function",
      location: { path: "src/a-payment.ts", line: 20 },
    },
    {
      symbolId: "symbol-a-early",
      name: "aPaymentEarly",
      kind: "function",
      location: { path: "src/a-payment.ts", line: 10 },
    },
  ];
  const impactedSymbols = [
    {
      symbolId: "impacted-z",
      name: "zCaller",
      kind: "method",
      location: { path: "src/z-caller.ts", line: 8 },
      reason: "Calls the changed payment function.",
    },
    {
      symbolId: "impacted-a-z",
      name: "zCaller",
      kind: "method",
      location: { path: "src/a-caller.ts", line: 9 },
      reason: "Calls the changed payment function.",
    },
    {
      symbolId: "impacted-a-a",
      name: "aCaller",
      kind: "method",
      location: { path: "src/a-caller.ts", line: 7 },
      reason: "Calls the changed payment function.",
    },
  ];
  const warnings = fallbackWarning
    ? [
        {
          code: "CRG_FALLBACK",
          message: "CRG analysis failed; Basic code intelligence was used.",
        },
      ]
    : [
        { code: "Z_PROVIDER", message: "Provider warning Z." },
        { code: "A_PROVIDER", message: "Provider warning A." },
      ];
  return CodeIntelligenceSnapshotSchema.parse({
    schemaVersion: "1.0",
    provider,
    providerVersion: "1.2.3",
    graphRevision,
    changedSymbols: reverse ? changedSymbols.toReversed() : changedSymbols,
    impactedSymbols: reverse ? impactedSymbols.toReversed() : impactedSymbols,
    impactPaths: [],
    relatedTests: [],
    warnings: reverse ? warnings.toReversed() : warnings,
  });
}

function policyBundle(
  reverse = false,
  invariant = "Retries do not create duplicate charges.",
  unmatchedInvariant = "Documentation remains accurate.",
): PolicyBundle {
  const rules = [
    {
      id: "PAYMENT-Z",
      title: "Payment callers remain compatible",
      categories: ["architecture"],
      severity: "MEDIUM",
      appliesTo: { globs: ["src/**"] },
      invariant: "Existing payment callers remain compatible.",
      safePath: "Preserve the public payment contract.",
      requiredEvidence: ["CODE_PATH"],
    },
    {
      id: "PAYMENT-A",
      title: "Payment retries are idempotent",
      categories: ["correctness"],
      severity: "HIGH",
      appliesTo: { globs: ["src/**"] },
      invariant,
      safePath: "Use an idempotency key before charging.",
      requiredEvidence: ["TEST"],
    },
    {
      id: "UNMATCHED-001",
      title: "Documentation remains accurate",
      categories: ["architecture"],
      severity: "LOW",
      appliesTo: { globs: ["docs/**"] },
      invariant: unmatchedInvariant,
      safePath: "Update documentation when its behavior changes.",
      requiredEvidence: ["POLICY"],
    },
  ];
  return PolicyBundleSchema.parse({
    schemaVersion: "1.0",
    rules: reverse ? rules.toReversed() : rules,
  });
}

interface ScenarioOptions {
  readonly reverse?: boolean;
  readonly requirement?: string;
  readonly graphRevision?: string;
  readonly policyInvariant?: string;
  readonly unmatchedPolicyInvariant?: string;
  readonly acceptanceCriterion?: string;
  readonly patch?: string;
  readonly baseCommit?: string;
  readonly headCommit?: string;
  readonly collidingWarningDetails?: boolean;
  readonly selectedProvider?: string;
  readonly fallbackWarning?: boolean;
  readonly events?: string[];
}

async function runScenario(options: ScenarioOptions = {}): Promise<{
  readonly bundle: ReviewBundle;
  readonly result: PrepareReviewResult;
  readonly resultHash: string;
}> {
  const reverse = options.reverse ?? false;
  const events = options.events ?? [];
  const collectedChanges = changeSet({
    reverse,
    ...(options.patch === undefined ? {} : { patch: options.patch }),
    ...(options.baseCommit === undefined
      ? {}
      : { baseCommit: options.baseCommit }),
    ...(options.headCommit === undefined
      ? {}
      : { headCommit: options.headCommit }),
    ...(options.collidingWarningDetails === undefined
      ? {}
      : { collidingWarningDetails: options.collidingWarningDetails }),
  });
  const intelligence = codeIntelligence(
    reverse,
    options.graphRevision,
    options.selectedProvider,
    options.fallbackWarning,
  );
  const policies = policyBundle(
    reverse,
    options.policyInvariant,
    options.unmatchedPolicyInvariant,
  );
  const persistedBundles: ReviewBundle[] = [];
  const dependencies = {
    changeProvider: {
      collect(request: ReviewRequest, signal: AbortSignal) {
        events.push("collect");
        expect(request.repositoryRoot).toBe("/work/payment-service");
        expect(signal.aborted).toBe(false);
        return Promise.resolve(collectedChanges);
      },
    },
    providerSelector: {
      select(
        request: ReviewRequest,
        receivedChanges: ChangeSet,
        signal: AbortSignal,
      ) {
        events.push("select");
        expect(request.provider).toBe("auto");
        expect(receivedChanges.files.map((file) => file.path)).toEqual([
          "src/a-payment.ts",
          "src/z-payment.ts",
        ]);
        expect(signal.aborted).toBe(false);
        return Promise.resolve(intelligence);
      },
    },
    policyLoader: {
      load(repositoryRoot: string) {
        events.push("load");
        expect(repositoryRoot).toBe("/work/payment-service");
        return Promise.resolve(policies);
      },
    },
    policyMatcher: {
      match(bundle: PolicyBundle, changedPaths: readonly string[]) {
        events.push("match");
        expect(PolicyBundleSchema.safeParse(bundle).success).toBe(true);
        expect(changedPaths).toEqual(["src/a-payment.ts", "src/z-payment.ts"]);
        return bundle.rules.filter((policy) => policy.id !== "UNMATCHED-001");
      },
    },
    reviewStore: {
      createBundle(bundle: ReviewBundle) {
        events.push("persist");
        expect(bundle.snapshotHash).toMatch(/^sha256:[0-9a-f]{64}$/u);
        persistedBundles.push(bundle);
        return Promise.resolve();
      },
    },
    mechanicalChecks: disabledMechanicalDependencies(events),
    snapshotHasher: computeSnapshotHash,
    reviewIdFactory: () => "review-v1",
    clock: {
      now() {
        return CREATED_AT;
      },
    },
  } satisfies PrepareReviewDependencies;

  const result = await prepareReview(
    reviewRequest(options.requirement, options.acceptanceCriterion),
    dependencies,
    new AbortController().signal,
  );
  expect(persistedBundles).toHaveLength(1);
  const bundle = persistedBundles[0];
  if (bundle === undefined) {
    throw new Error("Expected one persisted ReviewBundle");
  }
  expect(result.snapshotHash).toBe(bundle.snapshotHash);

  return { bundle, result, resultHash: result.snapshotHash };
}

describe("prepareReview", () => {
  it("orchestrates dependencies in order, persists once, and returns a summary", async () => {
    const events: string[] = [];

    const { bundle, resultHash } = await runScenario({ events });

    expect(events).toEqual([
      "collect",
      "resolve-trusted",
      "read-trusted",
      "validate-candidate",
      "select",
      "load",
      "match",
      "verify",
      "persist",
    ]);
    expect(bundle.createdAt).toBe(CREATED_AT.toISOString());
    expect(bundle.repository).toEqual({
      vcs: "git",
      name: "payment-service",
      baseCommit: "base-commit",
      headCommit: "head-commit",
    });
    expect(resultHash).toBe(bundle.snapshotHash);
    expect(bundle.provenance).toMatchObject({
      changeProvider: "git",
      codeIntelligenceProvider: "crg",
      codeIntelligenceProviderVersion: "1.2.3",
      codeIntelligenceRevision: "graph-revision-1",
      toolVersion: "0.1.0",
    });
  });

  it("normalizes order before hashing and freezes the persisted bundle", async () => {
    const forward = await runScenario();
    const reversed = await runScenario({ reverse: true });

    expect(forward.resultHash).toBe(reversed.resultHash);
    expect(forward.bundle.changeSet.files.map((file) => file.path)).toEqual([
      "src/a-payment.ts",
      "src/z-payment.ts",
    ]);
    expect(
      forward.bundle.codeIntelligence.changedSymbols.map(
        (symbol) =>
          `${symbol.location.path}:${String(symbol.location.line)}:${symbol.name}`,
      ),
    ).toEqual([
      "src/a-payment.ts:10:aPaymentEarly",
      "src/a-payment.ts:20:aPaymentLater",
      "src/z-payment.ts:20:zPayment",
    ]);
    expect(
      forward.bundle.codeIntelligence.impactedSymbols.map(
        (symbol) => `${symbol.location.path}:${symbol.name}`,
      ),
    ).toEqual([
      "src/a-caller.ts:aCaller",
      "src/a-caller.ts:zCaller",
      "src/z-caller.ts:zCaller",
    ]);
    expect(
      forward.bundle.applicablePolicies.map((policy) => policy.id),
    ).toEqual(["PAYMENT-A", "PAYMENT-Z"]);
    expect(forward.bundle.warnings.map((warning) => warning.code)).toEqual([
      "A_PROVIDER",
      "A_WARNING",
      "Z_PROVIDER",
      "Z_WARNING",
    ]);
    expect(Object.isFrozen(forward.bundle)).toBe(true);
    expect(Object.isFrozen(forward.bundle.changeSet.files)).toBe(true);
    expect(Object.isFrozen(forward.bundle.requestContext)).toBe(true);
  });

  it("changes the snapshot hash with request, policy, or provider revision", async () => {
    const baseline = await runScenario();
    const changedRequirement = await runScenario({
      requirement: "A different requirement.",
    });
    const changedPolicy = await runScenario({
      policyInvariant: "A different policy invariant.",
    });
    const changedRevision = await runScenario({
      graphRevision: "graph-revision-2",
    });

    expect(changedRequirement.resultHash).not.toBe(baseline.resultHash);
    expect(changedPolicy.resultHash).not.toBe(baseline.resultHash);
    expect(changedRevision.resultHash).not.toBe(baseline.resultHash);
  });

  it("covers diff, commits, acceptance criteria, and unmatched policy content in the hash", async () => {
    const baseline = await runScenario();
    const changedPatch = await runScenario({
      patch: "+export const z = false;",
    });
    const changedBase = await runScenario({ baseCommit: "different-base" });
    const changedHead = await runScenario({ headCommit: "different-head" });
    const changedAcceptanceCriterion = await runScenario({
      acceptanceCriterion: "A different acceptance criterion.",
    });
    const changedUnmatchedPolicy = await runScenario({
      unmatchedPolicyInvariant: "Different documentation policy content.",
    });

    expect(changedPatch.resultHash).not.toBe(baseline.resultHash);
    expect(changedBase.resultHash).not.toBe(baseline.resultHash);
    expect(changedHead.resultHash).not.toBe(baseline.resultHash);
    expect(changedAcceptanceCriterion.resultHash).not.toBe(baseline.resultHash);
    expect(changedUnmatchedPolicy.resultHash).not.toBe(baseline.resultHash);
    expect(changedUnmatchedPolicy.bundle.applicablePolicies).toEqual(
      baseline.bundle.applicablePolicies,
    );
  });

  it("uses collision-free warning detail ordering before hashing", async () => {
    const forward = await runScenario({ collidingWarningDetails: true });
    const reversed = await runScenario({
      collidingWarningDetails: true,
      reverse: true,
    });

    expect(forward.resultHash).toBe(reversed.resultHash);
    expect(forward.bundle.changeSet.warnings[0]?.details).toEqual({
      a: "b",
      c: "d",
    });
  });

  it("validates policy-loader output before invoking the matcher", async () => {
    const malformedPolicies = {
      schemaVersion: "1.0",
      rules: [],
    } satisfies PolicyBundle;
    Object.defineProperty(malformedPolicies, "unexpected", {
      enumerable: true,
      value: true,
    });
    let matcherCalled = false;
    let persistenceCalls = 0;
    const dependencies = {
      changeProvider: {
        collect() {
          return Promise.resolve(changeSet());
        },
      },
      providerSelector: {
        select() {
          return Promise.resolve(codeIntelligence());
        },
      },
      policyLoader: {
        load() {
          return Promise.resolve(malformedPolicies);
        },
      },
      policyMatcher: {
        match() {
          matcherCalled = true;
          return [];
        },
      },
      reviewStore: {
        createBundle() {
          persistenceCalls += 1;
          return Promise.resolve();
        },
      },
      mechanicalChecks: disabledMechanicalDependencies(),
      snapshotHasher: computeSnapshotHash,
      reviewIdFactory: () => "review-v1",
      clock: {
        now() {
          return CREATED_AT;
        },
      },
    } satisfies PrepareReviewDependencies;

    await expect(
      prepareReview(
        reviewRequest(),
        dependencies,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(matcherCalled).toBe(false);
    expect(persistenceCalls).toBe(0);
  });

  it("does not call dependencies when the signal is already aborted", async () => {
    let collectCalls = 0;
    let persistenceCalls = 0;
    const dependencies = {
      changeProvider: {
        collect() {
          collectCalls += 1;
          return Promise.resolve(changeSet());
        },
      },
      providerSelector: {
        select() {
          return Promise.resolve(codeIntelligence());
        },
      },
      policyLoader: {
        load() {
          return Promise.resolve(policyBundle());
        },
      },
      policyMatcher: {
        match() {
          return [];
        },
      },
      reviewStore: {
        createBundle() {
          persistenceCalls += 1;
          return Promise.resolve();
        },
      },
      mechanicalChecks: disabledMechanicalDependencies(),
      snapshotHasher: computeSnapshotHash,
      reviewIdFactory: () => "review-v1",
      clock: {
        now() {
          return CREATED_AT;
        },
      },
    } satisfies PrepareReviewDependencies;
    const controller = new AbortController();
    controller.abort();

    await expect(
      prepareReview(reviewRequest(), dependencies, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(collectCalls).toBe(0);
    expect(persistenceCalls).toBe(0);
  });

  it("does not persist after provider cancellation or policy loading failure", async () => {
    const providerController = new AbortController();
    let providerPersistenceCalls = 0;
    const providerAbortDependencies = {
      changeProvider: {
        collect() {
          return Promise.resolve(changeSet());
        },
      },
      providerSelector: {
        select() {
          providerController.abort();
          return Promise.resolve(codeIntelligence());
        },
      },
      policyLoader: {
        load() {
          return Promise.resolve(policyBundle());
        },
      },
      policyMatcher: {
        match() {
          return [];
        },
      },
      reviewStore: {
        createBundle() {
          providerPersistenceCalls += 1;
          return Promise.resolve();
        },
      },
      mechanicalChecks: disabledMechanicalDependencies(),
      snapshotHasher: computeSnapshotHash,
      reviewIdFactory: () => "review-v1",
      clock: {
        now() {
          return CREATED_AT;
        },
      },
    } satisfies PrepareReviewDependencies;
    await expect(
      prepareReview(
        reviewRequest(),
        providerAbortDependencies,
        providerController.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(providerPersistenceCalls).toBe(0);

    const policyError = new Error("policy loading failed");
    let policyPersistenceCalls = 0;
    const policyFailureDependencies = {
      ...providerAbortDependencies,
      providerSelector: {
        select() {
          return Promise.resolve(codeIntelligence());
        },
      },
      policyLoader: {
        load() {
          return Promise.reject(policyError);
        },
      },
      reviewStore: {
        createBundle() {
          policyPersistenceCalls += 1;
          return Promise.resolve();
        },
      },
    } satisfies PrepareReviewDependencies;
    await expect(
      prepareReview(
        reviewRequest(),
        policyFailureDependencies,
        new AbortController().signal,
      ),
    ).rejects.toBe(policyError);
    expect(policyPersistenceCalls).toBe(0);
  });

  it("propagates store failure after exactly one persistence attempt", async () => {
    const storeError = new Error("store failed");
    let persistenceCalls = 0;
    const dependencies = {
      changeProvider: {
        collect() {
          return Promise.resolve(changeSet());
        },
      },
      providerSelector: {
        select() {
          return Promise.resolve(codeIntelligence());
        },
      },
      policyLoader: {
        load() {
          return Promise.resolve(policyBundle());
        },
      },
      policyMatcher: {
        match(bundle: PolicyBundle) {
          return bundle.rules;
        },
      },
      reviewStore: {
        createBundle() {
          persistenceCalls += 1;
          return Promise.reject(storeError);
        },
      },
      mechanicalChecks: disabledMechanicalDependencies(),
      snapshotHasher: computeSnapshotHash,
      reviewIdFactory: () => "review-v1",
      clock: {
        now() {
          return CREATED_AT;
        },
      },
    } satisfies PrepareReviewDependencies;

    await expect(
      prepareReview(
        reviewRequest(),
        dependencies,
        new AbortController().signal,
      ),
    ).rejects.toBe(storeError);
    expect(persistenceCalls).toBe(1);
  });

  it("returns the persisted ID, hash, selected provider, and fallback warnings", async () => {
    const { bundle, result } = await runScenario({
      selectedProvider: "basic",
      fallbackWarning: true,
    });

    expect(result).toEqual({
      reviewId: bundle.reviewId,
      snapshotHash: bundle.snapshotHash,
      provider: "basic",
      warnings: bundle.warnings,
    });
    expect(
      result.warnings.some((warning) => warning.code === "CRG_FALLBACK"),
    ).toBe(true);
  });
});

const TRUSTED_BASE_COMMIT = "b".repeat(40);
const CANDIDATE_HEAD_COMMIT = "c".repeat(40);
const TRUSTED_CONFIG_PATH = ".agent-review/config.yaml";
const TRUSTED_CHECKS_PATH = ".agent-review/checks.yaml";
const TRUSTED_PACK_PATH = ".agent-review/check-packs/team.yaml";

type MechanicalScope = ReviewRequest["scope"];

interface MechanicalScenarioOptions {
  readonly scope?: MechanicalScope;
  readonly trustedChecksState?: "enabled" | "disabled" | "absent";
  readonly trustedResolveFailure?: Error;
  readonly trustedReadFailure?: Error;
  readonly verificationResult?: boolean;
  readonly cancelDuringPreflight?: boolean;
  readonly candidateReason?: string;
  readonly trustedCommit?: string;
  readonly trustedContentSalt?: string;
  readonly planDisplayName?: string;
  readonly resultSummary?: string;
  readonly diagnosticMessage?: string;
  readonly evidenceStdout?: string;
  readonly sixStates?: boolean;
  readonly persistenceObserver?: { calls: number };
}

function mechanicalRequest(scope: MechanicalScope): ReviewRequest {
  return ReviewRequestSchema.parse({
    schemaVersion: "1.0",
    repositoryRoot: "/work/payment-service",
    scope,
    provider: "basic",
    acceptanceCriteria: ["Trusted Mechanical Checks are frozen."],
    issueReferences: [],
  });
}

function mechanicalChangeSet(scope: MechanicalScope): ChangeSet {
  const trustedCommit =
    scope.kind === "branch" || scope.kind === "commit"
      ? TRUSTED_BASE_COMMIT
      : CANDIDATE_HEAD_COMMIT;
  return ChangeSetSchema.parse({
    schemaVersion: "1.0",
    scope,
    baseCommit: trustedCommit,
    headCommit: CANDIDATE_HEAD_COMMIT,
    workingTreeFingerprint: "sha256:frozen-reviewed-workspace",
    files: [
      {
        path: TRUSTED_CONFIG_PATH,
        status: "modified",
        binary: false,
        patch: "+ candidate command must remain inactive",
        patchTruncated: false,
      },
      {
        path: TRUSTED_CHECKS_PATH,
        status: "modified",
        binary: false,
        patch: "+ enabled: false",
        patchTruncated: false,
      },
      {
        path: TRUSTED_PACK_PATH,
        status: "modified",
        binary: false,
        patch: "+ candidate Pack must remain inactive",
        patchTruncated: false,
      },
      {
        path: "src/payment.ts",
        status: "modified",
        binary: false,
        patch: "+export const candidate = true;",
        patchTruncated: false,
      },
    ],
    warnings: [],
  });
}

function trustedPack(displayName = "Trusted check"): CheckPack {
  return CheckPackSchema.parse({
    schemaVersion: "1.0",
    packId: "trusted-team",
    displayName: "Trusted team Pack",
    packVersion: "1",
    languages: ["typescript"],
    checks: [
      {
        checkId: "trusted-check",
        displayName,
        language: "typescript",
        applicability: {
          scope: "changed-files",
          globs: ["src/**/*.ts"],
        },
        commandId: "trusted-command",
        mode: "blocking",
        required: true,
        roles: ["correctness"],
        parser: { id: "generic-exit-code" },
      },
    ],
  });
}

function trustedChecks(enabled: boolean) {
  return MechanicalChecksConfigSchema.parse({
    schemaVersion: "1.0",
    enabled,
    packs: [{ source: "path", path: TRUSTED_PACK_PATH }],
    overrides: [],
  });
}

function trustedEvidenceConfig() {
  return EvidenceConfigSchema.parse({
    schemaVersion: "1.0",
    evidenceCommands: [
      {
        id: "trusted-command",
        command: "trusted-tool",
        args: ["--trusted", "literal argument"],
        timeoutSeconds: 60,
      },
    ],
  });
}

function commandEvidence(
  reviewId: string,
  commandId: string,
  status: Evidence["status"],
  stdout = "trusted output",
): Evidence {
  return EvidenceSchema.parse({
    schemaVersion: "1.0",
    evidenceId: `evidence-${commandId}-${status.toLowerCase()}`,
    reviewId,
    type: "COMMAND",
    status,
    summary: `${commandId} ${status}`,
    source: "allowlisted-evidence-command",
    commandId,
    ...(status === "PASS"
      ? { exitCode: 0 }
      : status === "FAIL"
        ? { exitCode: 1 }
        : {}),
    durationMs: 5,
    stdout,
    stderr: "",
    outputTruncated: false,
    locations: [],
    relatedFindingIds: [],
  });
}

function resultForStatus(
  planEntry: MechanicalCheckSnapshot["plan"][number],
  status: MechanicalCheckSnapshot["results"][number]["status"],
  index: number,
  evidenceId?: string,
) {
  return MechanicalCheckResultSchema.parse({
    checkId: `${status.toLowerCase()}-${String(index)}`,
    commandId: planEntry.commandId,
    applicable: true,
    mode: status === "FAIL" ? "blocking" : "advisory",
    required: status === "UNAVAILABLE" || status === "ERROR",
    roles: planEntry.roles,
    status,
    reasonCode:
      status === "PASS"
        ? "CHECK_COMPLETED"
        : status === "FAIL"
          ? "NON_ZERO_EXIT"
          : status === "SKIPPED"
            ? "OPTIONAL_TOOL_UNAVAILABLE"
            : status === "UNAVAILABLE"
              ? "EXECUTABLE_NOT_FOUND"
              : status === "TIMEOUT"
                ? "COMMAND_TIMEOUT"
                : "SAFE_EXECUTION_ERROR",
    summary: `${status} result`,
    parser: planEntry.parser,
    diagnostics: [],
    evidenceIds: evidenceId === undefined ? [] : [evidenceId],
    provenance: planEntry.provenance,
  });
}

async function runMechanicalScenario(
  options: MechanicalScenarioOptions = {},
): Promise<{
  readonly bundle: StoredReviewBundle;
  readonly events: readonly string[];
  readonly persistenceCalls: number;
}> {
  const scope = options.scope ?? { kind: "working-tree" };
  const changes = mechanicalChangeSet(scope);
  const events: string[] = [];
  const persisted: StoredReviewBundle[] = [];
  const selectedCommit =
    options.trustedCommit ??
    (scope.kind === "branch" || scope.kind === "commit"
      ? TRUSTED_BASE_COMMIT
      : CANDIDATE_HEAD_COMMIT);
  const baselineRule =
    scope.kind === "branch"
      ? "branch-base"
      : scope.kind === "commit"
        ? "commit-parent"
        : scope.kind === "staged"
          ? "staged-head"
          : "working-tree-head";
  const pack = trustedPack(options.planDisplayName);
  const checksState = options.trustedChecksState ?? "enabled";
  const contentSalt = options.trustedContentSalt ?? "stable";
  const trustedBytes = new Map<string, Uint8Array>([
    [TRUSTED_CONFIG_PATH, new TextEncoder().encode(`config:${contentSalt}`)],
    [TRUSTED_CHECKS_PATH, new TextEncoder().encode(`checks:${contentSalt}`)],
    [TRUSTED_PACK_PATH, new TextEncoder().encode(`pack:${contentSalt}`)],
  ]);
  const source = {
    resolve() {
      events.push("resolve-trusted");
      if (options.trustedResolveFailure !== undefined) {
        throw options.trustedResolveFailure;
      }
      return Promise.resolve({
        repositoryRoot: "/work/payment-service",
        commit: selectedCommit,
        baselineRule,
      });
    },
    read(_reference: unknown, path: string): Promise<Uint8Array | undefined> {
      return Promise.resolve(trustedBytes.get(path));
    },
  } satisfies PrepareReviewMechanicalDependencies["trustedExecutionConfigSource"];
  const mechanicalChecks: PrepareReviewMechanicalDependencies = {
    trustedExecutionConfigSource: source,
    checksConfigLoader: {
      async load(receivedSource, reference, signal) {
        events.push("read-checks");
        if (options.trustedReadFailure !== undefined) {
          throw options.trustedReadFailure;
        }
        if (checksState === "absent") {
          return undefined;
        }
        await receivedSource.read(reference, TRUSTED_CHECKS_PATH, signal);
        return trustedChecks(checksState === "enabled");
      },
    },
    trustedEvidenceConfigLoader: {
      async load(receivedSource, reference, signal) {
        events.push("read-evidence");
        await receivedSource.read(reference, TRUSTED_CONFIG_PATH, signal);
        return trustedEvidenceConfig();
      },
    },
    checkPackLoader: {
      async load(receivedSource, reference, packReference, signal) {
        events.push("read-pack");
        if (packReference.source !== "path") {
          throw new Error("Expected a trusted local Pack reference");
        }
        await receivedSource.read(reference, packReference.path, signal);
        return pack;
      },
    },
    builtinPackRegistry: {
      list() {
        return [];
      },
      get() {
        return undefined;
      },
    },
    validateCandidateConfig(input, signal) {
      events.push("validate-candidate");
      expect(input.changeSet.workingTreeFingerprint).toBe(
        changes.workingTreeFingerprint,
      );
      expect(input.changeSet.files.map((file) => file.path)).toEqual([
        TRUSTED_PACK_PATH,
        TRUSTED_CHECKS_PATH,
        TRUSTED_CONFIG_PATH,
        "src/payment.ts",
      ]);
      expect(signal.aborted).toBe(false);
      return Promise.resolve({
        observations: [
          {
            source: "CANDIDATE_CONFIG_VALIDATION",
            layer: "CHECKS_CONFIG",
            path: TRUSTED_CHECKS_PATH,
            status: "INVALID",
            reasonCodes: [options.candidateReason ?? "CANDIDATE_NOT_ACTIVATED"],
          },
        ],
      });
    },
    detectChecks(input) {
      events.push("detect");
      expect(JSON.stringify(input.trustedEvidenceConfig)).toContain(
        "trusted-command",
      );
      expect(JSON.stringify(input.trustedChecks)).not.toContain("candidate");
      return Promise.resolve({
        detection: {
          source: "CANDIDATE_APPLICABILITY",
          languages: ["typescript"],
          repositoryPaths: ["src/payment.ts"],
          markers: [],
          nativeCapabilities: [],
        },
        checks: [
          {
            definitionSource: "TRUSTED_EXECUTION_CONFIG",
            checkId: "trusted-check",
            commandId: "trusted-command",
            mode: "blocking",
            applicabilitySource: "CANDIDATE_APPLICABILITY",
            applicable: true,
            availabilitySource: "TRUSTED_EXECUTION_CONFIG",
            availability: "AVAILABLE",
            commandAllowlisted: true,
            executableAvailable: true,
            commandAvailable: true,
            runnable: true,
            inapplicabilityReasons: [],
            nonRunnableReasons: [],
          },
        ],
        states: {
          "trusted-check": {
            applicabilitySource: "CANDIDATE_APPLICABILITY",
            applicable: true,
            availabilitySource: "TRUSTED_EXECUTION_CONFIG",
            commandAvailable: true,
          },
        },
        summary: {
          configured: 1,
          applicable: 1,
          runnable: 1,
          unavailable: 0,
        },
      });
    },
    resolvePlan(input) {
      events.push("resolve-plan");
      return resolveMechanicalCheckPlan(input);
    },
    runPreflight(input, signal) {
      events.push("preflight");
      if (options.cancelDuringPreflight === true) {
        const controller = new AbortController();
        controller.abort();
        controller.signal.throwIfAborted();
      }
      expect(signal.aborted).toBe(false);
      expect(input.trustedEvidenceConfig.evidenceCommands[0]).toEqual({
        id: "trusted-command",
        command: "trusted-tool",
        args: ["--trusted", "literal argument"],
        timeoutSeconds: 60,
      });
      expect(input.repositoryRoot).toBe("/work/payment-service");
      const entry = input.plan.entries[0];
      if (entry === undefined) {
        throw new Error("Expected a trusted Plan entry");
      }
      if (options.sixStates === true) {
        const statuses = [
          "PASS",
          "FAIL",
          "SKIPPED",
          "UNAVAILABLE",
          "TIMEOUT",
          "ERROR",
        ] as const;
        const evidence = statuses.flatMap((status) =>
          status === "SKIPPED" || status === "UNAVAILABLE"
            ? []
            : [commandEvidence(input.reviewId, entry.commandId, status)],
        );
        const results = statuses.map((status, index) =>
          resultForStatus(
            entry,
            status,
            index,
            status === "SKIPPED" || status === "UNAVAILABLE"
              ? undefined
              : evidence.find((item) => item.status === status)?.evidenceId,
          ),
        );
        return Promise.resolve({
          results,
          evidence,
          gate: MechanicalGateSchema.parse({
            status: "BLOCKED",
            blockingCheckIds: ["fail-1", "unavailable-3", "error-5"],
            summary: "Mechanical Checks blocked the review.",
          }),
        });
      }
      const evidence = commandEvidence(
        input.reviewId,
        entry.commandId,
        "PASS",
        options.evidenceStdout,
      );
      const diagnostic =
        options.diagnosticMessage === undefined
          ? []
          : [
              {
                fingerprint: "sha256:diagnostic",
                checkId: entry.checkId,
                commandId: entry.commandId,
                message: options.diagnosticMessage,
                locations: [{ path: "src/payment.ts", line: 1 }],
                sourceEvidenceId: evidence.evidenceId,
              },
            ];
      const result = MechanicalCheckResultSchema.parse({
        checkId: entry.checkId,
        commandId: entry.commandId,
        applicable: true,
        mode: entry.mode,
        required: entry.required,
        roles: entry.roles,
        status: options.diagnosticMessage === undefined ? "PASS" : "FAIL",
        reasonCode:
          options.diagnosticMessage === undefined
            ? "CHECK_COMPLETED"
            : "TOOL_VIOLATION",
        summary: options.resultSummary ?? "Trusted check passed.",
        parser: entry.parser,
        diagnostics: diagnostic,
        evidenceIds: [evidence.evidenceId],
        provenance: entry.provenance,
      });
      return Promise.resolve({
        results: [result],
        evidence: [evidence],
        gate: MechanicalGateSchema.parse({
          status: options.diagnosticMessage === undefined ? "CLEAR" : "BLOCKED",
          blockingCheckIds:
            options.diagnosticMessage === undefined ? [] : [entry.checkId],
          summary:
            options.diagnosticMessage === undefined
              ? "Mechanical Checks are clear."
              : "Mechanical Checks blocked the review.",
        }),
      });
    },
    snapshotVerifier: {
      verify(input, signal) {
        events.push("verify");
        expect(input.changeSet.workingTreeFingerprint).toBe(
          changes.workingTreeFingerprint,
        );
        expect(input.trustedExecutionConfig.commit).toBe(selectedCommit);
        expect(signal.aborted).toBe(false);
        return Promise.resolve(options.verificationResult ?? true);
      },
    },
  };
  const dependencies = {
    changeProvider: {
      collect() {
        events.push("collect");
        return Promise.resolve(changes);
      },
    },
    providerSelector: {
      select() {
        events.push("provider");
        return Promise.resolve(codeIntelligence(false, undefined, "basic"));
      },
    },
    policyLoader: {
      load() {
        events.push("policy-load");
        return Promise.resolve(policyBundle());
      },
    },
    policyMatcher: {
      match(bundle: PolicyBundle) {
        events.push("policy-match");
        return bundle.rules;
      },
    },
    reviewStore: {
      createBundle(bundle: StoredReviewBundle) {
        events.push("persist");
        if (options.persistenceObserver !== undefined) {
          options.persistenceObserver.calls += 1;
        }
        persisted.push(bundle);
        return Promise.resolve();
      },
    },
    mechanicalChecks,
    snapshotHasher(input) {
      events.push("hash");
      return computeSnapshotHash(input);
    },
    reviewIdFactory: () => "review-mechanical",
    clock: { now: () => CREATED_AT },
  } satisfies PrepareReviewDependencies;

  await prepareReview(
    mechanicalRequest(scope),
    dependencies,
    new AbortController().signal,
  );
  expect(persisted).toHaveLength(1);
  const bundle = persisted[0];
  if (bundle === undefined) {
    throw new Error("Expected one persisted bundle");
  }
  return { bundle, events, persistenceCalls: persisted.length };
}

describe("prepareReview Mechanical integration", () => {
  it("runs the trusted preparation pipeline in order and persists Bundle 1.1 once", async () => {
    const scenario = await runMechanicalScenario();

    expect(scenario.events).toEqual([
      "collect",
      "resolve-trusted",
      "read-checks",
      "read-evidence",
      "read-pack",
      "validate-candidate",
      "provider",
      "policy-load",
      "policy-match",
      "detect",
      "resolve-plan",
      "preflight",
      "verify",
      "hash",
      "persist",
    ]);
    expect(scenario.persistenceCalls).toBe(1);
    const bundle = ReviewBundleV1_1Schema.parse(scenario.bundle);
    expect(bundle.mechanicalChecks.plan[0]).toMatchObject({
      checkId: "trusted-check",
      commandId: "trusted-command",
    });
    expect(bundle.preflightEvidence).toHaveLength(1);
    expect(bundle.mechanicalChecks.candidateConfigWarnings).toHaveLength(1);
    expect(bundle.mechanicalChecks.trustedExecutionConfig).toMatchObject({
      commit: CANDIDATE_HEAD_COMMIT,
      baselineRule: "working-tree-head",
    });
    expect(
      bundle.mechanicalChecks.trustedExecutionConfig.contentHashes.map(
        (item) => item.path,
      ),
    ).toEqual([TRUSTED_PACK_PATH, TRUSTED_CHECKS_PATH, TRUSTED_CONFIG_PATH]);
  });

  it.each([
    {
      name: "branch",
      scope: { kind: "branch", baseRef: "main" } as const,
      commit: TRUSTED_BASE_COMMIT,
      rule: "branch-base",
    },
    {
      name: "commit",
      scope: { kind: "commit", commit: CANDIDATE_HEAD_COMMIT } as const,
      commit: TRUSTED_BASE_COMMIT,
      rule: "commit-parent",
    },
    {
      name: "working tree",
      scope: { kind: "working-tree" } as const,
      commit: CANDIDATE_HEAD_COMMIT,
      rule: "working-tree-head",
    },
    {
      name: "staged",
      scope: { kind: "staged" } as const,
      commit: CANDIDATE_HEAD_COMMIT,
      rule: "staged-head",
    },
  ])(
    "uses only the frozen trusted baseline for $name candidate config changes",
    async ({ scope, commit, rule }) => {
      const { bundle } = await runMechanicalScenario({ scope });
      const mechanical = ReviewBundleV1_1Schema.parse(bundle).mechanicalChecks;

      expect(mechanical.trustedExecutionConfig).toMatchObject({
        commit,
        baselineRule: rule,
      });
      expect(mechanical.plan.map((entry) => entry.commandId)).toEqual([
        "trusted-command",
      ]);
      expect(JSON.stringify(mechanical.plan)).not.toContain("candidate");
    },
  );

  it.each(["absent", "disabled"] as const)(
    "keeps the V1 path when trusted checks are $state despite candidate-only enablement",
    async (state) => {
      const scenario = await runMechanicalScenario({
        trustedChecksState: state,
      });

      expect(scenario.bundle.schemaVersion).toBe("1.0");
      expect(scenario.bundle.preflightEvidence).toEqual([]);
      expect(scenario.events).not.toContain("detect");
      expect(scenario.events).not.toContain("resolve-plan");
      expect(scenario.events).not.toContain("preflight");
      expect(
        scenario.bundle.warnings.filter((warning) =>
          warning.code.startsWith("CANDIDATE_EXECUTION_CONFIG_"),
        ),
      ).toHaveLength(1);
    },
  );

  it("reports invalid candidate disablement without replacing or suppressing the trusted Plan", async () => {
    const { bundle } = await runMechanicalScenario({
      candidateReason: "SCHEMA_VALIDATION_FAILED",
    });
    const mechanical = ReviewBundleV1_1Schema.parse(bundle).mechanicalChecks;

    expect(mechanical.plan).toHaveLength(1);
    expect(mechanical.plan[0]).toMatchObject({
      checkId: "trusted-check",
      commandId: "trusted-command",
      mode: "blocking",
    });
    expect(mechanical.candidateConfigWarnings[0]?.details).toMatchObject({
      status: "INVALID",
      reasonCodes: "SCHEMA_VALIDATION_FAILED",
    });
  });

  it("publishes all six result states and blockers in one Bundle", async () => {
    const { bundle } = await runMechanicalScenario({ sixStates: true });
    const parsed = ReviewBundleV1_1Schema.parse(bundle);

    expect(
      new Set(parsed.mechanicalChecks.results.map((result) => result.status)),
    ).toEqual(
      new Set(["PASS", "FAIL", "SKIPPED", "UNAVAILABLE", "TIMEOUT", "ERROR"]),
    );
    expect(parsed.preflightEvidence).toHaveLength(4);
    expect(parsed.mechanicalChecks.gate).toMatchObject({ status: "BLOCKED" });
  });

  it("does not publish when trusted configuration cannot be read", async () => {
    const error = new Error("trusted config unreadable");
    const persistenceObserver = { calls: 0 };
    await expect(
      runMechanicalScenario({ trustedReadFailure: error, persistenceObserver }),
    ).rejects.toBe(error);
    expect(persistenceObserver.calls).toBe(0);
  });

  it("does not publish when the trusted baseline is unresolved", async () => {
    const error = new Error("ambiguous trusted baseline");
    const persistenceObserver = { calls: 0 };
    await expect(
      runMechanicalScenario({
        trustedResolveFailure: error,
        persistenceObserver,
      }),
    ).rejects.toBe(error);
    expect(persistenceObserver.calls).toBe(0);
  });

  it("does not publish a cancelled preflight", async () => {
    const persistenceObserver = { calls: 0 };
    await expect(
      runMechanicalScenario({
        cancelDuringPreflight: true,
        persistenceObserver,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(persistenceObserver.calls).toBe(0);
  });

  it("rejects workspace or trusted-baseline drift before hashing and persistence", async () => {
    const persistenceObserver = { calls: 0 };
    await expect(
      runMechanicalScenario({ verificationResult: false, persistenceObserver }),
    ).rejects.toMatchObject({
      code: "WORKSPACE_CHANGED_DURING_PREFLIGHT",
    });
    expect(persistenceObserver.calls).toBe(0);
  });

  it("hashes every Mechanical snapshot input and remains stable for equal normalized input", async () => {
    const baseline = await runMechanicalScenario();
    const same = await runMechanicalScenario();
    expect(same.bundle.snapshotHash).toBe(baseline.bundle.snapshotHash);

    const variants = await Promise.all([
      runMechanicalScenario({ trustedCommit: "d".repeat(40) }),
      runMechanicalScenario({ trustedContentSalt: "changed" }),
      runMechanicalScenario({ planDisplayName: "Changed trusted check" }),
      runMechanicalScenario({ resultSummary: "Changed result summary." }),
      runMechanicalScenario({ diagnosticMessage: "Changed diagnostic." }),
      runMechanicalScenario({ candidateReason: "DIFFERENT_CANDIDATE_WARNING" }),
      runMechanicalScenario({ evidenceStdout: "changed evidence output" }),
    ]);

    for (const variant of variants) {
      expect(variant.bundle.snapshotHash).not.toBe(
        baseline.bundle.snapshotHash,
      );
    }
  });
});
