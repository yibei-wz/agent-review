# Architecture

English · [中文](architecture.zh-CN.md)

This document describes the implemented architecture. A future Java control plane is not part of the current runtime.

Agent Review V1 is a local process with two delivery surfaces: the `agent-review` CLI and a stdio MCP server. Both are thin adapters over the same application composition root and store review state inside the selected Git repository.

## Dependency direction

The enforced dependency direction is:

```text
protocol <- domain <- application <- adapters/report <- delivery/composition
```

- `src/protocol` owns versioned Zod schemas and inferred transport-neutral types.
- `src/domain` owns deterministic rules, hashes, and transitions. It does not depend on Node APIs or provider SDKs.
- `src/application` coordinates ports for Git changes, code intelligence, policy, evidence, persistence, and role-context projections. It does not import concrete adapters.
- `src/adapters` integrates Git, CRG, YAML configuration, evidence processes, and local files.
- `src/report` renders information already represented by protocol or domain objects.
- `src/cli`, `src/mcp`, and `src/composition-root.ts` are delivery and wiring layers.

MCP SDK, Commander, Execa, filesystem, and CRG-specific types stop at their adapter or delivery boundary.

## Review lifecycle

```text
Git snapshot + request
        |
        v
immutable ReviewBundle ----> role-scoped reviewer contexts
        |                              |
        |                              v
        |                     validated findings
        v                              |
allowlisted evidence -----------------+
        |
        v
deterministic JSON + Markdown report
```

Preparation canonicalizes the selected repository, collects the requested Git scope, selects a code-intelligence provider, matches repository policies, and persists one bundle with a content-derived `snapshotHash`. Later operations address that bundle by `reviewId`; submissions must retain its snapshot hash. Reviewer contexts are projections, not mutable shared sessions.

The local store uses `.agent-review/reviews/<reviewId>/` for the bundle, findings, evidence, and final reports. Runtime validation is applied on read and write, and reports never replace the immutable bundle.

## Mechanical preflight extension

Mechanical Checks add an optional preparation stage without changing the layer direction:

```text
scope-selected trusted Git object -> validated Pack Plan
candidate workspace              -> controlled sequential commands
Evidence + parser output         -> six-state results -> gate
                                     |
                                     v
                           immutable Bundle 1.1
```

The Git adapter reads execution configuration from one immutable trusted object. Pack/config loaders and executable resolution remain adapters; application code orchestrates the existing `EvidenceCommandRunner`; the six-state classification and gate are pure domain rules; protocol schemas carry the resulting snapshot. The candidate filesystem is used as the command working directory, not as an execution-configuration fallback.

Preparation accumulates all checks in memory, verifies the workspace fingerprint, and creates the Bundle once. A failed, timed-out, unavailable, errored, or blocking item does not stop later Plan entries; only global cancellation stops the workflow and prevents publication of a partial Bundle. A blocking gate still permits the four Product Reviewers and deterministic final Report.

## Code intelligence

Code intelligence enters application code through `CodeIntelligenceProvider`. The Basic provider is always available and reports changed source files with an explicit limited-coverage warning. The CRG adapter converts provider-specific MCP results into the same `CodeIntelligenceSnapshot`.

With `provider: auto`, unavailable or failed CRG analysis falls back to Basic and records `CRG_UNAVAILABLE` or `CRG_FALLBACK`. With `provider: crg`, unavailability is an error. Neither the domain model nor the public application port depends on CRG.

## Local-first boundary

V1 has no application server, database server, queue, model API key, or shared reviewer memory. Reviewer orchestration belongs to the host, such as Codex; Agent Review supplies immutable inputs, validation, deterministic evidence execution, and reports. A possible remote Java control plane is deliberately separated from this runtime and is documented only as future work.
