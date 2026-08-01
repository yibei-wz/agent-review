import { describe, expect, it } from "vitest";

import {
  classifyExecutedCheck,
  classifyUnexecutedCheck,
  computeMechanicalGate,
  summarizeMechanicalCheckExecution,
  type UnexecutedReason,
} from "../../../src/domain/mechanical-check-result.js";
import { DomainError } from "../../../src/domain/errors.js";
import {
  EvidenceSchema,
  MechanicalCheckResultSchema,
  MechanicalExecutionObservationSchema,
  MechanicalProvenanceSchema,
  MechanicalSourceReferenceSchema,
  ResolvedCheckPlanEntrySchema,
  type CheckResultStatus,
  type Evidence,
  type EvidenceStatus,
  type MechanicalCheckResult,
  type MechanicalExecutionObservation,
  type ResolvedCheckPlanEntry,
} from "../../../src/protocol/index.js";

type CheckMode = ResolvedCheckPlanEntry["mode"];

interface EntryOverrides {
  readonly checkId?: string;
  readonly mode?: CheckMode;
  readonly required?: boolean;
  readonly applicable?: boolean;
  readonly commandAvailable?: boolean;
}

const source = MechanicalSourceReferenceSchema.parse({
  source: "BUILTIN",
  packId: "mechanical-result-fixture",
  packVersion: "1",
  contentHash: "sha256:mechanical-result-fixture",
});

const provenance = MechanicalProvenanceSchema.parse({
  winningSource: source,
  fieldSources: {
    applicability: source,
    checkId: source,
    commandId: source,
    displayName: source,
    language: source,
    mode: source,
    parser: source,
    required: source,
    roles: source,
  },
  replacedCheckIds: [],
  deduplicatedCheckIds: [],
});

function planEntry(overrides: EntryOverrides = {}): ResolvedCheckPlanEntry {
  return ResolvedCheckPlanEntrySchema.parse({
    checkId: overrides.checkId ?? "fixture-check",
    displayName: "Fixture check",
    language: "generic",
    applicability: {
      scope: "changed-files",
      globs: ["src/**/*"],
    },
    commandId: "fixture-command",
    mode: overrides.mode ?? "advisory",
    required: overrides.required ?? false,
    roles: ["correctness"],
    parser: { id: "generic-exit-code" },
    applicable: overrides.applicable ?? true,
    commandAvailable: overrides.commandAvailable ?? true,
    provenance,
  });
}

function evidence(status: EvidenceStatus): Evidence {
  return EvidenceSchema.parse({
    schemaVersion: "1.0",
    evidenceId: "evidence-fixture",
    reviewId: "review-fixture",
    type: "COMMAND",
    status,
    summary: `Evidence ${status}`,
    source: "SafeCommandRunner",
    commandId: "fixture-command",
    ...(status === "PASS"
      ? { exitCode: 0 }
      : status === "FAIL"
        ? { exitCode: 1 }
        : {}),
    durationMs: 10,
    stdout: "",
    stderr: "",
    outputTruncated: false,
    locations: [],
    relatedFindingIds: [],
  });
}

function observation(
  status: MechanicalExecutionObservation["status"],
): MechanicalExecutionObservation {
  const values = {
    PASS: {
      reasonCode: "CHECK_COMPLETED",
      summary: "The parsed check completed successfully.",
      diagnostics: [],
    },
    FAIL: {
      reasonCode: "TOOL_VIOLATION",
      summary: "The parsed check reported a deterministic violation.",
      diagnostics: [
        {
          fingerprint: "sha256:diagnostic-fixture",
          checkId: "fixture-check",
          commandId: "fixture-command",
          message: "A deterministic violation was reported.",
          locations: [{ path: "src/example.ts", line: 4 }],
          sourceEvidenceId: "evidence-fixture",
        },
      ],
    },
    ERROR: {
      reasonCode: "PARSER_INVALID_OUTPUT",
      summary: "The required parser output was invalid.",
      diagnostics: [],
    },
  } as const;
  return MechanicalExecutionObservationSchema.parse({
    status,
    ...values[status],
  });
}

