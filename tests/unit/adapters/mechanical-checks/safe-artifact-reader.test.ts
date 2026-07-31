import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SafeMechanicalArtifactReader } from "../../../../src/adapters/mechanical-checks/safe-artifact-reader.js";

const temporaryPaths: string[] = [];

async function temporaryDirectory(label: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), `agent-review-${label}-`));
  temporaryPaths.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryPaths
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("SafeMechanicalArtifactReader", () => {
  it("reads only declared matches once in repository-relative order", async () => {
    const repositoryRoot = await temporaryDirectory("artifact-valid");
    await mkdir(join(repositoryRoot, "reports", "nested"), { recursive: true });
    await writeFile(join(repositoryRoot, "reports", "z.xml"), "<z />");
    await writeFile(
      join(repositoryRoot, "reports", "nested", "a.xml"),
      "<a />",
    );
    await writeFile(join(repositoryRoot, "reports", "ignored.txt"), "ignore");
    const before = await readdir(join(repositoryRoot, "reports"), {
      recursive: true,
    });

    const artifacts = await new SafeMechanicalArtifactReader().read(
      {
        repositoryRoot,
        outputFiles: ["reports/**/*.xml", "reports/nested/a.xml"],
      },
      new AbortController().signal,
    );

    expect(artifacts).toEqual([
      {
        path: "reports/nested/a.xml",
        content: "<a />",
        byteLength: 5,
      },
      { path: "reports/z.xml", content: "<z />", byteLength: 5 },
    ]);
    expect(
      await readdir(join(repositoryRoot, "reports"), { recursive: true }),
    ).toEqual(before);
  });

  it.each([
    "/absolute/results.xml",
    "../outside/results.xml",
    "reports/../../outside.xml",
    "file://outside/results.xml",
  ])("rejects undeclarable artifact pattern %s", async (outputFile) => {
    const repositoryRoot = await temporaryDirectory("artifact-invalid-path");

    await expect(
      new SafeMechanicalArtifactReader().read(
        { repositoryRoot, outputFiles: [outputFile] },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "ARTIFACT_PATH_INVALID",
    });
  });

  it("rejects a parent-directory symlink that escapes the repository", async () => {
    const repositoryRoot = await temporaryDirectory("artifact-symlink-root");
    const outsideRoot = await temporaryDirectory("artifact-symlink-outside");
    await writeFile(join(outsideRoot, "result.xml"), "<outside />");
    await symlink(outsideRoot, join(repositoryRoot, "reports"), "dir");

    await expect(
      new SafeMechanicalArtifactReader().read(
        { repositoryRoot, outputFiles: ["reports/*.xml"] },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "ARTIFACT_PATH_ESCAPE",
    });
  });

  it("applies the file-count limit before reading artifacts", async () => {
    const repositoryRoot = await temporaryDirectory("artifact-count");
    await mkdir(join(repositoryRoot, "reports"));
    await writeFile(join(repositoryRoot, "reports", "a.xml"), "a");
    await writeFile(join(repositoryRoot, "reports", "b.xml"), "b");

    await expect(
      new SafeMechanicalArtifactReader({ maxFiles: 1 }).read(
        { repositoryRoot, outputFiles: ["reports/*.xml"] },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "ARTIFACT_FILE_LIMIT",
    });
  });

  it("applies per-file and aggregate byte limits before parsing", async () => {
    const repositoryRoot = await temporaryDirectory("artifact-bytes");
    await mkdir(join(repositoryRoot, "reports"));
    await writeFile(join(repositoryRoot, "reports", "a.xml"), "1234");
    await writeFile(join(repositoryRoot, "reports", "b.xml"), "5678");

    await expect(
      new SafeMechanicalArtifactReader({ maxBytesPerFile: 3 }).read(
        { repositoryRoot, outputFiles: ["reports/*.xml"] },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "ARTIFACT_FILE_TOO_LARGE",
    });
    await expect(
      new SafeMechanicalArtifactReader({ maxTotalBytes: 7 }).read(
        { repositoryRoot, outputFiles: ["reports/*.xml"] },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "ARTIFACT_TOTAL_TOO_LARGE",
    });
  });

  it("honors cancellation before filesystem traversal", async () => {
    const repositoryRoot = await temporaryDirectory("artifact-cancelled");
    const controller = new AbortController();
    controller.abort();

    await expect(
      new SafeMechanicalArtifactReader().read(
        { repositoryRoot, outputFiles: ["reports/*.xml"] },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
