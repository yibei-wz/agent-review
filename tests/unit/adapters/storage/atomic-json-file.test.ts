import {
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  nodeAtomicFileOperations,
  writeJsonFileAtomically,
  writeTextFileAtomically,
  type AtomicFileOperations,
} from "../../../../src/adapters/storage/atomic-json-file.js";

const temporaryDirectories: string[] = [];

async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "agent-review-atomic-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function expectNoTemporaryFiles(directory: string): Promise<void> {
  const entries = await readdir(directory);
  expect(entries.filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
}

type FailureStage = "close" | "rename" | "sync" | "write";

function operationsFailingAt(stage: FailureStage): AtomicFileOperations {
  return {
    async openTemporary(path) {
      const handle = await open(path, "wx", 0o600);
      return {
        async write(contents) {
          if (stage === "write") {
            throw new Error("injected write failure");
          }
          await handle.writeFile(contents, "utf8");
        },
        async sync() {
          if (stage === "sync") {
            throw new Error("injected sync failure");
          }
          await handle.sync();
        },
        async close() {
          await handle.close();
          if (stage === "close") {
            throw new Error("injected close failure");
          }
        },
      };
    },
    async rename(source, target) {
      if (stage === "rename") {
        throw new Error("injected rename failure");
      }
      await rename(source, target);
    },
    remove: unlink,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true })),
  );
});

describe("atomic file writes", () => {
  it("writes a random sibling temporary file, flushes it, closes it, and renames it", async () => {
    const directory = await createTemporaryDirectory();
    const target = join(directory, "bundle.json");
    const observedTemporaryPaths: string[] = [];
    const operations: AtomicFileOperations = {
      ...nodeAtomicFileOperations,
      openTemporary(path) {
        observedTemporaryPaths.push(path);
        return nodeAtomicFileOperations.openTemporary(path);
      },
    };

    await writeJsonFileAtomically(
      target,
      { schemaVersion: "1.0", reviewId: "first" },
      operations,
    );
    await writeJsonFileAtomically(
      target,
      { schemaVersion: "1.0", reviewId: "second" },
      operations,
    );

    expect(observedTemporaryPaths).toHaveLength(2);
    expect(new Set(observedTemporaryPaths).size).toBe(2);
    for (const path of observedTemporaryPaths) {
      expect(dirname(path)).toBe(directory);
      expect(basename(path)).toMatch(/^\.bundle\.json\.[0-9a-f-]{36}\.tmp$/u);
    }
    const stored: unknown = JSON.parse(await readFile(target, "utf8"));
    expect(stored).toEqual({ schemaVersion: "1.0", reviewId: "second" });
    if (process.platform !== "win32") {
      expect((await stat(target)).mode & 0o077).toBe(0);
    }
    await expectNoTemporaryFiles(directory);
  });

  it.each(["write", "sync", "close", "rename"] as const)(
    "preserves the prior file and removes its temporary sibling after a %s failure",
    async (stage) => {
      const directory = await createTemporaryDirectory();
      const target = join(directory, "findings.json");
      const original = '{"schemaVersion":"1.0","value":"original"}\n';
      await writeTextFileAtomically(target, original);

      await expect(
        writeTextFileAtomically(
          target,
          '{"schemaVersion":"1.0","value":"replacement"}\n',
          operationsFailingAt(stage),
        ),
      ).rejects.toThrow(`injected ${stage} failure`);

      await expect(readFile(target, "utf8")).resolves.toBe(original);
      await expectNoTemporaryFiles(directory);
    },
  );

  it("leaves prior JSON untouched when serialization fails", async () => {
    const directory = await createTemporaryDirectory();
    const target = join(directory, "evidence.json");
    const original = { schemaVersion: "1.0", evidence: [] };
    await writeJsonFileAtomically(target, original);

    await expect(
      writeJsonFileAtomically(target, { invalid: BigInt(1) }),
    ).rejects.toThrow();

    const stored: unknown = JSON.parse(await readFile(target, "utf8"));
    expect(stored).toEqual(original);
    await expectNoTemporaryFiles(directory);
  });

  it("writes Markdown through the same atomic sibling-file policy", async () => {
    const directory = await createTemporaryDirectory();
    const target = join(directory, "report.md");

    await writeTextFileAtomically(target, "# Review\n");

    await expect(readFile(target, "utf8")).resolves.toBe("# Review\n");
    await expectNoTemporaryFiles(directory);
  });
});
