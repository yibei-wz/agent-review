import { describe, expect, it } from "vitest";

import type {
  EvidenceCommandRunner,
  EvidenceConfigLoader,
  ReviewStore,
} from "../../../src/application/ports.js";
import {
  runEvidenceChecks,
  type RunEvidenceChecksDependencies,
  type RunEvidenceChecksInput,
} from "../../../src/application/run-evidence-checks.js";
import {
  EvidenceConfigSchema,
  EvidenceSchema,
  FindingSchema,
  type Evidence,
  type EvidenceCommand,
  type Finding,
} from "../../../src/protocol/index.js";

const REVIEW_ID = "review-evidence-checks";
const REPOSITORY_ROOT = "/work/agent-review";

function commandConfig(): ReturnType<typeof EvidenceConfigSchema.parse> {
  return EvidenceConfigSchema.parse({
    schemaVersion: "1.0",
    evidenceCommands: [
      {
        id: "typecheck",
        command: "pnpm",
        args: ["typecheck"],
        timeoutSeconds: 120,
      },
      {
        id: "test",
        command: "pnpm",
        args: ["test", "--run"],
        timeoutSeconds: 300,
      },
    ],
  });
}

function evidence(commandId: string, status: Evidence["status"]): Evidence {
  return EvidenceSchema.parse({
    schemaVersion: "1.0",
    evidenceId: `evidence-${commandId}`,
    reviewId: REVIEW_ID,
    type: "COMMAND",
    status,
    summary: `Command ${commandId} completed.`,
    source: "allowlisted-evidence-command",
    commandId,
    exitCode: status === "PASS" ? 0 : 1,
    durationMs: 10,
    stdout: `${commandId} stdout`,
    stderr: "",
    outputTruncated: false,
    locations: [],
    relatedFindingIds: [],
  });
}

function input(commandIds: readonly string[]): RunEvidenceChecksInput {
  return {
    reviewId: REVIEW_ID,
    commandIds,
  };
}

interface StoreHarness {
  readonly store: ReviewStore;
  readonly saves: readonly (readonly Evidence[])[];
  readonly getEvidenceCalls: () => number;
}

function storeHarness(
  existingEvidence: readonly Evidence[] = [],
  findings: readonly Finding[] = [],
): StoreHarness {
  const saves: (readonly Evidence[])[] = [];
  let getEvidenceCalls = 0;
  const store = {
    createBundle() {
      return Promise.resolve();
    },
    getBundle() {
      return Promise.reject(new Error("Bundle is unused in this unit test"));
    },
    saveFindings() {
      return Promise.resolve();
    },
    getFindings() {
      return Promise.resolve(findings);
    },
    saveEvidence(reviewId: string, completedEvidence: readonly Evidence[]) {
      expect(reviewId).toBe(REVIEW_ID);
      saves.push(completedEvidence);
      return Promise.resolve();
    },
    getEvidence(reviewId: string) {
      expect(reviewId).toBe(REVIEW_ID);
      getEvidenceCalls += 1;
      return Promise.resolve(existingEvidence);
    },
    saveReport() {
      return Promise.resolve();
    },
    getReport() {
      return Promise.reject(new Error("Report is unused in this unit test"));
    },
  } satisfies ReviewStore;

  return { store, saves, getEvidenceCalls: () => getEvidenceCalls };
}

function finding(findingId: string, commandIds: readonly string[]): Finding {
  return FindingSchema.parse({
    schemaVersion: "1.0",
    findingId,
    reviewId: REVIEW_ID,
    role: "correctness",
    severity: "HIGH",
    category: "correctness",
    title: `Finding ${findingId}`,
    claim: `Finding ${findingId} is observable.`,
    locations: [{ path: "src/example.ts", line: 1 }],
    affectedPaths: ["src/example.ts"],
    policyIds: [],
    proposedEvidence: commandIds.map((commandId) => ({
      type: "TEST" as const,
      description: `Run ${commandId}.`,
      commandId,
    })),
    confidence: 0.9,
    status: "PROPOSED",
  });
}

function dependencies(
  store: ReviewStore,
  runner: EvidenceCommandRunner,
  loader: EvidenceConfigLoader = {
    load(repositoryRoot) {
      expect(repositoryRoot).toBe(REPOSITORY_ROOT);
      return Promise.resolve(commandConfig());
    },
  },
): RunEvidenceChecksDependencies {
  return {
    configLoader: loader,
    commandRunner: runner,
    repositoryRoot: REPOSITORY_ROOT,
    store,
  };
}

