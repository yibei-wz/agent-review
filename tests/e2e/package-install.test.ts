import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createPackedInstallArguments } from "../helpers/packed-install-test-runtime.js";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const temporaryDirectories: string[] = [];
const INSTALL_SENTINEL_ENV = "AGENT_REVIEW_PACKED_INSTALL_SENTINEL";

const DoctorResultSchema = z.object({
  checks: z.array(
    z.object({
      id: z.string().min(1),
      ok: z.boolean(),
    }),
  ),
});
const PackListSchema = z.object({
  packs: z.array(z.object({ packId: z.string().min(1) })),
});
const PackExplanationSchema = z.object({
  resolved: z.object({
    checkId: z.string().min(1),
    provenance: z.object({
      winningSource: z.object({ source: z.literal("BUILTIN") }),
    }),
  }),
});
const SetupResultSchema = z.object({
  activation: z.literal("PENDING_TRUSTED_BASELINE"),
  applied: z.literal(true),
  selectedPacks: z.array(z.string()),
});
const InstalledPackageMetadataSchema = z.object({
  name: z.literal("@yibei-wz/agent-review"),
  license: z.literal("Apache-2.0"),
  publishConfig: z.object({
    access: z.literal("public"),
  }),
});

function includePackageSource(source: string): boolean {
  const repositoryPath = relative(REPOSITORY_ROOT, source);
  if (repositoryPath.length === 0) {
    return true;
  }
  const topLevel = repositoryPath.split(sep)[0] ?? "";
  return (
    !new Set([".agent-review", ".git", "coverage", "dist", "node_modules"]).has(
      topLevel,
    ) && !repositoryPath.endsWith(".tgz")
  );
}

async function createTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

describe("packed install test boundary", () => {
  it("allows registry fallback while keeping scripts disabled and the store isolated", () => {
    const arguments_ = createPackedInstallArguments({
      storeDirectory: "/isolated-store",
      tarball: "/package/agent-review.tgz",
    });

    expect(arguments_).toEqual([
      "add",
      "--prefer-offline",
      "--ignore-scripts",
      "--store-dir",
      "/isolated-store",
      "/package/agent-review.tgz",
    ]);
    expect(arguments_).not.toContain("--offline");
  });
});

