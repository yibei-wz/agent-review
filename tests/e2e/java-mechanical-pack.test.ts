import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { FileReviewStore } from "../../src/adapters/storage/file-review-store.js";
import { ReviewBundleV1_1Schema } from "../../src/protocol/index.js";

const CLI_SOURCE = fileURLToPath(
  new URL("../../src/cli/program.ts", import.meta.url),
);
const FIXTURE_SCRIPT = fileURLToPath(
  new URL(
    "../../fixtures/mechanical-checks/java-service/create-fixture.mjs",
    import.meta.url,
  ),
);
const TSX_IMPORT = import.meta.resolve("tsx");
const temporaryDirectories: string[] = [];
const ReviewReferenceSchema = z.object({ reviewId: z.string().min(1) });

async function createFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "agent-review-java-pack-"));
  temporaryDirectories.push(root);
  await execa(process.execPath, [FIXTURE_SCRIPT, root], { shell: false });
  return root;
}

async function installFakeWrapper(
  repositoryRoot: string,
  wrapper: "mvnw" | "gradlew",
): Promise<void> {
  const executable = join(repositoryRoot, wrapper);
  const checkstyleOutput =
    wrapper === "mvnw"
      ? "target/checkstyle-result.xml"
      : "build/reports/checkstyle/main.xml";
  const testOutput =
    wrapper === "mvnw"
      ? "target/surefire-reports/TEST-example.xml"
      : "build/test-results/test/TEST-example.xml";
  const checkstyleDirectory =
    wrapper === "mvnw" ? "target" : "build/reports/checkstyle";
  const testDirectory =
    wrapper === "mvnw" ? "target/surefire-reports" : "build/test-results/test";
  await writeFile(
    executable,
    [
      "#!/bin/sh",
      "set -eu",
      'case " $* " in',
      '  *" checkstyle:checkstyle "*|*" checkstyleMain "*)',
      `    mkdir -p ${checkstyleDirectory}`,
      `    printf '%s' '<checkstyle version="10"><file name="src/main/java/example/Example.java"><error line="3" message="Avoid mutable state" source="FixtureRule"/></file></checkstyle>' > ${JSON.stringify(checkstyleOutput)}`,
      "    ;;",
      "  *)",
      `    mkdir -p ${testDirectory}`,
      `    printf '%s' '<testsuite tests="1" failures="1" errors="0" skipped="0"><testcase name="example" classname="ExampleTest" file="src/test/java/example/ExampleTest.java" line="5"><failure message="expected immutable result"/></testcase></testsuite>' > ${JSON.stringify(testOutput)}`,
      "    ;;",
      "esac",
      "",
    ].join("\n"),
    "utf8",
  );
  await chmod(executable, 0o755);
}