function result(
  checkId: string,
  status: CheckResultStatus,
  overrides: EntryOverrides = {},
): MechanicalCheckResult {
  const entry = planEntry({ ...overrides, checkId });
  return MechanicalCheckResultSchema.parse({
    checkId: entry.checkId,
    commandId: entry.commandId,
    applicable: entry.applicable,
    mode: entry.mode,
    required: entry.required,
    roles: entry.roles,
    status,
    reasonCode: `${status}_FIXTURE`,
    summary: `${status} fixture result.`,
    parser: entry.parser,
    diagnostics: [],
    evidenceIds:
      status === "SKIPPED" || status === "UNAVAILABLE"
        ? []
        : ["evidence-fixture"],
    provenance: entry.provenance,
  });
}

function expectInvalidResult(action: () => unknown): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    if (!(error instanceof DomainError)) {
      throw error;
    }
    expect(error.code).toBe("INVALID_MECHANICAL_CHECK_RESULT");
    return;
  }
  throw new Error("Expected Mechanical Check classification to fail");
}

function expectEnabledGate(
  classified: MechanicalCheckResult,
  expectedStatus: "NOT_RUN" | "CLEAR" | "BLOCKED",
): void {
  const gate = computeMechanicalGate([classified], true);
  if (expectedStatus === "NOT_RUN") {
    expect(gate).toEqual({
      status: "NOT_RUN",
      blockingCheckIds: [],
      summary: "Mechanical Checks were enabled, but no check executed.",
    });
    return;
  }
  if (expectedStatus === "CLEAR") {
    expect(gate).toEqual({
      status: "CLEAR",
      blockingCheckIds: [],
      summary: "No blocking Mechanical Check result.",
    });
    return;
  }
  expect(gate).toEqual({
    status: "BLOCKED",
    blockingCheckIds: [classified.checkId],
    summary: "1 Mechanical Check blocks completion.",
  });
}