describe("runEvidenceChecks", () => {
  it("runs requested allowlisted commands sequentially and persists after each", async () => {
    const existing = evidence("existing", "PASS");
    const typecheckEvidence = evidence("typecheck", "PASS");
    const testEvidence = evidence("test", "FAIL");
    const harness = storeHarness([existing]);
    const events: string[] = [];
    let activeCommands = 0;
    const runner = {
      async run(command: EvidenceCommand): Promise<Evidence> {
        activeCommands += 1;
        expect(activeCommands).toBe(1);
        events.push(`start:${command.id}`);
        await Promise.resolve();
        events.push(`finish:${command.id}`);
        activeCommands -= 1;
        return command.id === "typecheck" ? typecheckEvidence : testEvidence;
      },
    } satisfies EvidenceCommandRunner;

    const result = await runEvidenceChecks(
      input(["typecheck", "test"]),
      dependencies(harness.store, runner),
      new AbortController().signal,
    );

    expect(events).toEqual([
      "start:typecheck",
      "finish:typecheck",
      "start:test",
      "finish:test",
    ]);
    expect(result).toEqual([typecheckEvidence, testEvidence]);
    expect(harness.saves).toEqual([
      [existing, typecheckEvidence],
      [existing, typecheckEvidence, testEvidence],
    ]);
  });

  it("rejects every unknown ID before starting a process or reading the ledger", async () => {
    const harness = storeHarness();
    let runnerCalls = 0;
    const runner = {
      run() {
        runnerCalls += 1;
        return Promise.resolve(evidence("unexpected", "PASS"));
      },
    } satisfies EvidenceCommandRunner;

    await expect(
      runEvidenceChecks(
        input(["typecheck", "reviewer-supplied-shell"]),
        dependencies(harness.store, runner),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      name: "DomainError",
      code: "UNKNOWN_EVIDENCE_COMMAND",
      details: { commandId: "reviewer-supplied-shell" },
    });
    expect(runnerCalls).toBe(0);
    expect(harness.getEvidenceCalls()).toBe(0);
    expect(harness.saves).toHaveLength(0);
  });

  it("retains completed evidence when a later command is interrupted", async () => {
    const completed = evidence("typecheck", "PASS");
    const harness = storeHarness();
    const runner = {
      run(command: EvidenceCommand) {
        return command.id === "typecheck"
          ? Promise.resolve(completed)
          : Promise.reject(new Error("review interrupted"));
      },
    } satisfies EvidenceCommandRunner;

    await expect(
      runEvidenceChecks(
        input(["typecheck", "test"]),
        dependencies(harness.store, runner),
        new AbortController().signal,
      ),
    ).rejects.toThrow("review interrupted");
    expect(harness.saves).toEqual([[completed]]);
  });

  it("passes only configured command definitions plus the bound review ID", async () => {
    const harness = storeHarness();
    const receivedCommands: EvidenceCommand[] = [];
    const runner = {
      run(command: EvidenceCommand) {
        receivedCommands.push(command);
        return Promise.resolve(evidence(command.id, "PASS"));
      },
    } satisfies EvidenceCommandRunner;

    await runEvidenceChecks(
      input(["typecheck"]),
      dependencies(harness.store, runner),
      new AbortController().signal,
    );

    expect(receivedCommands).toEqual([
      {
        reviewId: REVIEW_ID,
        id: "typecheck",
        command: "pnpm",
        args: ["typecheck"],
        timeoutSeconds: 120,
      },
    ]);
  });

  it("persists stable unique Finding IDs only for explicit command references", async () => {
    const referencedLast = finding("finding-z", ["test", "test"]);
    const referencedFirst = finding("finding-a", ["test"]);
    const unrelated = finding("finding-unrelated", ["typecheck"]);
    const harness = storeHarness(
      [],
      [referencedLast, unrelated, referencedFirst],
    );
    const runner = {
      run(command: EvidenceCommand) {
        return Promise.resolve(evidence(command.id, "FAIL"));
      },
    } satisfies EvidenceCommandRunner;

    const result = await runEvidenceChecks(
      input(["test"]),
      dependencies(harness.store, runner),
      new AbortController().signal,
    );

    expect(result).toHaveLength(1);
    expect(result[0]?.relatedFindingIds).toEqual(["finding-a", "finding-z"]);
    expect(result[0]?.relatedFindingIds).not.toContain(unrelated.findingId);
    expect(harness.saves).toEqual([result]);
  });
});
