import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { BasicCodeIntelligenceProvider } from "../../src/adapters/code-intelligence/basic-provider.js";
import { CrgMcpClient } from "../../src/adapters/code-intelligence/crg-mcp-client.js";
import { CrgCodeIntelligenceProvider } from "../../src/adapters/code-intelligence/crg-provider.js";
import { selectCodeIntelligenceProvider } from "../../src/adapters/code-intelligence/provider-selector.js";
import { ChangeSetSchema } from "../../src/protocol/index.js";
import { fakeMcpServerPath } from "../helpers/fake-mcp-server.js";
import { resolveExecutable } from "../helpers/resolve-executable.js";
import { createTempGitRepository } from "../helpers/temp-git-repository.js";
import { defineCodeIntelligenceProviderContract } from "./code-intelligence-provider.contract.js";

const repository = await createTempGitRepository();
await repository.writeFile(
  "src/OrderService.java",
  "class OrderService { void placeOrder() {} }\n",
);
await repository.writeFile(
  "src/OrderController.java",
  "class OrderController { void submit() {} }\n",
);
await repository.writeFile(
  "src/OrderServiceTest.java",
  "class OrderServiceTest { void retries() {} }\n",
);
const outsideRoot = await mkdtemp(join(tmpdir(), "agent-review-crg-outside-"));
await writeFile(
  join(outsideRoot, "OutsideTest.java"),
  "class OutsideTest {}\n",
  "utf8",
);
await symlink(outsideRoot, join(repository.root, "linked"), "dir");

const spawnedPids = new Set<number>();

afterAll(async () => {
  for (const pid of spawnedPids) {
    if (processIsRunning(pid)) {
      process.kill(pid, "SIGKILL");
    }
  }
  await repository.cleanup();
  await rm(outsideRoot, { force: true, recursive: true });
});

const repositoryRoot = repository.root;
const tsxImport = import.meta.resolve("tsx");

const changeSet = ChangeSetSchema.parse({
  schemaVersion: "1.0",
  scope: { kind: "working-tree" },
  workingTreeFingerprint: "sha256:fake-crg-contract",
  files: [
    {
      path: "src/OrderService.java",
      status: "modified",
      binary: false,
      patch: "@@ -11 +11 @@\n-old\n+new",
      patchTruncated: false,
    },
  ],
  warnings: [],
});

const unsupportedChangeSet = ChangeSetSchema.parse({
  schemaVersion: "1.0",
  scope: { kind: "working-tree" },
  workingTreeFingerprint: "sha256:fake-crg-unsupported",
  files: [
    {
      path: "assets/archive.bin",
      status: "modified",
      binary: true,
      patchTruncated: false,
    },
  ],
  warnings: [],
});

interface FakeProviderOptions {
  readonly mode?: string;
  readonly pidFile?: string;
  readonly eventsFile?: string;
  readonly startupTimeoutMs?: number;
  readonly buildTimeoutMs?: number;
  readonly queryTimeoutMs?: number;
  readonly shutdownTimeoutMs?: number;
}

function createFakeCrgProvider(
  options: FakeProviderOptions = {},
  boundRepositoryRoot = repositoryRoot,
): CrgCodeIntelligenceProvider {
  const argsPrefix = [
    "--import",
    tsxImport,
    fakeMcpServerPath(),
    "--mode",
    options.mode ?? "normal",
  ];
  if (options.pidFile !== undefined) {
    argsPrefix.push("--pid-file", options.pidFile);
  }
  if (options.eventsFile !== undefined) {
    argsPrefix.push("--events-file", options.eventsFile);
  }

  return new CrgCodeIntelligenceProvider(
    boundRepositoryRoot,
    new CrgMcpClient({
      command: process.execPath,
      argsPrefix,
      startupTimeoutMs: options.startupTimeoutMs ?? 20_000,
      buildTimeoutMs: options.buildTimeoutMs ?? 60_000,
      queryTimeoutMs: options.queryTimeoutMs ?? 30_000,
      shutdownTimeoutMs: options.shutdownTimeoutMs ?? 5_000,
    }),
  );
}

let artifactCounter = 0;

function artifactPath(label: string): string {
  artifactCounter += 1;
  return join(outsideRoot, `${String(artifactCounter)}-${label}`);
}

async function waitForPid(pidFile: string): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const pid = z.coerce
        .number()
        .int()
        .positive()
        .parse((await readFile(pidFile, "utf8")).trim());
      spawnedPids.add(pid);
      return pid;
    } catch (error: unknown) {
      if (!(error instanceof Error)) {
        throw error;
      }
      await delay(10);
    }
  }
  throw new Error("Fake CRG child did not record its PID.");
}

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return false;
  }
}

async function expectChildStopped(pidFile: string): Promise<void> {
  const pid = await waitForPid(pidFile);
  for (let attempt = 0; attempt < 100 && processIsRunning(pid); attempt += 1) {
    await delay(10);
  }
  expect(processIsRunning(pid)).toBe(false);
  spawnedPids.delete(pid);
}

