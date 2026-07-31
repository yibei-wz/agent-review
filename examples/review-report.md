# Agent Review Report

> Sanitized example. All repositories, identifiers, paths, people, and data are synthetic.

Review ID: `review-example`
Created: `2026-07-29T08:00:00.000Z`
Snapshot: `sha256:example-snapshot`

## Review Scope

- Repository: `example-java-service`
- VCS: git
- Scope: working-tree
- Base: `base-commit`
- Head: `head-commit`

## Requirement / Acceptance Criteria

Requirement: Payment retries must preserve idempotency.

Acceptance criteria:

- A retry reuses the caller-provided idempotency key.
- The deterministic payment idempotency check passes.

Issue references:

- `EXAMPLE-1`

## Change Summary

Add a retry path to the example payment service.

Changed files:

- `src/main/java/example/orders/OrderService.java` — modified
- `src/test/java/example/orders/OrderServiceTest.java` — modified

## Code Intelligence Provider and Provenance

- Provider: `basic`
- Change provider: `git`
- Policy content hash: `sha256:example-policies`
- Tool version: `0.1.0`

## Affected Symbols / Paths / Tests

Changed symbols:

- `src/main/java/example/orders/OrderService.java:10` — method `retryPayment`

Impacted symbols:

- Basic provider did not claim graph-backed impacted symbols.

Impact paths:

- Basic provider did not claim graph-backed impact paths.

Related tests:

- `src/test/java/example/orders/OrderServiceTest.java` — `retry reuses idempotency key`

## Applicable Policies

- `PAYMENT-IDEMPOTENCY` [HIGH] Payment mutation must preserve idempotency
  - Invariant: A retried request must not create a second charge.
  - Safe path: Reuse the caller-provided key or reject the duplicate before charging.
  - Required evidence: TEST

## Findings

| Severity | Status    | Role        | Location                                               | Title                                         |
| -------- | --------- | ----------- | ------------------------------------------------------ | --------------------------------------------- |
| HIGH     | SUPPORTED | correctness | `src/main/java/example/orders/OrderService.java:12`    | Retry can create a duplicate charge           |
| MEDIUM   | QUESTION  | test        | `src/test/java/example/orders/OrderServiceTest.java:6` | Regression coverage may omit a repeated retry |

## Finding Details

### payment-retry-idempotency — Retry can create a duplicate charge

- Severity: HIGH
- Status: SUPPORTED
- Role: correctness
- Confidence: 0.99
- Locations:
  - `src/main/java/example/orders/OrderService.java:12-18`
- Claim: The retry path creates a new random key instead of reusing the caller-provided idempotency key.
- Policy IDs: `PAYMENT-IDEMPOTENCY`
- Related Evidence:
  - `evidence-payment-idempotency` — TEST/FAIL: The allowlisted idempotency check failed.

### payment-retry-regression — Regression coverage may omit a repeated retry

- Severity: MEDIUM
- Status: QUESTION
- Role: test
- Confidence: 0.72
- Locations:
  - `src/test/java/example/orders/OrderServiceTest.java:6`
- Claim: The visible test covers one retry but may not cover two repeated retries with the same caller key.
- Policy IDs: None
- Related Evidence:
  - None.

## Unverified Questions

- `payment-retry-regression` [MEDIUM] Regression coverage may omit a repeated retry. (`src/test/java/example/orders/OrderServiceTest.java:6`)

## Deterministic Check Results

- `evidence-payment-idempotency` — TEST/FAIL — The allowlisted idempotency check failed.
  - Command ID: `payment-idempotency-test`
  - Exit code: 1
  - Duration: 25 ms
  - Output truncated: no
  - Related findings: `payment-retry-idempotency`

## Warnings / Blind Spots

- `LIMITED_CODE_INTELLIGENCE`: Basic provider reports changed files but does not claim graph-backed symbol relations.

## Conclusion

This report is bounded evidence; no findings does not mean the change is absolutely safe.
