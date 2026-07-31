import { describe, expect, it } from "vitest";

import {
  StaticMechanicalCheckParserRegistry,
  type MechanicalCheckParser,
} from "../../../src/application/mechanical-check-parser.js";
import type {
  EvidenceCommandRunner,
  MechanicalCheckParserRegistry,
} from "../../../src/application/ports.js";
import {
  runPreflightChecks,
  type RunPreflightChecksDependencies,
  type RunPreflightChecksInput,
} from "../../../src/application/run-preflight-checks.js";
import { GenericExitCodeParser } from "../../../src/adapters/mechanical-checks/parsers/generic-exit-code-parser.js";
import type { MechanicalCheckPlan } from "../../../src/domain/mechanical-check-plan.js";
import {
  EvidenceConfigSchema,
  EvidenceSchema,
  MechanicalExecutionObservationSchema,
  MechanicalSourceReferenceSchema,
  ResolvedCheckPlanEntrySchema,
  TrustedExecutionConfigProvenanceSchema,
  type Evidence,
  type EvidenceCommand,
  type EvidenceConfig,
  type MechanicalSourceReference,
  type ResolvedCheckPlanEntry,
} from "../../../src/protocol/index.js";

const REVIEW_ID = "review-mechanical-preflight";
const REPOSITORY_ROOT = "/work/candidate-repository";

const trustedExecutionConfig = TrustedExecutionConfigProvenanceSchema.parse({
  commit: "a".repeat(40),
  baselineRule: "branch-base",
  contentHashes: [
    {
      path: ".agent-review/config.yaml",
      contentHash: "sha256:trusted-commands",
    },
    {
      path: ".agent-review/checks.yaml",
      contentHash: "sha256:trusted-checks",
    },
    {
      path: ".agent-review/check-packs/team.yaml",
      contentHash: "sha256:trusted-team-pack",
    },
  ],
});

const builtinSource = MechanicalSourceReferenceSchema.parse({
  source: "BUILTIN",
  packId: "generic-core",
  packVersion: "1",
  contentHash: "sha256:generic-core",
});

const trustedTeamSource = MechanicalSourceReferenceSchema.parse({
  source: "TEAM",
  packId: "team",
  packVersion: "1",
  contentHash: "sha256:trusted-team-pack",
  sourcePath: ".agent-review/check-packs/team.yaml",
});

interface EntryOverrides {
  readonly mode?: ResolvedCheckPlanEntry["mode"];
  readonly required?: boolean;
  readonly applicable?: boolean;
  readonly commandAvailable?: boolean;
  readonly parserId?: string;
  readonly source?: MechanicalSourceReference;
}

function planEntry(
  checkId: string,
  overrides: EntryOverrides = {},
): ResolvedCheckPlanEntry {
  const source = overrides.source ?? builtinSource;
  return ResolvedCheckPlanEntrySchema.parse({
    checkId,
    displayName: `Check ${checkId}`,
    language: "generic",
    applicability: {
      scope: "changed-files",
      globs: ["src/**/*"],
    },
    commandId: `command-${checkId}`,
    mode: overrides.mode ?? "advisory",
    required: overrides.required ?? false,
    roles: ["correctness"],
    parser: { id: overrides.parserId ?? "generic-exit-code" },
    applicable: overrides.applicable ?? true,
    commandAvailable: overrides.commandAvailable ?? true,
    provenance: {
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
    },
  });
}

function plan(entries: readonly ResolvedCheckPlanEntry[]): MechanicalCheckPlan {
  return Object.freeze({
    entries: Object.freeze([...entries]),
    trustedExecutionConfig,
  });
}

function commandConfig(commandIds: readonly string[]): EvidenceConfig {
  return EvidenceConfigSchema.parse({
    schemaVersion: "1.0",
    evidenceCommands: commandIds.map((id) => ({
      id,
      command: "trusted-tool",
      args: ["run", id, "--", "literal argument"],
      timeoutSeconds: 120,
    })),
  });
}

function evidence(commandId: string, status: Evidence["status"]): Evidence {
  return EvidenceSchema.parse({
    schemaVersion: "1.0",
    evidenceId: `evidence-${commandId}`,
    reviewId: REVIEW_ID,
    type: "COMMAND",
    status,
    summary: `Evidence ${commandId} ${status}.`,
    source: "allowlisted-evidence-command",
    commandId,
    ...(status === "PASS"
      ? { exitCode: 0 }
      : status === "FAIL"
        ? { exitCode: 2 }
        : {}),
    durationMs: 10,
    stdout: "",
    stderr: "",
    outputTruncated: false,
    locations: [],
    relatedFindingIds: [],
  });
}

