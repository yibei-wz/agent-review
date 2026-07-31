import { writeFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

interface PackedInstallArgumentsOptions {
  readonly storeDirectory: string;
  readonly tarball: string;
}

interface TestCommandLauncherOptions {
  readonly executable: string;
  readonly launcher: string;
}

function validateAbsolutePath(path: string, label: string): void {
  if (!isAbsolute(path) || path.includes("\0")) {
    throw new Error(`${label} must be an absolute path.`);
  }
}

function nodeLauncherSource(executable: string): string {
  return [
    "#!/usr/bin/env node",
    'import { spawn } from "node:child_process";',
    "",
    `const executable = ${JSON.stringify(executable)};`,
    "const child = spawn(executable, process.argv.slice(2), {",
    '  stdio: "inherit",',
    "  shell: false,",
    "});",
    'const forwardedSignals = ["SIGHUP", "SIGINT", "SIGTERM"];',
    "const signalHandlers = new Map(",
    "  forwardedSignals.map((signal) => [",
    "    signal,",
    "    () => {",
    "      child.kill(signal);",
    "    },",
    "  ]),",
    ");",
    "for (const [signal, handler] of signalHandlers) {",
    "  process.once(signal, handler);",
    "}",
    "const removeSignalHandlers = () => {",
    "  for (const [signal, handler] of signalHandlers) {",
    "    process.removeListener(signal, handler);",
    "  }",
    "};",
    "let settled = false;",
    'child.once("error", () => {',
    "  if (settled) return;",
    "  settled = true;",
    "  removeSignalHandlers();",
    '  process.stderr.write("Failed to launch the configured test command.\\n");',
    "  process.exitCode = 1;",
    "});",
    'child.once("close", (code, signal) => {',
    "  if (settled) return;",
    "  settled = true;",
    "  removeSignalHandlers();",
    "  if (signal !== null) {",
    "    process.kill(process.pid, signal);",
    "    return;",
    "  }",
    "  process.exitCode = code ?? 1;",
    "});",
    "",
  ].join("\n");
}

export async function createTestCommandLauncher(
  options: TestCommandLauncherOptions,
): Promise<void> {
  validateAbsolutePath(options.executable, "Test command executable");
  validateAbsolutePath(options.launcher, "Test command launcher");
  if (options.executable === options.launcher) {
    throw new Error("Test command launcher must not replace its executable.");
  }
  await writeFile(options.launcher, nodeLauncherSource(options.executable), {
    encoding: "utf8",
    flag: "wx",
    mode: 0o700,
  });
}

export function createPackedInstallArguments(
  options: PackedInstallArgumentsOptions,
): readonly string[] {
  return [
    "add",
    "--prefer-offline",
    "--ignore-scripts",
    "--store-dir",
    options.storeDirectory,
    options.tarball,
  ];
}
