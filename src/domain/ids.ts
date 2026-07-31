export function createReviewId(): string {
  return `review-${globalThis.crypto.randomUUID()}`;
}

export function createFindingId(): string {
  return `finding-${globalThis.crypto.randomUUID()}`;
}
