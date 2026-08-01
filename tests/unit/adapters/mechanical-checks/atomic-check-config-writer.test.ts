import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";
import { afterEach, describe, expect, it } from "vitest";

import { AtomicCheckConfigWriter } from "../../../../src/adapters/mechanical-checks/atomic-check-config-writer.js";
import {
  EvidenceConfigSchema,
  MechanicalChecksConfigSchema,
} from "../../../../src/protocol/index.js";

const temporaryRoots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "agent-review-check-init-"));
  temporaryRoots.push(root);
  return root;
}

const command = {
  id: "pack-command",
  command: "pnpm",
  args: ["test"],
  timeoutSeconds: 60,
} as const;

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("AtomicCheckConfigWriter", () => {
  it("plans a multi-Pack configuration without creating files", async () => {
    const root = await temporaryRoot();
    const writer = new AtomicCheckConfigWriter();

    const result = await writer.planAll({
      repositoryRoot: root,
      packIds: ["generic-core", "test-pack"],
      commands: [command],
    });

    expect(result.files).toEqual([
      { path: ".agent-review/config.yaml", status: "created" },
      { path: ".agent-review/checks.yaml", status: "created" },
    ]);
    await expect(lstat(join(root, ".agent-review"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("creates both validated files while leaving project and policy files unchanged", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "package.json"), '{"name":"fixture"}\n', "utf8");
    await writeFile(join(root, "pom.xml"), "<project />\n", "utf8");
    await writeFile(join(root, "build.gradle"), "plugins {}\n", "utf8");
    await mkdir(join(root, ".agent-review"));
    await writeFile(
      join(root, ".agent-review", "policies.yaml"),
      'schemaVersion: "1.0"\nrules: []\n',
      "utf8",
    );
    const before = await Promise.all(
      [
        "package.json",
        "pom.xml",
        "build.gradle",
        ".agent-review/policies.yaml",
      ].map((path) => readFile(join(root, path), "utf8")),
    );

    const result = await new AtomicCheckConfigWriter().write({
      repositoryRoot: root,
      packId: "test-pack",
      commands: [command],
    });

    const evidenceDocument: unknown = parse(
      await readFile(join(root, ".agent-review", "config.yaml"), "utf8"),
    );
    const checksDocument: unknown = parse(
      await readFile(join(root, ".agent-review", "checks.yaml"), "utf8"),
    );
    expect(
      EvidenceConfigSchema.parse(evidenceDocument).evidenceCommands,
    ).toEqual([command]);
    expect(MechanicalChecksConfigSchema.parse(checksDocument)).toEqual({
      schemaVersion: "1.0",
      enabled: true,
      packs: [{ source: "builtin", id: "test-pack" }],
      overrides: [],
    });
    expect(result.files).toEqual([
      { path: ".agent-review/config.yaml", status: "created" },
      { path: ".agent-review/checks.yaml", status: "created" },
    ]);
    await expect(
      Promise.all(
        [
          "package.json",
          "pom.xml",
          "build.gradle",
          ".agent-review/policies.yaml",
        ].map((path) => readFile(join(root, path), "utf8")),
      ),
    ).resolves.toEqual(before);
  });

  it("preserves both files byte-for-byte when a command ID conflicts", async () => {
    const root = await temporaryRoot();
    const directory = join(root, ".agent-review");
    await mkdir(directory);
    const config = [
      'schemaVersion: "1.0"',
      "evidenceCommands:",
      "  - id: pack-command",
      "    command: node",
      "    args: [--version]",
      "    timeoutSeconds: 10",
      "",
    ].join("\n");
    const checks =
      'schemaVersion: "1.0"\nenabled: false\npacks: []\noverrides: []\n';
    await writeFile(join(directory, "config.yaml"), config, "utf8");
    await writeFile(join(directory, "checks.yaml"), checks, "utf8");

    await expect(
      new AtomicCheckConfigWriter().write({
        repositoryRoot: root,
        packId: "test-pack",
        commands: [command],
      }),
    ).rejects.toMatchObject({ details: { reason: "COMMAND_ID_CONFLICT" } });
    await expect(
      readFile(join(directory, "config.yaml"), "utf8"),
    ).resolves.toBe(config);
    await expect(
      readFile(join(directory, "checks.yaml"), "utf8"),
    ).resolves.toBe(checks);
  });

  it("preserves existing entries and folds an exact repeated initialization without rewriting", async () => {
    const root = await temporaryRoot();
    const directory = join(root, ".agent-review");
    await mkdir(directory);
    await writeFile(
      join(directory, "config.yaml"),
      [
        'schemaVersion: "1.0"',
        "evidenceCommands:",
        "  - id: existing-command",
        "    command: node",
        "    args: [--version]",
        "    timeoutSeconds: 10",
        "",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      join(directory, "checks.yaml"),
      [
        'schemaVersion: "1.0"',
        "enabled: false",
        "packs:",
        "  - source: builtin",
        "    id: existing-pack",
        "overrides: []",
        "",
      ].join("\n"),
      "utf8",
    );
    const writer = new AtomicCheckConfigWriter();

    const first = await writer.write({
      repositoryRoot: root,
      packId: "test-pack",
      commands: [command],
    });
    const evidenceAfterFirst = await readFile(
      join(directory, "config.yaml"),
      "utf8",
    );
    const checksAfterFirst = await readFile(
      join(directory, "checks.yaml"),
      "utf8",
    );
    const second = await writer.write({
      repositoryRoot: root,
      packId: "test-pack",
      commands: [command],
    });

    expect(first.files.map((file) => file.status)).toEqual([
      "updated",
      "updated",
    ]);
    expect(
      EvidenceConfigSchema.parse(
        parse(evidenceAfterFirst),
      ).evidenceCommands.map((entry) => entry.id),
    ).toEqual(["existing-command", "pack-command"]);
    expect(
      MechanicalChecksConfigSchema.parse(parse(checksAfterFirst)).packs,
    ).toEqual([
      { source: "builtin", id: "existing-pack" },
      { source: "builtin", id: "test-pack" },
    ]);
    expect(second.files.map((file) => file.status)).toEqual([
      "preserved",
      "preserved",
    ]);
    await expect(
      readFile(join(directory, "config.yaml"), "utf8"),
    ).resolves.toBe(evidenceAfterFirst);
    await expect(
      readFile(join(directory, "checks.yaml"), "utf8"),
    ).resolves.toBe(checksAfterFirst);
  });

  it("rejects a configuration-directory symlink without writing outside the repository", async () => {
    const root = await temporaryRoot();
    const outside = await temporaryRoot();
    await symlink(outside, join(root, ".agent-review"));

    await expect(
      new AtomicCheckConfigWriter().write({
        repositoryRoot: root,
        packId: "test-pack",
        commands: [command],
      }),
    ).rejects.toMatchObject({ code: "INVALID_REVIEW_PATH" });
    await expect(readdir(outside)).resolves.toEqual([]);
  });
});
