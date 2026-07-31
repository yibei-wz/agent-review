import { access, readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CODEX_DIRECTORY = join(REPOSITORY_ROOT, ".codex");
const AGENT_DIRECTORY = join(CODEX_DIRECTORY, "agents");
const REVIEW_SKILL_PATH = join(
  REPOSITORY_ROOT,
  ".agents",
  "skills",
  "review-current-changes",
  "SKILL.md",
);
const README_PATH = join(REPOSITORY_ROOT, "README.md");
const MECHANICAL_GUIDE_PATH = join(
  REPOSITORY_ROOT,
  "docs",
  "mechanical-check-packs.md",
);
const PROTOCOL_PATH = join(REPOSITORY_ROOT, "docs", "protocol.md");
const SECURITY_PATH = join(REPOSITORY_ROOT, "docs", "security.md");
const CODEX_README_PATH = join(
  REPOSITORY_ROOT,
  "integrations",
  "codex",
  "README.md",
);

const ReviewerAssetSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().min(1),
    model_reasoning_effort: z.literal("high"),
    sandbox_mode: z.literal("read-only"),
    developer_instructions: z.string().trim().min(1),
    mcp_servers: z
      .strictObject({
        agent_review: z
          .strictObject({
            enabled: z.boolean().optional(),
            enabled_tools: z.array(z.string()).readonly().optional(),
          })
          .readonly(),
      })
      .readonly(),
  })
  .readonly();

const CodexConfigSchema = z
  .object({
    agents: z
      .object({ max_concurrent_threads_per_session: z.literal(4) })
      .readonly(),
    mcp_servers: z
      .strictObject({
        agent_review: z
          .strictObject({
            command: z.literal("node"),
            args: z.tuple([
              z.literal("dist/cli/program.js"),
              z.literal("--repository"),
              z.literal("."),
              z.literal("mcp"),
            ]),
            startup_timeout_sec: z.literal(20),
            tool_timeout_sec: z.literal(120),
            enabled: z.literal(true),
            enabled_tools: z.array(z.string()).readonly(),
          })
          .readonly(),
      })
      .readonly(),
  })
  .strict()
  .readonly();

const PRODUCT_REVIEWERS = {
  "product-correctness-reviewer.toml": "correctness",
  "product-security-reviewer.toml": "security",
  "product-architecture-reviewer.toml": "architecture",
  "product-test-reviewer.toml": "test",
} as const;

const PUBLIC_REVIEWER_FILE_NAMES = [
  "product-architecture-reviewer.toml",
  "product-correctness-reviewer.toml",
  "product-security-reviewer.toml",
  "product-test-reviewer.toml",
] as const;

const PublicReviewerFileNamesSchema = z.tuple([
  z.literal("product-architecture-reviewer.toml"),
  z.literal("product-correctness-reviewer.toml"),
  z.literal("product-security-reviewer.toml"),
  z.literal("product-test-reviewer.toml"),
]);

const PUBLICLY_EXCLUDED_PATHS = [
  "AGENTS.md",
  ".agents/skills/implement-agent-review/SKILL.md",
  ".codex/agents/ts-safety-reviewer.toml",
  ".codex/agents/architecture-reviewer.toml",
  ".codex/agents/test-reviewer.toml",
  "docs/AGENT_REVIEW_V1_IMPLEMENTATION_PLAN.md",
  "docs/AGENT_REVIEW_MECHANICAL_CHECKS_IMPLEMENTATION_PLAN.md",
  "docs/public-release-checklist.md",
] as const;

const MCP_TOOLS = [
  "prepare_review",
  "get_review_bundle",
  "get_role_context",
  "submit_findings",
  "run_evidence_checks",
  "finalize_review",
  "get_review_report",
] as const;

const COORDINATOR_ONLY_TOOLS = [
  "submit_findings",
  "run_evidence_checks",
  "finalize_review",
] as const;

function isUnknownRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function containsKey(value: unknown, target: string): boolean {
  if (Array.isArray(value)) {
    return value.some((entry) => containsKey(entry, target));
  }
  if (!isUnknownRecord(value)) {
    return false;
  }
  return Object.entries(value).some(
    ([key, entry]) => key === target || containsKey(entry, target),
  );
}