describe("classifyUnexecutedCheck", () => {
  const cases: readonly {
    readonly name: string;
    readonly entry: EntryOverrides;
    readonly reason: UnexecutedReason;
    readonly status: "SKIPPED" | "UNAVAILABLE";
    readonly reasonCode: string;
  }[] = [
    {
      name: "off and otherwise unavailable",
      entry: {
        mode: "off",
        required: false,
        applicable: false,
        commandAvailable: false,
      },
      reason: "MODE_OFF",
      status: "SKIPPED",
      reasonCode: "MODE_OFF",
    },
    {
      name: "off and not applicable with command available",
      entry: {
        mode: "off",
        required: false,
        applicable: false,
        commandAvailable: true,
      },
      reason: "MODE_OFF",
      status: "SKIPPED",
      reasonCode: "MODE_OFF",
    },
    {
      name: "off and applicable with command unavailable",
      entry: {
        mode: "off",
        required: false,
        applicable: true,
        commandAvailable: false,
      },
      reason: "MODE_OFF",
      status: "SKIPPED",
      reasonCode: "MODE_OFF",
    },
    {
      name: "off and otherwise executable",
      entry: {
        mode: "off",
        required: false,
        applicable: true,
        commandAvailable: true,
      },
      reason: "MODE_OFF",
      status: "SKIPPED",
      reasonCode: "MODE_OFF",
    },
    {
      name: "optional advisory not applicable",
      entry: {
        mode: "advisory",
        required: false,
        applicable: false,
        commandAvailable: false,
      },
      reason: "NOT_APPLICABLE",
      status: "SKIPPED",
      reasonCode: "NOT_APPLICABLE",
    },
    {
      name: "optional advisory not applicable with command available",
      entry: {
        mode: "advisory",
        required: false,
        applicable: false,
        commandAvailable: true,
      },
      reason: "NOT_APPLICABLE",
      status: "SKIPPED",
      reasonCode: "NOT_APPLICABLE",
    },
    {
      name: "required advisory not applicable",
      entry: {
        mode: "advisory",
        required: true,
        applicable: false,
        commandAvailable: true,
      },
      reason: "NOT_APPLICABLE",
      status: "SKIPPED",
      reasonCode: "NOT_APPLICABLE",
    },
    {
      name: "required advisory not applicable with command unavailable",
      entry: {
        mode: "advisory",
        required: true,
        applicable: false,
        commandAvailable: false,
      },
      reason: "NOT_APPLICABLE",
      status: "SKIPPED",
      reasonCode: "NOT_APPLICABLE",
    },
    {
      name: "optional blocking not applicable",
      entry: {
        mode: "blocking",
        required: false,
        applicable: false,
        commandAvailable: false,
      },
      reason: "NOT_APPLICABLE",
      status: "SKIPPED",
      reasonCode: "NOT_APPLICABLE",
    },
    {
      name: "optional blocking not applicable with command available",
      entry: {
        mode: "blocking",
        required: false,
        applicable: false,
        commandAvailable: true,
      },
      reason: "NOT_APPLICABLE",
      status: "SKIPPED",
      reasonCode: "NOT_APPLICABLE",
    },
    {
      name: "required blocking not applicable",
      entry: {
        mode: "blocking",
        required: true,
        applicable: false,
        commandAvailable: true,
      },
      reason: "NOT_APPLICABLE",
      status: "SKIPPED",
      reasonCode: "NOT_APPLICABLE",
    },
    {
      name: "required blocking not applicable with command unavailable",
      entry: {
        mode: "blocking",
        required: true,
        applicable: false,
        commandAvailable: false,
      },
      reason: "NOT_APPLICABLE",
      status: "SKIPPED",
      reasonCode: "NOT_APPLICABLE",
    },
    {
      name: "optional advisory command not allowlisted",
      entry: {
        mode: "advisory",
        required: false,
        applicable: true,
        commandAvailable: false,
      },
      reason: "COMMAND_NOT_ALLOWLISTED",
      status: "SKIPPED",
      reasonCode: "OPTIONAL_TOOL_UNAVAILABLE",
    },
    {
      name: "optional advisory executable missing",
      entry: {
        mode: "advisory",
        required: false,
        applicable: true,
        commandAvailable: false,
      },
      reason: "EXECUTABLE_NOT_FOUND",
      status: "SKIPPED",
      reasonCode: "OPTIONAL_TOOL_UNAVAILABLE",
    },
    {
      name: "required advisory command not allowlisted",
      entry: {
        mode: "advisory",
        required: true,
        applicable: true,
        commandAvailable: false,
      },
      reason: "COMMAND_NOT_ALLOWLISTED",
      status: "UNAVAILABLE",
      reasonCode: "REQUIRED_COMMAND_NOT_ALLOWLISTED",
    },
    {
      name: "required advisory executable missing",
      entry: {
        mode: "advisory",
        required: true,
        applicable: true,
        commandAvailable: false,
      },
      reason: "EXECUTABLE_NOT_FOUND",
      status: "UNAVAILABLE",
      reasonCode: "EXECUTABLE_NOT_FOUND",
    },
    {
      name: "optional blocking command not allowlisted",
      entry: {
        mode: "blocking",
        required: false,
        applicable: true,
        commandAvailable: false,
      },
      reason: "COMMAND_NOT_ALLOWLISTED",
      status: "UNAVAILABLE",
      reasonCode: "REQUIRED_COMMAND_NOT_ALLOWLISTED",
    },
    {
      name: "optional blocking executable missing",
      entry: {
        mode: "blocking",
        required: false,
        applicable: true,
        commandAvailable: false,
      },
      reason: "EXECUTABLE_NOT_FOUND",
      status: "UNAVAILABLE",
      reasonCode: "EXECUTABLE_NOT_FOUND",
    },
    {
      name: "required blocking command not allowlisted",
      entry: {
        mode: "blocking",
        required: true,
        applicable: true,
        commandAvailable: false,
      },
      reason: "COMMAND_NOT_ALLOWLISTED",
      status: "UNAVAILABLE",
      reasonCode: "REQUIRED_COMMAND_NOT_ALLOWLISTED",
    },
    {
      name: "required blocking executable missing",
      entry: {
        mode: "blocking",
        required: true,
        applicable: true,
        commandAvailable: false,
      },
      reason: "EXECUTABLE_NOT_FOUND",
      status: "UNAVAILABLE",
      reasonCode: "EXECUTABLE_NOT_FOUND",
    },
  ];

  it.each(cases)(
    "classifies $name",
    ({ entry, reason, status, reasonCode }) => {
      const classified = classifyUnexecutedCheck(planEntry(entry), reason);

      expect(classified).toMatchObject({
        status,
        reasonCode,
        diagnostics: [],
        evidenceIds: [],
      });
      expect(MechanicalCheckResultSchema.safeParse(classified).success).toBe(
        true,
      );
      expectEnabledGate(
        classified,
        status === "UNAVAILABLE" ? "BLOCKED" : "NOT_RUN",
      );
    },
  );

  it("rejects an unexecuted reason that contradicts the Plan entry", () => {
    expectInvalidResult(() =>
      classifyUnexecutedCheck(
        planEntry({ applicable: true, commandAvailable: true }),
        "EXECUTABLE_NOT_FOUND",
      ),
    );
    expectInvalidResult(() =>
      classifyUnexecutedCheck(
        planEntry({ mode: "off", required: false }),
        "NOT_APPLICABLE",
      ),
    );
  });
});

