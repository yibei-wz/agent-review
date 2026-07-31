import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { TestProject } from "vitest/node";

import {
  IsolatedCliTestRuntime,
  type IsolatedCliBuild,
} from "./isolated-cli-test-runtime.js";

declare module "vitest" {
  export interface ProvidedContext {
    readonly isolatedCliBuild: IsolatedCliBuild;
  }
}

const REPOSITORY_ROOT = fileURLToPath(new URL("../..", import.meta.url));

export async function setup(
  project: TestProject,
): Promise<() => Promise<void>> {
  const runtime = new IsolatedCliTestRuntime({
    repositoryRoot: REPOSITORY_ROOT,
    sourceEntryPoint: join(REPOSITORY_ROOT, "src", "cli", "program.ts"),
    tsconfigPath: join(REPOSITORY_ROOT, "tsconfig.build.json"),
  });
  const build = await runtime.setup();
  project.provide("isolatedCliBuild", build);
  if (process.env["AGENT_REVIEW_CLI_TEST_TIMING"] === "1") {
    process.stdout.write(
      `[cli-test] isolated build ${build.durationMilliseconds.toFixed(3)}ms\n`,
    );
  }
  return async () => {
    await runtime.cleanup();
  };
}
