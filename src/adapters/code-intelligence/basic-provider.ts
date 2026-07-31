import type { CodeIntelligenceProvider } from "../../application/ports.js";
import {
  CodeIntelligenceSnapshotSchema,
  type ChangeSet,
  type CodeIntelligenceSnapshot,
} from "../../protocol/index.js";

const SOURCE_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".c",
  ".cc",
  ".cjs",
  ".cpp",
  ".cs",
  ".cts",
  ".cxx",
  ".go",
  ".h",
  ".hh",
  ".hpp",
  ".hxx",
  ".java",
  ".js",
  ".jsx",
  ".kt",
  ".kts",
  ".m",
  ".mjs",
  ".mm",
  ".mts",
  ".php",
  ".py",
  ".rb",
  ".rs",
  ".scala",
  ".sh",
  ".svelte",
  ".swift",
  ".ts",
  ".tsx",
  ".vue",
]);

function isSourceFile(path: string): boolean {
  const lastSlash = path.lastIndexOf("/");
  const lastDot = path.lastIndexOf(".");
  return (
    lastDot > lastSlash &&
    SOURCE_FILE_EXTENSIONS.has(path.slice(lastDot).toLowerCase())
  );
}

export class BasicCodeIntelligenceProvider implements CodeIntelligenceProvider {
  public readonly id = "basic";

  public available(
    _repositoryRoot: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    return Promise.resolve().then(() => {
      signal.throwIfAborted();
      return true;
    });
  }

  public analyze(
    changeSet: ChangeSet,
    signal: AbortSignal,
  ): Promise<CodeIntelligenceSnapshot> {
    return Promise.resolve().then(() => {
      signal.throwIfAborted();

      return CodeIntelligenceSnapshotSchema.parse({
        schemaVersion: "1.0",
        provider: this.id,
        changedSymbols: changeSet.files
          .filter((file) => isSourceFile(file.path))
          .map((file) => ({
            symbolId: `file:${file.path}`,
            name: file.path,
            kind: "file",
            location: { path: file.path },
          })),
        impactedSymbols: [],
        impactPaths: [],
        relatedTests: [],
        warnings: [
          ...changeSet.warnings,
          {
            code: "LIMITED_CODE_INTELLIGENCE",
            message:
              "Basic code intelligence reports changed files only; symbol extraction and impact analysis are unavailable.",
            details: { provider: this.id },
          },
        ],
      });
    });
  }
}