describe("classifyExecutedCheck", () => {
  const planVariants: readonly {
    readonly entry: EntryOverrides;
    readonly expectedGateByStatus: Readonly<
      Record<"PASS" | "FAIL" | "TIMEOUT" | "ERROR", "CLEAR" | "BLOCKED">
    >;
  }[] = [
    {
      entry: { mode: "advisory", required: false },
      expectedGateByStatus: {
        PASS: "CLEAR",
        FAIL: "CLEAR",
        TIMEOUT: "CLEAR",
        ERROR: "CLEAR",
      },
    },
    {
      entry: { mode: "advisory", required: true },
      expectedGateByStatus: {
        PASS: "CLEAR",
        FAIL: "CLEAR",
        TIMEOUT: "BLOCKED",
        ERROR: "BLOCKED",
      },
    },
    {
      entry: { mode: "blocking", required: false },
      expectedGateByStatus: {
        PASS: "CLEAR",
        FAIL: "BLOCKED",
        TIMEOUT: "BLOCKED",
        ERROR: "BLOCKED",
      },
    },
    {
      entry: { mode: "blocking", required: true },
      expectedGateByStatus: {
        PASS: "CLEAR",
        FAIL: "BLOCKED",
        TIMEOUT: "BLOCKED",
        ERROR: "BLOCKED",
      },
    },
  ];
  const outcomeCases: readonly {
    readonly evidenceStatus: EvidenceStatus;
    readonly observationStatus: MechanicalExecutionObservation["status"];
    readonly expectedStatus: "PASS" | "FAIL" | "TIMEOUT" | "ERROR";
    readonly expectedReason: string;
  }[] = [
    {
      evidenceStatus: "PASS",
      observationStatus: "PASS",
      expectedStatus: "PASS",
      expectedReason: "CHECK_COMPLETED",
    },
    {
      evidenceStatus: "PASS",
      observationStatus: "FAIL",
      expectedStatus: "FAIL",
      expectedReason: "TOOL_VIOLATION",
    },
    {
      evidenceStatus: "PASS",
      observationStatus: "ERROR",
      expectedStatus: "ERROR",
      expectedReason: "PARSER_INVALID_OUTPUT",
    },
    {
      evidenceStatus: "FAIL",
      observationStatus: "PASS",
      expectedStatus: "FAIL",
      expectedReason: "NON_ZERO_EXIT",
    },
    {
      evidenceStatus: "FAIL",
      observationStatus: "FAIL",
      expectedStatus: "FAIL",
      expectedReason: "TOOL_VIOLATION",
    },
    {
      evidenceStatus: "FAIL",
      observationStatus: "ERROR",
      expectedStatus: "ERROR",
      expectedReason: "PARSER_INVALID_OUTPUT",
    },
    {
      evidenceStatus: "ERROR",
      observationStatus: "PASS",
      expectedStatus: "ERROR",
      expectedReason: "SAFE_EXECUTION_ERROR",
    },
    {
      evidenceStatus: "ERROR",
      observationStatus: "FAIL",
      expectedStatus: "ERROR",
      expectedReason: "SAFE_EXECUTION_ERROR",
    },
    {
      evidenceStatus: "ERROR",
      observationStatus: "ERROR",
      expectedStatus: "ERROR",
      expectedReason: "SAFE_EXECUTION_ERROR",
    },
    {
      evidenceStatus: "TIMEOUT",
      observationStatus: "PASS",
      expectedStatus: "TIMEOUT",
      expectedReason: "COMMAND_TIMEOUT",
    },
    {
      evidenceStatus: "TIMEOUT",
      observationStatus: "FAIL",
      expectedStatus: "TIMEOUT",
      expectedReason: "COMMAND_TIMEOUT",
    },
    {
      evidenceStatus: "TIMEOUT",
      observationStatus: "ERROR",
      expectedStatus: "TIMEOUT",
      expectedReason: "COMMAND_TIMEOUT",
    },
  ];
  const cases = planVariants.flatMap(({ entry, expectedGateByStatus }) =>
    outcomeCases.map((outcome) => ({
      entry,
      expectedGateStatus: expectedGateByStatus[outcome.expectedStatus],
      ...outcome,
    })),
  );

  it.each(cases)(
    "maps $entry.mode required=$entry.required evidence=$evidenceStatus observation=$observationStatus",
    ({
      entry,
      evidenceStatus,
      observationStatus,
      expectedStatus,
      expectedReason,
      expectedGateStatus,
    }) => {
      const classified = classifyExecutedCheck(
        planEntry(entry),
        evidence(evidenceStatus),
        observation(observationStatus),
      );

      expect(classified.status).toBe(expectedStatus);
      expect(classified.reasonCode).toBe(expectedReason);
      expect(classified.evidenceIds).toEqual(["evidence-fixture"]);
      expect(MechanicalCheckResultSchema.safeParse(classified).success).toBe(
        true,
      );
      if (classified.status === "PASS") {
        expect(evidenceStatus).toBe("PASS");
        expect(observationStatus).toBe("PASS");
      }
      expectEnabledGate(classified, expectedGateStatus);
    },
  );

  it("rejects Plan entries that cannot execute", () => {
    expectInvalidResult(() =>
      classifyExecutedCheck(
        planEntry({ mode: "off", required: false }),
        evidence("PASS"),
        observation("PASS"),
      ),
    );
    expectInvalidResult(() =>
      classifyExecutedCheck(
        planEntry({ applicable: false }),
        evidence("PASS"),
        observation("PASS"),
      ),
    );
    expectInvalidResult(() =>
      classifyExecutedCheck(
        planEntry({ commandAvailable: false }),
        evidence("PASS"),
        observation("PASS"),
      ),
    );
  });
});

