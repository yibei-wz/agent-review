import { describe, expect, it, vi } from "vitest";

import {
  MECHANICAL_CHECKS_EXECUTION_WARNING_CODE,
  initializeCheckPack,
} from "../../../src/application/initialize-check-pack.js";
import type {
  BuiltinPackRegistry,
  CheckConfigurationWriter,
  CommandTemplateProvider,
} from "../../../src/application/ports.js";
import { CheckPackSchema } from "../../../src/protocol/index.js";

const testPack = CheckPackSchema.parse({
  schemaVersion: "1.0",
  packId: "test-pack",
  displayName: "Test Pack",
  packVersion: "1.0.0",
  languages: ["typescript"],
  checks: [
    {
      checkId: "test-check",
      displayName: "Test check",
      language: "typescript",
      applicability: { scope: "changed-files", globs: ["src/**/*.ts"] },
      commandId: "test-command",
      mode: "advisory",
      required: false,
      roles: ["correctness"],
      parser: { id: "generic-exit-code" },
    },
  ],
});

const registry: BuiltinPackRegistry = {
  list: () => [],
  get: (packId) => (packId === testPack.packId ? testPack : undefined),
};

function templates(commandPresent = true): CommandTemplateProvider {
  return {
    get(commandId) {
      return commandPresent && commandId === "test-command"
        ? {
            id: "test-command",
            command: "pnpm",
            args: ["test"],
            timeoutSeconds: 60,
          }
        : undefined;
    },
  };
}

describe("initializeCheckPack", () => {
  it("validates a built-in Pack and delegates one pending atomic write", async () => {
    const write = vi.fn<CheckConfigurationWriter["write"]>(() =>
      Promise.resolve({
        files: [
          { path: ".agent-review/config.yaml", status: "updated" },
          { path: ".agent-review/checks.yaml", status: "created" },
        ],
      }),
    );

    const result = await initializeCheckPack(
      { repositoryRoot: "/fixture/repository", packId: "test-pack" },
      {
        builtinPackRegistry: registry,
        commandTemplateProvider: templates(),
        configurationWriter: { write },
      },
    );

    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith({
      repositoryRoot: "/fixture/repository",
      packId: "test-pack",
      commands: [
        {
          id: "test-command",
          command: "pnpm",
          args: ["test"],
          timeoutSeconds: 60,
        },
      ],
    });
    expect(result).toMatchObject({
      packId: "test-pack",
      activation: "PENDING_TRUSTED_BASELINE",
      warning: { code: MECHANICAL_CHECKS_EXECUTION_WARNING_CODE },
    });
  });

  it("does not write when a required command template is unknown", async () => {
    const write = vi.fn<CheckConfigurationWriter["write"]>();
    const writer: CheckConfigurationWriter = { write };

    await expect(
      initializeCheckPack(
        { repositoryRoot: "/fixture/repository", packId: "test-pack" },
        {
          builtinPackRegistry: registry,
          commandTemplateProvider: templates(false),
          configurationWriter: writer,
        },
      ),
    ).rejects.toMatchObject({
      details: { reason: "UNKNOWN_COMMAND_TEMPLATE" },
    });
    expect(write).not.toHaveBeenCalled();
  });
});
