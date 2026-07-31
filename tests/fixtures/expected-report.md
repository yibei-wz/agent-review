# Agent Review Report

Review ID: `review-markdown`
Created: `2026-07-25T08:00:00.000Z`
Snapshot: `sha256:markdown-snapshot`

## Review Scope

- Repository: `agent-review`
- VCS: git
- Scope: working-tree
- Base: `base-commit`
- Head: `head-commit`

## Requirement / Acceptance Criteria

Requirement: Render a deterministic report.

Acceptance criteria:

- Include all twelve report sections.

Issue references:

- `TASK-12`

## Change Summary

Add JSON and Markdown finalization.

Changed files:

- `src/report/report-builder.ts` — added

## Code Intelligence Provider and Provenance

- Provider: `crg`
- Provider version: `1.2.3`
- Graph revision: `graph-revision`
- Change provider: `git`
- Policy content hash: `sha256:policies`
- Tool version: `0.1.0`

## Affected Symbols / Paths / Tests

Changed symbols:

- `src/report/report-builder.ts:1` — function `buildReviewReport`

Impacted symbols:

- `src/application/finalize-review.ts:1` — function `finalizeReview`: Consumes the report builder.

Impact paths:

- `path-builder-finalize`: `symbol-finalize` → `symbol-builder` (calls)

Related tests:

- `tests/unit/report/report-builder.test.ts` — `buildReviewReport` (covers)

## Applicable Policies

- `REPORT-001` [HIGH] Reports are deterministic
  - Invariant: Equal inputs produce byte-identical reports.
  - Safe path: Sort report data before rendering.
  - Required evidence: TEST

## Findings

| Severity | Status    | Role        | Location                                        | Title                               |
| -------- | --------- | ----------- | ----------------------------------------------- | ----------------------------------- |
| HIGH     | SUPPORTED | correctness | `src/report/report-builder.ts:40`               | Result ordering can drift           |
| MEDIUM   | QUESTION  | test        | `tests/unit/report/markdown-renderer.test.ts:1` | Snapshot coverage may be incomplete |

## Finding Details

### finding-supported — Result ordering can drift

- Severity: HIGH
- Status: SUPPORTED
- Role: correctness
- Confidence: 0.95
- Locations:
  - `src/report/report-builder.ts:40`
- Claim: Equal stored inputs can render in different orders.
- Policy IDs: `REPORT-001`
- Related Evidence:
  - `evidence-test` — COMMAND/FAIL: The allowlisted snapshot test failed.

### finding-question — Snapshot coverage may be incomplete

- Severity: MEDIUM
- Status: QUESTION
- Role: test
- Confidence: 0.7
- Locations:
  - `tests/unit/report/markdown-renderer.test.ts:1`
- Claim: The report layout may omit a required section.
- Policy IDs: None
- Related Evidence:
  - None.

## Unverified Questions

- `finding-question` [MEDIUM] Snapshot coverage may be incomplete — The report layout may omit a required section. (`tests/unit/report/markdown-renderer.test.ts:1`)

## Deterministic Check Results

- `evidence-test` — COMMAND/FAIL — The allowlisted snapshot test failed.
  - Command ID: `test`
  - Exit code: 1
  - Duration: 25 ms
  - Output truncated: no
  - Related findings: `finding-supported`

## Warnings / Blind Spots

- `BLIND_SPOT`: Dynamic calls are not resolved.

## Conclusion

This report is bounded evidence; no findings does not mean the change is absolutely safe.
