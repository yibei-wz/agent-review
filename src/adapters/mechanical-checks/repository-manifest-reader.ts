import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";

import { parse } from "yaml";
import { z } from "zod";

import type {
  RepositoryManifestFacts,
  RepositoryManifestKind,
  RepositoryManifestReader,
} from "../../application/ports.js";
import { MechanicalRepositoryPathSchema } from "../../protocol/index.js";

const MAX_MANIFEST_BYTES = 1024 * 1024;
const StringMapSchema = z.record(z.string(), z.string());
const PackageJsonSchema = z.object({
  scripts: StringMapSchema.optional(),
  dependencies: StringMapSchema.optional(),
  devDependencies: StringMapSchema.optional(),
  peerDependencies: StringMapSchema.optional(),
  optionalDependencies: StringMapSchema.optional(),
});
const TsConfigSchema = z.object({
  compilerOptions: z.record(z.string(), z.unknown()).optional(),
  files: z.array(z.string()).optional(),
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
  references: z.array(z.object({ path: z.string() })).optional(),
});

export class InvalidRepositoryManifestError extends Error {
  public readonly reason: string;

  public constructor(reason: string) {
    super("The repository manifest is invalid or unsafe.");
    this.name = "InvalidRepositoryManifestError";
    this.reason = reason;
  }
}

export class CandidateConfigParseError extends Error {
  public readonly reason: "INVALID_BYTES" | "INVALID_UTF8" | "INVALID_YAML";

