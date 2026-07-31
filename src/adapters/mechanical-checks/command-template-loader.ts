import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { parse } from "yaml";
import { z } from "zod";

import type { CommandTemplateProvider } from "../../application/ports.js";
import { DomainError } from "../../domain/errors.js";
import {
  EvidenceCommandDefinitionSchema,
  EvidenceConfigSchema,
  type EvidenceCommandDefinition,
} from "../../protocol/index.js";

const CommandTemplateFileSchema = z.strictObject({
  schemaVersion: z.literal("1.0"),
  commands: z.array(z.unknown()),
});
const REMOTE_REFERENCE_PATTERN = /[A-Za-z][A-Za-z0-9+.-]*:\/\//u;
const SCP_REFERENCE_PATTERN = /^[^/@\s:]+@[^/\s:]+:.+/u;
const PACKAGE_MANAGERS = ["pnpm", "npm", "yarn", "bun"] as const;
type PackageManager = (typeof PACKAGE_MANAGERS)[number];
const TYPESCRIPT_SCRIPTS = ["lint", "test", "typecheck"] as const;
const GENERIC_COMMANDS: ReadonlySet<string> = new Set([
  "generic-build",
  "generic-lint",
  "generic-secret-scan",
  "generic-static-analysis",
  "generic-test",
]);

function invalidTemplates(
  reason: string,
  details: Readonly<Record<string, string>> = {},
): DomainError {
  return new DomainError(
    "INVALID_MECHANICAL_CHECK_CONFIG",
    "The packaged Mechanical Check command templates are invalid.",
    { reason, ...details },
  );
}

function decodeYaml(input: unknown): unknown {
  if (!(input instanceof Uint8Array)) {
    throw invalidTemplates("INVALID_TEMPLATE_BYTES");
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(input);
  } catch {
    throw invalidTemplates("INVALID_TEMPLATE_UTF8");
  }
  try {
    const document: unknown = parse(source);
    return document;
  } catch {
    throw invalidTemplates("INVALID_TEMPLATE_YAML");
  }
}

function executableName(command: string): string {
  return basename(command)
    .toLowerCase()
    .replace(/\.(?:bat|cmd|com|exe)$/u, "");
}

function arraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function isPackageManager(value: string): value is PackageManager {
  return PACKAGE_MANAGERS.some((manager) => manager === value);
}

function safeTypeScriptTemplate(
  template: EvidenceCommandDefinition,
  executable: PackageManager,
): boolean {
  const suffix = template.id.endsWith(`-${executable}`) ? `-${executable}` : "";
  return TYPESCRIPT_SCRIPTS.some(
    (script) =>
      template.id === `typescript-${script}${suffix}` &&
      arraysEqual(template.args, ["run", script]),
  );
}

function safeJavaTemplate(
  template: EvidenceCommandDefinition,
  executable: string,
): boolean {
  if (template.command !== `./${executable}`) {
    return false;
  }
  const allowedTasks =
    executable === "mvnw"
      ? new Set([
          "test",
          "checkstyle:checkstyle",
          "pmd:check",
          "spotbugs:check",
        ])
      : new Set(["test", "checkstyleMain", "pmdMain", "spotbugsMain"]);
  return (
    template.id.startsWith("java-") &&
    template.args[0] === "--offline" &&
    template.args.length === 2 &&
    allowedTasks.has(template.args[1] ?? "")
  );
}

function safeGenericTemplate(
  template: EvidenceCommandDefinition,
  executable: string,
): boolean {
  return (
    template.id === executable &&
    GENERIC_COMMANDS.has(executable) &&
    template.args.length === 0
  );
}

function assertSafeTemplate(template: EvidenceCommandDefinition): void {
  const executable = executableName(template.command);
  if (
    REMOTE_REFERENCE_PATTERN.test(template.command) ||
    template.args.some(
      (argument) =>
        REMOTE_REFERENCE_PATTERN.test(argument) ||
        SCP_REFERENCE_PATTERN.test(argument),
    )
  ) {
    throw invalidTemplates("FORBIDDEN_TEMPLATE_OPERATION", {
      commandId: template.id,
    });
  }
  const safe =
    (executable === "git" &&
      template.command === "git" &&
      template.id === "generic-diff-check" &&
      arraysEqual(template.args, ["diff", "--check"])) ||
    (isPackageManager(executable) &&
      template.command === executable &&
      safeTypeScriptTemplate(template, executable)) ||
    ((executable === "mvnw" || executable === "gradlew") &&
      safeJavaTemplate(template, executable)) ||
    safeGenericTemplate(template, executable) ||
    (template.id === "typescript-optional-secret-scan" &&
      template.command === "agent-review-secret-scan" &&
      template.args.length === 0);
  if (!safe) {
    throw invalidTemplates("FORBIDDEN_TEMPLATE_OPERATION", {
      commandId: template.id,
    });
  }
}