async function runCli(root: string, args: readonly string[]) {
  return execa(
    process.execPath,
    ["--import", TSX_IMPORT, CLI_SOURCE, "--repository", root, ...args],
    {
      cwd: root,
      env: { ...process.env, NO_COLOR: "1" },
      reject: false,
      shell: false,
    },
  );
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("packaged Java Mechanical Checks", () => {
  it(
    "runs Maven offline and parses Checkstyle and JUnit into a blocked report",
    { timeout: 30_000 },
    async () => {
      const root = await createFixture();
      await installFakeWrapper(root, "mvnw");
      const initialized = await runCli(root, [
        "--json",
        "init",
        "--check-pack",
        "java-core",
      ]);
      expect(initialized.exitCode, initialized.stderr).toBe(0);
      await execa("git", ["add", "--all"], { cwd: root, shell: false });
      await execa(
        "git",
        ["commit", "--quiet", "--message", "trust Java Pack"],
        {
          cwd: root,
          shell: false,
        },
      );
      await writeFile(
        join(root, "src/main/java/example/Example.java"),
        "package example;\npublic final class Example {\n  private int value = 2;\n}\n",
      );
      const protectedPaths = [
        "pom.xml",
        "config/checkstyle/checkstyle.xml",
        "src/main/java/example/Example.java",
        "src/test/java/example/ExampleTest.java",
      ];
      const before = await Promise.all(
        protectedPaths.map((path) => readFile(join(root, path))),
      );

      const run = await runCli(root, ["--json", "checks", "run"]);
      expect(run.exitCode, run.stderr).toBe(3);
      const outputDocument: unknown = JSON.parse(run.stdout);
      const output = ReviewReferenceSchema.parse(outputDocument);
      const bundle = ReviewBundleV1_1Schema.parse(
        await new FileReviewStore(root).getBundle(output.reviewId),
      );
      const checkstyle = bundle.mechanicalChecks.results.find(
        (result) => result.checkId === "java-checkstyle",
      );
      const test = bundle.mechanicalChecks.results.find(
        (result) => result.checkId === "java-test",
      );
      expect(checkstyle?.status).toBe("FAIL");
      expect(checkstyle?.diagnostics[0]?.ruleId).toBe("FixtureRule");
      expect(checkstyle?.diagnostics[0]?.locations[0]?.path).toBe(
        "src/main/java/example/Example.java",
      );
      expect(test?.status).toBe("FAIL");
      expect(test?.roles).toEqual(["correctness", "test"]);
      expect(bundle.mechanicalChecks.gate.status).toBe("BLOCKED");
      expect(bundle.mechanicalChecks.gate.blockingCheckIds).toEqual([
        "java-checkstyle",
      ]);
      await expect(
        Promise.all(protectedPaths.map((path) => readFile(join(root, path)))),
      ).resolves.toEqual(before);
      const config = await readFile(
        join(root, ".agent-review/config.yaml"),
        "utf8",
      );
      expect(config).toContain("--offline");
      expect(config).toContain("command: ./mvnw");
      expect(config).not.toMatch(/\b(?:install|update|fetch|download)\b/iu);
    },
  );

  it(
    "uses the Gradle wrapper offline and parses standard Checkstyle and JUnit artifacts",
    { timeout: 30_000 },
    async () => {
      const root = await createFixture();
      await rm(join(root, "pom.xml"));
      await writeFile(
        join(root, "build.gradle"),
        "plugins { id 'java'; id 'checkstyle' }\n",
        "utf8",
      );
      await installFakeWrapper(root, "gradlew");
      const initialized = await runCli(root, [
        "--json",
        "init",
        "--check-pack",
        "java-core",
      ]);
      expect(initialized.exitCode, initialized.stderr).toBe(0);
      await execa("git", ["add", "--all"], { cwd: root, shell: false });
      await execa(
        "git",
        ["commit", "--quiet", "--message", "trust Gradle Java Pack"],
        { cwd: root, shell: false },
      );
      await writeFile(
        join(root, "src/main/java/example/Example.java"),
        "package example;\npublic final class Example {\n  private int value = 2;\n}\n",
      );

      const run = await runCli(root, ["--json", "checks", "run"]);
      expect(run.exitCode, run.stderr).toBe(3);
      const outputDocument: unknown = JSON.parse(run.stdout);
      const output = ReviewReferenceSchema.parse(outputDocument);
      const bundle = ReviewBundleV1_1Schema.parse(
        await new FileReviewStore(root).getBundle(output.reviewId),
      );
      expect(
        bundle.mechanicalChecks.results.find(
          (result) => result.checkId === "java-gradle-checkstyle",
        ),
      ).toMatchObject({
        status: "FAIL",
        diagnostics: [expect.objectContaining({ ruleId: "FixtureRule" })],
      });
      expect(
        bundle.mechanicalChecks.results.find(
          (result) => result.checkId === "java-gradle-test",
        )?.status,
      ).toBe("FAIL");
      expect(bundle.mechanicalChecks.gate.blockingCheckIds).toEqual([
        "java-gradle-checkstyle",
      ]);
      const config = await readFile(
        join(root, ".agent-review/config.yaml"),
        "utf8",
      );
      expect(config).toContain("command: ./gradlew");
      expect(config).toContain("--offline");
    },
  );
});
