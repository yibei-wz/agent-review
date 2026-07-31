import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { execa } from "execa";
import { describe, expect, it } from "vitest";

import { BasicCodeIntelligenceProvider } from "../../src/adapters/code-intelligence/basic-provider.js";
import { CrgMcpClient } from "../../src/adapters/code-intelligence/crg-mcp-client.js";
import { CrgCodeIntelligenceProvider } from "../../src/adapters/code-intelligence/crg-provider.js";
import {
  CodeIntelligenceProviderUnavailableError,
  selectCodeIntelligenceProvider,
} from "../../src/adapters/code-intelligence/provider-selector.js";
import { LocalGitChangeProvider } from "../../src/adapters/git/local-git-change-provider.js";
import { ReviewRequestSchema } from "../../src/protocol/index.js";
import { resolveExecutable } from "../helpers/resolve-executable.js";

const FIXTURE_GENERATOR = fileURLToPath(
  new URL("../../fixtures/java-service/create-fixture.mjs", import.meta.url),
);
const MISSING_CRG_COMMAND = "agent-review-task-16-missing-crg-executable";
const realCrgExecutable = resolveExecutable("code-review-graph");

if (realCrgExecutable === undefined) {
  process.stderr.write(
    "Skipping real CRG workflow: code-review-graph executable is absent.\n",
  );
}

interface GeneratedFixture {
  readonly root: string;
  cleanup(): Promise<void>;
}

async function generateJavaFixture(): Promise<GeneratedFixture> {
  const root = await mkdtemp(join(tmpdir(), "agent-review-java-crg-"));
  try {
    await execa(process.execPath, [FIXTURE_GENERATOR, root], { shell: false });
  } catch (error: unknown) {
    await rm(root, { force: true, recursive: true });
    throw error;
  }
  return {
    root,
    cleanup: () => rm(root, { force: true, recursive: true }),
  };
}

function reviewRequest(repositoryRoot: string, provider: "auto" | "crg") {
  return ReviewRequestSchema.parse({
    schemaVersion: "1.0",
    repositoryRoot,
    scope: { kind: "working-tree" },
    provider,
    requirement: "Payment retries must preserve idempotency.",
    acceptanceCriteria: ["A retry reuses the caller-provided idempotency key."],
    changeDescription: "Add an unsafe payment retry.",
    issueReferences: ["TASK-16"],
  });
}

async function collectChanges(repositoryRoot: string) {
  return new LocalGitChangeProvider().collect(
    reviewRequest(repositoryRoot, "auto"),
    new AbortController().signal,
  );
}

describe("CRG workflow selection", () => {
  it("falls back to Basic for auto and fails explicitly for unavailable CRG", async () => {
    const fixture = await generateJavaFixture();
    try {
      const signal = new AbortController().signal;
      const changeSet = await collectChanges(fixture.root);
      const basicProvider = new BasicCodeIntelligenceProvider();
      const crgProvider = new CrgCodeIntelligenceProvider(
        fixture.root,
        new CrgMcpClient({ command: MISSING_CRG_COMMAND }),
      );

      const fallback = await selectCodeIntelligenceProvider(
        {
          requestedProvider: "auto",
          repositoryRoot: fixture.root,
          changeSet,
          basicProvider,
          crgProvider,
        },
        signal,
      );
      expect(fallback.provider).toBe("basic");
      expect(fallback.warnings.map((warning) => warning.code)).toEqual(
        expect.arrayContaining([
          "CRG_UNAVAILABLE",
          "LIMITED_CODE_INTELLIGENCE",
        ]),
      );

      const explicitCrg = selectCodeIntelligenceProvider(
        {
          requestedProvider: "crg",
          repositoryRoot: fixture.root,
          changeSet,
          basicProvider,
          crgProvider,
        },
        signal,
      );
      await expect(explicitCrg).rejects.toMatchObject({
        code: "CRG_UNAVAILABLE",
      });
      await expect(explicitCrg).rejects.toBeInstanceOf(
        CodeIntelligenceProviderUnavailableError,
      );
    } finally {
      await fixture.cleanup();
    }
  });
});

const describeRealCrgWorkflow =
  realCrgExecutable === undefined ? describe.skip : describe;

describeRealCrgWorkflow(
  realCrgExecutable === undefined
    ? "Real CRG workflow (skipped: code-review-graph executable is absent)"
    : "Real CRG workflow",
  () => {
    // This test runs real Python/MCP lifecycles; the e2e completion ceiling is
    // not a product SLA, and normal runs should remain far below it.
    it("uses graph context from the installed CRG executable", async () => {
      if (realCrgExecutable === undefined) {
        throw new Error("Real CRG workflow ran without an executable.");
      }
      const fixture = await generateJavaFixture();
      try {
        const signal = new AbortController().signal;
        const changeSet = await collectChanges(fixture.root);
        const basicProvider = new BasicCodeIntelligenceProvider();
        const crgProvider = new CrgCodeIntelligenceProvider(
          fixture.root,
          new CrgMcpClient({ command: realCrgExecutable }),
        );
        await expect(crgProvider.available(fixture.root, signal)).resolves.toBe(
          true,
        );

        const graph = await selectCodeIntelligenceProvider(
          {
            requestedProvider: "crg",
            repositoryRoot: fixture.root,
            changeSet,
            basicProvider,
            crgProvider,
          },
          signal,
        );
        expect(graph.provider).toBe("crg");
        expect(
          graph.changedSymbols.some((symbol) =>
            symbol.name.includes("OrderService"),
          ),
        ).toBe(true);
        expect(
          graph.impactedSymbols.some(
            (symbol) =>
              symbol.name.includes("OrderController") ||
              symbol.name.includes("PaymentGateway"),
          ),
        ).toBe(true);
        expect(
          graph.relatedTests.length > 0 ||
            graph.warnings.some((warning) => warning.code.startsWith("CRG_")),
        ).toBe(true);
      } finally {
        await fixture.cleanup();
      }
    });
  },
);
