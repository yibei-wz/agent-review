import { spawn } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  nodeAtomicFileOperations,
  type AtomicFileOperations,
} from "../../src/adapters/storage/atomic-json-file.js";
import { FileReviewStore } from "../../src/adapters/storage/file-review-store.js";
import {
  ReviewBundleSchema,
  StoredReviewBundleSchema,
} from "../../src/protocol/index.js";
import {
  createContractBundle,
  createContractFinding,
  createMechanicalContractBundle,
  createContractReport,
  defineReviewStoreContract,
  expectDomainError,
} from "./review-store.contract.js";

defineReviewStoreContract({
  name: "File",
  createStore: (repositoryRoot) => new FileReviewStore(repositoryRoot),
});

const temporaryDirectories: string[] = [];
const tsxImport = import.meta.resolve("tsx");
const processHelperPath = fileURLToPath(
  new URL("../helpers/file-review-store-process.ts", import.meta.url),
);

async function createTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

async function runCreateProcess(
  repositoryRoot: string,
  bundlePath: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", tsxImport, processHelperPath, repositoryRoot, bundlePath],
      { shell: false, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve(stdout.trim());
      } else {
        reject(
          new Error(
            `Create helper failed with code ${String(code)}: ${stderr}`,
          ),
        );
      }
    });
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true })),
  );
});