describe("computeMechanicalGate", () => {
  it("returns NOT_RUN when Mechanical Checks are disabled", () => {
    expect(
      computeMechanicalGate(
        [
          result("blocking-failure", "FAIL", {
            mode: "blocking",
            required: false,
          }),
        ],
        false,
      ),
    ).toEqual({
      status: "NOT_RUN",
      blockingCheckIds: [],
      summary: "Mechanical Checks were not enabled.",
    });
  });

  it("keeps advisory failures, off checks, non-applicable checks, and blocking PASS clear", () => {
    expect(
      computeMechanicalGate(
        [
          result("advisory-failure", "FAIL"),
          result("required-advisory-failure", "FAIL", { required: true }),
          result("off-error", "ERROR", {
            mode: "off",
            required: false,
          }),
          result("non-applicable-blocking-failure", "FAIL", {
            mode: "blocking",
            required: false,
            applicable: false,
          }),
          result("blocking-pass", "PASS", {
            mode: "blocking",
            required: true,
          }),
          result("blocking-skipped", "SKIPPED", {
            mode: "blocking",
            required: true,
          }),
        ],
        true,
      ),
    ).toEqual({
      status: "CLEAR",
      blockingCheckIds: [],
      summary: "No blocking Mechanical Check result.",
    });
  });

  it("returns NOT_RUN when enabled checks produce no execution evidence", () => {
    expect(
      computeMechanicalGate(
        [
          result("not-applicable", "SKIPPED", {
            applicable: false,
            commandAvailable: false,
          }),
          result("optional-unavailable", "SKIPPED", {
            applicable: true,
            commandAvailable: false,
          }),
        ],
        true,
      ),
    ).toEqual({
      status: "NOT_RUN",
      blockingCheckIds: [],
      summary: "Mechanical Checks were enabled, but no check executed.",
    });
  });

  it.each(["UNAVAILABLE"] as const)(
    "keeps an unexecuted optional advisory %s result not run",
    (status) => {
      expectEnabledGate(
        result(`optional-${status.toLowerCase()}`, status),
        "NOT_RUN",
      );
    },
  );

  it.each(["TIMEOUT", "ERROR"] as const)(
    "keeps an executed optional advisory %s result clear",
    (status) => {
      expectEnabledGate(
        result(`optional-${status.toLowerCase()}`, status),
        "CLEAR",
      );
    },
  );

  it.each(["FAIL", "UNAVAILABLE", "TIMEOUT", "ERROR"] as const)(
    "blocks an applicable blocking %s result",
    (status) => {
      expect(
        computeMechanicalGate(
          [
            result(`blocking-${status.toLowerCase()}`, status, {
              mode: "blocking",
              required: false,
            }),
          ],
          true,
        ),
      ).toEqual({
        status: "BLOCKED",
        blockingCheckIds: [`blocking-${status.toLowerCase()}`],
        summary: "1 Mechanical Check blocks completion.",
      });
    },
  );

  it.each(["UNAVAILABLE", "TIMEOUT", "ERROR"] as const)(
    "blocks a required advisory %s result",
    (status) => {
      expect(
        computeMechanicalGate(
          [
            result(`required-${status.toLowerCase()}`, status, {
              required: true,
            }),
          ],
          true,
        ),
      ).toEqual({
        status: "BLOCKED",
        blockingCheckIds: [`required-${status.toLowerCase()}`],
        summary: "1 Mechanical Check blocks completion.",
      });
    },
  );

  it("sorts and deduplicates blocking check IDs deterministically", () => {
    expect(
      computeMechanicalGate(
        [
          result("z-check", "ERROR", { required: true }),
          result("a-check", "FAIL", {
            mode: "blocking",
            required: false,
          }),
          result("z-check", "TIMEOUT", {
            mode: "blocking",
            required: true,
          }),
        ],
        true,
      ),
    ).toEqual({
      status: "BLOCKED",
      blockingCheckIds: ["a-check", "z-check"],
      summary: "2 Mechanical Checks block completion.",
    });
  });
});

