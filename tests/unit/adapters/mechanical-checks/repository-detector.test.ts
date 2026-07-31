import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { FileSystemRepositoryManifestReader } from "../../../../src/adapters/mechanical-checks/repository-manifest-reader.js";
import { FileSystemRepositoryCheckDetector } from "../../../../src/adapters/mechanical-checks/repository-detector.js";

const temporaryRoots: string[] = [];
const FIXTURE_ROOT = resolve("tests/fixtures/mechanical-checks/detection");

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "agent-review-detector-"));
  temporaryRoots.push(root);
  return root;
}

async function copyFixture(
  repositoryRoot: string,
  path: string,
): Promise<void> {
  const destination = join(repositoryRoot, path);
  await mkdir(join(destination, ".."), { recursive: true });
  await writeFile(destination, await readFile(join(FIXTURE_ROOT, path)));
}

async function installFixtures(
  repositoryRoot: string,
  paths: readonly string[],
): Promise<void> {
  for (const path of paths) {
    await copyFixture(repositoryRoot, path);
  }
}

async function repositoryTreeHash(repositoryRoot: string): Promise<string> {
  const records: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const absolutePath = join(directory, entry.name);
      const path = relative(repositoryRoot, absolutePath).replaceAll("\\", "/");
      if (entry.isDirectory()) {
        records.push(`directory:${path}`);
        await visit(absolutePath);
      } else if (entry.isSymbolicLink()) {
        records.push(`symlink:${path}:${await readlink(absolutePath)}`);
      } else {
        records.push(
          `file:${path}:${createHash("sha256")
            .update(await readFile(absolutePath))
            .digest("hex")}`,
        );
      }
    }
  };
  await visit(repositoryRoot);
  return createHash("sha256").update(records.join("\n")).digest("hex");
}

