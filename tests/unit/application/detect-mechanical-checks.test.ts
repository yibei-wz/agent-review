import { describe, expect, it } from "vitest";

import type {
  LocalExecutableResolver,
  RepositoryCheckDetector,
  RepositoryDetection,
} from "../../../src/application/ports.js";
import { detectMechanicalChecks } from "../../../src/application/detect-mechanical-checks.js";
import {
  CheckDefinitionSchema,
  EvidenceConfigSchema,
  type CheckDefinition,
  type EvidenceConfig,
} from "../../../src/protocol/index.js";

const REPOSITORY_ROOT = "/work/repository";

function check(
  checkId: string,
  commandId: string,
  overrides: Partial<CheckDefinition> = {},
): CheckDefinition {
  return CheckDefinitionSchema.parse({
    checkId,
    displayName: checkId,
    language: "typescript",
    applicability: {
      scope: "changed-files",
      globs: ["src/**/*.ts"],
      requiresFiles: ["tsconfig.json"],
    },
    commandId,
    mode: "advisory",
    required: false,
    roles: ["correctness"],
    parser: { id: "generic-exit-code" },
    ...overrides,
  });
}

function config(
  commands: readonly { readonly id: string; readonly command: string }[],
): EvidenceConfig {
  return EvidenceConfigSchema.parse({
    schemaVersion: "1.0",
    evidenceCommands: commands.map(({ id, command }) => ({
      id,
      command,
      args: [],
      timeoutSeconds: 60,
    })),
  });
}

function detection(
  overrides: Partial<RepositoryDetection> = {},
): RepositoryDetection {
  return {
    source: "CANDIDATE_APPLICABILITY",
    languages: ["javascript", "typescript"],
    repositoryPaths: ["eslint.config.mjs", "src/index.ts", "tsconfig.json"],
    markers: [
      {
        source: "CANDIDATE_APPLICABILITY",
        kind: "eslint-config",
        path: "eslint.config.mjs",
      },
      {
        source: "CANDIDATE_APPLICABILITY",
        kind: "tsconfig",
        path: "tsconfig.json",
      },
    ],
    nativeCapabilities: [
      {
        source: "CANDIDATE_APPLICABILITY",
        capability: "typescript-eslint",
        language: "typescript",
        markerPaths: ["eslint.config.mjs"],
      },
    ],
    ...overrides,
  };
}

function detector(result: RepositoryDetection): RepositoryCheckDetector {
  return {
    detect(input) {
      expect(input.repositoryRoot).toBe(REPOSITORY_ROOT);
      return Promise.resolve(result);
    },
  };
}

function resolver(
  paths: Readonly<Record<string, string | undefined>>,
  calls: string[],
): LocalExecutableResolver {
  return {
    resolve(executable, repositoryRoot) {
      expect(repositoryRoot).toBe(REPOSITORY_ROOT);
      calls.push(executable);
      return Promise.resolve(paths[executable]);
    },
  };
}

