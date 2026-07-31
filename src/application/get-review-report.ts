import type { StoredReviewReport as ProtocolStoredReviewReport } from "../protocol/index.js";

export interface StoredReviewReport {
  readonly report: ProtocolStoredReviewReport;
  readonly markdown: string;
}

export interface ReviewReportStore {
  getReport(reviewId: string): Promise<StoredReviewReport>;
}

export function getReviewReport(
  reviewId: string,
  store: ReviewReportStore,
): Promise<StoredReviewReport> {
  return store.getReport(reviewId);
}
