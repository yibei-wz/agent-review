import { accessSync, constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

export function resolveExecutable(command: string): string | undefined {
  const candidates = isAbsolute(command)
    ? [command]
    : (process.env["PATH"] ?? "")
        .split(delimiter)
        .filter((directory) => directory.length > 0)
        .map((directory) => join(directory, command));

  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch (error: unknown) {
      if (!(error instanceof Error)) {
        throw error;
      }
    }
  }
  return undefined;
}