  public constructor(
    reason: "INVALID_BYTES" | "INVALID_UTF8" | "INVALID_YAML",
  ) {
    super("The candidate configuration document could not be parsed safely.");
    this.name = "CandidateConfigParseError";
    this.reason = reason;
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isContainedPath(repositoryRoot: string, candidate: string): boolean {
  const repositoryRelativePath = relative(repositoryRoot, candidate);
  return (
    repositoryRelativePath.length > 0 &&
    !isAbsolute(repositoryRelativePath) &&
    repositoryRelativePath !== ".." &&
    !repositoryRelativePath.startsWith(`..${sep}`)
  );
}

async function canonicalRepositoryRoot(path: string): Promise<string> {
  try {
    const canonicalPath = await realpath(path);
    const metadata = await stat(canonicalPath);
    if (!metadata.isDirectory()) {
      throw new InvalidRepositoryManifestError("INVALID_REPOSITORY_ROOT");
    }
    return canonicalPath;
  } catch (error) {
    if (error instanceof InvalidRepositoryManifestError) {
      throw error;
    }
    throw new InvalidRepositoryManifestError("INVALID_REPOSITORY_ROOT");
  }
}

async function canonicalManifestPath(
  repositoryRoot: string,
  manifestPath: string,
): Promise<string> {
  try {
    const lexicalPath = join(repositoryRoot, ...manifestPath.split("/"));
    await lstat(lexicalPath);
    const canonicalPath = await realpath(lexicalPath);
    const metadata = await stat(canonicalPath);
    if (!isContainedPath(repositoryRoot, canonicalPath)) {
      throw new InvalidRepositoryManifestError("MANIFEST_PATH_ESCAPE");
    }
    if (!metadata.isFile()) {
      throw new InvalidRepositoryManifestError("MANIFEST_NOT_FILE");
    }
    return canonicalPath;
  } catch (error) {
    if (error instanceof InvalidRepositoryManifestError) {
      throw error;
    }
    throw new InvalidRepositoryManifestError("UNREADABLE_MANIFEST");
  }
}

function decodeUtf8(contents: Uint8Array): string {
  if (contents.byteLength > MAX_MANIFEST_BYTES) {
    throw new InvalidRepositoryManifestError("MANIFEST_TOO_LARGE");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(contents);
  } catch {
    throw new InvalidRepositoryManifestError("INVALID_UTF8");
  }
}

function parseJson(source: string): unknown {
  try {
    const document: unknown = JSON.parse(source);
    return document;
  } catch {
    throw new InvalidRepositoryManifestError("MALFORMED_JSON");
  }
}

function manifestKind(manifestPath: string): RepositoryManifestKind {
  const name = basename(manifestPath);
  if (name === "package.json") {
    return "package-json";
  }
  if (/^tsconfig(?:\.[A-Za-z0-9._-]+)?\.json$/u.test(name)) {
    return "tsconfig-json";
  }
  if (name === "pom.xml") {
    return "maven-pom";
  }
  if (name === "build.gradle" || name === "build.gradle.kts") {
    return "gradle-build";
  }
  if (
    /^(?:eslint\.config\.(?:js|mjs|cjs|ts|mts|cts)|\.eslintrc\.(?:js|mjs|cjs))$/u.test(
      name,
    )
  ) {
    return "javascript-config-marker";
  }
  return "file-marker";
}

function packageDeclarations(document: unknown): readonly string[] {
  const parsed = PackageJsonSchema.safeParse(document);
  if (!parsed.success) {
    throw new InvalidRepositoryManifestError("INVALID_JSON_SHAPE");
  }
  const names = new Set<string>(Object.keys(parsed.data.scripts ?? {}));
  for (const dependencies of [
    parsed.data.dependencies,
    parsed.data.devDependencies,
    parsed.data.peerDependencies,
    parsed.data.optionalDependencies,
  ]) {
    for (const name of Object.keys(dependencies ?? {})) {
      names.add(name);
    }
  }
  return Object.freeze([...names].sort(compareText));
}

function tsConfigDeclarations(document: unknown): readonly string[] {
  const parsed = TsConfigSchema.safeParse(document);
  if (!parsed.success) {
    throw new InvalidRepositoryManifestError("INVALID_JSON_SHAPE");
  }
  return Object.freeze([]);
}

function textDeclarations(
  source: string,
  kind: "gradle-build" | "maven-pom",
): readonly string[] {
  const declarations = new Set<string>();
  const withoutComments =
    kind === "maven-pom"
      ? source.replaceAll(/<!--[\s\S]*?-->/gu, "")
      : source
          .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
          .replaceAll(/\/\/.*$/gmu, "");
  const lower = withoutComments.toLowerCase();
  const mavenArtifacts = (): ReadonlySet<string> => {
    const artifacts = new Set<string>();
    for (const block of lower.matchAll(
      /<(?:plugin|dependency)>[\s\S]*?<\/\s*(?:plugin|dependency)>/gu,
    )) {
      const artifact = /<artifactid>\s*([^<]+?)\s*<\/artifactid>/u.exec(
        block[0],
      )?.[1];
      if (artifact !== undefined) {
        artifacts.add(artifact.trim());
      }
    }
    return artifacts;
  };
  const gradleLines = lower.split(/\r?\n/u).map((line) => line.trim());
  const gradleDeclares = (name: string): boolean =>
    gradleLines.some((line) => {
      if (line === name || line.startsWith(`${name} {`)) {
        return true;
      }
      if (/^apply\s+plugin\s*:/u.test(line)) {
        return line.includes(name);
      }
      if (/^id\s*(?:\(|\s)/u.test(line)) {
        return line.includes(name);
      }
      return (
        /^(?:api|classpath|compileonly|implementation|runtimeonly|testimplementation)\s*\(/u.test(
          line,
        ) && line.includes(name)
      );
    });
  const artifacts = kind === "maven-pom" ? mavenArtifacts() : new Set<string>();
  const declares = (name: string): boolean => {
    if (kind === "gradle-build") {
      return gradleDeclares(name);
    }
    switch (name) {
      case "checkstyle":
        return [...artifacts].some(
          (artifact) =>
            artifact === "checkstyle" || artifact === "maven-checkstyle-plugin",
        );
      case "pmd":
        return [...artifacts].some(
          (artifact) =>
            artifact === "maven-pmd-plugin" || artifact.startsWith("pmd-"),
        );
      case "spotbugs":
        return [...artifacts].some(
          (artifact) =>
            artifact === "spotbugs" || artifact.startsWith("spotbugs-"),
        );
      case "archunit":
        return [...artifacts].some(
          (artifact) =>
            artifact === "archunit" || artifact.startsWith("archunit-"),
        );
      default:
        return false;
    }
  };
  if (declares("checkstyle")) {
    declarations.add("checkstyle");
  }
  if (declares("pmd")) {
    declarations.add("pmd");
  }
  if (declares("spotbugs")) {
    declarations.add("spotbugs");
  }
  if (declares("archunit")) {
    declarations.add("archunit");
  }
  return Object.freeze([...declarations].sort(compareText));
}

export class FileSystemRepositoryManifestReader implements RepositoryManifestReader {
  public async readFacts(
    repositoryRoot: string,
    manifestPath: string,
  ): Promise<RepositoryManifestFacts> {
    if (!MechanicalRepositoryPathSchema.safeParse(manifestPath).success) {
      throw new InvalidRepositoryManifestError("INVALID_MANIFEST_PATH");
    }
    const canonicalRoot = await canonicalRepositoryRoot(repositoryRoot);
    const canonicalPath = await canonicalManifestPath(
      canonicalRoot,
      manifestPath,
    );
    const kind = manifestKind(manifestPath);
    if (kind === "javascript-config-marker" || kind === "file-marker") {
      return Object.freeze({
        path: manifestPath,
        kind,
        declarations: Object.freeze([]),
      });
    }

    let contents: Uint8Array;
    try {
      contents = await readFile(canonicalPath);
    } catch {
      throw new InvalidRepositoryManifestError("UNREADABLE_MANIFEST");
    }
    const source = decodeUtf8(contents);
    const declarations =
      kind === "package-json"
        ? packageDeclarations(parseJson(source))
        : kind === "tsconfig-json"
          ? tsConfigDeclarations(parseJson(source))
          : textDeclarations(source, kind);
    return Object.freeze({ path: manifestPath, kind, declarations });
  }
}

export class YamlCandidateConfigDocumentParser {
  public async parse(contents: unknown): Promise<unknown> {
    await Promise.resolve();
    if (!(contents instanceof Uint8Array)) {
      throw new CandidateConfigParseError("INVALID_BYTES");
    }
    let source: string;
    try {
      source = new TextDecoder("utf-8", { fatal: true }).decode(contents);
    } catch {
      throw new CandidateConfigParseError("INVALID_UTF8");
    }
    try {
      const document: unknown = parse(source);
      return document;
    } catch {
      throw new CandidateConfigParseError("INVALID_YAML");
    }
  }
}
