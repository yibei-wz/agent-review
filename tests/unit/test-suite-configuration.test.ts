import { describe, expect, it } from "vitest";

import packageManifest from "../../package.json" with { type: "json" };
import baseConfig from "../../vitest.config.js";

async function loadConfig(path: string): Promise<unknown> {
  const loaded: unknown = await import(path);
  return loaded;
}

function isUnknownRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRecord(
  value: unknown,
  description: string,
): Readonly<Record<string, unknown>> {
  if (!isUnknownRecord(value)) {
    throw new Error(`Expected ${description} to be an object.`);
  }
  return value;
}

function defaultConfigFromModule(
  loaded: unknown,
): Readonly<Record<string, unknown>> {
  const module = requireRecord(loaded, "the config module");
  return requireRecord(module["default"], "the default config export");
}

function testOptionsFromConfig(
  config: unknown,
): Readonly<Record<string, unknown>> {
  const configRecord = requireRecord(config, "the Vitest config");
  return requireRecord(configRecord["test"], "the Vitest test options");
}

describe("Vitest suite boundaries", () => {
  it("keeps the unit suite on the default timeout without CLI setup", async () => {
    const loaded = await loadConfig("../../vitest.unit.config.js");
    const unitTestOptions = testOptionsFromConfig(
      defaultConfigFromModule(loaded),
    );
    const baseTestOptions = testOptionsFromConfig(baseConfig);

    expect(unitTestOptions["include"]).toEqual(["tests/unit/**/*.test.ts"]);
    expect(unitTestOptions["testTimeout"]).toBeUndefined();
    expect(unitTestOptions["globalSetup"]).toBeUndefined();
    expect(baseTestOptions["testTimeout"]).toBeUndefined();
    expect(baseTestOptions["globalSetup"]).toBeUndefined();
  });

  it("gives only the e2e suite the real-process completion budget and CLI setup", async () => {
    const loaded = await loadConfig("../../vitest.e2e.config.js");
    const e2eTestOptions = testOptionsFromConfig(
      defaultConfigFromModule(loaded),
    );

    expect(e2eTestOptions["globalSetup"]).toEqual([
      "./tests/helpers/isolated-cli-test-global-setup.ts",
    ]);
    expect(e2eTestOptions["include"]).toEqual(["tests/e2e/**/*.test.ts"]);
    expect(e2eTestOptions["testTimeout"]).toBe(30_000);
  });

  it("runs the complete unit and e2e suites sequentially", () => {
    expect(packageManifest.scripts).toMatchObject({
      test: "pnpm test:unit && pnpm test:e2e",
      "test:e2e": "vitest run --config vitest.e2e.config.ts",
      "test:unit": "vitest run --config vitest.unit.config.ts",
      "test:contract": "vitest run tests/contract",
      verify:
        "pnpm format:check && pnpm lint && pnpm typecheck && pnpm arch && pnpm test && pnpm test:contract && pnpm build",
    });
  });

  it("does not add execution throttling or retries to any suite", async () => {
    const testOptions: readonly Readonly<Record<string, unknown>>[] = [
      testOptionsFromConfig(baseConfig),
      testOptionsFromConfig(
        defaultConfigFromModule(
          await loadConfig("../../vitest.unit.config.js"),
        ),
      ),
      testOptionsFromConfig(
        defaultConfigFromModule(await loadConfig("../../vitest.e2e.config.js")),
      ),
    ];
    for (const options of testOptions) {
      for (const setting of ["maxWorkers", "minWorkers", "pool", "retry"]) {
        expect(options[setting]).toBeUndefined();
      }
    }
  });
});
