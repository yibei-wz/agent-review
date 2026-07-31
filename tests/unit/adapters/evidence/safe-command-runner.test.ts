import {
  access,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_EVIDENCE_OUTPUT_LIMIT_BYTES,
  SafeCommandRunner,
} from "../../../../src/adapters/evidence/safe-command-runner.js";
import { YamlEvidenceConfigLoader } from "../../../../src/adapters/evidence/yaml-evidence-config-loader.js";
import {
  EvidenceCommandSchema,
  type EvidenceCommand,
} from "../../../../src/protocol/index.js";

const temporaryRoots: string[] = [];
const HUGE_SECRET_LENGTH = 2 * 1024 * 1024;
const LONG_SECRET_PREFIX = "s".repeat(4096);

async function createRepositoryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "agent-review-evidence-"));
  temporaryRoots.push(root);
  return root;
}

async function writeEvidenceConfig(
  repositoryRoot: string,
  contents: string,
): Promise<void> {
  const configurationDirectory = join(repositoryRoot, ".agent-review");
  await mkdir(configurationDirectory, { recursive: true });
  await writeFile(
    join(configurationDirectory, "config.yaml"),
    contents,
    "utf8",
  );
}

function validConfig(extraCommandLines: readonly string[] = []): string {
  return [
    'schemaVersion: "1.0"',
    "evidenceCommands:",
    "  - id: typecheck",
    "    command: pnpm",
    '    args: ["typecheck"]',
    "    timeoutSeconds: 120",
    ...extraCommandLines,
    "",
  ].join("\n");
}

function evidenceCommand(
  overrides: Partial<
    Pick<
      EvidenceCommand,
      "args" | "command" | "id" | "reviewId" | "timeoutSeconds"
    >
  > = {},
): EvidenceCommand {
  return EvidenceCommandSchema.parse({
    reviewId: overrides.reviewId ?? "review-evidence",
    id: overrides.id ?? "test-command",
    command: overrides.command ?? process.execPath,
    args: overrides.args ?? [
      "-e",
      'process.stdout.write("evidence command passed")',
    ],
    timeoutSeconds: overrides.timeoutSeconds ?? 5,
  });
}

