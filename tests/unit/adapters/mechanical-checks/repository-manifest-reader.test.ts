import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  FileSystemRepositoryManifestReader,
  InvalidRepositoryManifestError,
  YamlCandidateConfigDocumentParser,
} from "../../../../src/adapters/mechanical-checks/repository-manifest-reader.js";

const temporaryRoots: string[] = [];

async function temporaryRoot(
  prefix = "agent-review-manifest-",
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  temporaryRoots.push(root);
  return root;
}

async function fixture(path: string): Promise<string> {
  return readFile(
    resolve("tests/fixtures/mechanical-checks/detection", path),
    "utf8",
  );
}

async function expectInvalidManifest(
  promise: Promise<unknown>,
  reason: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidRepositoryManifestError);
    if (!(error instanceof InvalidRepositoryManifestError)) {
      throw error;
    }
    expect(error.reason).toBe(reason);
    return;
  }
  throw new Error("Expected repository manifest validation to fail");
}

afterEach(async () => {
  delete process.env["AGENT_REVIEW_DETECTION_GUARD"];
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("FileSystemRepositoryManifestReader", () => {
  it("strictly normalizes package and tsconfig facts while ignoring unrelated fields", async () => {
    const root = await temporaryRoot();
    await writeFile(
      join(root, "package.json"),
      await fixture("typescript/package.json"),
    );
    await writeFile(
      join(root, "tsconfig.json"),
      await fixture("typescript/tsconfig.json"),
    );
    const reader = new FileSystemRepositoryManifestReader();

    await expect(reader.readFacts(root, "package.json")).resolves.toEqual({
      path: "package.json",
      kind: "package-json",
      declarations: ["eslint", "lint", "test", "typescript"],
    });
    await expect(reader.readFacts(root, "tsconfig.json")).resolves.toEqual({
      path: "tsconfig.json",
      kind: "tsconfig-json",
      declarations: [],
    });
  });

  it.each([
    ["malformed JSON", "{", "MALFORMED_JSON"],
    ["an array root", "[]", "INVALID_JSON_SHAPE"],
    ["a scalar root", '"package"', "INVALID_JSON_SHAPE"],
    ["wrong-shaped scripts", '{"scripts":[]}', "INVALID_JSON_SHAPE"],
    [
      "a wrong-type script value",
      '{"scripts":{"lint":false}}',
      "INVALID_JSON_SHAPE",
    ],
    [
      "a wrong-shaped dependency map",
      '{"dependencies":["eslint"]}',
      "INVALID_JSON_SHAPE",
    ],
  ] as const)(
    "rejects %s deterministically",
    async (_name, contents, reason) => {
      const root = await temporaryRoot();
      await writeFile(join(root, "package.json"), contents, "utf8");

      await expectInvalidManifest(
        new FileSystemRepositoryManifestReader().readFacts(
          root,
          "package.json",
        ),
        reason,
      );
    },
  );

  it("uses JavaScript configuration only as a marker and never evaluates it", async () => {
    const root = await temporaryRoot();
    const source = await fixture("typescript/eslint.config.mjs");
    await writeFile(join(root, "eslint.config.mjs"), source, "utf8");
    process.env["AGENT_REVIEW_DETECTION_GUARD"] = "throw";

    await expect(
      new FileSystemRepositoryManifestReader().readFacts(
        root,
        "eslint.config.mjs",
      ),
    ).resolves.toEqual({
      path: "eslint.config.mjs",
      kind: "javascript-config-marker",
      declarations: [],
    });
  });

  it("requires actual Maven or Gradle tool declarations instead of free text", async () => {
    const root = await temporaryRoot();
    await writeFile(
      join(root, "pom.xml"),
      "<project><artifactId>checkstyle-demo</artifactId></project>",
      "utf8",
    );
    await writeFile(
      join(root, "build.gradle"),
      'description = "checkstyle pmd spotbugs archunit example"\n',
      "utf8",
    );
    const reader = new FileSystemRepositoryManifestReader();

    await expect(reader.readFacts(root, "pom.xml")).resolves.toEqual({
      path: "pom.xml",
      kind: "maven-pom",
      declarations: [],
    });
    await expect(reader.readFacts(root, "build.gradle")).resolves.toEqual({
      path: "build.gradle",
      kind: "gradle-build",
      declarations: [],
    });
  });

  it.each([
    "/tmp/package.json",
    "../package.json",
    "https://example.com/package.json",
  ])("rejects unsafe manifest path %s", async (manifestPath) => {
    const root = await temporaryRoot();
    await expectInvalidManifest(
      new FileSystemRepositoryManifestReader().readFacts(root, manifestPath),
      "INVALID_MANIFEST_PATH",
    );
  });

  it("rejects a manifest symlink that escapes the canonical repository", async () => {
    const root = await temporaryRoot();
    const outside = await temporaryRoot();
    await writeFile(join(outside, "package.json"), "{}", "utf8");
    await symlink(join(outside, "package.json"), join(root, "package.json"));

    await expectInvalidManifest(
      new FileSystemRepositoryManifestReader().readFacts(root, "package.json"),
      "MANIFEST_PATH_ESCAPE",
    );
  });

  it("normalizes declaration order independently of JSON key order", async () => {
    const first = await temporaryRoot();
    const second = await temporaryRoot();
    await writeFile(
      join(first, "package.json"),
      JSON.stringify({
        scripts: { test: "vitest", lint: "eslint" },
        devDependencies: { typescript: "5", eslint: "9" },
      }),
    );
    await writeFile(
      join(second, "package.json"),
      JSON.stringify({
        devDependencies: { eslint: "9", typescript: "5" },
        scripts: { lint: "eslint", test: "vitest" },
      }),
    );
    const reader = new FileSystemRepositoryManifestReader();

    expect(await reader.readFacts(first, "package.json")).toEqual(
      await reader.readFacts(second, "package.json"),
    );
  });
});

describe("YamlCandidateConfigDocumentParser", () => {
  it("returns YAML data as unknown without activating it", async () => {
    const parser = new YamlCandidateConfigDocumentParser();
    await expect(
      parser.parse(
        new TextEncoder().encode(
          'schemaVersion: "1.0"\nenabled: true\npacks: []\noverrides: []\n',
        ),
      ),
    ).resolves.toEqual({
      schemaVersion: "1.0",
      enabled: true,
      packs: [],
      overrides: [],
    });
  });

  it("rejects malformed YAML and invalid UTF-8 without returning a document", async () => {
    const parser = new YamlCandidateConfigDocumentParser();
    await expect(
      parser.parse(new TextEncoder().encode("packs: [")),
    ).rejects.toMatchObject({
      name: "CandidateConfigParseError",
      reason: "INVALID_YAML",
    });
    await expect(parser.parse(Uint8Array.from([0xff]))).rejects.toMatchObject({
      name: "CandidateConfigParseError",
      reason: "INVALID_UTF8",
    });
  });
});