async function readEvents(eventsFile: string): Promise<readonly string[]> {
  try {
    return (await readFile(eventsFile, "utf8"))
      .split("\n")
      .filter((event) => event.length > 0);
  } catch (error: unknown) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return [];
  }
}

async function waitForEvent(
  eventsFile: string,
  expected: string,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await readEvents(eventsFile)).includes(expected)) {
      return;
    }
    await delay(10);
  }
  throw new Error(`Fake CRG child did not record event: ${expected}`);
}

defineCodeIntelligenceProviderContract({
  name: "Fake CRG",
  createProvider: createFakeCrgProvider,
  expectedProviderId: "crg",
  expectedUnsupportedWarningCode: "CRG_SYMBOL_EXTRACTION_UNSUPPORTED",
  changeSet,
  repositoryRoot,
  repositoryExistingPaths: [
    "src/OrderController.java",
    "src/OrderServiceTest.java",
  ],
  unsupportedChangeSet,
});

describe("CrgCodeIntelligenceProvider fake MCP contract", () => {
  it("connects through MCP stdio and exposes normalized graph context", async () => {
    await expect(
      createFakeCrgProvider().available(
        repositoryRoot,
        new AbortController().signal,
      ),
    ).resolves.toBe(true);

    const eventsFile = artifactPath("crg-2.3.7-order.events");
    const provider = createFakeCrgProvider({ eventsFile });
    const result = await provider.analyze(
      changeSet,
      new AbortController().signal,
    );
    expect(result.provider).toBe("crg");
    expect(result.graphRevision).toBe("fake-graph-revision");
    expect(result.changedSymbols).toHaveLength(2);
    expect(result.impactedSymbols).toHaveLength(1);
    expect(result.impactPaths).toHaveLength(1);
    expect(result.relatedTests).toHaveLength(1);
    expect(await readEvents(eventsFile)).toEqual([
      "connected",
      "build",
      "detect",
      "context",
      "query:OrderService.placeOrder",
    ]);
  });

  it("reports unavailable when the MCP server lacks a required tool", async () => {
    await expect(
      createFakeCrgProvider({ mode: "incompatible" }).available(
        repositoryRoot,
        new AbortController().signal,
      ),
    ).resolves.toBe(false);
  });

  it("rejects probing a repository other than the provider-bound root", async () => {
    await expect(
      createFakeCrgProvider().available(
        outsideRoot,
        new AbortController().signal,
      ),
    ).resolves.toBe(false);
  });

  it("omits nonexistent and symlink-escaping CRG paths with explicit warnings", async () => {
    const result = await createFakeCrgProvider({
      mode: "invalid-paths",
    }).analyze(changeSet, new AbortController().signal);

    expect(
      result.impactedSymbols.map((symbol) => symbol.location.path),
    ).not.toContain("ghost/Missing.java");
    expect(result.relatedTests.map((test) => test.path)).not.toContain(
      "linked/OutsideTest.java",
    );
    expect(
      result.warnings.filter((warning) => warning.code === "INVALID_CRG_PATH"),
    ).toHaveLength(2);
  });

  it("sanitizes CRG-controlled warning text and details", async () => {
    const result = await createFakeCrgProvider({
      mode: "warning-leak",
    }).analyze(changeSet, new AbortController().signal);
    const serialized = JSON.stringify(result);

    expect(result.warnings).toContainEqual({
      code: "CRG_INDEX_PARTIAL",
      message: "CRG reported partial index coverage.",
    });
    expect(serialized).not.toContain("Bearer");
    expect(serialized).not.toContain("warning-secret");
    expect(serialized).not.toContain("/tmp/repository/.env");
  });

  it.each(["invalid-json", "missing-content", "malformed-structured"])(
    "classifies unsupported MCP result mode %s as a protocol error",
    async (mode) => {
      await expect(
        createFakeCrgProvider({ mode }).analyze(
          changeSet,
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: "CRG_PROTOCOL_UNSUPPORTED" });
    },
  );

  it("classifies a CRG tool error separately from protocol incompatibility", async () => {
    await expect(
      createFakeCrgProvider({ mode: "tool-error" }).analyze(
        changeSet,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "CRG_TOOL_FAILED" });
  });

  it("rejects excessive aggregate caller queries before invoking them", async () => {
    const eventsFile = artifactPath("query-budget.events");
    await expect(
      createFakeCrgProvider({
        mode: "query-budget",
        eventsFile,
      }).analyze(changeSet, new AbortController().signal),
    ).rejects.toMatchObject({ code: "CRG_PROTOCOL_UNSUPPORTED" });
    expect(await readEvents(eventsFile)).toEqual([
      "connected",
      "build",
      "detect",
      "context",
    ]);
  });

  it("classifies a missing executable separately from startup failure", async () => {
    await expect(
      new CrgMcpClient({
        command: "agent-review-crg-command-that-does-not-exist",
      }).analyze(repositoryRoot, changeSet, new AbortController().signal),
    ).rejects.toMatchObject({ code: "CRG_UNAVAILABLE" });

    const pidFile = artifactPath("classified-startup.pid");
    await expect(
      createFakeCrgProvider({
        mode: "stall-startup",
        pidFile,
        startupTimeoutMs: 500,
        shutdownTimeoutMs: 100,
      }).analyze(changeSet, new AbortController().signal),
    ).rejects.toMatchObject({ code: "CRG_STARTUP_FAILED" });
    await expectChildStopped(pidFile);
  });

  it("sanitizes MCP boundary failures when auto mode falls back", async () => {
    const result = await selectCodeIntelligenceProvider(
      {
        requestedProvider: "auto",
        repositoryRoot,
        changeSet,
        basicProvider: new BasicCodeIntelligenceProvider(),
        crgProvider: createFakeCrgProvider({ mode: "tool-error" }),
      },
      new AbortController().signal,
    );

    expect(result.provider).toBe("basic");
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: "CRG_FALLBACK" }),
    );
    expect(JSON.stringify(result)).not.toContain("tool-error-secret");
  });

  it("bounds startup and cleans up the child process", async () => {
    const pidFile = artifactPath("startup.pid");
    const provider = createFakeCrgProvider({
      mode: "stall-startup",
      pidFile,
      startupTimeoutMs: 500,
      shutdownTimeoutMs: 100,
    });

    await expect(
      provider.available(repositoryRoot, new AbortController().signal),
    ).resolves.toBe(false);
    await expectChildStopped(pidFile);
  });

  it.each([
    ["stall-build", ["connected", "build"]],
    ["stall-detect", ["connected", "build", "detect"]],
    ["stall-context", ["connected", "build", "detect", "context"]],
    [
      "stall-query",
      [
        "connected",
        "build",
        "detect",
        "context",
        "query:OrderService.placeOrder",
      ],
    ],
  ] as const)(
    "bounds %s and does not invoke later tools",
    async (mode, expectedEvents) => {
      const pidFile = artifactPath(`${mode}.pid`);
      const eventsFile = artifactPath(`${mode}.events`);
      const provider = createFakeCrgProvider({
        mode,
        pidFile,
        eventsFile,
        buildTimeoutMs: 50,
        queryTimeoutMs: 50,
        shutdownTimeoutMs: 100,
      });

      await expect(
        provider.analyze(changeSet, new AbortController().signal),
      ).rejects.toBeInstanceOf(Error);
      expect(await readEvents(eventsFile)).toEqual(expectedEvents);
      await expectChildStopped(pidFile);
    },
  );

  it("propagates in-flight MCP cancellation and cleans up", async () => {
    const pidFile = artifactPath("abort.pid");
    const eventsFile = artifactPath("abort.events");
    const controller = new AbortController();
    const provider = createFakeCrgProvider({
      mode: "stall-build",
      pidFile,
      eventsFile,
      shutdownTimeoutMs: 100,
    });
    const analysis = provider.analyze(changeSet, controller.signal);

    await waitForEvent(eventsFile, "build");
    controller.abort();

    await expect(analysis).rejects.toMatchObject({ name: "AbortError" });
    await expectChildStopped(pidFile);
  });

  it("forces a stalled shutdown to finish and leaves no child", async () => {
    const pidFile = artifactPath("shutdown.pid");
    const result = await createFakeCrgProvider({
      mode: "stall-shutdown",
      pidFile,
      shutdownTimeoutMs: 100,
    }).analyze(changeSet, new AbortController().signal);

    expect(result.provider).toBe("crg");
    await expectChildStopped(pidFile);
  });

  it("rejects an oversized MCP frame and terminates the child", async () => {
    const pidFile = artifactPath("flood.pid");
    await expect(
      createFakeCrgProvider({ mode: "flood-output", pidFile }).analyze(
        changeSet,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/frame exceeded/u);
    await expectChildStopped(pidFile);
  });
});

const realCrgExecutable = resolveExecutable("code-review-graph");

if (realCrgExecutable === undefined) {
  process.stderr.write(
    "Skipping real CRG contract: code-review-graph executable is absent.\n",
  );
  describe.skip("Real CRG contract (skipped: code-review-graph executable is absent)", () => {
    it("connects to the real CRG MCP server", () => {
      expect.fail("This test runs only when code-review-graph is installed.");
    });
  });
} else {
  describe("Real CRG contract", () => {
    it("connects to the installed CRG MCP server", async () => {
      const provider = new CrgCodeIntelligenceProvider(
        repositoryRoot,
        new CrgMcpClient({ command: realCrgExecutable }),
      );

      await expect(
        provider.available(repositoryRoot, new AbortController().signal),
      ).resolves.toBe(true);
    });
  });
}