describe("packed agent-review package", () => {
  it(
    "installs from a clean package source and runs without CRG",
    { timeout: 120_000 },
    async () => {
      const root = await createTemporaryDirectory("agent-review-package-");
      const packageSource = join(root, "package-source");
      const consumer = join(root, "consumer");
      const storeDirectory = join(root, "pnpm-store");
      const tarball = join(root, "agent-review.tgz");
      const installSentinel = join(root, "install-script-ran");
      await cp(REPOSITORY_ROOT, packageSource, {
        filter: includePackageSource,
        recursive: true,
      });
      await symlink(
        join(REPOSITORY_ROOT, "node_modules"),
        join(packageSource, "node_modules"),
        "dir",
      );
      await mkdir(consumer);
      await mkdir(storeDirectory);
      await writeFile(
        join(consumer, "package.json"),
        '{"name":"agent-review-package-consumer","private":true,"packageManager":"pnpm@10.34.5"}\n',
        "utf8",
      );
      expect(await readdir(consumer)).toEqual(["package.json"]);
      expect(await readdir(storeDirectory)).toEqual([]);

      const packageJsonPath = join(packageSource, "package.json");
      const packageJsonDocument: unknown = JSON.parse(
        await readFile(packageJsonPath, "utf8"),
      );
      const PackageJsonSchema = z.looseObject({
        scripts: z.record(z.string(), z.string()).optional(),
      });
      const packageJson = PackageJsonSchema.parse(packageJsonDocument);
      await writeFile(
        packageJsonPath,
        `${JSON.stringify(
          {
            ...packageJson,
            scripts: {
              ...packageJson.scripts,
              install: `node -e "const fs=require('node:fs');const target=process.env.${INSTALL_SENTINEL_ENV};if(typeof target!=='string')process.exit(2);fs.writeFileSync(target,'executed')"`,
            },
          },
          null,
          2,
        )}\n`,
        "utf8",
      );

      await execa("pnpm", ["pack", "--out", tarball], {
        cwd: packageSource,
        shell: false,
      });
      const packagedFiles = (
        await execa("tar", ["-tzf", tarball], { shell: false })
      ).stdout.split("\n");
      expect(
        packagedFiles
          .filter((path) => /^package\/packs\/[^/]+\.yaml$/u.test(path))
          .toSorted(),
      ).toEqual([
        "package/packs/command-templates.yaml",
        "package/packs/generic-core.yaml",
        "package/packs/java-core.yaml",
        "package/packs/typescript-core.yaml",
      ]);
      expect(packagedFiles).toEqual(
        expect.arrayContaining([
          "package/.agents/skills/review-current-changes/SKILL.md",
          "package/.codex/agents/product-correctness-reviewer.toml",
          "package/LICENSE",
          "package/README.md",
          "package/docs/mechanical-check-packs.md",
          "package/docs/protocol.md",
          "package/docs/security.md",
          "package/schemas/check-pack.schema.json",
          "package/schemas/checks-config.schema.json",
          "package/schemas/mechanical-check.schema.json",
          "package/schemas/review-bundle-v1.1.schema.json",
          "package/schemas/review-report-v1.1.schema.json",
          "package/schemas/role-context-v1.1.schema.json",
        ]),
      );
      await execa(
        "pnpm",
        createPackedInstallArguments({
          storeDirectory,
          tarball,
        }),
        {
          cwd: consumer,
          env: { ...process.env, [INSTALL_SENTINEL_ENV]: installSentinel },
          shell: false,
        },
      );
      await expect(access(installSentinel)).rejects.toMatchObject({
        code: "ENOENT",
      });
      const installedPackageRoot = join(
        consumer,
        "node_modules",
        "@yibei-wz",
        "agent-review",
      );
      const installedPackageMetadataDocument: unknown = JSON.parse(
        await readFile(join(installedPackageRoot, "package.json"), "utf8"),
      );
      expect(
        InstalledPackageMetadataSchema.parse(installedPackageMetadataDocument),
      ).toEqual({
        name: "@yibei-wz/agent-review",
        license: "Apache-2.0",
        publishConfig: { access: "public" },
      });
      expect(
        await readFile(join(installedPackageRoot, "LICENSE"), "utf8"),
      ).toContain("Apache License\n                           Version 2.0");
      expect(
        await readFile(join(installedPackageRoot, "README.md"), "utf8"),
      ).toContain("Agent Review");

      const executable = join(consumer, "node_modules", ".bin", "agent-review");
      const commandEnvironment = {
        ...process.env,
        PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
      };
      const help = await execa(executable, ["--help"], {
        cwd: consumer,
        env: commandEnvironment,
        reject: false,
        shell: false,
      });
      expect(help.exitCode, help.shortMessage).toBe(0);
      expect(help.stderr).toBe("");
      expect(help.stdout).toContain(
        "Local-first, evidence-bounded agent review",
      );

      const doctor = await execa(executable, ["doctor", "--json"], {
        cwd: consumer,
        env: commandEnvironment,
        reject: false,
        shell: false,
      });
      expect(doctor.exitCode, doctor.shortMessage).toBe(0);
      expect(doctor.stderr).toBe("");
      const doctorDocument: unknown = JSON.parse(doctor.stdout);
      const doctorResult = DoctorResultSchema.parse(doctorDocument);
      expect(doctorResult.checks).toContainEqual({
        id: "crg-installed",
        ok: false,
      });
      expect(doctorResult.checks).toContainEqual({ id: "crg-mcp", ok: false });

      const repository = join(root, "mechanical-consumer");
      await mkdir(join(repository, "src", "main", "java", "example"), {
        recursive: true,
      });
      await writeFile(
        join(repository, "src", "main", "java", "example", "Example.java"),
        "package example; public final class Example {}\n",
        "utf8",
      );
      await writeFile(
        join(repository, "pom.xml"),
        "<project><modelVersion>4.0.0</modelVersion></project>\n",
        "utf8",
      );
      for (const args of [
        ["init", "--quiet", "--initial-branch=main"],
        ["config", "user.email", "agent-review@example.invalid"],
        ["config", "user.name", "Agent Review Package Fixture"],
        ["add", "--all"],
        ["commit", "--quiet", "--message", "baseline"],
      ]) {
        await execa("git", args, { cwd: repository, shell: false });
      }

      const list = await execa(
        executable,
        ["--repository", repository, "--json", "checks", "list"],
        {
          cwd: repository,
          env: commandEnvironment,
          reject: false,
          shell: false,
        },
      );
      expect(list.exitCode, list.shortMessage).toBe(0);
      const listedPacks = PackListSchema.parse(JSON.parse(list.stdout));
      expect(listedPacks.packs.map((pack) => pack.packId)).toEqual([
        "generic-core",
        "java-core",
        "typescript-core",
      ]);

      const setup = await execa(
        executable,
        ["--repository", repository, "--json", "setup", "--yes"],
        {
          cwd: repository,
          env: commandEnvironment,
          reject: false,
          shell: false,
        },
      );
      expect(setup.exitCode, setup.shortMessage).toBe(0);
      expect(SetupResultSchema.parse(JSON.parse(setup.stdout))).toMatchObject({
        activation: "PENDING_TRUSTED_BASELINE",
        applied: true,
        selectedPacks: ["generic-core", "java-core"],
      });
      await expect(
        readFile(
          join(
            repository,
            ".agents",
            "skills",
            "review-current-changes",
            "SKILL.md",
          ),
          "utf8",
        ),
      ).resolves.toContain("Review Current Changes");
      await expect(
        readFile(join(repository, ".codex", "config.toml"), "utf8"),
      ).resolves.toContain('command = "agent-review"');
      const additionalPack = await execa(
        executable,
        [
          "--repository",
          repository,
          "--json",
          "init",
          "--check-pack",
          "typescript-core",
        ],
        {
          cwd: repository,
          env: commandEnvironment,
          reject: false,
          shell: false,
        },
      );
      expect(additionalPack.exitCode, additionalPack.shortMessage).toBe(0);
      await execa("git", ["add", "--all"], {
        cwd: repository,
        shell: false,
      });
      await execa(
        "git",
        ["commit", "--quiet", "--message", "trust packaged Java Pack"],
        { cwd: repository, shell: false },
      );
      await writeFile(
        join(repository, "src", "main", "java", "example", "Example.java"),
        "package example; public final class Example { int value = 1; }\n",
        "utf8",
      );
      for (const checkId of [
        "generic-diff-check",
        "typescript-typecheck",
        "java-checkstyle",
      ]) {
        const explained = await execa(
          executable,
          ["--repository", repository, "--json", "checks", "explain", checkId],
          {
            cwd: repository,
            env: commandEnvironment,
            reject: false,
            shell: false,
          },
        );
        expect(explained.exitCode, explained.shortMessage).toBe(0);
        const explanationDocument: unknown = JSON.parse(explained.stdout);
        const explanation = PackExplanationSchema.parse(explanationDocument);
        expect(explanation.resolved.checkId).toBe(checkId);
        expect(explanation.resolved.provenance.winningSource.source).toBe(
          "BUILTIN",
        );
      }
    },
  );
});