async function tomlFiles(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        return tomlFiles(path);
      }
      return entry.isFile() && entry.name.endsWith(".toml") ? [path] : [];
    }),
  );
  return nested.flat().toSorted();
}

async function reviewerFileNames(): Promise<readonly string[]> {
  const entries = await readdir(AGENT_DIRECTORY, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".toml"))
    .map((entry) => entry.name)
    .toSorted();
}

async function parseToml(path: string): Promise<unknown> {
  return parse(await readFile(path, "utf8"));
}

async function reviewerAsset(fileName: string) {
  return ReviewerAssetSchema.parse(
    await parseToml(join(AGENT_DIRECTORY, fileName)),
  );
}

function requiredPosition(source: string, text: string): number {
  const position = source.indexOf(text);
  expect(position, `Missing workflow text: ${text}`).toBeGreaterThanOrEqual(0);
  return position;
}

describe("public Codex product assets", () => {
  it("accepts exactly the four public product reviewers and rejects a fifth reviewer", async () => {
    const files = await tomlFiles(CODEX_DIRECTORY);
    expect(files.length).toBeGreaterThan(0);

    for (const path of files) {
      const parsed = await parseToml(path);
      expect(isUnknownRecord(parsed), relative(REPOSITORY_ROOT, path)).toBe(
        true,
      );
      expect(
        containsKey(parsed, "model"),
        relative(REPOSITORY_ROOT, path),
      ).toBe(false);
      if (!path.startsWith(AGENT_DIRECTORY)) {
        expect(
          containsKey(parsed, "model_reasoning_effort"),
          relative(REPOSITORY_ROOT, path),
        ).toBe(false);
      }
    }

    const actualReviewerFileNames = await reviewerFileNames();
    expect(
      PublicReviewerFileNamesSchema.parse(actualReviewerFileNames),
    ).toEqual(PUBLIC_REVIEWER_FILE_NAMES);
    expect(() =>
      PublicReviewerFileNamesSchema.parse(
        [...actualReviewerFileNames, "unexpected-reviewer.toml"].toSorted(),
      ),
    ).toThrow();

    const reviewerFiles = files.filter((filePath) =>
      filePath.startsWith(AGENT_DIRECTORY),
    );
    expect(reviewerFiles).toHaveLength(4);
    for (const filePath of reviewerFiles) {
      const reviewer = ReviewerAssetSchema.parse(await parseToml(filePath));
      expect(reviewer.sandbox_mode).toBe("read-only");
      expect(reviewer.developer_instructions).not.toContain(
        'sandbox_mode = "workspace-write"',
      );
    }
  });

  it("configures four concurrent reviewers without pinning a model", async () => {
    const parsed = await parseToml(join(CODEX_DIRECTORY, "config.toml"));
    const config = CodexConfigSchema.parse(parsed);

    expect(config.agents.max_concurrent_threads_per_session).toBe(4);
    expect(containsKey(parsed, "model")).toBe(false);
    expect(containsKey(parsed, "model_reasoning_effort")).toBe(false);
    expect(() =>
      CodexConfigSchema.parse({
        agents: { max_concurrent_threads_per_session: 4 },
        model_reasoning_effort: "high",
      }),
    ).toThrow();
  });

  it("excludes private development-governance assets from the public candidate", async () => {
    for (const relativePath of PUBLICLY_EXCLUDED_PATHS) {
      await expect(
        access(join(REPOSITORY_ROOT, relativePath)),
        relativePath,
      ).rejects.toThrow();
    }

    const [skill, integration] = await Promise.all([
      readFile(REVIEW_SKILL_PATH, "utf8"),
      readFile(CODEX_README_PATH, "utf8"),
    ]);
    for (const privateReference of PUBLICLY_EXCLUDED_PATHS) {
      expect(skill).not.toContain(privateReference);
      expect(integration).not.toContain(privateReference);
    }
  });

  it("enforces the Agent Review MCP capability boundary in parsed custom-agent config", async () => {
    for (const fileName of Object.keys(PRODUCT_REVIEWERS)) {
      const reviewer = await reviewerAsset(fileName);
      expect(reviewer.mcp_servers.agent_review).toEqual({
        enabled_tools: ["get_role_context"],
      });
    }

    const config = CodexConfigSchema.parse(
      await parseToml(join(CODEX_DIRECTORY, "config.toml")),
    );
    expect(config.mcp_servers.agent_review.enabled_tools).toEqual(MCP_TOOLS);
  });

  it("gives each product reviewer only its review ID and role context", async () => {
    expect(Object.keys(PRODUCT_REVIEWERS)).toHaveLength(4);
    expect(Object.values(PRODUCT_REVIEWERS).toSorted()).toEqual([
      "architecture",
      "correctness",
      "security",
      "test",
    ]);
    for (const [fileName, role] of Object.entries(PRODUCT_REVIEWERS)) {
      const reviewer = await reviewerAsset(fileName);
      const instructions = reviewer.developer_instructions;
      expect(instructions).toContain("get_role_context");
      expect(instructions).toContain("reviewId");
      expect(instructions).toContain(`role \`${role}\``);
      expect(instructions).toContain("Use only the returned role context.");
      expect(instructions).toContain(
        "Do not inspect repository files directly.",
      );
      expect(instructions).toContain(
        "Return structured findings to the coordinator",
      );
      expect(instructions).toContain("Role Context 1.1");
      expect(instructions).toContain("Mechanical Check summaries");
      expect(instructions).toContain("bounded diagnostics");
      expect(instructions).toContain("Evidence IDs");
      expect(instructions).toContain("candidate observations");
      expect(instructions).toContain("not verified Product Findings");
      expect(instructions).toContain(
        "Do not request raw Mechanical stdout or stderr.",
      );
      expect(instructions).not.toContain("repository evidence");
      for (const tool of COORDINATOR_ONLY_TOOLS) {
        expect(instructions).not.toContain(tool);
      }
    }
  });

  it("defines the isolated seven-tool product review workflow in order", async () => {
    const skill = await readFile(REVIEW_SKILL_PATH, "utf8");
    for (const fileName of PUBLIC_REVIEWER_FILE_NAMES) {
      expect(skill).toContain(`\`${fileName.replace(".toml", "")}\``);
    }
    for (const tool of MCP_TOOLS) {
      expect(skill).toContain(`\`${tool}\``);
    }

    const prepare = requiredPosition(skill, "Call `prepare_review`");
    const bundle = requiredPosition(skill, "Call `get_review_bundle`");
    const spawn = requiredPosition(
      skill,
      "Spawn four fresh read-only subagents",
    );
    const isolatedInput = requiredPosition(
      skill,
      "Give each reviewer only the `reviewId` and its assigned role",
    );
    const context = requiredPosition(skill, "call `get_role_context`");
    const wait = requiredPosition(
      skill,
      "Wait for all four reviewers to finish",
    );
    const submit = requiredPosition(
      skill,
      "Call `submit_findings` once for each role",
    );
    const evidence = requiredPosition(
      skill,
      "Optionally call `run_evidence_checks`",
    );
    const finalize = requiredPosition(skill, "Call `finalize_review`");
    const report = requiredPosition(skill, "Call `get_review_report`");

    expect([
      prepare,
      bundle,
      spawn,
      isolatedInput,
      context,
      wait,
      submit,
      evidence,
      finalize,
      report,
    ]).toEqual(
      [
        prepare,
        bundle,
        spawn,
        isolatedInput,
        context,
        wait,
        submit,
        evidence,
        finalize,
        report,
      ].toSorted((left, right) => left - right),
    );
    expect(skill.toLowerCase()).toContain("author transcript");
    expect(skill.toLowerCase()).toContain("self-assessment");
    expect(skill).toContain(
      "Never forward the Author transcript, implementation reasoning, self-assessment",
    );
    expect(skill).toContain(
      "Reviewers must not call submission, evidence, or finalization tools.",
    );
    expect(skill).toContain("configured allowlisted command IDs");
    expect(skill).toContain("Role Context 1.1");
    expect(skill).toContain("Mechanical Check diagnostics");
    expect(skill).toContain("candidate observations");
    expect(skill).toContain("must not be submitted automatically as Findings");
    expect(skill).toContain("BLOCKED_BY_MECHANICAL_CHECKS");
    expect(skill).toContain("successful finalization outcome");
    expect(skill).toContain("Advisory failures do not block");
    expect(skill).toContain("trusted execution-config provenance");
    expect(skill).toContain("candidate-config validation");
    expect(skill).toContain(
      "Continue the four Product Reviewer workflow even when Mechanical preflight blocks",
    );
    expect(skill).toContain("submit all four roles before `finalize_review`");
  });

  it("documents the trusted Mechanical configuration and protocol compatibility contracts", async () => {
    const [readme, guide, protocol] = await Promise.all([
      readFile(README_PATH, "utf8"),
      readFile(MECHANICAL_GUIDE_PATH, "utf8"),
      readFile(PROTOCOL_PATH, "utf8"),
    ]);

    expect(readme).toContain("opt-in Mechanical Check Packs");
    expect(readme).toContain("unchanged V1 workflow");
    expect(readme).toContain("candidate workspace");
    expect(readme).toContain(
      "MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE",
    );

    for (const term of [
      "| `branch`",
      "| `commit`",
      "| `working-tree`",
      "| `staged`",
      "candidate validation only",
      "never falls back to candidate configuration",
      "commit the configuration before a later Review can activate it",
      "candidate workspace",
      "no automatic installation",
      "no remote Packs",
    ]) {
      expect(guide, term).toContain(term);
    }

    expect(protocol).toContain(
      'checks-config Schema family `"1.0"` is independent',
    );
    expect(protocol).toContain(
      'public Review Bundle, Role Context, and Report family `"1.1"`',
    );
    expect(protocol).toContain(
      "Bundle 1.0 maps to the exact legacy Role Context V1 wire shape",
    );
    expect(protocol).toContain("Bundle 1.1 maps to explicit Role Context 1.1");
    expect(protocol).toContain(
      "same normalized repository path and overlapping line intervals",
    );
    expect(protocol).toContain(
      "A global Diagnostic is context only and never supports a file-level Finding by command ID alone",
    );
  });

  it("documents that controlled Mechanical execution is not a candidate-code sandbox", async () => {
    const [readme, guide, security] = await Promise.all([
      readFile(README_PATH, "utf8"),
      readFile(MECHANICAL_GUIDE_PATH, "utf8"),
      readFile(SECURITY_PATH, "utf8"),
    ]);
    const requiredSafetyTerms = [
      "candidate workspace",
      "package scripts",
      "Maven/Gradle plugins",
      "wrappers",
      "tests",
      "build hooks",
      "runtime code",
      "EvidenceCommandRunner",
      "shell: false",
      "offline flags",
      "timeout",
      "output limits",
      "cancellation",
      "redaction",
      "not an OS sandbox",
      "MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE",
    ] as const;
    for (const [name, document] of [
      ["README", readme],
      ["operator guide", guide],
      ["security guide", security],
    ] as const) {
      for (const term of requiredSafetyTerms) {
        expect(document, `${name}: ${term}`).toContain(term);
      }
    }
    expect(readme).toContain(
      "Trusted execution configuration controls Plan authority only",
    );
    expect(guide).toContain(
      "Trusted execution configuration controls Plan authority only",
    );
    expect(security).toContain(
      "trusted execution configuration does not make candidate code trusted",
    );
    expect(readme).toContain(
      "Keep Mechanical Checks disabled for untrusted code",
    );
    expect(guide).toContain(
      "keep Mechanical Checks disabled or use an externally managed container, sandbox, VM, or isolated CI Runner",
    );
    expect(security).toContain(
      "disable Mechanical Checks or run Agent Review in an externally managed container, sandbox, VM, or isolated CI Runner",
    );
    expect(security).toContain(
      "does not provide or orchestrate an in-product OS sandbox, container, VM, or isolated CI Runner",
    );
    expect(security).toContain(
      "Candidate configuration receives validation only and is never a fallback",
    );
  });

  it("keeps the Codex product workflow at four Product Reviewers and seven tools after a blocked preflight", async () => {
    const [skill, integration] = await Promise.all([
      readFile(REVIEW_SKILL_PATH, "utf8"),
      readFile(CODEX_README_PATH, "utf8"),
    ]);

    expect(Object.keys(PRODUCT_REVIEWERS)).toHaveLength(4);
    expect(MCP_TOOLS).toHaveLength(7);
    expect(integration).toContain(
      "A blocked Mechanical preflight does not end reviewer orchestration",
    );
    expect(integration).toContain(
      "all four Product Reviewers still return and submit Findings before finalization",
    );
    expect(skill).not.toContain("product-mechanical-reviewer");
    expect(integration).not.toContain("product-mechanical-reviewer");
  });
});
