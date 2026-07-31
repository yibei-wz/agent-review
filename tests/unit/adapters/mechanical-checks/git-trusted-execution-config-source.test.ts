import { createHash } from "node:crypto";
import {
  access,
  chmod,
  mkdir,
  readFile,
  symlink,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildTrustedExecutionConfigProvenance,
  GitTrustedExecutionConfigSource,
} from "../../../../src/adapters/mechanical-checks/git-trusted-execution-config-source.js";
import { TrustedEvidenceConfigLoaderAdapter } from "../../../../src/adapters/mechanical-checks/trusted-evidence-config-loader.js";
import { YamlCheckPackLoader } from "../../../../src/adapters/mechanical-checks/yaml-check-pack-loader.js";
import { YamlChecksConfigLoader } from "../../../../src/adapters/mechanical-checks/yaml-checks-config-loader.js";
import type {
  ReviewScopeInput,
  TrustedExecutionConfigRef,
} from "../../../../src/application/ports.js";
import { DomainError } from "../../../../src/domain/errors.js";
import {
  ChangeSetSchema,
  type ChangeScope,
} from "../../../../src/protocol/index.js";
import {
  createTempGitRepository,
  type TempGitRepository,
} from "../../../helpers/temp-git-repository.js";

const CONFIG_PATH = ".agent-review/config.yaml";
const CHECKS_PATH = ".agent-review/checks.yaml";
const PACK_PATH = ".agent-review/check-packs/team.yaml";
type ScopeKind = ChangeScope["kind"];

function evidenceConfig(commandId: string): string {
  return `schemaVersion: "1.0"\nevidenceCommands:\n  - id: ${commandId}\n    command: node\n    args: [candidate-command-that-must-not-run.js]\n    timeoutSeconds: 30\n`;
}

function checksConfig(
  mode: "advisory" | "blocking" | "off" = "advisory",
): string {
  return `schemaVersion: "1.0"\nenabled: true\npacks:\n  - source: path\n    path: ${PACK_PATH}\noverrides:\n  - checkId: team-check\n    mode: ${mode}\n${mode === "off" ? "    required: false\n" : ""}`;
}

function packConfig(
  commandId: string,
  role: "correctness" | "security",
): string {
  return `schemaVersion: "1.0"\npackId: team-pack\ndisplayName: Team Pack\npackVersion: "1"\nlanguages: [generic]\nchecks:\n  - checkId: team-check\n    displayName: Team check\n    language: generic\n    applicability:\n      scope: changed-files\n      globs: ["src/**/*"]\n    commandId: ${commandId}\n    mode: advisory\n    required: false\n    roles: [${role}]\n    parser:\n      id: generic-exit-code\n`;
}

async function writeConfiguration(
  repository: TempGitRepository,
  label: "candidate" | "trusted",
): Promise<void> {
  await repository.writeFile(CONFIG_PATH, evidenceConfig(`${label}-command`));
  await repository.writeFile(CHECKS_PATH, checksConfig());
  await repository.writeFile(
    PACK_PATH,
    packConfig(
      `${label}-command`,
      label === "trusted" ? "correctness" : "security",
    ),
  );
}

function scopeInput(
  repositoryRoot: string,
  scope: ChangeScope,
  baseCommit: string | undefined,
  headCommit: string | undefined,
): ReviewScopeInput {
  return Object.freeze({
    repositoryRoot,
    changeSet: ChangeSetSchema.parse({
      schemaVersion: "1.0",
      scope,
      ...(baseCommit === undefined ? {} : { baseCommit }),
      ...(headCommit === undefined ? {} : { headCommit }),
      workingTreeFingerprint: "sha256:test-fingerprint",
      files: [],
      warnings: [],
    }),
  });
}

function candidateScope(kind: ScopeKind, candidateCommit: string): ChangeScope {
  switch (kind) {
    case "branch":
      return { kind: "branch", baseRef: "main~1" };
    case "commit":
      return { kind: "commit", commit: candidateCommit };
    case "working-tree":
      return { kind: "working-tree" };
    case "staged":
      return { kind: "staged" };
  }
}

