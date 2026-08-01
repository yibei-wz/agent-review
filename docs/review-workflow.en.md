# Review workflow

English · [中文](review-workflow.md)

Agent Review separates probabilistic host-agent judgment from a deterministic execution kernel. The host dispatches Reviewers; the kernel freezes inputs, projects contexts, validates data, runs allowlisted Evidence, and generates reports.

## Lifecycle

```mermaid
sequenceDiagram
    participant H as Host/Coordinator
    participant K as Agent Review Kernel
    participant R as Four Reviewers
    participant E as Evidence Runner

    H->>K: prepare(scope, requirement, provider)
    K-->>H: reviewId + snapshotHash + warnings
    loop correctness/security/architecture/test
        H->>K: get_role_context(reviewId, role)
        K-->>H: isolated read-only context
        H->>R: dispatch one role context
        R-->>H: structured Findings
        H->>K: submit_findings(snapshotHash, role)
    end
    opt selected allowlisted checks
        H->>E: run_evidence_checks(commandIds)
        E-->>K: bounded Evidence
    end
    H->>K: finalize_review(reviewId)
    K-->>H: JSON + Markdown report
```

## 1. Prepare

Prepare performs these deterministic operations:

1. canonicalize and validate the selected Git repository;
2. collect the `working-tree`, `staged`, `branch`, or `commit` scope;
3. select the Basic, CRG, or Auto Provider;
4. match `.agent-review/policies.yaml`;
5. when explicitly enabled, resolve a Mechanical Plan from the scope-selected trusted Git object;
6. create a ReviewBundle, `reviewId`, and content-derived `snapshotHash`;
7. persist the Bundle once without mutating it between Reviewers.

Provide the Requirement and acceptance criteria here. If they are missing, Reviewers must not invent product requirements; unresolved product-fit questions should be submitted as `QUESTION`.

## 2. Role Context

All four roles derive from the same Bundle, but each receives a different projection:

- correctness: Requirement, acceptance criteria, behavior-related files and symbols, and Policies;
- security: inputs, trust boundaries, sensitive paths, execution, and security Policies;
- architecture: dependencies, relations, affected paths, and architecture Policies;
- test: changes, related tests, Evidence, and coverage blind spots.

A Role Context excludes the Author's conversation, hidden reasoning, self-assessment, identity, model name, and other Reviewers' mutable memory. Each Reviewer returns one independent result.

## 3. Finding

A product Finding must:

- conform to `FindingSchema`;
- point to at least one precise repository-relative location;
- make one falsifiable claim;
- state its role, category, severity, and 0–1 confidence;
- reference the relevant Policy ID when it depends on a Policy;
- use `QUESTION` for an unresolved issue instead of presenting it as a proven defect;
- propose Evidence without claiming an unexecuted command passed.

Finding submission must retain the original `snapshotHash`. If Git state changes, prepare a new Review rather than applying old conclusions to new code.

## 4. Evidence

Evidence is a deterministic execution record, not another LLM Review. Commands come from stable IDs in `.agent-review/config.yaml` and run with argument arrays, `shell: false`, timeouts, output limits, cancellation, separate stdout/stderr, and secret redaction.

Evidence may support a Finding from `PROPOSED` to `SUPPORTED`, but an executor cannot mark its own Finding `VERIFIED`. Verification requires independent evidence and a separate state transition.

Mechanical Check Packs use the same execution boundary, but their configuration must come from a trusted Git baseline. Candidate code still runs in the candidate workspace; trusted configuration does not make candidate code trusted.

## 5. Finalize

After all four roles submit, Finalize builds a report containing:

- review scope and baseline;
- Requirement and acceptance criteria;
- changes, symbols, affected paths, and related tests;
- Policies, Findings, unresolved questions, and Evidence;
- Provider and Mechanical provenance;
- warnings, blind spots, and conclusion.

JSON is the structured record; Markdown is a readable rendering of the same data. The report supports a project owner's decision. It is not proof of absolute safety and does not replace the code owner's responsibility.

## Failure and retry behavior

- `SNAPSHOT_MISMATCH`: code or commit hashes no longer match the Bundle; prepare again.
- CRG failure in `auto`: record a warning and use Basic; failure in `crg`: stop.
- Evidence `FAIL`, `ERROR`, or `TIMEOUT`: preserve the result and output boundary; never rewrite it as PASS.
- Mechanical blocking gate: all four Reviewers still continue and the final report records the blocked result.
- Global cancellation: stop preparation and do not publish a partial ReviewBundle.

## CLI and MCP responsibilities

The CLI supports local human use, scripts, and debugging. MCP lets a host agent call the same kernel. Both share the composition root, protocol Schemas, storage, and reporting rules. MCP read/write annotations are protocol signals, not operating-system permission controls.
