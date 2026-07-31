import type {
  Evidence,
  Finding,
  StoredReviewBundle,
  StoredReviewReport,
} from "../protocol/index.js";

export interface FinalizedReview {
  readonly report: StoredReviewReport;
  readonly markdown: string;
}

export interface FinalizationStore {
  getBundle(reviewId: string): Promise<StoredReviewBundle>;
  getFindings(reviewId: string): Promise<readonly Finding[]>;
  getEvidence(reviewId: string): Promise<readonly Evidence[]>;
  saveReport(
    reviewId: string,
    report: StoredReviewReport,
    markdown: string,
  ): Promise<void>;
}

export interface FinalizeReviewDependencies {
  readonly store: FinalizationStore;
  readonly buildReport: (
    bundle: StoredReviewBundle,
    findings: readonly Finding[],
    evidence: readonly Evidence[],
  ) => StoredReviewReport;
  readonly renderMarkdown: (report: StoredReviewReport) => string;
}

export async function finalizeReview(
  reviewId: string,
  dependencies: FinalizeReviewDependencies,
): Promise<FinalizedReview> {
  const [bundle, findings, evidence] = await Promise.all([
    dependencies.store.getBundle(reviewId),
    dependencies.store.getFindings(reviewId),
    dependencies.store.getEvidence(reviewId),
  ]);
  const report = dependencies.buildReport(bundle, findings, evidence);
  const markdown = dependencies.renderMarkdown(report);
  await dependencies.store.saveReport(reviewId, report, markdown);
  return { report, markdown };
}
