import { describe, expect, it, vi } from "vitest";

import { setupCodexRepository } from "../../../src/application/setup-codex-repository.js";
import type {
  BuiltinPackRegistry,
  CheckConfigurationBatchWriter,
  CodexSetupInstaller,
  CommandTemplateProvider,
  RepositoryCheckDetector,
} from "../../../src/application/ports.js";
import { CheckPackSchema } from "../../../src/protocol/index.js";

function pack(packId: string, language: string, commandId: string) {
  return CheckPackSchema.parse({
    schemaVersion: "1.0",
    packId,
    displayName: packId,
    packVersion: "1",
    languages: [language],
    checks: [
      {
        checkId: `${packId}-check`,
        displayName: `${packId} check`,
        language,
        applicability: { scope: "whole-repository", globs: ["**/*"] },
        commandId,
        mode: "advisory",
        required: false,
        roles: ["correctness"],
        parser: { id: "generic-exit-code" },
      },
    ],
  });
}

const packs = [
  pack("generic-core", "generic", "generic-command"),
  pack("typescript-core", "typescript", "typescript-command"),
  pack("java-core", "java", "java-command"),
];
const registry: BuiltinPackRegistry = {
  list: () => [],
  get: (packId) => packs.find((candidate) => candidate.packId === packId),
};
const templates: CommandTemplateProvider = {
  get: (commandId) => ({
    id: commandId,
    command: "node",
    args: ["--version"],
    timeoutSeconds: 10,
  }),
};
const detector: RepositoryCheckDetector = {
  detect: () =>
    Promise.resolve({
      source: "CANDIDATE_APPLICABILITY",
      languages: ["java", "javascript", "typescript"],
      repositoryPaths: ["package.json", "pom.xml", "tsconfig.json"],
      markers: [],
      nativeCapabilities: [],
    }),
};

function dependencies() {
  const plan = vi.fn<CodexSetupInstaller["plan"]>(() =>
    Promise.resolve({
      files: [{ path: ".codex/config.toml", status: "created" }],
    }),
  );
  const install = vi.fn<CodexSetupInstaller["install"]>(() =>
    Promise.resolve({
      files: [{ path: ".codex/config.toml", status: "created" }],
    }),
  );
  const writeAll = vi.fn<CheckConfigurationBatchWriter["writeAll"]>(() =>
    Promise.resolve({
      files: [
        { path: ".agent-review/config.yaml", status: "created" },
        { path: ".agent-review/checks.yaml", status: "created" },
      ],
    }),
  );
  const planAll = vi.fn<CheckConfigurationBatchWriter["planAll"]>(() =>
    Promise.resolve({
      files: [
        { path: ".agent-review/config.yaml", status: "created" },
        { path: ".agent-review/checks.yaml", status: "created" },
      ],
    }),
  );
  return {
    dependencies: {
      builtinPackRegistry: registry,
      commandTemplateProvider: templates,
      configurationWriter: { planAll, writeAll },
      detector,
      installer: { install, plan },
    },
    install,
    plan,
    planAll,
    writeAll,
  };
}

describe("setupCodexRepository", () => {
  it("previews TypeScript and Java setup without writing or executing repository code", async () => {
    const fixture = dependencies();

    const result = await setupCodexRepository(
      { repositoryRoot: "/fixture/repository", apply: false },
      fixture.dependencies,
    );

    expect(result).toMatchObject({
      applied: false,
      host: "codex",
      checks: "auto",
      detectedLanguages: ["java", "javascript", "typescript"],
      selectedPacks: ["generic-core", "java-core", "typescript-core"],
      activation: "PENDING_TRUSTED_BASELINE",
    });
    expect(fixture.plan).toHaveBeenCalledOnce();
    expect(fixture.planAll).toHaveBeenCalledOnce();
    expect(result.files.slice(0, 2)).toEqual([
      { path: ".agent-review/config.yaml", status: "created" },
      { path: ".agent-review/checks.yaml", status: "created" },
    ]);
    expect(fixture.install).not.toHaveBeenCalled();
    expect(fixture.writeAll).not.toHaveBeenCalled();
  });

  it("publishes all selected Mechanical Packs in one atomic batch before installing Codex assets", async () => {
    const fixture = dependencies();

    const result = await setupCodexRepository(
      { repositoryRoot: "/fixture/repository", apply: true },
      fixture.dependencies,
    );

    expect(result.applied).toBe(true);
    expect(fixture.writeAll).toHaveBeenCalledOnce();
    expect(fixture.writeAll).toHaveBeenCalledWith({
      repositoryRoot: "/fixture/repository",
      packIds: ["generic-core", "java-core", "typescript-core"],
      commands: [
        {
          id: "generic-command",
          command: "node",
          args: ["--version"],
          timeoutSeconds: 10,
        },
        {
          id: "java-command",
          command: "node",
          args: ["--version"],
          timeoutSeconds: 10,
        },
        {
          id: "typescript-command",
          command: "node",
          args: ["--version"],
          timeoutSeconds: 10,
        },
      ],
    });
    expect(fixture.install).toHaveBeenCalledOnce();
    expect(fixture.writeAll.mock.invocationCallOrder[0]).toBeLessThan(
      fixture.install.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });
});