function utf8(contents: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(contents);
}

function expectedSha256(contents: Uint8Array): string {
  return `sha256:${createHash("sha256").update(contents).digest("hex")}`;
}

async function loadTrustedTriple(
  source: GitTrustedExecutionConfigSource,
  reference: TrustedExecutionConfigRef,
): Promise<{
  readonly commandId: string;
  readonly mode: string;
  readonly packCommandId: string;
  readonly packRoles: readonly string[];
}> {
  const signal = new AbortController().signal;
  const evidence = await new TrustedEvidenceConfigLoaderAdapter().load(
    source,
    reference,
    signal,
  );
  const checks = await new YamlChecksConfigLoader().load(
    source,
    reference,
    signal,
  );
  if (checks === undefined) {
    throw new Error("Expected trusted checks.yaml");
  }
  const localReference = checks.packs.find(
    (packReference) => packReference.source === "path",
  );
  if (localReference === undefined) {
    throw new Error("Expected a local Pack reference");
  }
  const pack = await new YamlCheckPackLoader().load(
    source,
    reference,
    localReference,
    signal,
  );
  const command = evidence.evidenceCommands[0];
  const override = checks.overrides[0];
  const check = pack.checks[0];
  if (command === undefined || override === undefined || check === undefined) {
    throw new Error("Expected complete trusted configuration fixtures");
  }
  return Object.freeze({
    commandId: command.id,
    mode: override.mode ?? "inherited",
    packCommandId: check.commandId,
    packRoles: check.roles,
  });
}

async function expectTrustedSourceError(
  promise: Promise<unknown>,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof DomainError)) {
      throw error;
    }
    expect(error.code).toBe("TRUSTED_EXECUTION_CONFIG_ERROR");
    return;
  }
  throw new Error("Expected trusted execution-config source failure");
}

