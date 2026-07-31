import { chmod, lstat, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { z } from "zod";

import type { ReviewStore } from "../../application/ports.js";
import { DomainError } from "../../domain/errors.js";
import {
  computeSnapshotHash,
  type JsonValue,
} from "../../domain/snapshot-hash.js";
import {
  EvidenceSchema,
  FindingSchema,
  StoredReviewReportSchema,
  StoredReviewBundleSchema,
  type Evidence,
  type Finding,
  type StoredReviewBundle,
  type StoredReviewReport,
} from "../../protocol/index.js";
import {
  nodeAtomicFileOperations,
  writeTextFileAtomically,
  writeTextFilePairAtomically,
  type AtomicFileOperations,
} from "./atomic-json-file.js";

const AGENT_REVIEW_DIRECTORY = ".agent-review";
const REVIEWS_DIRECTORY = "reviews";
const BUNDLE_FILE = "bundle.json";
const FINDINGS_FILE = "findings.json";
const EVIDENCE_FILE = "evidence.json";
const REPORT_FILE = "report.json";
const MARKDOWN_REPORT_FILE = "report.md";
const REVIEW_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const MAX_REVIEW_ID_LENGTH = 128;

const FindingsFileSchema = z
  .strictObject({
    schemaVersion: z.literal("1.0"),
    findings: z.array(FindingSchema).readonly(),
  })
  .readonly();

const EvidenceFileSchema = z
  .strictObject({
    schemaVersion: z.literal("1.0"),
    evidence: z.array(EvidenceSchema).readonly(),
  })
  .readonly();

function fileSystemErrorCode(error: unknown): string | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return undefined;
}

function invalidReviewPath(): DomainError {
  return new DomainError(
    "INVALID_REVIEW_PATH",
    "The review storage path is invalid.",
  );
}

function storageFailure(): DomainError {
  return new DomainError(
    "REVIEW_STORAGE_ERROR",
    "The review storage operation failed.",
  );
}

function corruptReviewData(reviewId: string, fileName: string): DomainError {
  return new DomainError(
    "CORRUPT_REVIEW_DATA",
    "Stored review data is missing, malformed, or violates its schema.",
    { fileName, reviewId },
  );
}

function reviewNotFound(reviewId: string): DomainError {
  return new DomainError(
    "REVIEW_NOT_FOUND",
    "The requested review data does not exist.",
    { reviewId },
  );
}

function reviewAlreadyExists(reviewId: string): DomainError {
  return new DomainError(
    "REVIEW_ALREADY_EXISTS",
    "A review with this ID already exists.",
    { reviewId },
  );
}

function snapshotMismatch(reviewId: string): DomainError {
  return new DomainError(
    "SNAPSHOT_MISMATCH",
    "The stored review bundle no longer matches its immutable snapshot.",
    { reviewId },
  );
}

function assertValidReviewId(reviewId: string): void {
  if (
    reviewId.length > MAX_REVIEW_ID_LENGTH ||
    !REVIEW_ID_PATTERN.test(reviewId)
  ) {
    throw new DomainError(
      "INVALID_REVIEW_ID",
      "The review ID is not a safe storage path segment.",
    );
  }
}

function parseForWrite<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new DomainError(
      "INVALID_REVIEW_DATA",
      "Review data does not conform to its storage schema.",
    );
  }
  return parsed.data;
}