describe("FileReviewStore filesystem behavior", () => {
  function reportDirectory(repositoryRoot: string, reviewId: string): string {
    return join(repositoryRoot, ".agent-review", "reviews", reviewId);
  }

  function failOneMarkdownPublish(): AtomicFileOperations {
    let failed = false;
    return {
      ...nodeAtomicFileOperations,
      async rename(source, target) {
        if (
          !failed &&
          target.endsWith("/report.md") &&
          source.endsWith(".tmp")
        ) {
          failed = true;
          throw new Error("injected second report publish failure");
        }
        await rename(source, target);
      },
    };
  }

  async function expectNoReportSiblings(directory: string): Promise<void> {
    expect(
      (await readdir(directory)).filter((entry) =>
        entry.startsWith(".report."),
      ),
    ).toEqual([]);
  }

  it("allows exactly one creator across separate application processes", async () => {
    const repositoryRoot = await createTemporaryDirectory(
      "agent-review-process-create-",
    );
    const firstBundle = createContractBundle();
    const secondBundle = ReviewBundleSchema.parse({
      ...firstBundle,
      createdAt: "2026-07-24T12:00:01.000Z",
    });
    const firstBundlePath = join(repositoryRoot, "first-bundle.json");
    const secondBundlePath = join(repositoryRoot, "second-bundle.json");
    await Promise.all([
      writeFile(firstBundlePath, JSON.stringify(firstBundle), "utf8"),
      writeFile(secondBundlePath, JSON.stringify(secondBundle), "utf8"),
    ]);

    const outcomes = await Promise.all([
      runCreateProcess(repositoryRoot, firstBundlePath),
      runCreateProcess(repositoryRoot, secondBundlePath),
    ]);

    expect(outcomes.sort()).toEqual(["CREATED", "REVIEW_ALREADY_EXISTS"]);
    const stored = await new FileReviewStore(repositoryRoot).getBundle(
      firstBundle.reviewId,
    );
    expect([firstBundle, secondBundle]).toContainEqual(stored);
  });

  it("persists and reparses the complete Bundle 1.1 payload", async () => {
    const repositoryRoot = await createTemporaryDirectory(
      "agent-review-mechanical-bundle-",
    );
    const bundle = createMechanicalContractBundle();
    const store = new FileReviewStore(repositoryRoot);

    await store.createBundle(bundle);

    const source = await readFile(
      join(
        repositoryRoot,
        ".agent-review",
        "reviews",
        bundle.reviewId,
        "bundle.json",
      ),
      "utf8",
    );
    const document: unknown = JSON.parse(source);
    expect(StoredReviewBundleSchema.parse(document)).toEqual(bundle);
    await expect(store.getBundle(bundle.reviewId)).resolves.toEqual(bundle);
  });

  it.each(["agent-root", "reviews-root", "review-directory"] as const)(
    "rejects a static symlink escape at the %s",
    async (target) => {
      const repositoryRoot = await createTemporaryDirectory(
        "agent-review-symlink-",
      );
      const outsideRoot = await createTemporaryDirectory(
        "agent-review-symlink-outside-",
      );
      const agentReviewRoot = join(repositoryRoot, ".agent-review");
      const reviewsRoot = join(agentReviewRoot, "reviews");
      if (target === "agent-root") {
        await symlink(outsideRoot, agentReviewRoot, "dir");
      } else {
        await mkdir(agentReviewRoot);
        if (target === "reviews-root") {
          await symlink(outsideRoot, reviewsRoot, "dir");
        } else {
          await mkdir(reviewsRoot);
          await symlink(
            outsideRoot,
            join(reviewsRoot, "review-contract"),
            "dir",
          );
        }
      }

      await expectDomainError(
        new FileReviewStore(repositoryRoot).createBundle(
          createContractBundle(),
        ),
        "INVALID_REVIEW_PATH",
      );
      await expect(access(join(outsideRoot, "bundle.json"))).rejects.toThrow();
    },
  );

  it("rejects a static symlink used as a stored ledger file", async () => {
    const repositoryRoot = await createTemporaryDirectory(
      "agent-review-file-symlink-",
    );
    const outsideRoot = await createTemporaryDirectory(
      "agent-review-file-symlink-outside-",
    );
    const store = new FileReviewStore(repositoryRoot);
    const bundle = createContractBundle();
    await store.createBundle(bundle);
    const findingsPath = join(
      repositoryRoot,
      ".agent-review",
      "reviews",
      bundle.reviewId,
      "findings.json",
    );
    const outsideFindingsPath = join(outsideRoot, "findings.json");
    await writeFile(
      outsideFindingsPath,
      '{"schemaVersion":"1.0","findings":[]}\n',
      "utf8",
    );
    await unlink(findingsPath);
    await symlink(outsideFindingsPath, findingsPath);

    await expectDomainError(
      store.getFindings(bundle.reviewId),
      "INVALID_REVIEW_PATH",
    );
  });

  it("removes a failed initial create so a normal process can retry", async () => {
    const repositoryRoot = await createTemporaryDirectory(
      "agent-review-create-failure-",
    );
    const operations: AtomicFileOperations = {
      ...nodeAtomicFileOperations,
      async rename(source, target) {
        if (target.endsWith("evidence.json")) {
          throw new Error("injected evidence write failure");
        }
        await rename(source, target);
      },
    };
    const bundle = createContractBundle();

    await expectDomainError(
      new FileReviewStore(repositoryRoot, operations).createBundle(bundle),
      "REVIEW_STORAGE_ERROR",
    );
    await expect(
      access(join(repositoryRoot, ".agent-review", "reviews", bundle.reviewId)),
    ).rejects.toThrow();

    await expect(
      new FileReviewStore(repositoryRoot).createBundle(bundle),
    ).resolves.toBeUndefined();
  });

  it("redacts operational paths and preserves prior data when a write fails", async () => {
    const repositoryRoot = await createTemporaryDirectory(
      "agent-review-redacted-error-",
    );
    const store = new FileReviewStore(repositoryRoot);
    const bundle = createContractBundle();
    const priorFinding = createContractFinding(bundle.reviewId);
    await store.createBundle(bundle);
    await store.saveFindings(bundle.reviewId, [priorFinding]);
    const operations: AtomicFileOperations = {
      ...nodeAtomicFileOperations,
      rename() {
        return Promise.reject(
          new Error(`injected failure at ${repositoryRoot}`),
        );
      },
    };

    const error = await expectDomainError(
      new FileReviewStore(repositoryRoot, operations).saveFindings(
        bundle.reviewId,
        [],
      ),
      "REVIEW_STORAGE_ERROR",
    );

    expect(error.message).not.toContain(repositoryRoot);
    expect(JSON.stringify(error.details)).not.toContain(repositoryRoot);
    await expect(store.getFindings(bundle.reviewId)).resolves.toEqual([
      priorFinding,
    ]);
    const reviewDirectory = join(
      repositoryRoot,
      ".agent-review",
      "reviews",
      bundle.reviewId,
    );
    const entries = await readdir(reviewDirectory);
    expect(entries.filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
    await expect(
      readFile(join(reviewDirectory, "findings.json"), "utf8"),
    ).resolves.toContain("finding-contract");
  });

  it("rolls back both existing report files when the Markdown publish fails once", async () => {
    const repositoryRoot = await createTemporaryDirectory(
      "agent-review-report-pair-existing-",
    );
    const bundle = createContractBundle();
    const priorReport = createContractReport(bundle, [], []);
    const replacementReport = {
      ...priorReport,
      conclusion: "Replacement report conclusion.",
    };
    const store = new FileReviewStore(repositoryRoot);
    await store.createBundle(bundle);
    await store.saveReport(bundle.reviewId, priorReport, "# Prior report\n");
    const directory = reportDirectory(repositoryRoot, bundle.reviewId);
    const jsonPath = join(directory, "report.json");
    const markdownPath = join(directory, "report.md");
    const [jsonBefore, markdownBefore] = await Promise.all([
      readFile(jsonPath, "utf8"),
      readFile(markdownPath, "utf8"),
    ]);

    await expectDomainError(
      new FileReviewStore(repositoryRoot, failOneMarkdownPublish()).saveReport(
        bundle.reviewId,
        replacementReport,
        "# Replacement report\n",
      ),
      "REVIEW_STORAGE_ERROR",
    );

    await expect(readFile(jsonPath, "utf8")).resolves.toBe(jsonBefore);
    await expect(readFile(markdownPath, "utf8")).resolves.toBe(markdownBefore);
    await expectNoReportSiblings(directory);

    await store.saveReport(
      bundle.reviewId,
      replacementReport,
      "# Replacement report\n",
    );
    await expect(store.getReport(bundle.reviewId)).resolves.toEqual({
      report: replacementReport,
      markdown: "# Replacement report\n",
    });
    await expectNoReportSiblings(directory);
  });

  it("removes both first-save report files when the Markdown publish fails once", async () => {
    const repositoryRoot = await createTemporaryDirectory(
      "agent-review-report-pair-first-",
    );
    const bundle = createContractBundle();
    const report = createContractReport(bundle, [], []);
    const store = new FileReviewStore(repositoryRoot);
    await store.createBundle(bundle);
    const directory = reportDirectory(repositoryRoot, bundle.reviewId);
    const jsonPath = join(directory, "report.json");
    const markdownPath = join(directory, "report.md");

    await expectDomainError(
      new FileReviewStore(repositoryRoot, failOneMarkdownPublish()).saveReport(
        bundle.reviewId,
        report,
        "# First report\n",
      ),
      "REVIEW_STORAGE_ERROR",
    );

    await expect(access(jsonPath)).rejects.toThrow();
    await expect(access(markdownPath)).rejects.toThrow();
    await expectNoReportSiblings(directory);
  });

  it("leaves no report temp or backup siblings after a successful save", async () => {
    const repositoryRoot = await createTemporaryDirectory(
      "agent-review-report-pair-success-",
    );
    const bundle = createContractBundle();
    const store = new FileReviewStore(repositoryRoot);
    await store.createBundle(bundle);

    await store.saveReport(
      bundle.reviewId,
      createContractReport(bundle, [], []),
      "# Complete report\n",
    );

    await expectNoReportSiblings(
      reportDirectory(repositoryRoot, bundle.reviewId),
    );
  });
});