describe("GitTrustedExecutionConfigSource", () => {
  it.each(["branch", "commit"] as const)(
    "loads config, checks, and team Pack from the recorded base for %s Reviews",
    async (kind) => {
      const repository = await createTempGitRepository();
      try {
        await writeConfiguration(repository, "trusted");
        await repository.writeFile("src/value.ts", "export const value = 1;\n");
        const baseCommit = await repository.commitAll("trusted baseline");

        await writeConfiguration(repository, "candidate");
        await repository.writeFile("src/value.ts", "export const value = 2;\n");
        const candidateCommit = await repository.commitAll("candidate changes");

        const scope: ChangeScope =
          kind === "branch"
            ? { kind: "branch", baseRef: "main~1" }
            : { kind: "commit", commit: candidateCommit };
        const source = new GitTrustedExecutionConfigSource();
        const resolved = await source.resolve(
          scopeInput(repository.root, scope, baseCommit, candidateCommit),
          new AbortController().signal,
        );

        expect(resolved).toMatchObject({
          commit: baseCommit,
          baselineRule: kind === "branch" ? "branch-base" : "commit-parent",
        });
        await expect(loadTrustedTriple(source, resolved)).resolves.toEqual({
          commandId: "trusted-command",
          mode: "advisory",
          packCommandId: "trusted-command",
          packRoles: ["correctness"],
        });
      } finally {
        await repository.cleanup();
      }
    },
  );

  it.each(["working-tree", "staged"] as const)(
    "loads all three layers from HEAD despite %s candidate changes",
    async (kind) => {
      const repository = await createTempGitRepository();
      try {
        await writeConfiguration(repository, "trusted");
        await repository.writeFile("src/value.ts", "export const value = 1;\n");
        const headCommit = await repository.commitAll("trusted HEAD");

        await writeConfiguration(repository, "candidate");
        if (kind === "staged") {
          await repository.git(["add", "--all"]);
        }

        const source = new GitTrustedExecutionConfigSource();
        const resolved = await source.resolve(
          scopeInput(repository.root, { kind }, headCommit, headCommit),
          new AbortController().signal,
        );

        expect(resolved).toMatchObject({
          commit: headCommit,
          baselineRule: kind === "staged" ? "staged-head" : "working-tree-head",
        });
        await expect(loadTrustedTriple(source, resolved)).resolves.toEqual({
          commandId: "trusted-command",
          mode: "advisory",
          packCommandId: "trusted-command",
          packRoles: ["correctness"],
        });
        await expect(
          readFile(join(repository.root, CONFIG_PATH), "utf8"),
        ).resolves.toContain("candidate-command");
      } finally {
        await repository.cleanup();
      }
    },
  );

  it.each(["branch", "commit", "working-tree", "staged"] as const)(
    "keeps candidate-only %s enablement disabled",
    async (kind) => {
      const repository = await createTempGitRepository();
      try {
        await repository.writeFile("README.md", "baseline\n");
        const headCommit = await repository.commitAll(
          "baseline without checks",
        );
        await writeConfiguration(repository, "candidate");
        const candidateCommit =
          kind === "branch" || kind === "commit"
            ? await repository.commitAll("candidate-only checks")
            : headCommit;
        if (kind === "staged") {
          await repository.git(["add", "--all"]);
        }

        const source = new GitTrustedExecutionConfigSource();
        const reference = await source.resolve(
          scopeInput(
            repository.root,
            candidateScope(kind, candidateCommit),
            headCommit,
            candidateCommit,
          ),
          new AbortController().signal,
        );

        await expect(
          new YamlChecksConfigLoader().load(
            source,
            reference,
            new AbortController().signal,
          ),
        ).resolves.toBeUndefined();
      } finally {
        await repository.cleanup();
      }
    },
  );

  it.each(["branch", "commit", "working-tree", "staged"] as const)(
    "does not let candidate %s removal or disablement suppress the trusted Plan inputs",
    async (kind) => {
      const repository = await createTempGitRepository();
      try {
        await writeConfiguration(repository, "trusted");
        const headCommit = await repository.commitAll("trusted enabled checks");
        await repository.writeFile(CHECKS_PATH, checksConfig("off"));
        await repository.removeFile(CONFIG_PATH);
        await repository.removeFile(PACK_PATH);
        const candidateCommit =
          kind === "branch" || kind === "commit"
            ? await repository.commitAll("candidate removes trusted checks")
            : headCommit;
        if (kind === "staged") {
          await repository.git(["add", "--all"]);
        }

        const source = new GitTrustedExecutionConfigSource();
        const reference = await source.resolve(
          scopeInput(
            repository.root,
            candidateScope(kind, candidateCommit),
            headCommit,
            candidateCommit,
          ),
          new AbortController().signal,
        );

        await expect(loadTrustedTriple(source, reference)).resolves.toEqual({
          commandId: "trusted-command",
          mode: "advisory",
          packCommandId: "trusted-command",
          packRoles: ["correctness"],
        });
      } finally {
        await repository.cleanup();
      }
    },
  );

  it.each(["branch", "commit", "working-tree", "staged"] as const)(
    "does not substitute invalid %s candidate bytes for valid trusted bytes",
    async (kind) => {
      const repository = await createTempGitRepository();
      try {
        await writeConfiguration(repository, "trusted");
        const headCommit = await repository.commitAll("valid trusted config");
        await repository.writeFile(CONFIG_PATH, "schemaVersion: [");
        await repository.writeFile(CHECKS_PATH, "schemaVersion: [");
        await repository.writeFile(PACK_PATH, "schemaVersion: [");
        const candidateCommit =
          kind === "branch" || kind === "commit"
            ? await repository.commitAll("invalid candidate config")
            : headCommit;
        if (kind === "staged") {
          await repository.git(["add", "--all"]);
        }

        const source = new GitTrustedExecutionConfigSource();
        const reference = await source.resolve(
          scopeInput(
            repository.root,
            candidateScope(kind, candidateCommit),
            headCommit,
            candidateCommit,
          ),
          new AbortController().signal,
        );

        await expect(loadTrustedTriple(source, reference)).resolves.toEqual({
          commandId: "trusted-command",
          mode: "advisory",
          packCommandId: "trusted-command",
          packRoles: ["correctness"],
        });
      } finally {
        await repository.cleanup();
      }
    },
  );

  it("distinguishes proven checks.yaml absence from invalid, unreadable, and ambiguous trusted sources", async () => {
    const repository = await createTempGitRepository();
    try {
      await repository.writeFile("README.md", "baseline\n");
      const absentCommit = await repository.commitAll("absent checks");
      const source = new GitTrustedExecutionConfigSource();
      const absentReference = await source.resolve(
        scopeInput(
          repository.root,
          { kind: "working-tree" },
          absentCommit,
          absentCommit,
        ),
        new AbortController().signal,
      );
      await expect(
        new YamlChecksConfigLoader().load(
          source,
          absentReference,
          new AbortController().signal,
        ),
      ).resolves.toBeUndefined();

      await repository.writeFile(CHECKS_PATH, "schemaVersion: [");
      const invalidCommit = await repository.commitAll("invalid checks");
      const invalidReference = await source.resolve(
        scopeInput(
          repository.root,
          { kind: "working-tree" },
          invalidCommit,
          invalidCommit,
        ),
        new AbortController().signal,
      );
      await expect(
        new YamlChecksConfigLoader().load(
          source,
          invalidReference,
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: "INVALID_MECHANICAL_CHECK_CONFIG" });

      await expectTrustedSourceError(
        source.read(
          { ...invalidReference, commit: "f".repeat(40) },
          CHECKS_PATH,
          new AbortController().signal,
        ),
      );
      await expectTrustedSourceError(
        source.resolve(
          scopeInput(
            repository.root,
            { kind: "branch", baseRef: "main" },
            undefined,
            invalidCommit,
          ),
          new AbortController().signal,
        ),
      );
    } finally {
      await repository.cleanup();
    }
  });

  it("rejects a statically committed symlink Pack without reading its target", async () => {
    const repository = await createTempGitRepository();
    try {
      await repository.writeFile(
        "outside-pack.yaml",
        packConfig("outside", "security"),
      );
      await mkdir(join(repository.root, ".agent-review", "check-packs"), {
        recursive: true,
      });
      await symlink(
        "../../outside-pack.yaml",
        join(repository.root, PACK_PATH),
      );
      const headCommit = await repository.commitAll("symlink Pack");
      const source = new GitTrustedExecutionConfigSource();
      const reference = await source.resolve(
        scopeInput(
          repository.root,
          { kind: "working-tree" },
          headCommit,
          headCommit,
        ),
        new AbortController().signal,
      );

      await expectTrustedSourceError(
        source.read(reference, PACK_PATH, new AbortController().signal),
      );
    } finally {
      await repository.cleanup();
    }
  });

  it("ignores commit replacement refs when reading a trusted base object", async () => {
    const repository = await createTempGitRepository();
    try {
      await writeConfiguration(repository, "trusted");
      const trustedCommit = await repository.commitAll("trusted replace base");
      await writeConfiguration(repository, "candidate");
      const candidateCommit = await repository.commitAll(
        "candidate replacement",
      );
      await repository.git(["replace", trustedCommit, candidateCommit]);

      const source = new GitTrustedExecutionConfigSource();
      const reference = await source.resolve(
        scopeInput(
          repository.root,
          { kind: "branch", baseRef: "main~1" },
          trustedCommit,
          candidateCommit,
        ),
        new AbortController().signal,
      );
      const contents = await source.read(
        reference,
        CONFIG_PATH,
        new AbortController().signal,
      );
      if (contents === undefined) {
        throw new Error("Expected trusted config.yaml bytes");
      }

      expect(utf8(contents)).toBe(evidenceConfig("trusted-command"));
      await expect(loadTrustedTriple(source, reference)).resolves.toMatchObject(
        {
          commandId: "trusted-command",
          packCommandId: "trusted-command",
        },
      );
    } finally {
      await repository.cleanup();
    }
  });

  it("ignores blob replacement refs when reading trusted config bytes", async () => {
    const repository = await createTempGitRepository();
    try {
      await writeConfiguration(repository, "trusted");
      const trustedCommit = await repository.commitAll("trusted blob base");
      await writeConfiguration(repository, "candidate");
      const candidateCommit = await repository.commitAll("candidate blob");
      const trustedBlob = await repository.git([
        "rev-parse",
        `${trustedCommit}:${CONFIG_PATH}`,
      ]);
      const candidateBlob = await repository.git([
        "rev-parse",
        `${candidateCommit}:${CONFIG_PATH}`,
      ]);
      await repository.git(["replace", trustedBlob, candidateBlob]);

      const source = new GitTrustedExecutionConfigSource();
      const reference = await source.resolve(
        scopeInput(
          repository.root,
          { kind: "branch", baseRef: "main~1" },
          trustedCommit,
          candidateCommit,
        ),
        new AbortController().signal,
      );
      const contents = await source.read(
        reference,
        CONFIG_PATH,
        new AbortController().signal,
      );
      if (contents === undefined) {
        throw new Error("Expected trusted config.yaml bytes");
      }

      expect(utf8(contents)).toBe(evidenceConfig("trusted-command"));
    } finally {
      await repository.cleanup();
    }
  });

  it("fails closed without invoking a promisor remote for a missing trusted blob", async () => {
    const repository = await createTempGitRepository();
    try {
      await writeConfiguration(repository, "trusted");
      const trustedCommit = await repository.commitAll("promisor baseline");
      const blobId = await repository.git([
        "rev-parse",
        `${trustedCommit}:${CHECKS_PATH}`,
      ]);
      const fetchScript = join(repository.root, ".git", "promisor-fetch.sh");
      const markerPath = join(repository.root, "promisor-fetch.marker");
      await repository.writeFile(
        ".git/promisor-fetch.sh",
        `#!/bin/sh\ntouch ${markerPath}\nexit 1\n`,
      );
      await chmod(fetchScript, 0o755);
      await repository.git(["config", "extensions.partialClone", "origin"]);
      await repository.git(["config", "remote.origin.promisor", "true"]);
      await repository.git([
        "config",
        "remote.origin.partialclonefilter",
        "blob:none",
      ]);
      await repository.git([
        "config",
        "remote.origin.url",
        `ext::${fetchScript}`,
      ]);
      await repository.git(["config", "protocol.ext.allow", "always"]);
      await unlink(
        join(
          repository.root,
          ".git",
          "objects",
          blobId.slice(0, 2),
          blobId.slice(2),
        ),
      );

      const source = new GitTrustedExecutionConfigSource();
      const reference = await source.resolve(
        scopeInput(
          repository.root,
          { kind: "working-tree" },
          trustedCommit,
          trustedCommit,
        ),
        new AbortController().signal,
      );
      await expectTrustedSourceError(
        source.read(reference, CHECKS_PATH, new AbortController().signal),
      );
      await expect(access(markerPath)).rejects.toThrow();
    } finally {
      await repository.cleanup();
    }
  });

  it("records the exact trusted commit and deterministic content hashes", async () => {
    const repository = await createTempGitRepository();
    try {
      await writeConfiguration(repository, "trusted");
      const headCommit = await repository.commitAll("trusted hashes");
      const source = new GitTrustedExecutionConfigSource();
      const reference = await source.resolve(
        scopeInput(repository.root, { kind: "staged" }, headCommit, headCommit),
        new AbortController().signal,
      );
      const signal = new AbortController().signal;
      const configBytes = await source.read(reference, CONFIG_PATH, signal);
      const checksBytes = await source.read(reference, CHECKS_PATH, signal);
      const packBytes = await source.read(reference, PACK_PATH, signal);
      if (
        configBytes === undefined ||
        checksBytes === undefined ||
        packBytes === undefined
      ) {
        throw new Error("Expected all trusted configuration bytes");
      }

      const provenance = await buildTrustedExecutionConfigProvenance(
        reference,
        [
          { path: PACK_PATH, bytes: packBytes },
          { path: CONFIG_PATH, bytes: configBytes },
          { path: CHECKS_PATH, bytes: checksBytes },
        ],
      );

      expect(provenance).toMatchObject({
        commit: headCommit,
        baselineRule: "staged-head",
      });
      expect(provenance.contentHashes.map(({ path }) => path)).toEqual(
        [CHECKS_PATH, CONFIG_PATH, PACK_PATH].sort(),
      );
      expect(
        provenance.contentHashes.every(({ contentHash }) =>
          /^sha256:[0-9a-f]{64}$/u.test(contentHash),
        ),
      ).toBe(true);
      const hashes = new Map(
        provenance.contentHashes.map(({ path, contentHash }) => [
          path,
          contentHash,
        ]),
      );
      expect(hashes.get(CONFIG_PATH)).toBe(expectedSha256(configBytes));
      expect(hashes.get(CHECKS_PATH)).toBe(expectedSha256(checksBytes));
      expect(hashes.get(PACK_PATH)).toBe(expectedSha256(packBytes));

      const changedChecksBytes = new Uint8Array(checksBytes.length + 1);
      changedChecksBytes.set(checksBytes);
      changedChecksBytes[changedChecksBytes.length - 1] = 0x0a;
      const changed = await buildTrustedExecutionConfigProvenance(reference, [
        { path: PACK_PATH, bytes: packBytes },
        { path: CONFIG_PATH, bytes: configBytes },
        { path: CHECKS_PATH, bytes: changedChecksBytes },
      ]);
      const changedHashes = new Map(
        changed.contentHashes.map(({ path, contentHash }) => [
          path,
          contentHash,
        ]),
      );
      expect(changedHashes.get(CONFIG_PATH)).toBe(hashes.get(CONFIG_PATH));
      expect(changedHashes.get(PACK_PATH)).toBe(hashes.get(PACK_PATH));
      expect(changedHashes.get(CHECKS_PATH)).not.toBe(hashes.get(CHECKS_PATH));
    } finally {
      await repository.cleanup();
    }
  });

  it("performs no checkout, project command, network read, or candidate-filesystem fallback", async () => {
    const repository = await createTempGitRepository();
    try {
      await writeConfiguration(repository, "trusted");
      await repository.writeFile(
        "candidate-command-that-must-not-run.js",
        "await import('node:fs/promises').then((fs) => fs.writeFile('executed.marker', 'bad'));\n",
      );
      const headCommit = await repository.commitAll(
        "trusted no-side-effect config",
      );
      await writeConfiguration(repository, "candidate");
      const hookPath = join(repository.root, ".git", "hooks", "post-checkout");
      await repository.writeFile(
        ".git/hooks/post-checkout",
        "#!/bin/sh\ntouch checkout.marker\n",
      );
      await chmod(hookPath, 0o755);
      const beforeHead = await repository.git(["rev-parse", "HEAD"]);
      const beforeBranch = await repository.git(["branch", "--show-current"]);

      const source = new GitTrustedExecutionConfigSource();
      const reference = await source.resolve(
        scopeInput(
          repository.root,
          { kind: "working-tree" },
          headCommit,
          headCommit,
        ),
        new AbortController().signal,
      );
      await loadTrustedTriple(source, reference);

      await expect(repository.git(["rev-parse", "HEAD"])).resolves.toBe(
        beforeHead,
      );
      await expect(repository.git(["branch", "--show-current"])).resolves.toBe(
        beforeBranch,
      );
      await expect(
        access(join(repository.root, "checkout.marker")),
      ).rejects.toThrow();
      await expect(
        access(join(repository.root, "executed.marker")),
      ).rejects.toThrow();
      await expect(
        readFile(join(repository.root, CONFIG_PATH), "utf8"),
      ).resolves.toContain("candidate-command");
    } finally {
      await repository.cleanup();
    }
  });
});