describe("detectMechanicalChecks", () => {
  it("keeps missing allowlist and missing executable as distinct availability facts", async () => {
    const calls: string[] = [];
    const result = await detectMechanicalChecks(
      {
        repositoryRoot: REPOSITORY_ROOT,
        changedPaths: ["src/index.ts"],
        trustedChecks: [
          check("not-allowlisted", "not-allowlisted"),
          check("missing-executable", "missing-executable"),
          check("available", "available"),
        ],
        trustedEvidenceConfig: config([
          { id: "missing-executable", command: "missing-tool" },
          { id: "available", command: "available-tool" },
        ]),
      },
      {
        detector: detector(detection()),
        executableResolver: resolver(
          {
            "missing-tool": undefined,
            "available-tool": "/bin/available-tool",
          },
          calls,
        ),
      },
    );

    expect(result.checks).toEqual([
      {
        definitionSource: "TRUSTED_EXECUTION_CONFIG",
        checkId: "available",
        commandId: "available",
        mode: "advisory",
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
      {
        definitionSource: "TRUSTED_EXECUTION_CONFIG",
        checkId: "missing-executable",
        commandId: "missing-executable",
        mode: "advisory",
        applicabilitySource: "CANDIDATE_APPLICABILITY",
        applicable: true,
        availabilitySource: "TRUSTED_EXECUTION_CONFIG",
        availability: "EXECUTABLE_NOT_FOUND",
        commandAllowlisted: true,
        executableAvailable: false,
        commandAvailable: false,
        runnable: false,
        inapplicabilityReasons: [],
        nonRunnableReasons: [
          {
            code: "EXECUTABLE_NOT_FOUND",
            commandId: "missing-executable",
          },
        ],
      },
      {
        definitionSource: "TRUSTED_EXECUTION_CONFIG",
        checkId: "not-allowlisted",
        commandId: "not-allowlisted",
        mode: "advisory",
        applicabilitySource: "CANDIDATE_APPLICABILITY",
        applicable: true,
        availabilitySource: "TRUSTED_EXECUTION_CONFIG",
        availability: "COMMAND_NOT_ALLOWLISTED",
        commandAllowlisted: false,
        executableAvailable: false,
        commandAvailable: false,
        runnable: false,
        inapplicabilityReasons: [],
        nonRunnableReasons: [
          {
            code: "COMMAND_NOT_ALLOWLISTED",
            commandId: "not-allowlisted",
          },
        ],
      },
    ]);
    expect(result.summary).toEqual({
      configured: 3,
      applicable: 3,
      runnable: 1,
      unavailable: 2,
    });
    expect(calls).toEqual(["available-tool", "missing-tool"]);
    expect(result.states).toEqual({
      available: {
        applicabilitySource: "CANDIDATE_APPLICABILITY",
        applicable: true,
        availabilitySource: "TRUSTED_EXECUTION_CONFIG",
        commandAvailable: true,
      },
      "missing-executable": {
        applicabilitySource: "CANDIDATE_APPLICABILITY",
        applicable: true,
        availabilitySource: "TRUSTED_EXECUTION_CONFIG",
        commandAvailable: false,
      },
      "not-allowlisted": {
        applicabilitySource: "CANDIDATE_APPLICABILITY",
        applicable: true,
        availabilitySource: "TRUSTED_EXECUTION_CONFIG",
        commandAvailable: false,
      },
    });
  });

  it("lets candidate markers make only an existing trusted definition applicable", async () => {
    const calls: string[] = [];
    const trusted = check("trusted-eslint", "trusted-eslint", {
      capability: "typescript-eslint",
      applicability: {
        scope: "whole-repository",
        globs: ["src/**/*.ts"],
        requiresFiles: ["eslint.config.mjs"],
      },
    });

    const result = await detectMechanicalChecks(
      {
        repositoryRoot: REPOSITORY_ROOT,
        changedPaths: [],
        trustedChecks: [trusted],
        trustedEvidenceConfig: config([
          { id: "trusted-eslint", command: "eslint" },
        ]),
      },
      {
        detector: detector(detection()),
        executableResolver: resolver({ eslint: "/bin/eslint" }, calls),
      },
    );

    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]).toMatchObject({
      checkId: "trusted-eslint",
      definitionSource: "TRUSTED_EXECUTION_CONFIG",
      applicabilitySource: "CANDIDATE_APPLICABILITY",
      applicable: true,
      availabilitySource: "TRUSTED_EXECUTION_CONFIG",
      commandAvailable: true,
    });
    expect(JSON.stringify(result)).not.toContain("candidate-command");
    expect(result.detection.nativeCapabilities).toHaveLength(1);
  });

  it("does not make a trusted check applicable when language, glob, or required marker is absent", async () => {
    const calls: string[] = [];
    const result = await detectMechanicalChecks(
      {
        repositoryRoot: REPOSITORY_ROOT,
        changedPaths: ["README.md"],
        trustedChecks: [check("typescript-check", "typescript-check")],
        trustedEvidenceConfig: config([
          { id: "typescript-check", command: "tool" },
        ]),
      },
      {
        detector: detector(
          detection({
            languages: ["javascript"],
            repositoryPaths: ["src/index.ts"],
            markers: [],
            nativeCapabilities: [],
          }),
        ),
        executableResolver: resolver({ tool: "/bin/tool" }, calls),
      },
    );

    expect(result.checks[0]).toMatchObject({
      applicable: false,
      availability: "AVAILABLE",
    });
  });

  it("explains why nested Maven changes have zero runnable wrapper checks", async () => {
    const calls: string[] = [];
    const result = await detectMechanicalChecks(
      {
        repositoryRoot: REPOSITORY_ROOT,
        changedPaths: ["app/test/src/main/java/example/App.java"],
        trustedChecks: [
          check("java-test", "java-test", {
            language: "java",
            applicability: {
              scope: "changed-files",
              globs: ["src/**/*.java"],
              requiresFiles: ["mvnw", "pom.xml"],
            },
          }),
          check("java-gradle-test", "java-gradle-test", {
            language: "java",
            applicability: {
              scope: "changed-files",
              globs: ["src/**/*.java"],
              requiresFiles: ["gradlew"],
            },
          }),
        ],
        trustedEvidenceConfig: config([
          { id: "java-test", command: "./mvnw" },
          { id: "java-gradle-test", command: "./gradlew" },
        ]),
      },
      {
        detector: detector(
          detection({
            languages: ["java"],
            repositoryPaths: [
              "app/test/pom.xml",
              "app/test/src/main/java/example/App.java",
              "pom.xml",
            ],
            markers: [
              {
                source: "CANDIDATE_APPLICABILITY",
                kind: "maven-pom",
                path: "pom.xml",
              },
              {
                source: "CANDIDATE_APPLICABILITY",
                kind: "maven-pom",
                path: "app/test/pom.xml",
              },
            ],
            nativeCapabilities: [],
          }),
        ),
        executableResolver: resolver(
          { "./mvnw": undefined, "./gradlew": undefined },
          calls,
        ),
      },
    );

    expect(result.summary).toEqual({
      configured: 2,
      applicable: 0,
      runnable: 0,
      unavailable: 2,
    });
    expect(result.checks).toEqual([
      expect.objectContaining({
        checkId: "java-gradle-test",
        applicable: false,
        availability: "EXECUTABLE_NOT_FOUND",
        inapplicabilityReasons: [
          {
            code: "CHANGED_PATHS_NOT_MATCHED",
            globs: ["src/**/*.java"],
          },
          {
            code: "REQUIRED_FILES_MISSING",
            paths: ["gradlew"],
          },
        ],
      }),
      expect.objectContaining({
        checkId: "java-test",
        applicable: false,
        availability: "EXECUTABLE_NOT_FOUND",
        inapplicabilityReasons: [
          {
            code: "CHANGED_PATHS_NOT_MATCHED",
            globs: ["src/**/*.java"],
          },
          {
            code: "REQUIRED_FILES_MISSING",
            paths: ["mvnw"],
          },
        ],
      }),
    ]);
    expect(calls).toEqual(["./gradlew", "./mvnw"]);
  });

  it("explains that an applicable available check is not runnable when its mode is off", async () => {
    const calls: string[] = [];
    const result = await detectMechanicalChecks(
      {
        repositoryRoot: REPOSITORY_ROOT,
        changedPaths: ["src/index.ts"],
        trustedChecks: [
          check("disabled-check", "disabled-command", {
            mode: "off",
            required: false,
          }),
        ],
        trustedEvidenceConfig: config([
          { id: "disabled-command", command: "available-tool" },
        ]),
      },
      {
        detector: detector(detection()),
        executableResolver: resolver(
          { "available-tool": "/bin/available-tool" },
          calls,
        ),
      },
    );

    expect(result.checks[0]).toMatchObject({
      mode: "off",
      applicable: true,
      availability: "AVAILABLE",
      runnable: false,
      nonRunnableReasons: [{ code: "MODE_OFF" }],
    });
    expect(result.summary).toEqual({
      configured: 1,
      applicable: 1,
      runnable: 0,
      unavailable: 0,
    });
  });

  it("normalizes trusted checks, allowlist entries, changed paths, and detection facts byte-identically", async () => {
    const trustedChecks = [
      check("z-check", "z-command"),
      check("a-check", "a-command"),
    ];
    const commands = [
      { id: "z-command", command: "z-tool" },
      { id: "a-command", command: "a-tool" },
    ];
    const firstDetection = detection();
    const secondDetection = detection({
      languages: [...firstDetection.languages].reverse(),
      repositoryPaths: [...firstDetection.repositoryPaths].reverse(),
      markers: [...firstDetection.markers].reverse(),
      nativeCapabilities: [...firstDetection.nativeCapabilities].reverse(),
    });

    const run = (
      checks: readonly CheckDefinition[],
      evidenceConfig: EvidenceConfig,
      detected: RepositoryDetection,
      changedPaths: readonly string[],
    ) =>
      detectMechanicalChecks(
        {
          repositoryRoot: REPOSITORY_ROOT,
          changedPaths,
          trustedChecks: checks,
          trustedEvidenceConfig: evidenceConfig,
        },
        {
          detector: detector(detected),
          executableResolver: {
            resolve(executable) {
              return Promise.resolve(`/bin/${executable}`);
            },
          },
        },
      );

    const left = await run(trustedChecks, config(commands), firstDetection, [
      "src/z.ts",
      "src/index.ts",
    ]);
    const right = await run(
      [...trustedChecks].reverse(),
      config([...commands].reverse()),
      secondDetection,
      ["src/index.ts", "src/z.ts"],
    );

    expect(JSON.stringify(left)).toBe(JSON.stringify(right));
  });
});