export function loadCommandTemplates(
  contents: unknown,
): readonly EvidenceCommandDefinition[] {
  const document = CommandTemplateFileSchema.safeParse(decodeYaml(contents));
  if (!document.success) {
    throw invalidTemplates("INVALID_TEMPLATE_DOCUMENT");
  }
  const templates = new Map<string, EvidenceCommandDefinition>();
  for (const input of document.data.commands) {
    const parsed = EvidenceCommandDefinitionSchema.safeParse(input);
    if (!parsed.success) {
      throw invalidTemplates("INVALID_COMMAND_TEMPLATE");
    }
    assertSafeTemplate(parsed.data);
    if (templates.has(parsed.data.id)) {
      throw invalidTemplates("DUPLICATE_COMMAND_TEMPLATE", {
        commandId: parsed.data.id,
      });
    }
    templates.set(parsed.data.id, parsed.data);
  }
  const commands = [...templates.values()].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  const config = EvidenceConfigSchema.safeParse({
    schemaVersion: "1.0",
    evidenceCommands: commands,
  });
  if (!config.success) {
    throw invalidTemplates("INVALID_MERGED_EVIDENCE_CONFIG");
  }
  return config.data.evidenceCommands;
}

export function loadPackagedCommandTemplates(): readonly EvidenceCommandDefinition[] {
  return loadCommandTemplates(
    readFileSync(
      new URL("../../../packs/command-templates.yaml", import.meta.url),
    ),
  );
}

export class StaticCommandTemplateProvider implements CommandTemplateProvider {
  readonly #templates: ReadonlyMap<string, EvidenceCommandDefinition>;

  public constructor(inputs: readonly unknown[]) {
    const templates = new Map<string, EvidenceCommandDefinition>();
    for (const input of inputs) {
      const parsed = EvidenceCommandDefinitionSchema.safeParse(input);
      if (!parsed.success) {
        throw invalidTemplates("INVALID_COMMAND_TEMPLATE");
      }
      if (templates.has(parsed.data.id)) {
        throw invalidTemplates("DUPLICATE_COMMAND_TEMPLATE", {
          commandId: parsed.data.id,
        });
      }
      templates.set(parsed.data.id, parsed.data);
    }
    const sorted = [...templates.entries()].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    this.#templates = new Map(sorted);
    Object.freeze(this);
  }

  public get(commandId: string): EvidenceCommandDefinition | undefined {
    return this.#templates.get(commandId);
  }
}

function preferredPackageManager(repositoryRoot: string): PackageManager {
  for (const [lockfile, manager] of [
    ["pnpm-lock.yaml", "pnpm"],
    ["package-lock.json", "npm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
  ] as const) {
    if (existsSync(join(repositoryRoot, lockfile))) {
      return manager;
    }
  }
  return "pnpm";
}

export class RepositoryCommandTemplateProvider implements CommandTemplateProvider {
  readonly #templates: StaticCommandTemplateProvider;
  readonly #packageManager: PackageManager;

  public constructor(inputs: readonly unknown[], repositoryRoot: string) {
    for (const input of inputs) {
      const parsed = EvidenceCommandDefinitionSchema.safeParse(input);
      if (!parsed.success) {
        throw invalidTemplates("INVALID_COMMAND_TEMPLATE");
      }
      assertSafeTemplate(parsed.data);
    }
    this.#templates = new StaticCommandTemplateProvider(inputs);
    this.#packageManager = preferredPackageManager(repositoryRoot);
    Object.freeze(this);
  }

  public get(commandId: string): EvidenceCommandDefinition | undefined {
    const selected = TYPESCRIPT_SCRIPTS.some(
      (script) => commandId === `typescript-${script}`,
    )
      ? (this.#templates.get(`${commandId}-${this.#packageManager}`) ??
        this.#templates.get(commandId))
      : this.#templates.get(commandId);
    if (selected === undefined) {
      return undefined;
    }
    return EvidenceCommandDefinitionSchema.parse({
      ...selected,
      id: commandId,
    });
  }
}