async function expectInvalidConfig(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toMatchObject({
    name: "InvalidEvidenceConfigError",
    code: "INVALID_EVIDENCE_CONFIG",
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("YamlEvidenceConfigLoader", () => {
  it("returns an empty strict config when .agent-review/config.yaml is absent", async () => {
    const repositoryRoot = await createRepositoryRoot();
    await writeFile(join(repositoryRoot, "config.yaml"), validConfig(), "utf8");

    await expect(
      new YamlEvidenceConfigLoader().load(repositoryRoot),
    ).resolves.toEqual({ schemaVersion: "1.0", evidenceCommands: [] });
  });

  it("loads configured executable and argument arrays", async () => {
    const repositoryRoot = await createRepositoryRoot();
    await writeEvidenceConfig(repositoryRoot, validConfig());

    await expect(
      new YamlEvidenceConfigLoader().load(repositoryRoot),
    ).resolves.toEqual({
      schemaVersion: "1.0",
      evidenceCommands: [
        {
          id: "typecheck",
          command: "pnpm",
          args: ["typecheck"],
          timeoutSeconds: 120,
        },
      ],
    });
  });

  it.each([
    {
      name: "an unknown command field",
      yaml: validConfig(["    shell: true"]),
    },
    {
      name: "an unknown root field",
      yaml: `${validConfig()}reviewerWritable: true\n`,
    },
    {
      name: "duplicate command IDs",
      yaml: validConfig([
        "  - id: typecheck",
        "    command: npm",
        '    args: ["run", "typecheck"]',
        "    timeoutSeconds: 60",
      ]),
    },
  ])("rejects $name", async ({ yaml }) => {
    const repositoryRoot = await createRepositoryRoot();
    await writeEvidenceConfig(repositoryRoot, yaml);

    await expectInvalidConfig(
      new YamlEvidenceConfigLoader().load(repositoryRoot),
    );
  });

  it("rejects a config symlink that escapes the repository", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const outsideRoot = await createRepositoryRoot();
    await writeEvidenceConfig(outsideRoot, validConfig());
    const configurationDirectory = join(repositoryRoot, ".agent-review");
    await mkdir(configurationDirectory);
    await symlink(
      join(outsideRoot, ".agent-review", "config.yaml"),
      join(configurationDirectory, "config.yaml"),
    );

    await expectInvalidConfig(
      new YamlEvidenceConfigLoader().load(repositoryRoot),
    );
  });
});

describe("SafeCommandRunner", () => {
  it("passes shell metacharacters as one literal argument", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const markerPath = join(repositoryRoot, "shell-must-not-create-this");
    const literalArgument = "; touch shell-must-not-create-this";
    const evidence = await new SafeCommandRunner().run(
      evidenceCommand({
        args: [
          "-e",
          'process.stdout.write(process.argv[1] ?? "missing argument")',
          literalArgument,
        ],
      }),
      repositoryRoot,
      new AbortController().signal,
    );

    expect(evidence.status).toBe("PASS");
    expect(evidence.stdout).toBe(literalArgument);
    await expect(access(markerPath)).rejects.toBeDefined();
  });

  it("treats a command string with shell syntax as a literal executable", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const evidence = await new SafeCommandRunner().run(
      evidenceCommand({
        command: `${process.execPath} -e`,
        args: ['process.stdout.write("shell was enabled")'],
      }),
      repositoryRoot,
      new AbortController().signal,
    );

    expect(evidence.status).toBe("ERROR");
    expect(evidence.stdout).not.toContain("shell was enabled");
  });

  it("returns TIMEOUT evidence without throwing", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const evidence = await new SafeCommandRunner().run(
      evidenceCommand({
        args: ["-e", "setTimeout(() => {}, 10_000)"],
        timeoutSeconds: 1,
      }),
      repositoryRoot,
      new AbortController().signal,
    );

    expect(evidence).toMatchObject({
      status: "TIMEOUT",
      commandId: "test-command",
      reviewId: "review-evidence",
    });
    expect(evidence.durationMs).toBeGreaterThanOrEqual(900);
  });

  it("redacts sensitive output on the timeout path before serialization", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const environmentSecret = "timeout-environment-secret";
    const evidence = await new SafeCommandRunner({
      environment: { SERVICE_TOKEN: environmentSecret },
    }).run(
      evidenceCommand({
        args: [
          "-e",
          `process.stdout.write(${JSON.stringify(environmentSecret)}); setTimeout(() => {}, 10_000);`,
        ],
        timeoutSeconds: 1,
      }),
      repositoryRoot,
      new AbortController().signal,
    );

    expect(evidence.status).toBe("TIMEOUT");
    expect(evidence.stdout).toBe("[REDACTED]");
    expect(JSON.stringify(evidence)).not.toContain(environmentSecret);
  });

  it("propagates caller cancellation and stops the child process", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const controller = new AbortController();
    const running = new SafeCommandRunner().run(
      evidenceCommand({
        args: ["-e", "setTimeout(() => {}, 10_000)"],
        timeoutSeconds: 5,
      }),
      repositoryRoot,
      controller.signal,
    );
    const timer = setTimeout(() => {
      controller.abort();
    }, 25);

    try {
      await expect(running).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      clearTimeout(timer);
    }
  });

  it("truncates bounded output and sets the explicit flag", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const outputLimit = 128;
    const evidence = await new SafeCommandRunner({
      maxOutputBytes: outputLimit,
    }).run(
      evidenceCommand({
        args: ["-e", 'process.stdout.write("x".repeat(1024))'],
      }),
      repositoryRoot,
      new AbortController().signal,
    );

    expect(DEFAULT_EVIDENCE_OUTPUT_LIMIT_BYTES).toBeGreaterThan(outputLimit);
    expect(evidence.outputTruncated).toBe(true);
    expect(
      Buffer.byteLength(evidence.stdout ?? "", "utf8"),
    ).toBeLessThanOrEqual(outputLimit);
  });

  it("redacts oversized incomplete PEM and environment secrets before storage truncation", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const environmentSecret = `environment-${"s".repeat(512)}`;
    const privateKeyBody = `private-${"k".repeat(512)}`;
    const script = [
      `process.stdout.write("-----BEGIN PRIVATE KEY-----\\n${privateKeyBody}");`,
      `process.stderr.write("${environmentSecret}");`,
    ].join("");
    const evidence = await new SafeCommandRunner({
      environment: { SERVICE_TOKEN: environmentSecret },
      maxOutputBytes: 128,
    }).run(
      evidenceCommand({ args: ["-e", script] }),
      repositoryRoot,
      new AbortController().signal,
    );

    expect(evidence.outputTruncated).toBe(true);
    expect(evidence.stdout).toBe("-----BEGIN PRIVATE KEY-----\n[REDACTED]");
    expect(evidence.stderr).toBe("[REDACTED]");
    expect(`${evidence.stdout ?? ""}${evidence.stderr ?? ""}`).not.toMatch(
      /private-|environment-|kkkk|ssss/u,
    );
  });

  it.each([{ stream: "stdout" }, { stream: "stderr" }])(
    "redacts a 2 MiB sensitive prefix after 32 KiB ordinary $stream output hits the capture limit",
    async ({ stream }) => {
      const repositoryRoot = await createRepositoryRoot();
      const ordinaryOutput = "o".repeat(32 * 1024);
      const environmentSecret = "s".repeat(HUGE_SECRET_LENGTH);
      const writer = stream === "stdout" ? "process.stdout" : "process.stderr";
      const script = `${writer}.write("o".repeat(${String(ordinaryOutput.length)})); ${writer}.write("s".repeat(${String(HUGE_SECRET_LENGTH)}));`;
      const evidence = await new SafeCommandRunner({
        environment: { SERVICE_TOKEN: environmentSecret },
      }).run(
        evidenceCommand({ args: ["-e", script] }),
        repositoryRoot,
        new AbortController().signal,
      );
      const storedOutput =
        stream === "stdout" ? evidence.stdout : evidence.stderr;
      const otherOutput =
        stream === "stdout" ? evidence.stderr : evidence.stdout;
      const serialized = JSON.stringify(evidence);

      expect(evidence.status).toBe("ERROR");
      expect(evidence.outputTruncated).toBe(true);
      expect(storedOutput).toBe(`${ordinaryOutput}[REDACTED]`);
      expect(otherOutput).not.toContain(environmentSecret);
      expect(otherOutput).not.toContain(LONG_SECRET_PREFIX);
      expect(serialized).not.toContain(environmentSecret);
      expect(serialized).not.toContain(LONG_SECRET_PREFIX);
    },
  );

  it.each([{ sensitiveStream: "stdout" }, { sensitiveStream: "stderr" }])(
    "redacts an incomplete $sensitiveStream secret when the other stream triggers maxBuffer",
    async ({ sensitiveStream }) => {
      const repositoryRoot = await createRepositoryRoot();
      const ordinaryOutput = "o".repeat(32 * 1024);
      const environmentSecret = "s".repeat(HUGE_SECRET_LENGTH);
      const initialSecretPrefixLength = 64 * 1024;
      const sensitiveWriter =
        sensitiveStream === "stdout" ? "process.stdout" : "process.stderr";
      const triggerWriter =
        sensitiveStream === "stdout" ? "process.stderr" : "process.stdout";
      const script = [
        'process.stdout.on("error", () => undefined);',
        'process.stderr.on("error", () => undefined);',
        `${sensitiveWriter}.write("o".repeat(${String(ordinaryOutput.length)}));`,
        `${sensitiveWriter}.write("s".repeat(${String(initialSecretPrefixLength)}));`,
        `${triggerWriter}.write("Authorization: Bearer " + "e".repeat(${String(HUGE_SECRET_LENGTH)}));`,
      ].join("");
      const evidence = await new SafeCommandRunner({
        environment: { SERVICE_TOKEN: environmentSecret },
      }).run(
        evidenceCommand({ args: ["-e", script] }),
        repositoryRoot,
        new AbortController().signal,
      );
      const storedSensitiveOutput =
        sensitiveStream === "stdout" ? evidence.stdout : evidence.stderr;
      const serialized = JSON.stringify(evidence);

      expect(evidence.status).toBe("ERROR");
      expect(evidence.outputTruncated).toBe(true);
      expect(storedSensitiveOutput).toBe(`${ordinaryOutput}[REDACTED]`);
      expect(evidence.summary).not.toContain(LONG_SECRET_PREFIX);
      expect(serialized).not.toContain(environmentSecret);
      expect(serialized).not.toContain(LONG_SECRET_PREFIX);
    },
  );

  it("redacts a capture-boundary secret before the 64 KiB Evidence boundary", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const ordinaryOutput = "o".repeat(60 * 1024);
    const environmentSecret = "s".repeat(HUGE_SECRET_LENGTH);
    const script = `process.stdout.write("o".repeat(${String(ordinaryOutput.length)})); process.stdout.write("s".repeat(${String(HUGE_SECRET_LENGTH)}));`;
    const evidence = await new SafeCommandRunner({
      environment: { SERVICE_TOKEN: environmentSecret },
    }).run(
      evidenceCommand({ args: ["-e", script] }),
      repositoryRoot,
      new AbortController().signal,
    );

    expect(evidence.stdout).toBe(`${ordinaryOutput}[REDACTED]`);
    expect(
      Buffer.byteLength(evidence.stdout ?? "", "utf8"),
    ).toBeLessThanOrEqual(DEFAULT_EVIDENCE_OUTPUT_LIMIT_BYTES);
    expect(JSON.stringify(evidence)).not.toContain(LONG_SECRET_PREFIX);
  });

  it("redacts a UTF-8 sensitive prefix when byte capture ends inside a code point", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const environmentSecret = "😀".repeat(600_000);
    const script =
      'process.stdout.write("x"); process.stdout.write("😀".repeat(600_000));';
    const evidence = await new SafeCommandRunner({
      environment: { SERVICE_TOKEN: environmentSecret },
    }).run(
      evidenceCommand({ args: ["-e", script] }),
      repositoryRoot,
      new AbortController().signal,
    );

    expect(evidence.status).toBe("ERROR");
    expect(evidence.stdout).toBe("x[REDACTED]");
    expect(evidence.stdout).not.toContain("�");
    expect(JSON.stringify(evidence)).not.toContain("😀".repeat(1024));
  });

  it("preserves ordinary periods when the repository root is relative", async () => {
    const output = "src/a.ts: error TS2322.";
    const evidence = await new SafeCommandRunner().run(
      evidenceCommand({
        args: ["-e", `process.stdout.write(${JSON.stringify(output)})`],
      }),
      ".",
      new AbortController().signal,
    );

    expect(evidence.status).toBe("PASS");
    expect(evidence.stdout).toBe(output);
  });

  it("truncates only at a valid UTF-8 boundary within the combined byte limit", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const evidence = await new SafeCommandRunner({
      maxOutputBytes: 1,
    }).run(
      evidenceCommand({
        args: ["-e", 'process.stdout.write("😀"); process.stderr.write("x");'],
      }),
      repositoryRoot,
      new AbortController().signal,
    );

    expect(evidence.outputTruncated).toBe(true);
    expect(
      Buffer.byteLength(evidence.stdout ?? "", "utf8") +
        Buffer.byteLength(evidence.stderr ?? "", "utf8"),
    ).toBeLessThanOrEqual(1);
    expect(evidence.stdout).not.toContain("�");
  });

  it("preserves streams separately while redacting secrets and repository paths", async () => {
    const repositoryRoot = await createRepositoryRoot();
    const environmentSecret = "runner-environment-secret";
    const script = [
      `process.stdout.write("Authorization: Bearer stdout-secret ${environmentSecret}");`,
      `process.stderr.write("cwd=${repositoryRoot}");`,
      "process.exitCode = 2;",
    ].join("");
    const evidence = await new SafeCommandRunner({
      environment: { SERVICE_TOKEN: environmentSecret },
    }).run(
      evidenceCommand({ args: ["-e", script] }),
      repositoryRoot,
      new AbortController().signal,
    );

    expect(evidence).toMatchObject({
      status: "FAIL",
      exitCode: 2,
      outputTruncated: false,
      stdout: "Authorization: Bearer [REDACTED] [REDACTED]",
      stderr: "cwd=[REPOSITORY]",
    });
    expect(JSON.stringify(evidence)).not.toContain(environmentSecret);
  });
});
