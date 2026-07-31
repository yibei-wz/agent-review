import { realpath, readdir, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";

import type {
  RepositoryCheckDetector,
  RepositoryDetection,
  RepositoryDetectionInput,
  RepositoryManifestFacts,
  RepositoryManifestReader,
  RepositoryMarkerFact,
  RepositoryMarkerKind,
  RepositoryNativeCapabilityCandidate,
} from "../../application/ports.js";
import {
  LanguageIdentifierSchema,
  MechanicalRepositoryPathSchema,
  StableCheckIdentifierSchema,
} from "../../protocol/index.js";

const IGNORED_DIRECTORY_NAMES: ReadonlySet<string> = new Set([
  ".agent-review",
  ".git",
  "node_modules",
]);
const JAVASCRIPT_LOCKFILES: ReadonlySet<string> = new Set([
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);

export class InvalidRepositoryDetectionError extends Error {
  public readonly reason: string;

  public constructor(reason: string) {
    super("Repository detection input or filesystem state is invalid.");
    this.name = "InvalidRepositoryDetectionError";
    this.reason = reason;
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function toRepositoryPath(repositoryRoot: string, path: string): string {
  return relative(repositoryRoot, path).split(sep).join("/");
}

async function canonicalRepositoryRoot(path: string): Promise<string> {
  try {
    const canonicalPath = await realpath(path);
    const metadata = await stat(canonicalPath);
    if (!metadata.isDirectory()) {
      throw new InvalidRepositoryDetectionError("INVALID_REPOSITORY_ROOT");
    }
    return canonicalPath;
  } catch (error) {
    if (error instanceof InvalidRepositoryDetectionError) {
      throw error;
    }
    throw new InvalidRepositoryDetectionError("INVALID_REPOSITORY_ROOT");
  }
}

async function collectRepositoryFiles(
  repositoryRoot: string,
): Promise<readonly string[]> {
  const files: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      throw new InvalidRepositoryDetectionError("UNREADABLE_REPOSITORY_TREE");
    }
    entries.sort((left, right) => compareText(left.name, right.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const absolutePath = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORY_NAMES.has(entry.name)) {
          await visit(absolutePath);
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const repositoryPath = toRepositoryPath(repositoryRoot, absolutePath);
      if (!MechanicalRepositoryPathSchema.safeParse(repositoryPath).success) {
        throw new InvalidRepositoryDetectionError("INVALID_REPOSITORY_PATH");
      }
      files.push(repositoryPath);
    }
  };
  await visit(repositoryRoot);
  return Object.freeze(files.sort(compareText));
}

function markerKind(path: string): RepositoryMarkerKind | undefined {
  const name = basename(path);
  const lowerName = name.toLowerCase();
  if (name === "package.json") {
    return "package-json";
  }
  if (/^tsconfig(?:\.[A-Za-z0-9._-]+)?\.json$/u.test(name)) {
    return "tsconfig";
  }
  if (JAVASCRIPT_LOCKFILES.has(name)) {
    return "javascript-lockfile";
  }
  if (
    /^(?:eslint\.config\.(?:js|mjs|cjs|ts|mts|cts)|\.eslintrc(?:\.(?:json|yaml|yml|js|mjs|cjs))?)$/u.test(
      name,
    )
  ) {
    return "eslint-config";
  }
  if (name === "pom.xml") {
    return "maven-pom";
  }
  if (name === "build.gradle" || name === "build.gradle.kts") {
    return "gradle-build";
  }
  if (name === "mvnw") {
    return "maven-wrapper";
  }
  if (name === "gradlew") {
    return "gradle-wrapper";
  }
  if (
    lowerName === "checkstyle.xml" ||
    lowerName === "checkstyle-suppressions.xml"
  ) {
    return "checkstyle-config";
  }
  if (
    lowerName === "pmd.xml" ||
    lowerName === "pmd-ruleset.xml" ||
    lowerName === "ruleset.xml"
  ) {
    return "pmd-config";
  }
  if (
    lowerName === "spotbugs.xml" ||
    lowerName === "spotbugs-exclude.xml" ||
    lowerName === "spotbugs-include.xml" ||
    lowerName === "spotbugs-filter.xml"
  ) {
    return "spotbugs-config";
  }
  if (lowerName === "archunit.properties") {
    return "archunit-config";
  }
  return undefined;
}

function manifestPath(kind: RepositoryMarkerKind): boolean {
  return (
    kind === "package-json" ||
    kind === "tsconfig" ||
    kind === "maven-pom" ||
    kind === "gradle-build"
  );
}

function capabilityCandidate(
  capability: string,
  language: string,
  markerPaths: readonly string[],
): RepositoryNativeCapabilityCandidate | undefined {
  if (markerPaths.length === 0) {
    return undefined;
  }
  if (
    !StableCheckIdentifierSchema.safeParse(capability).success ||
    !LanguageIdentifierSchema.safeParse(language).success
  ) {
    throw new InvalidRepositoryDetectionError("INVALID_CAPABILITY_IDENTITY");
  }
  return Object.freeze({
    source: "CANDIDATE_APPLICABILITY",
    capability,
    language,
    markerPaths: Object.freeze([...new Set(markerPaths)].sort(compareText)),
  });
}

function pathsForDeclaration(
  manifests: readonly RepositoryManifestFacts[],
  declaration: string,
): readonly string[] {
  return manifests
    .filter((manifest) => manifest.declarations.includes(declaration))
    .map((manifest) => manifest.path)
    .sort(compareText);
}

function pathsForMarker(
  markers: readonly RepositoryMarkerFact[],
  kind: RepositoryMarkerKind,
): readonly string[] {
  return markers
    .filter((marker) => marker.kind === kind)
    .map((marker) => marker.path)
    .sort(compareText);
}

export class FileSystemRepositoryCheckDetector implements RepositoryCheckDetector {
  readonly #manifestReader: RepositoryManifestReader;

  public constructor(manifestReader: RepositoryManifestReader) {
    this.#manifestReader = manifestReader;
  }

  public async detect(
    input: RepositoryDetectionInput,
  ): Promise<RepositoryDetection> {
    for (const path of input.changedPaths) {
      if (!MechanicalRepositoryPathSchema.safeParse(path).success) {
        throw new InvalidRepositoryDetectionError("INVALID_CHANGED_PATH");
      }
    }
    const repositoryRoot = await canonicalRepositoryRoot(input.repositoryRoot);
    const repositoryPaths = await collectRepositoryFiles(repositoryRoot);
    const markers: RepositoryMarkerFact[] = [];
    const manifests: RepositoryManifestFacts[] = [];
    const languages = new Set<string>();

    for (const path of repositoryPaths) {
      const kind = markerKind(path);
      if (kind === undefined) {
        continue;
      }
      markers.push(
        Object.freeze({
          source: "CANDIDATE_APPLICABILITY",
          kind,
          path,
        }),
      );
      if (
        kind === "package-json" ||
        kind === "javascript-lockfile" ||
        kind === "eslint-config"
      ) {
        languages.add("javascript");
      }
      if (kind === "tsconfig") {
        languages.add("javascript");
        languages.add("typescript");
      }
      if (
        kind === "maven-pom" ||
        kind === "gradle-build" ||
        kind === "maven-wrapper" ||
        kind === "gradle-wrapper" ||
        kind === "checkstyle-config" ||
        kind === "pmd-config" ||
        kind === "spotbugs-config" ||
        kind === "archunit-config"
      ) {
        languages.add("java");
      }
      if (manifestPath(kind)) {
        manifests.push(
          await this.#manifestReader.readFacts(repositoryRoot, path),
        );
      }
    }

    markers.sort(
      (left, right) =>
        compareText(left.kind, right.kind) ||
        compareText(left.path, right.path),
    );
    const eslintLanguage = languages.has("typescript")
      ? "typescript"
      : "javascript";
    const capabilityInputs = [
      capabilityCandidate("typescript-eslint", eslintLanguage, [
        ...pathsForMarker(markers, "eslint-config"),
        ...pathsForDeclaration(manifests, "eslint"),
        ...pathsForDeclaration(manifests, "lint"),
      ]),
      capabilityCandidate(
        "typescript-test",
        eslintLanguage,
        pathsForDeclaration(manifests, "test"),
      ),
      capabilityCandidate("typescript-typecheck", "typescript", [
        ...pathsForMarker(markers, "tsconfig"),
        ...pathsForDeclaration(manifests, "typecheck"),
        ...pathsForDeclaration(manifests, "typescript"),
      ]),
      capabilityCandidate("java-checkstyle", "java", [
        ...pathsForMarker(markers, "checkstyle-config"),
        ...pathsForDeclaration(manifests, "checkstyle"),
      ]),
      capabilityCandidate("java-pmd", "java", [
        ...pathsForMarker(markers, "pmd-config"),
        ...pathsForDeclaration(manifests, "pmd"),
      ]),
      capabilityCandidate("java-spotbugs", "java", [
        ...pathsForMarker(markers, "spotbugs-config"),
        ...pathsForDeclaration(manifests, "spotbugs"),
      ]),
      capabilityCandidate("java-archunit", "java", [
        ...pathsForMarker(markers, "archunit-config"),
        ...pathsForDeclaration(manifests, "archunit"),
      ]),
      capabilityCandidate("java-test", "java", [
        ...pathsForMarker(markers, "maven-wrapper"),
        ...pathsForMarker(markers, "gradle-wrapper"),
      ]),
    ];
    const nativeCapabilities = capabilityInputs.filter(
      (candidate): candidate is RepositoryNativeCapabilityCandidate =>
        candidate !== undefined,
    );
    nativeCapabilities.sort((left, right) =>
      compareText(left.capability, right.capability),
    );

    return Object.freeze({
      source: "CANDIDATE_APPLICABILITY",
      languages: Object.freeze([...languages].sort(compareText)),
      repositoryPaths,
      markers: Object.freeze(markers),
      nativeCapabilities: Object.freeze(nativeCapabilities),
    });
  }
}