function pathIsContained(root: string, candidate: string): boolean {
  const relativePath = relative(root, candidate);
  return (
    relativePath.length > 0 &&
    !isAbsolute(relativePath) &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`)
  );
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isUnknownRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (isUnknownArray(value)) {
    return value.map((entry) => toJsonValue(entry));
  }
  if (isUnknownRecord(value)) {
    const result: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) {
        throw new DomainError(
          "INVALID_REVIEW_DATA",
          "Review data contains an undefined value.",
        );
      }
      result[key] = toJsonValue(entry);
    }
    return result;
  }
  throw new DomainError(
    "INVALID_REVIEW_DATA",
    "Review data contains a non-JSON value.",
  );
}

function containsRepositoryPath(
  value: unknown,
  forbiddenRoots: ReadonlySet<string>,
): boolean {
  if (typeof value === "string") {
    return [...forbiddenRoots].some(
      (root) => root.length > 0 && value.includes(root),
    );
  }
  if (isUnknownArray(value)) {
    return value.some((entry) => containsRepositoryPath(entry, forbiddenRoots));
  }
  if (isUnknownRecord(value)) {
    return Object.entries(value).some(
      ([key, entry]) =>
        containsRepositoryPath(key, forbiddenRoots) ||
        containsRepositoryPath(entry, forbiddenRoots),
    );
  }
  return false;
}

function bundleSnapshotMaterial(bundle: StoredReviewBundle): JsonValue {
  return toJsonValue({
    schemaVersion: bundle.schemaVersion,
    repository: bundle.repository,
    requestContext: bundle.requestContext,
    changeSet: bundle.changeSet,
    codeIntelligence: bundle.codeIntelligence,
    applicablePolicies: bundle.applicablePolicies,
    preflightEvidence: bundle.preflightEvidence,
    warnings: bundle.warnings,
    provenance: bundle.provenance,
    ...(bundle.schemaVersion === "1.1"
      ? { mechanicalChecks: bundle.mechanicalChecks }
      : {}),
  });
}

async function bundleMatchesSnapshot(
  bundle: StoredReviewBundle,
): Promise<boolean> {
  return (
    (await computeSnapshotHash(bundleSnapshotMaterial(bundle))) ===
    bundle.snapshotHash
  );
}

export class FileReviewStore implements ReviewStore<StoredReviewBundle> {
  private readonly repositoryRoot: string;
  private readonly fileOperations: AtomicFileOperations;

  public constructor(
    repositoryRoot: string,
    fileOperations: AtomicFileOperations = nodeAtomicFileOperations,
  ) {
    this.repositoryRoot = repositoryRoot;
    this.fileOperations = fileOperations;
  }

  private async protect<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof DomainError) {
        throw error;
      }
      throw storageFailure();
    }
  }

  private async validateDirectory(
    path: string,
    containingRoot: string,
  ): Promise<void> {
    const [metadata, canonicalPath] = await Promise.all([
      lstat(path),
      realpath(path),
    ]);
    if (
      !metadata.isDirectory() ||
      metadata.isSymbolicLink() ||
      canonicalPath !== path ||
      !pathIsContained(containingRoot, canonicalPath)
    ) {
      throw invalidReviewPath();
    }
  }

  private async ensureDirectory(
    path: string,
    containingRoot: string,
  ): Promise<void> {
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (fileSystemErrorCode(error) !== "EEXIST") {
        throw error;
      }
    }
    await this.validateDirectory(path, containingRoot);
    if (process.platform !== "win32") {
      await chmod(path, 0o700);
    }
  }

  private async storageRoot(): Promise<{
    readonly repositoryRoot: string;
    readonly reviewsRoot: string;
  }> {
    const canonicalRepositoryRoot = await realpath(this.repositoryRoot);
    const repositoryMetadata = await lstat(canonicalRepositoryRoot);
    if (!repositoryMetadata.isDirectory()) {
      throw invalidReviewPath();
    }

    const agentReviewRoot = join(
      canonicalRepositoryRoot,
      AGENT_REVIEW_DIRECTORY,
    );
    await this.ensureDirectory(agentReviewRoot, canonicalRepositoryRoot);

    const reviewsRoot = join(agentReviewRoot, REVIEWS_DIRECTORY);
    await this.ensureDirectory(reviewsRoot, agentReviewRoot);
    return { repositoryRoot: canonicalRepositoryRoot, reviewsRoot };
  }

  private async existingReviewDirectory(reviewId: string): Promise<{
    readonly repositoryRoot: string;
    readonly reviewDirectory: string;
  }> {
    assertValidReviewId(reviewId);
    const { repositoryRoot, reviewsRoot } = await this.storageRoot();
    const reviewDirectory = join(reviewsRoot, reviewId);
    try {
      await this.validateDirectory(reviewDirectory, reviewsRoot);
    } catch (error) {
      if (fileSystemErrorCode(error) === "ENOENT") {
        throw reviewNotFound(reviewId);
      }
      throw error;
    }
    return { repositoryRoot, reviewDirectory };
  }

  private assertNoRepositoryPath(
    value: unknown,
    canonicalRepositoryRoot: string,
  ): void {
    const forbiddenRoots = new Set([canonicalRepositoryRoot]);
    if (isAbsolute(this.repositoryRoot)) {
      forbiddenRoots.add(this.repositoryRoot);
    }
    if (containsRepositoryPath(value, forbiddenRoots)) {
      throw new DomainError(
        "INVALID_REVIEW_DATA",
        "Review data must not contain an absolute repository path.",
      );
    }
  }

  private serializeJson(
    value: unknown,
    canonicalRepositoryRoot: string,
  ): string {
    this.assertNoRepositoryPath(value, canonicalRepositoryRoot);
    let serialized: unknown;
    try {
      serialized = JSON.stringify(value, undefined, 2);
    } catch {
      throw new DomainError(
        "INVALID_REVIEW_DATA",
        "Review data is not serializable JSON.",
      );
    }
    if (typeof serialized !== "string") {
      throw new DomainError(
        "INVALID_REVIEW_DATA",
        "Review data is not serializable JSON.",
      );
    }
    return `${serialized}\n`;
  }

  private async writeJson(
    path: string,
    value: unknown,
    canonicalRepositoryRoot: string,
  ): Promise<void> {
    const contents = this.serializeJson(value, canonicalRepositoryRoot);
    await writeTextFileAtomically(path, contents, this.fileOperations);
  }

  private async readStoredFile(
    reviewDirectory: string,
    reviewId: string,
    fileName: string,
    missingIsNotFound: boolean,
  ): Promise<string> {
    const path = join(reviewDirectory, fileName);
    let metadata;
    let canonicalPath: string;
    try {
      [metadata, canonicalPath] = await Promise.all([
        lstat(path),
        realpath(path),
      ]);
    } catch (error) {
      if (fileSystemErrorCode(error) === "ENOENT") {
        if (missingIsNotFound) {
          throw reviewNotFound(reviewId);
        }
        throw corruptReviewData(reviewId, fileName);
      }
      throw error;
    }
    if (
      !metadata.isFile() ||
      metadata.isSymbolicLink() ||
      canonicalPath !== path ||
      !pathIsContained(reviewDirectory, canonicalPath)
    ) {
      throw invalidReviewPath();
    }
    return readFile(path, "utf8");
  }

  private async readStoredJson<T>(
    reviewDirectory: string,
    reviewId: string,
    fileName: string,
    schema: z.ZodType<T>,
    missingIsNotFound = false,
  ): Promise<T> {
    const source = await this.readStoredFile(
      reviewDirectory,
      reviewId,
      fileName,
      missingIsNotFound,
    );
    let value: unknown;
    try {
      value = JSON.parse(source);
    } catch {
      throw corruptReviewData(reviewId, fileName);
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw corruptReviewData(reviewId, fileName);
    }
    return parsed.data;
  }

  private async readVerifiedBundle(
    reviewDirectory: string,
    reviewId: string,
    mismatchResult: "CORRUPT_REVIEW_DATA" | "SNAPSHOT_MISMATCH",
  ): Promise<StoredReviewBundle> {
    const bundle = await this.readStoredJson(
      reviewDirectory,
      reviewId,
      BUNDLE_FILE,
      StoredReviewBundleSchema,
    );
    if (!(await bundleMatchesSnapshot(bundle))) {
      if (mismatchResult === "CORRUPT_REVIEW_DATA") {
        throw corruptReviewData(reviewId, BUNDLE_FILE);
      }
      throw snapshotMismatch(reviewId);
    }
    return bundle;
  }

  public async createBundle(bundle: StoredReviewBundle): Promise<void> {
    await this.protect(async () => {
      const parsedBundle = parseForWrite(StoredReviewBundleSchema, bundle);
      assertValidReviewId(parsedBundle.reviewId);
      if (!(await bundleMatchesSnapshot(parsedBundle))) {
        throw snapshotMismatch(parsedBundle.reviewId);
      }
      const { repositoryRoot, reviewsRoot } = await this.storageRoot();
      const reviewDirectory = join(reviewsRoot, parsedBundle.reviewId);
      try {
        await mkdir(reviewDirectory, { mode: 0o700 });
      } catch (error) {
        if (fileSystemErrorCode(error) !== "EEXIST") {
          throw error;
        }
        await this.validateDirectory(reviewDirectory, reviewsRoot);
        throw reviewAlreadyExists(parsedBundle.reviewId);
      }

      try {
        await this.writeJson(
          join(reviewDirectory, BUNDLE_FILE),
          parsedBundle,
          repositoryRoot,
        );
        await this.writeJson(
          join(reviewDirectory, FINDINGS_FILE),
          FindingsFileSchema.parse({ schemaVersion: "1.0", findings: [] }),
          repositoryRoot,
        );
        await this.writeJson(
          join(reviewDirectory, EVIDENCE_FILE),
          EvidenceFileSchema.parse({ schemaVersion: "1.0", evidence: [] }),
          repositoryRoot,
        );
        if (process.platform !== "win32") {
          await chmod(reviewDirectory, 0o700);
        }
      } catch (error) {
        try {
          await rm(reviewDirectory, { recursive: true });
        } catch {
          throw storageFailure();
        }
        throw error;
      }
    });
  }

  public async getBundle(reviewId: string): Promise<StoredReviewBundle> {
    return this.protect(async () => {
      const { reviewDirectory } = await this.existingReviewDirectory(reviewId);
      return this.readVerifiedBundle(
        reviewDirectory,
        reviewId,
        "CORRUPT_REVIEW_DATA",
      );
    });
  }

  public async saveFindings(
    reviewId: string,
    findings: readonly Finding[],
  ): Promise<void> {
    await this.protect(async () => {
      const value = parseForWrite(FindingsFileSchema, {
        schemaVersion: "1.0",
        findings,
      });
      const { repositoryRoot, reviewDirectory } =
        await this.existingReviewDirectory(reviewId);
      await this.readVerifiedBundle(
        reviewDirectory,
        reviewId,
        "SNAPSHOT_MISMATCH",
      );
      await this.writeJson(
        join(reviewDirectory, FINDINGS_FILE),
        value,
        repositoryRoot,
      );
    });
  }

  public async getFindings(reviewId: string): Promise<readonly Finding[]> {
    return this.protect(async () => {
      const { reviewDirectory } = await this.existingReviewDirectory(reviewId);
      const stored = await this.readStoredJson(
        reviewDirectory,
        reviewId,
        FINDINGS_FILE,
        FindingsFileSchema,
      );
      return stored.findings;
    });
  }

  public async saveEvidence(
    reviewId: string,
    evidence: readonly Evidence[],
  ): Promise<void> {
    await this.protect(async () => {
      const value = parseForWrite(EvidenceFileSchema, {
        schemaVersion: "1.0",
        evidence,
      });
      const { repositoryRoot, reviewDirectory } =
        await this.existingReviewDirectory(reviewId);
      await this.readVerifiedBundle(
        reviewDirectory,
        reviewId,
        "SNAPSHOT_MISMATCH",
      );
      await this.writeJson(
        join(reviewDirectory, EVIDENCE_FILE),
        value,
        repositoryRoot,
      );
    });
  }

  public async getEvidence(reviewId: string): Promise<readonly Evidence[]> {
    return this.protect(async () => {
      const { reviewDirectory } = await this.existingReviewDirectory(reviewId);
      const stored = await this.readStoredJson(
        reviewDirectory,
        reviewId,
        EVIDENCE_FILE,
        EvidenceFileSchema,
      );
      return stored.evidence;
    });
  }

  public async saveReport(
    reviewId: string,
    report: StoredReviewReport,
    markdown: string,
  ): Promise<void> {
    await this.protect(async () => {
      const parsedReport = parseForWrite(StoredReviewReportSchema, report);
      const { repositoryRoot, reviewDirectory } =
        await this.existingReviewDirectory(reviewId);
      const bundle = await this.readVerifiedBundle(
        reviewDirectory,
        reviewId,
        "SNAPSHOT_MISMATCH",
      );
      if (
        parsedReport.snapshotHash !== bundle.snapshotHash ||
        parsedReport.schemaVersion !== bundle.schemaVersion
      ) {
        throw snapshotMismatch(reviewId);
      }
      const reportSource = this.serializeJson(parsedReport, repositoryRoot);
      this.assertNoRepositoryPath(markdown, repositoryRoot);
      await writeTextFilePairAtomically(
        join(reviewDirectory, REPORT_FILE),
        reportSource,
        join(reviewDirectory, MARKDOWN_REPORT_FILE),
        markdown,
        this.fileOperations,
      );
    });
  }

  public async getReport(
    reviewId: string,
  ): Promise<{ report: StoredReviewReport; markdown: string }> {
    return this.protect(async () => {
      const { reviewDirectory } = await this.existingReviewDirectory(reviewId);
      const bundle = await this.readVerifiedBundle(
        reviewDirectory,
        reviewId,
        "CORRUPT_REVIEW_DATA",
      );
      const report = await this.readStoredJson(
        reviewDirectory,
        reviewId,
        REPORT_FILE,
        StoredReviewReportSchema,
        true,
      );
      if (
        report.snapshotHash !== bundle.snapshotHash ||
        report.schemaVersion !== bundle.schemaVersion
      ) {
        throw corruptReviewData(reviewId, REPORT_FILE);
      }
      const markdown = await this.readStoredFile(
        reviewDirectory,
        reviewId,
        MARKDOWN_REPORT_FILE,
        false,
      );
      return { report, markdown };
    });
  }
}