function input(
  entries: readonly ResolvedCheckPlanEntry[],
  config: EvidenceConfig = commandConfig(
    entries.map((entry) => entry.commandId),
  ),
): RunPreflightChecksInput {
  return {
    reviewId: REVIEW_ID,
    plan: plan(entries),
    trustedEvidenceConfig: config,
    repositoryRoot: REPOSITORY_ROOT,
  };
}

function dependencies(
  commandRunner: EvidenceCommandRunner,
  parserRegistry: MechanicalCheckParserRegistry = new StaticMechanicalCheckParserRegistry(
    [new GenericExitCodeParser()],
  ),
): RunPreflightChecksDependencies {
  return { commandRunner, parserRegistry };
}

function neverRunner(onCall?: () => void): EvidenceCommandRunner {
  return {
    run() {
      onCall?.();
      return Promise.reject(new Error("Runner must not be called"));
    },
  };
}

describe("runPreflightChecks", () => {
  it("runs trusted commands sequentially in stable Plan order before parsing and classification", async () => {
    const events: string[] = [];
    const received: {
      readonly command: EvidenceCommand;
      readonly repositoryRoot: string;
      readonly signal: AbortSignal;
    }[] = [];
    let activeCommands = 0;
    const runner = {
      async run(
        command: EvidenceCommand,
        repositoryRoot: string,
        signal: AbortSignal,
      ): Promise<Evidence> {
        activeCommands += 1;
        expect(activeCommands).toBe(1);
        events.push(`run:${command.id}`);
        received.push({ command, repositoryRoot, signal });
        await Promise.resolve();
        activeCommands -= 1;
        return evidence(command.id, "PASS");
      },
    } satisfies EvidenceCommandRunner;
    const genericParser = new GenericExitCodeParser();
    const recordingParser = {
      id: genericParser.id,
      parse(
        parserInput: Parameters<MechanicalCheckParser["parse"]>[0],
        signal: AbortSignal,
      ) {
        events.push(`parse:${parserInput.entry.checkId}`);
        return genericParser.parse(parserInput, signal);
      },
    } satisfies MechanicalCheckParser;
    const signal = new AbortController().signal;

    const output = await runPreflightChecks(
      input([
        planEntry("beta"),
        planEntry("alpha", { source: trustedTeamSource }),
      ]),
      dependencies(
        runner,
        new StaticMechanicalCheckParserRegistry([recordingParser]),
      ),
      signal,
    );

    expect(events).toEqual([
      "run:command-alpha",
      "parse:alpha",
      "run:command-beta",
      "parse:beta",
    ]);
    expect(received).toEqual([
      {
        command: {
          reviewId: REVIEW_ID,
          id: "command-alpha",
          command: "trusted-tool",
          args: ["run", "command-alpha", "--", "literal argument"],
          timeoutSeconds: 120,
        },
        repositoryRoot: REPOSITORY_ROOT,
        signal,
      },
      {
        command: {
          reviewId: REVIEW_ID,
          id: "command-beta",
          command: "trusted-tool",
          args: ["run", "command-beta", "--", "literal argument"],
          timeoutSeconds: 120,
        },
        repositoryRoot: REPOSITORY_ROOT,
        signal,
      },
    ]);
    expect(output.results.map((result) => result.checkId)).toEqual([
      "alpha",
      "beta",
    ]);
    expect(output.results.map((result) => result.status)).toEqual([
      "PASS",
      "PASS",
    ]);
    expect(output.gate.status).toBe("CLEAR");
  });

  it("produces all six states without stopping after failures or blockers", async () => {
    const entries = [
      planEntry("off-skipped", {
        mode: "off",
        required: false,
        applicable: false,
        commandAvailable: false,
      }),
      planEntry("advisory-error"),
      planEntry("advisory-fail"),
      planEntry("advisory-pass"),
      planEntry("advisory-timeout", { required: true }),
      planEntry("blocking-a-fail", { mode: "blocking" }),
      planEntry("blocking-unavailable", {
        mode: "blocking",
        commandAvailable: false,
      }),
      planEntry("blocking-z-pass", { mode: "blocking" }),
    ];
    const statuses: Readonly<Record<string, Evidence["status"]>> = {
      "command-advisory-error": "ERROR",
      "command-advisory-fail": "FAIL",
      "command-advisory-pass": "PASS",
      "command-advisory-timeout": "TIMEOUT",
      "command-blocking-a-fail": "FAIL",
      "command-blocking-z-pass": "PASS",
    };
    const executed: string[] = [];
    const runner = {
      run(command: EvidenceCommand) {
        executed.push(command.id);
        const status = statuses[command.id];
        if (status === undefined) {
          return Promise.reject(new Error(`Unexpected command ${command.id}`));
        }
        return Promise.resolve(evidence(command.id, status));
      },
    } satisfies EvidenceCommandRunner;

    const output = await runPreflightChecks(
      input(entries),
      dependencies(runner),
      new AbortController().signal,
    );

    expect(new Set(output.results.map((result) => result.status))).toEqual(
      new Set(["PASS", "FAIL", "SKIPPED", "UNAVAILABLE", "TIMEOUT", "ERROR"]),
    );
    expect(executed).toEqual([
      "command-advisory-error",
      "command-advisory-fail",
      "command-advisory-pass",
      "command-advisory-timeout",
      "command-blocking-a-fail",
      "command-blocking-z-pass",
    ]);
    expect(output.evidence.map((item) => item.commandId)).toEqual(executed);
    expect(
      output.results
        .filter(
          (result) =>
            result.status === "SKIPPED" || result.status === "UNAVAILABLE",
        )
        .map((result) => ({
          checkId: result.checkId,
          evidenceIds: result.evidenceIds,
        })),
    ).toEqual([
      { checkId: "off-skipped", evidenceIds: [] },
      { checkId: "blocking-unavailable", evidenceIds: [] },
    ]);
    expect(output.gate).toMatchObject({
      status: "BLOCKED",
      blockingCheckIds: [
        "advisory-timeout",
        "blocking-a-fail",
        "blocking-unavailable",
      ],
    });
    expect(executed.at(-1)).toBe("command-blocking-z-pass");
  });

  it("rejects an unknown trusted command before calling the runner or parser", async () => {
    let runnerCalls = 0;
    let parserCalls = 0;
    const parser = {
      id: "generic-exit-code",
      parse() {
        parserCalls += 1;
        return Promise.resolve({ observation: undefined });
      },
    } satisfies MechanicalCheckParser;

    await expect(
      runPreflightChecks(
        input([planEntry("candidate-command")], commandConfig([])),
        dependencies(
          neverRunner(() => {
            runnerCalls += 1;
          }),
          new StaticMechanicalCheckParserRegistry([parser]),
        ),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      name: "InvalidMechanicalPreflightError",
      reason: "UNKNOWN_TRUSTED_COMMAND",
    });
    expect(runnerCalls).toBe(0);
    expect(parserCalls).toBe(0);
  });

  it("classifies missing allowlist commands without evidence and continues later checks", async () => {
    const entries = [
      planEntry("a-optional-missing-command", { commandAvailable: false }),
      planEntry("b-required-missing-command", {
        required: true,
        commandAvailable: false,
      }),
      planEntry("z-later-pass"),
    ];
    const executed: string[] = [];
    const runner = {
      run(command: EvidenceCommand) {
        executed.push(command.id);
        return Promise.resolve(evidence(command.id, "PASS"));
      },
    } satisfies EvidenceCommandRunner;

    const output = await runPreflightChecks(
      input(entries, commandConfig(["command-z-later-pass"])),
      dependencies(runner),
      new AbortController().signal,
    );

    expect(
      output.results.map((result) => ({
        checkId: result.checkId,
        status: result.status,
        reasonCode: result.reasonCode,
        evidenceIds: result.evidenceIds,
      })),
    ).toEqual([
      {
        checkId: "a-optional-missing-command",
        status: "SKIPPED",
        reasonCode: "OPTIONAL_TOOL_UNAVAILABLE",
        evidenceIds: [],
      },
      {
        checkId: "b-required-missing-command",
        status: "UNAVAILABLE",
        reasonCode: "REQUIRED_COMMAND_NOT_ALLOWLISTED",
        evidenceIds: [],
      },
      {
        checkId: "z-later-pass",
        status: "PASS",
        reasonCode: "CHECK_COMPLETED",
        evidenceIds: ["evidence-command-z-later-pass"],
      },
    ]);
    expect(executed).toEqual(["command-z-later-pass"]);
    expect(output.evidence.map((item) => item.commandId)).toEqual(executed);
    expect(output.gate).toMatchObject({
      status: "BLOCKED",
      blockingCheckIds: ["b-required-missing-command"],
    });
  });

  it("rejects candidate-only Pack provenance before calling the runner or parser", async () => {
    const candidateSource = MechanicalSourceReferenceSchema.parse({
      source: "TEAM",
      packId: "candidate-only",
      packVersion: "1",
      contentHash: "sha256:candidate-only",
      sourcePath: ".agent-review/check-packs/candidate-only.yaml",
    });
    let runnerCalls = 0;
    let parserCalls = 0;
    const parser = {
      id: "generic-exit-code",
      parse() {
        parserCalls += 1;
        return Promise.resolve({ observation: undefined });
      },
    } satisfies MechanicalCheckParser;

    await expect(
      runPreflightChecks(
        input([planEntry("forged", { source: candidateSource })]),
        dependencies(
          neverRunner(() => {
            runnerCalls += 1;
          }),
          new StaticMechanicalCheckParserRegistry([parser]),
        ),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      name: "InvalidMechanicalPreflightError",
      reason: "UNTRUSTED_PLAN_PROVENANCE",
    });
    expect(runnerCalls).toBe(0);
    expect(parserCalls).toBe(0);
  });

  it("validates the entire Plan provenance before querying the parser registry", async () => {
    const candidateSource = MechanicalSourceReferenceSchema.parse({
      source: "TEAM",
      packId: "candidate-only",
      packVersion: "1",
      contentHash: "sha256:candidate-only",
      sourcePath: ".agent-review/check-packs/candidate-only.yaml",
    });
    const parser = new GenericExitCodeParser();
    let registryCalls = 0;
    let runnerCalls = 0;
    const registry = {
      get(parserId: string) {
        registryCalls += 1;
        return parserId === parser.id ? parser : undefined;
      },
    } satisfies MechanicalCheckParserRegistry;

    await expect(
      runPreflightChecks(
        input([
          planEntry("a-valid"),
          planEntry("z-forged", { source: candidateSource }),
        ]),
        dependencies(
          neverRunner(() => {
            runnerCalls += 1;
          }),
          registry,
        ),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      name: "InvalidMechanicalPreflightError",
      reason: "UNTRUSTED_PLAN_PROVENANCE",
    });
    expect(registryCalls).toBe(0);
    expect(runnerCalls).toBe(0);
  });

  it("rejects a winning value that has no trusted field provenance", async () => {
    const base = planEntry("missing-field-source");
    const entry = ResolvedCheckPlanEntrySchema.parse({
      ...base,
      description: "A value with no source must not become executable.",
    });
    let runnerCalls = 0;
    let parserCalls = 0;
    const parser = {
      id: "generic-exit-code",
      parse() {
        parserCalls += 1;
        return Promise.resolve({ observation: undefined });
      },
    } satisfies MechanicalCheckParser;

    await expect(
      runPreflightChecks(
        input([entry]),
        dependencies(
          neverRunner(() => {
            runnerCalls += 1;
          }),
          new StaticMechanicalCheckParserRegistry([parser]),
        ),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      name: "InvalidMechanicalPreflightError",
      reason: "UNTRUSTED_PLAN_PROVENANCE",
    });
    expect(runnerCalls).toBe(0);
    expect(parserCalls).toBe(0);
  });

  it("rejects an unregistered parser before starting any command", async () => {
    let runnerCalls = 0;

    await expect(
      runPreflightChecks(
        input([planEntry("unknown-parser", { parserId: "not-registered" })]),
        dependencies(
          neverRunner(() => {
            runnerCalls += 1;
          }),
        ),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      name: "InvalidMechanicalPreflightError",
      reason: "UNKNOWN_PARSER",
    });
    expect(runnerCalls).toBe(0);
  });

  it("turns invalid parser output into ERROR without passing it to MC4 or stopping later checks", async () => {
    const malformedParser = {
      id: "malformed-parser",
      parse() {
        return Promise.resolve({
          observation: { status: "NOT_A_MECHANICAL_STATUS" },
        });
      },
    } satisfies MechanicalCheckParser;
    const registry = new StaticMechanicalCheckParserRegistry([
      malformedParser,
      new GenericExitCodeParser(),
    ]);
    const executed: string[] = [];
    const runner = {
      run(command: EvidenceCommand) {
        executed.push(command.id);
        return Promise.resolve(evidence(command.id, "PASS"));
      },
    } satisfies EvidenceCommandRunner;

    const output = await runPreflightChecks(
      input([
        planEntry("invalid-output", { parserId: "malformed-parser" }),
        planEntry("later-pass"),
      ]),
      dependencies(runner, registry),
      new AbortController().signal,
    );

    expect(
      output.results.map((result) => ({
        checkId: result.checkId,
        status: result.status,
        reasonCode: result.reasonCode,
      })),
    ).toEqual([
      {
        checkId: "invalid-output",
        status: "ERROR",
        reasonCode: "PARSER_INVALID_OUTPUT",
      },
      {
        checkId: "later-pass",
        status: "PASS",
        reasonCode: "CHECK_COMPLETED",
      },
    ]);
    expect(output.evidence).toHaveLength(2);
    expect(executed).toEqual(["command-invalid-output", "command-later-pass"]);
  });

  it("rejects global cancellation without returning partial preflight output", async () => {
    const controller = new AbortController();
    const executed: string[] = [];
    const runner = {
      run(command: EvidenceCommand) {
        executed.push(command.id);
        if (command.id === "command-second") {
          controller.abort();
          controller.signal.throwIfAborted();
        }
        return Promise.resolve(evidence(command.id, "PASS"));
      },
    } satisfies EvidenceCommandRunner;

    await expect(
      runPreflightChecks(
        input([planEntry("first"), planEntry("second")]),
        dependencies(runner),
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(executed).toEqual(["command-first", "command-second"]);
  });

  it("normalizes result, diagnostic, and blocker ordering for equal frozen input", async () => {
    const entries = [
      planEntry("z-check", {
        mode: "blocking",
        parserId: "structured-fixture",
      }),
      planEntry("a-check", {
        mode: "blocking",
        parserId: "structured-fixture",
      }),
    ];
    const structuredParser = {
      id: "structured-fixture",
      parse(parserInput: Parameters<MechanicalCheckParser["parse"]>[0]) {
        const diagnostic = (suffix: string) => ({
          fingerprint: `sha256:${parserInput.entry.checkId}-${suffix}`,
          checkId: parserInput.entry.checkId,
          commandId: parserInput.entry.commandId,
          message: `Diagnostic ${suffix}`,
          locations: [{ path: `src/${suffix}.ts`, line: 1 }],
          sourceEvidenceId: parserInput.evidence.evidenceId,
        });
        return Promise.resolve({
          observation: MechanicalExecutionObservationSchema.parse({
            status: "FAIL",
            reasonCode: "TOOL_VIOLATION",
            summary: `Structured failure ${parserInput.entry.checkId}.`,
            diagnostics: [diagnostic("z"), diagnostic("a")],
          }),
        });
      },
    } satisfies MechanicalCheckParser;
    const runner = {
      run(command: EvidenceCommand) {
        return Promise.resolve(evidence(command.id, "PASS"));
      },
    } satisfies EvidenceCommandRunner;
    const registry = new StaticMechanicalCheckParserRegistry([
      structuredParser,
    ]);
    const run = () =>
      runPreflightChecks(
        input(entries),
        dependencies(runner, registry),
        new AbortController().signal,
      );

    const first = await run();
    const second = await run();

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first.results.map((result) => result.checkId)).toEqual([
      "a-check",
      "z-check",
    ]);
    expect(
      first.results.map((result) =>
        result.diagnostics.map((diagnostic) => diagnostic.fingerprint),
      ),
    ).toEqual([
      ["sha256:a-check-a", "sha256:a-check-z"],
      ["sha256:z-check-a", "sha256:z-check-z"],
    ]);
    expect(first.gate.blockingCheckIds).toEqual(["a-check", "z-check"]);
  });

  it("has no ReviewStore or Bundle publication channel", async () => {
    let storeReads = 0;
    const runner = {
      run(command: EvidenceCommand) {
        return Promise.resolve(evidence(command.id, "PASS"));
      },
    } satisfies EvidenceCommandRunner;
    const dependencyObject = {
      ...dependencies(runner),
      get store() {
        storeReads += 1;
        throw new Error("ReviewStore must not be accessed");
      },
    };

    const output = await runPreflightChecks(
      input([planEntry("no-store")]),
      dependencyObject,
      new AbortController().signal,
    );

    expect(storeReads).toBe(0);
    expect(Object.keys(output).sort()).toEqual(["evidence", "gate", "results"]);
  });
});
