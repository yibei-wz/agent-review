import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  InvalidPolicyFileError,
  YamlPolicyLoader,
} from "../../../../src/adapters/policy/yaml-policy-loader.js";

const temporaryRoots: string[] = [];

async function createRepositoryRoot(): Promise<string> {
  const repositoryRoot = await mkdtemp(join(tmpdir(), "agent-review-policy-"));
  temporaryRoots.push(repositoryRoot);
  return repositoryRoot;
}

async function writePolicyFile(
  repositoryRoot: string,
  contents: string,
): Promise<void> {
  const policyDirectory = join(repositoryRoot, ".agent-review");
  await mkdir(policyDirectory, { recursive: true });
  await writeFile(join(policyDirectory, "policies.yaml"), contents, "utf8");
}

async function loadFixture(
  name: "invalid.yaml" | "valid.yaml",
): Promise<string> {
  return readFile(resolve("fixtures", "policies", name), "utf8");
}

function validPolicyYaml(overrides: readonly string[] = []): string {
  return [
    'schemaVersion: "1.0"',
    "rules:",
    "  - id: POLICY-001",
    "    title: Protect the policy boundary",
    "    categories: [architecture]",
    "    severity: HIGH",
    "    appliesTo:",
    '      globs: ["src/**"]',
    "    invariant: External policy data is validated.",
    "    safePath: Parse policy data before using it.",
    "    requiredEvidence: [TEST]",
    ...overrides,
    "",
  ].join("\n");
}

async function expectInvalidPolicyFile(
  promise: Promise<unknown>,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidPolicyFileError);
    if (!(error instanceof InvalidPolicyFileError)) {
      throw error;
    }
    expect(error.code).toBe("INVALID_POLICY_FILE");
    return;
  }

  throw new Error("Expected INVALID_POLICY_FILE");
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

describe("YamlPolicyLoader", () => {
  it("returns an empty valid bundle when the policy file is missing", async () => {
    const repositoryRoot = await createRepositoryRoot();

    const bundle = await new YamlPolicyLoader().load(repositoryRoot);

    expect(bundle).toEqual({ schemaVersion: "1.0", rules: [] });
  });

  it("rejects a missing repository root instead of returning an empty bundle", async () => {
    const parent = await createRepositoryRoot();

    await expectInvalidPolicyFile(
      new YamlPolicyLoader().load(join(parent, "missing-repository")),
    );
  });

  it("loads the valid policy fixture", async () => {
    const repositoryRoot = await createRepositoryRoot();
    await writePolicyFile(repositoryRoot, await loadFixture("valid.yaml"));

    const bundle = await new YamlPolicyLoader().load(repositoryRoot);

    expect(bundle.rules).toHaveLength(1);
    expect(bundle.rules[0]).toMatchObject({
      id: "PAYMENT-001",
      severity: "HIGH",
      appliesTo: { globs: ["src/**/payment/**"] },
    });
  });

  it("rejects the schema-invalid policy fixture", async () => {
    const repositoryRoot = await createRepositoryRoot();
    await writePolicyFile(repositoryRoot, await loadFixture("invalid.yaml"));

    await expectInvalidPolicyFile(new YamlPolicyLoader().load(repositoryRoot));
  });

  it("rejects malformed YAML syntax with INVALID_POLICY_FILE", async () => {
    const repositoryRoot = await createRepositoryRoot();
    await writePolicyFile(
      repositoryRoot,
      'schemaVersion: "1.0"\nrules:\n  - id: [unterminated\n',
    );

    await expectInvalidPolicyFile(new YamlPolicyLoader().load(repositoryRoot));
  });

  it("rejects duplicate rule IDs", async () => {
    const repositoryRoot = await createRepositoryRoot();
    await writePolicyFile(
      repositoryRoot,
      validPolicyYaml([
        "  - id: POLICY-001",
        "    title: Duplicate ID",
        "    categories: [security]",
        "    severity: CRITICAL",
        "    appliesTo:",
        '      globs: ["security/**"]',
        "    invariant: Policy identifiers are unique.",
        "    safePath: Assign a distinct policy identifier.",
        "    requiredEvidence: [POLICY]",
      ]),
    );

    await expectInvalidPolicyFile(new YamlPolicyLoader().load(repositoryRoot));
  });

  it("rejects unknown fields", async () => {
    const repositoryRoot = await createRepositoryRoot();
    await writePolicyFile(repositoryRoot, validPolicyYaml(["    extra: true"]));

    await expectInvalidPolicyFile(new YamlPolicyLoader().load(repositoryRoot));
  });

  it("rejects absolute globs", async () => {
    const repositoryRoot = await createRepositoryRoot();
    await writePolicyFile(
      repositoryRoot,
      validPolicyYaml().replace('globs: ["src/**"]', 'globs: ["/src/**"]'),
    );

    await expectInvalidPolicyFile(new YamlPolicyLoader().load(repositoryRoot));
  });

  it.each(["!/outside/**", "!C:/outside/**", "!../outside/**"])(
    "rejects negated absolute or traversal glob %s",
    async (glob) => {
      const repositoryRoot = await createRepositoryRoot();
      await writePolicyFile(
        repositoryRoot,
        validPolicyYaml().replace('globs: ["src/**"]', `globs: ["${glob}"]`),
      );

      await expectInvalidPolicyFile(
        new YamlPolicyLoader().load(repositoryRoot),
      );
    },
  );

  it.each(["invariant", "safePath"])(
    "rejects a rule without %s",
    async (missingField) => {
      const repositoryRoot = await createRepositoryRoot();
      const linePrefix = `    ${missingField}:`;
      const yaml = validPolicyYaml()
        .split("\n")
        .filter((line) => !line.startsWith(linePrefix))
        .join("\n");
      await writePolicyFile(repositoryRoot, yaml);

      await expectInvalidPolicyFile(
        new YamlPolicyLoader().load(repositoryRoot),
      );
    },
  );

  it("rejects a policy symlink that escapes the repository", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const outsideRoot = await createRepositoryRoot();
    await writePolicyFile(outsideRoot, await loadFixture("valid.yaml"));
    const policyDirectory = join(repositoryRoot, ".agent-review");
    await mkdir(policyDirectory);
    await symlink(
      join(outsideRoot, ".agent-review", "policies.yaml"),
      join(policyDirectory, "policies.yaml"),
    );

    await expectInvalidPolicyFile(new YamlPolicyLoader().load(repositoryRoot));
  });

  it("rejects a dangling policy symlink instead of returning an empty bundle", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const policyDirectory = join(repositoryRoot, ".agent-review");
    await mkdir(policyDirectory);
    await symlink(
      join(repositoryRoot, "missing-policy.yaml"),
      join(policyDirectory, "policies.yaml"),
    );

    await expectInvalidPolicyFile(new YamlPolicyLoader().load(repositoryRoot));
  });
});
