import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";

import {
  loadCommandTemplates,
  loadPackagedCommandTemplates,
  RepositoryCommandTemplateProvider,
  StaticCommandTemplateProvider,
} from "../../../../src/adapters/mechanical-checks/command-template-loader.js";
import { DomainError } from "../../../../src/domain/errors.js";
import { EvidenceConfigSchema } from "../../../../src/protocol/index.js";

const InvalidCasesSchema = z.strictObject({
  cases: z.array(
    z.strictObject({
      label: z.string().min(1),
      source: z.string().min(1),
    }),
  ),
});
const invalidFixturePath = resolve(
  "tests/fixtures/mechanical-checks/packs/invalid-command-templates.yaml",
);
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("Mechanical Check command template loading", () => {
  it("loads packaged templates deterministically through the V1 Evidence schemas", () => {
    const templates = loadPackagedCommandTemplates();
    const config = EvidenceConfigSchema.parse({
      schemaVersion: "1.0",
      evidenceCommands: templates,
    });

    expect(config.evidenceCommands.map((command) => command.id)).toEqual(
      [...config.evidenceCommands.map((command) => command.id)].sort(),
    );
    expect(
      new Set(config.evidenceCommands.map((command) => command.id)).size,
    ).toBe(config.evidenceCommands.length);
    expect(
      new StaticCommandTemplateProvider(templates).get("missing"),
    ).toBeUndefined();
  });

  it("rejects unsafe or invalid YAML templates before either config file changes", async () => {
    const fixtureDocument: unknown = parse(
      await readFile(invalidFixturePath, "utf8"),
    );
    const fixture = InvalidCasesSchema.parse(fixtureDocument);
    const repositoryRoot = await mkdtemp(
      join(tmpdir(), "agent-review-invalid-templates-"),
    );
    temporaryDirectories.push(repositoryRoot);
    const configPath = join(repositoryRoot, "config.yaml");
    const checksPath = join(repositoryRoot, "checks.yaml");
    await writeFile(configPath, "config-before\n", "utf8");
    await writeFile(checksPath, "checks-before\n", "utf8");

    for (const invalidCase of fixture.cases) {
      expect(
        () => loadCommandTemplates(Buffer.from(invalidCase.source, "utf8")),
        invalidCase.label,
      ).toThrow(DomainError);
      await expect(
        readFile(configPath, "utf8"),
        invalidCase.label,
      ).resolves.toBe("config-before\n");
      await expect(
        readFile(checksPath, "utf8"),
        invalidCase.label,
      ).resolves.toBe("checks-before\n");
    }
  });

  it("rejects duplicate template IDs instead of selecting by YAML order", () => {
    const source = Buffer.from(
      [
        'schemaVersion: "1.0"',
        "commands:",
        "  - { id: duplicate, command: node, args: [--version], timeoutSeconds: 30 }",
        "  - { id: duplicate, command: node, args: [--help], timeoutSeconds: 30 }",
        "",
      ].join("\n"),
    );

    expect(() => loadCommandTemplates(source)).toThrow(DomainError);
  });

  it.each([
    ["pnpm-lock.yaml", "pnpm"],
    ["package-lock.json", "npm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
  ] as const)(
    "selects the existing %s package manager without changing the stable command ID",
    async (lockfile, command) => {
      const repositoryRoot = await mkdtemp(
        join(tmpdir(), "agent-review-template-manager-"),
      );
      temporaryDirectories.push(repositoryRoot);
      await writeFile(join(repositoryRoot, lockfile), "fixture\n", "utf8");

      const template = new RepositoryCommandTemplateProvider(
        loadPackagedCommandTemplates(),
        repositoryRoot,
      ).get("typescript-test");

      expect(template).toMatchObject({
        id: "typescript-test",
        command,
        args: ["run", "test"],
      });
    },
  );
});