afterEach(async () => {
  delete process.env["AGENT_REVIEW_DETECTION_GUARD"];
  vi.restoreAllMocks();
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("FileSystemRepositoryCheckDetector", () => {
  it("detects TypeScript and native ESLint from deterministic markers", async () => {
    const root = await temporaryRoot();
    await installFixtures(root, [
      "typescript/package.json",
      "typescript/tsconfig.json",
      "typescript/eslint.config.mjs",
    ]);
    await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const detector = new FileSystemRepositoryCheckDetector(
      new FileSystemRepositoryManifestReader(),
    );

    const result = await detector.detect({
      repositoryRoot: root,
      changedPaths: ["src/index.ts"],
    });

    expect(result.languages).toEqual(["javascript", "typescript"]);
    expect(result.markers).toEqual(
      expect.arrayContaining([
        {
          source: "CANDIDATE_APPLICABILITY",
          kind: "eslint-config",
          path: "typescript/eslint.config.mjs",
        },
        {
          source: "CANDIDATE_APPLICABILITY",
          kind: "tsconfig",
          path: "typescript/tsconfig.json",
        },
      ]),
    );
    expect(result.nativeCapabilities).toContainEqual({
      source: "CANDIDATE_APPLICABILITY",
      capability: "typescript-eslint",
      language: "typescript",
      markerPaths: ["typescript/eslint.config.mjs", "typescript/package.json"],
    });
    expect(result.nativeCapabilities).toContainEqual({
      source: "CANDIDATE_APPLICABILITY",
      capability: "typescript-test",
      language: "typescript",
      markerPaths: ["typescript/package.json"],
    });
    expect(result.nativeCapabilities).toContainEqual({
      source: "CANDIDATE_APPLICABILITY",
      capability: "typescript-typecheck",
      language: "typescript",
      markerPaths: ["typescript/package.json", "typescript/tsconfig.json"],
    });
  });

  it("detects Java and reports Checkstyle, PMD, SpotBugs, and ArchUnit only from observed configuration", async () => {
    const root = await temporaryRoot();
    await installFixtures(root, [
      "java/pom.xml",
      "java/checkstyle.xml",
      "java/gradlew",
    ]);
    const detector = new FileSystemRepositoryCheckDetector(
      new FileSystemRepositoryManifestReader(),
    );

    const result = await detector.detect({
      repositoryRoot: root,
      changedPaths: ["src/main/java/App.java"],
    });

    expect(result.languages).toEqual(["java"]);
    expect(result.nativeCapabilities).toEqual([
      {
        source: "CANDIDATE_APPLICABILITY",
        capability: "java-archunit",
        language: "java",
        markerPaths: ["java/pom.xml"],
      },
      {
        source: "CANDIDATE_APPLICABILITY",
        capability: "java-checkstyle",
        language: "java",
        markerPaths: ["java/checkstyle.xml"],
      },
      {
        source: "CANDIDATE_APPLICABILITY",
        capability: "java-pmd",
        language: "java",
        markerPaths: ["java/pom.xml"],
      },
      {
        source: "CANDIDATE_APPLICABILITY",
        capability: "java-spotbugs",
        language: "java",
        markerPaths: ["java/pom.xml"],
      },
      {
        source: "CANDIDATE_APPLICABILITY",
        capability: "java-test",
        language: "java",
        markerPaths: ["java/gradlew"],
      },
    ]);
  });

  it("does not infer native capabilities from an unrelated Java build marker", async () => {
    const root = await temporaryRoot();
    await writeFile(
      join(root, "pom.xml"),
      "<project><artifactId>plain-java</artifactId></project>",
      "utf8",
    );

    const result = await new FileSystemRepositoryCheckDetector(
      new FileSystemRepositoryManifestReader(),
    ).detect({ repositoryRoot: root, changedPaths: [] });

    expect(result.languages).toEqual(["java"]);
    expect(result.nativeCapabilities).toEqual([]);
  });

  it("does not treat Java build comments as observed tool declarations", async () => {
    const root = await temporaryRoot();
    await writeFile(
      join(root, "pom.xml"),
      [
        "<project>",
        "  <!-- checkstyle pmd spotbugs archunit are not configured -->",
        "  <artifactId>plain-java</artifactId>",
        "</project>",
      ].join("\n"),
      "utf8",
    );

    const result = await new FileSystemRepositoryCheckDetector(
      new FileSystemRepositoryManifestReader(),
    ).detect({ repositoryRoot: root, changedPaths: [] });

    expect(result.nativeCapabilities).toEqual([]);
  });

  it("does not treat project names, report output, or ordinary tool-named directories as configuration", async () => {
    const root = await temporaryRoot();
    await mkdir(join(root, "docs", "pmd"), { recursive: true });
    await mkdir(join(root, "src", "test", "java", "example", "archunit"), {
      recursive: true,
    });
    await mkdir(join(root, "build", "reports", "spotbugs"), {
      recursive: true,
    });
    await writeFile(
      join(root, "pom.xml"),
      "<project><artifactId>checkstyle-demo</artifactId></project>",
      "utf8",
    );
    await writeFile(join(root, "docs", "pmd", "README.md"), "docs", "utf8");
    await writeFile(
      join(root, "src", "test", "java", "example", "archunit", "Example.java"),
      "class Example {}",
      "utf8",
    );
    await writeFile(
      join(root, "build", "reports", "spotbugs", "main.xml"),
      "<BugCollection />",
      "utf8",
    );

    const result = await new FileSystemRepositoryCheckDetector(
      new FileSystemRepositoryManifestReader(),
    ).detect({ repositoryRoot: root, changedPaths: [] });

    expect(result.languages).toEqual(["java"]);
    expect(result.markers).toEqual([
      {
        source: "CANDIDATE_APPLICABILITY",
        kind: "maven-pom",
        path: "pom.xml",
      },
    ]);
    expect(result.nativeCapabilities).toEqual([]);
  });

  it("keeps its production dependency surface read-only and process-free", async () => {
    const sources = await Promise.all(
      [
        "src/adapters/mechanical-checks/repository-detector.ts",
        "src/adapters/mechanical-checks/repository-manifest-reader.ts",
        "src/adapters/mechanical-checks/local-executable-resolver.ts",
      ].map((path) => readFile(resolve(path), "utf8")),
    );
    const combined = sources.join("\n");

    expect(combined).not.toMatch(/node:child_process|\bexeca\b/u);
    expect(combined).not.toMatch(
      /\b(?:appendFile|copyFile|cp|mkdir|mkdtemp|rename|rm|rmdir|symlink|truncate|unlink|writeFile)\b/u,
    );
    expect(combined).not.toMatch(/\bfetch\s*\(/u);
  });

  it("detects Gradle declarations and Maven wrapper presence without invoking either", async () => {
    const root = await temporaryRoot();
    await writeFile(
      join(root, "build.gradle.kts"),
      [
        "plugins {",
        "  checkstyle",
        "  pmd",
        '  id("com.github.spotbugs")',
        "}",
        "dependencies {",
        '  testImplementation("com.tngtech.archunit:archunit-junit5:1.0.0")',
        "}",
      ].join("\n"),
      "utf8",
    );
    await writeFile(join(root, "mvnw"), "#!/bin/sh\ntouch mvnw-ran\n", "utf8");

    const result = await new FileSystemRepositoryCheckDetector(
      new FileSystemRepositoryManifestReader(),
    ).detect({ repositoryRoot: root, changedPaths: [] });

    expect(result.markers).toEqual(
      expect.arrayContaining([
        {
          source: "CANDIDATE_APPLICABILITY",
          kind: "gradle-build",
          path: "build.gradle.kts",
        },
        {
          source: "CANDIDATE_APPLICABILITY",
          kind: "maven-wrapper",
          path: "mvnw",
        },
      ]),
    );
    expect(
      result.nativeCapabilities.map(({ capability }) => capability),
    ).toEqual([
      "java-archunit",
      "java-checkstyle",
      "java-pmd",
      "java-spotbugs",
      "java-test",
    ]);
    await expect(access(join(root, "mvnw-ran"))).rejects.toBeDefined();
  });

  it("never evaluates JavaScript config, invokes wrappers, writes the repository, or calls fetch", async () => {
    const root = await temporaryRoot();
    await installFixtures(root, [
      "typescript/package.json",
      "typescript/tsconfig.json",
      "typescript/eslint.config.mjs",
      "java/pom.xml",
      "java/checkstyle.xml",
      "java/gradlew",
    ]);
    const before = await repositoryTreeHash(root);
    process.env["AGENT_REVIEW_DETECTION_GUARD"] = "throw";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(
        new Error("network access is forbidden during detection"),
      );

    await new FileSystemRepositoryCheckDetector(
      new FileSystemRepositoryManifestReader(),
    ).detect({ repositoryRoot: root, changedPaths: ["src/index.ts"] });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await repositoryTreeHash(root)).toBe(before);
    await expect(
      access(join(root, "gradle-wrapper-was-executed")),
    ).rejects.toBeDefined();
  });

  it("rejects malformed recognized manifests instead of leaking unvalidated data", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "package.json"), '{"scripts":[]}', "utf8");
    const before = await repositoryTreeHash(root);

    await expect(
      new FileSystemRepositoryCheckDetector(
        new FileSystemRepositoryManifestReader(),
      ).detect({ repositoryRoot: root, changedPaths: [] }),
    ).rejects.toMatchObject({
      name: "InvalidRepositoryManifestError",
      reason: "INVALID_JSON_SHAPE",
    });
    expect(await repositoryTreeHash(root)).toBe(before);
  });

  it("ignores symlink escapes and .agent-review candidate configuration as applicability markers", async () => {
    const root = await temporaryRoot();
    const outside = await temporaryRoot();
    await writeFile(join(outside, "tsconfig.json"), "{}", "utf8");
    await symlink(join(outside, "tsconfig.json"), join(root, "tsconfig.json"));
    await mkdir(join(root, ".agent-review", "check-packs"), {
      recursive: true,
    });
    await writeFile(
      join(root, ".agent-review", "checks.yaml"),
      "enabled: true",
    );

    const result = await new FileSystemRepositoryCheckDetector(
      new FileSystemRepositoryManifestReader(),
    ).detect({ repositoryRoot: root, changedPaths: [] });

    expect(result.languages).toEqual([]);
    expect(result.repositoryPaths).toEqual([]);
    expect(result.markers).toEqual([]);
  });

  it("normalizes output independently of file creation, enumeration, and changed-path order", async () => {
    const first = await temporaryRoot();
    const second = await temporaryRoot();
    const paths = [
      "typescript/package.json",
      "typescript/tsconfig.json",
      "typescript/eslint.config.mjs",
      "java/pom.xml",
      "java/checkstyle.xml",
    ];
    await installFixtures(first, paths);
    await installFixtures(second, [...paths].reverse());
    const detector = new FileSystemRepositoryCheckDetector(
      new FileSystemRepositoryManifestReader(),
    );

    const left = await detector.detect({
      repositoryRoot: first,
      changedPaths: ["src/z.ts", "src/a.ts"],
    });
    const right = await detector.detect({
      repositoryRoot: second,
      changedPaths: ["src/a.ts", "src/z.ts"],
    });

    expect(JSON.stringify(left)).toBe(JSON.stringify(right));
  });
});