describe("summarizeMechanicalCheckExecution", () => {
  it("reports plan eligibility and execution outcomes as separate counts", () => {
    const plan = [
      planEntry({ checkId: "executed" }),
      planEntry({
        checkId: "not-applicable",
        applicable: false,
        commandAvailable: false,
      }),
      planEntry({
        checkId: "required-unavailable",
        required: true,
        commandAvailable: false,
      }),
    ];
    const results = [
      result("executed", "PASS"),
      result("not-applicable", "SKIPPED", {
        applicable: false,
        commandAvailable: false,
      }),
      result("required-unavailable", "UNAVAILABLE", {
        required: true,
        commandAvailable: false,
      }),
    ];

    expect(summarizeMechanicalCheckExecution(plan, results)).toEqual({
      configured: 3,
      applicable: 2,
      runnable: 1,
      executed: 1,
      skipped: 1,
      unavailable: 2,
    });
  });
});

describe("Mechanical Check result invariants", () => {
  it.each([
    { applicable: false, commandAvailable: false },
    { applicable: false, commandAvailable: true },
    { applicable: true, commandAvailable: false },
    { applicable: true, commandAvailable: true },
  ] as const)(
    "keeps invalid off-required applicable=$applicable available=$commandAvailable outside Plan and Result schemas",
    ({ applicable, commandAvailable }) => {
      const offEntry = planEntry({
        mode: "off",
        required: false,
        applicable,
        commandAvailable,
      });
      expect(
        ResolvedCheckPlanEntrySchema.safeParse({
          ...offEntry,
          required: true,
        }).success,
      ).toBe(false);
      expect(
        MechanicalCheckResultSchema.safeParse({
          ...result("off-check", "SKIPPED", {
            mode: "off",
            required: false,
            applicable,
            commandAvailable,
          }),
          required: true,
        }).success,
      ).toBe(false);
    },
  );

  it("does not mutate Plan entries, Evidence, observations, or gate inputs", () => {
    const entry = planEntry({ mode: "blocking", required: true });
    const commandEvidence = evidence("FAIL");
    const parsedObservation = observation("FAIL");
    const before = JSON.stringify({
      entry,
      commandEvidence,
      parsedObservation,
    });
    const classified = classifyExecutedCheck(
      entry,
      commandEvidence,
      parsedObservation,
    );
    const results = [classified];
    const resultsBefore = JSON.stringify(results);

    computeMechanicalGate(results, true);

    expect(JSON.stringify({ entry, commandEvidence, parsedObservation })).toBe(
      before,
    );
    expect(JSON.stringify(results)).toBe(resultsBefore);
  });
});
