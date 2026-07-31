import { readFile } from "node:fs/promises";

import { FileReviewStore } from "../../src/adapters/storage/file-review-store.js";
import { DomainError } from "../../src/domain/errors.js";
import { ReviewBundleSchema } from "../../src/protocol/index.js";

const [repositoryRoot, bundlePath, ...extra] = process.argv.slice(2);
if (
  repositoryRoot === undefined ||
  bundlePath === undefined ||
  extra.length > 0
) {
  throw new Error("Expected repository root and bundle fixture path.");
}

const source = await readFile(bundlePath, "utf8");
const document: unknown = JSON.parse(source);
const bundle = ReviewBundleSchema.parse(document);
const store = new FileReviewStore(repositoryRoot);
let outcome: "CREATED" | "REVIEW_ALREADY_EXISTS";
try {
  await store.createBundle(bundle);
  outcome = "CREATED";
} catch (error) {
  if (error instanceof DomainError && error.code === "REVIEW_ALREADY_EXISTS") {
    outcome = "REVIEW_ALREADY_EXISTS";
  } else {
    throw error;
  }
}
process.stdout.write(`${outcome}\n`);
