import { describe, expect, it, vi } from "vitest";

import {
  runSetupAction,
  type SetupActionContext,
} from "../../../src/cli/commands/setup.js";
import type { SetupCodexRepositoryResult } from "../../../src/application/setup-codex-repository.js";

const plan: SetupCodexRepositoryResult = {
  activation: "PENDING_TRUSTED_BASELINE",
  applied: false,
  checks: "auto",
  detectedLanguages: ["typescript"],
  files: [{ path: ".agent-review/config.yaml", status: "created" }],
  host: "codex",
  selectedPacks: ["generic-core", "typescript-core"],
  warning: {
    code: "MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE",
    message: "warning",
  },
};

function fixture(json = false) {
  const setupCodexRepository = vi.fn<
    (apply: boolean) => Promise<SetupCodexRepositoryResult>
  >((apply) => Promise.resolve({ ...plan, applied: apply }));
  const doctor = vi.fn(() => Promise.resolve({ checks: [], ok: true }));
  const data = vi.fn();
  const context: SetupActionContext = {
    application: () => ({ doctor, setupCodexRepository }),
    output: () => ({ data, isJson: () => json }),
    signal: new AbortController().signal,
  };
  return { context, data, doctor, setupCodexRepository };
}

describe("runSetupAction", () => {
  it("prompts exactly once and applies only after an affirmative answer", async () => {
    const test = fixture();
    const confirm = vi.fn(() => Promise.resolve(true));

    await runSetupAction(
      test.context,
      { checks: "auto", host: "codex" },
      confirm,
    );

    expect(confirm).toHaveBeenCalledOnce();
    expect(test.setupCodexRepository.mock.calls).toEqual([[false], [true]]);
    expect(test.doctor).toHaveBeenCalledOnce();
  });

  it("prompts exactly once and leaves the plan unapplied after cancellation", async () => {
    const test = fixture();
    const confirm = vi.fn(() => Promise.resolve(false));

    await runSetupAction(
      test.context,
      { checks: "auto", host: "codex" },
      confirm,
    );

    expect(confirm).toHaveBeenCalledOnce();
    expect(test.setupCodexRepository.mock.calls).toEqual([[false]]);
    expect(test.doctor).not.toHaveBeenCalled();
    expect(test.data).toHaveBeenLastCalledWith(
      { ...plan, cancelled: true },
      "Setup cancelled; no files were written.",
    );
  });
});
