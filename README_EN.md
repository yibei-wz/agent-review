# Agent Review | An auditable code review system for coding agents

> A local-first, auditable code review system for coding agents.

English · [中文](README.md)

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

Agent Review is a host-model-independent review execution kernel. It freezes Git changes into an immutable `ReviewBundle`, projects role-specific contexts for four independent reviewers, validates structured `Finding` objects, runs allowlisted deterministic `Evidence`, and stores traceable JSON and Markdown reports.

Current version: `0.1.0`. The core workflow and optional Mechanical Check Packs are implemented and covered by automated tests. This is a public portfolio project for presentation, technical discussion, and recruitment evaluation, released under the Apache License 2.0.

## The problem

Conversational code review is easy to start but difficult to audit. The reviewed state can change mid-review, reviewers can influence one another, claims can outpace evidence, and a final answer may not be reproducible on another machine.

Agent Review provides explicit system boundaries:

- a content-derived snapshot hash freezes the review input and provenance;
- correctness, security, architecture, and test reviewers receive separate read-only projections;
- cross-language JSON Schemas constrain Findings, Evidence, and reports;
- only stable command IDs declared by the repository can be selected for execution;
- warnings, provider fallback, blind spots, process results, and final reports remain in a local ledger.

## Why this is more than a Skill

A `Skill` is host-agent guidance and orchestration. It can tell Codex which tools to call, but it does not itself provide immutable snapshots, runtime Schema validation, role isolation, persistent state, Evidence transitions, or deterministic reports.

Agent Review is the execution kernel beneath that orchestration. A host Skill may drive the workflow, while the TypeScript CLI/MCP process owns protocol validation, command boundaries, storage, and audit artifacts. Replacing the host model does not change those contracts.

## What is available

- A local TypeScript CLI and stdio MCP (Model Context Protocol) server.
- Four Git scopes: `working-tree`, `staged`, `branch`, and `commit`.
- Immutable ReviewBundles, a content-derived `snapshotHash`, and a local review ledger.
- Four role contexts: correctness, security, architecture, and test.
- Runtime Zod validation and language-neutral JSON Schemas.
- Basic, CRG, and Auto code-intelligence modes.
- Allowlisted Evidence and deterministic JSON/Markdown reports.
- Optional Mechanical Check Packs for generic, TypeScript, and Java repositories.
- A contract-tested Codex Skill and four read-only reviewer profiles.

Optional and degraded behavior is explicit. CRG (a code relationship graph tool) is an enhancement, not a foundation: `auto` records a warning and falls back to Basic, while explicit `crg` fails if CRG is unavailable. Basic remains the minimum supported path but makes no graph-coverage claim.

## What is not available

- An operating-system process, network, or filesystem sandbox.
- Equally tested Claude Code or OpenClaw integrations.
- An automatic fix-and-independent-verification loop.
- A hosted multi-tenant service or central control plane.
- Universal language, build-system, or static-analysis support.
- Evidence-backed production-scale adoption, accuracy, performance, or time-saved claims.

## Architecture

```mermaid
flowchart LR
    A["Git changes + requirement"] --> B["prepare / prepare_review"]
    T["Optional trusted-baseline Mechanical Plan"] --> B
    B --> C["Immutable ReviewBundle"]
    C --> D1["Correctness context"]
    C --> D2["Security context"]
    C --> D3["Architecture context"]
    C --> D4["Test context"]
    D1 --> E["Structured Findings"]
    D2 --> E
    D3 --> E
    D4 --> E
    C --> F["Allowlisted Evidence"]
    E --> G["Deterministic report"]
    F --> G
    G --> H["Local JSON + Markdown ledger"]
```

The enforced dependency direction is:

```text
protocol <- domain <- application <- adapters/report <- delivery/composition
```

See [Architecture](docs/architecture.md) for module and data-flow details.

## Review workflow

1. `prepare` freezes a Requirement, acceptance criteria, and one Git scope.
2. The host reads separate `correctness`, `security`, `architecture`, and `test` contexts.
3. Independent reviewers return schema-valid Findings without receiving the Author's transcript, hidden reasoning, self-assessment, or identity.
4. The coordinator submits all four roles against the same `snapshotHash`.
5. If validation is useful, the coordinator selects stable `commandId` values from `.agent-review/config.yaml`; reviewers never submit a command for direct execution.
6. `finalize` persists deterministic JSON/Markdown and `report` retrieves it.

See the copyable [review workflow](docs/review-workflow.en.md).

## Git scopes

| Scope          | Reviewed state                        | Typical use                 |
| -------------- | ------------------------------------- | --------------------------- |
| `working-tree` | Current tracked and untracked changes | Pre-commit review           |
| `staged`       | Changes in the Git index              | Commit gate                 |
| `branch`       | A base ref through current HEAD       | Feature milestone review    |
| `commit`       | A selected commit against its parent  | Review one committed change |

## Reviewer roles

| Role           | Focus                                                                   | Does not replace                                      |
| -------------- | ----------------------------------------------------------------------- | ----------------------------------------------------- |
| `correctness`  | Requirements, acceptance criteria, state, and boundary behavior         | The product owner's final interpretation              |
| `security`     | Trust boundaries, validation, disclosure, and dangerous execution       | Professional penetration testing or runtime isolation |
| `architecture` | Dependency direction, responsibilities, protocol, and evolution cost    | An unapproved architecture redesign                   |
| `test`         | Regression coverage, failure paths, contracts, and evidence sufficiency | Treating test success as proof of product correctness |

## ReviewBundle and code intelligence

ReviewBundle captures the request, Git baseline, changed files and symbols, applicable policies, code-intelligence provenance, Evidence, warnings, and provenance. Later submissions must keep its content-derived `snapshotHash`.

It excludes the Author's full chat, hidden chain of thought, self-assessment, model identity, seniority, and raw environment values. Role Contexts are independent projections of the same bundle, not mutable shared reviewer memory.

Code-intelligence modes are:

- `basic`: always available, file-level, and explicit about limited coverage;
- `crg`: requires CRG and fails rather than silently degrading;
- `auto`: prefers CRG, then records `CRG_UNAVAILABLE` or `CRG_FALLBACK` before using Basic.

## Seven MCP tools

| Tool                  | Purpose                                   |
| --------------------- | ----------------------------------------- |
| `prepare_review`      | Freeze changes and create a ReviewBundle. |
| `get_review_bundle`   | Read the immutable bundle and provenance. |
| `get_role_context`    | Read one role-scoped projection.          |
| `submit_findings`     | Validate and store Findings for one role. |
| `run_evidence_checks` | Run selected allowlisted command IDs.     |
| `finalize_review`     | Build and persist deterministic reports.  |
| `get_review_report`   | Read the JSON and Markdown report.        |

See [Protocol](docs/protocol.md) for Schemas, result envelopes, and compatibility rules.

## Deterministic checks and Evidence

Standard Evidence commands are declared in `.agent-review/config.yaml`. Mechanical Check Packs resolve their Pack, command template, mode, Parser, and roles from the scope-selected trusted Git object, then run the pre-approved command in the candidate workspace. Built-in Packs do not install tools automatically or download remote rules.

Evidence may support a Finding, but running a check does not automatically mark that Finding `VERIFIED`. An unexecuted command cannot be recorded as passed. A Mechanical Diagnostic describes candidate behavior and does not automatically become a product Finding.

## Quick start

Requirements: Node.js 24–26 and Git. CRG is optional; pnpm 10.34.5 is needed only for source development.

```bash
npm install --global @yibei-wz/agent-review@latest
agent-review --version
agent-review --repository /path/to/target setup
agent-review --repository /path/to/target prepare \
  --scope working-tree \
  --provider basic \
  --requirement "Describe the behavior this change must preserve" \
  --acceptance-criterion "State one falsifiable acceptance criterion"
```

One confirmation lets `setup` create the base configuration, Codex MCP registration, Review Skill, four read-only reviewers, and language-detected Mechanical Check Packs. It does not execute target-repository code or commit files. Mechanical configuration remains `PENDING_TRUSTED_BASELINE` until a human reviews and commits it. Automation may pass `--yes` explicitly. The public npm package installs the `agent-review` command. Before starting or restarting Codex, confirm that `agent-review --version` works in the same environment and that npm's global executable directory is on the `PATH` visible to Codex. Re-run the npm install command above to upgrade later.

The result contains `reviewId` and `snapshotHash`. Continue with the four contexts, submit Findings, optionally run Evidence, and finalize. The [Quick start](docs/quick-start.en.md) includes the full CLI flow, tarball installation, and Codex MCP configuration.

## Sanitized example

The repository uses a fictional Java payment-retry fixture. It contains no company or customer material: a Requirement says retries must reuse a caller-provided idempotency key; a Finding identifies a path that creates a new key; an allowlisted test fails; and the report marks the claim `SUPPORTED` while retaining warnings and unresolved questions.

See the complete sanitized [Markdown report](examples/review-report.md). The Chinese README also contains compact JSON and Markdown excerpts.

## Security boundary

The local command runner is not an OS sandbox. Builds, tests, package scripts, plugins, wrappers, and candidate runtime code can execute with the current user's permissions. `EvidenceCommandRunner`, argument arrays, `shell: false`, offline flags, timeouts, output limits, cancellation, and redaction constrain invocation and stored output; they do not make candidate code safe.

Trusted execution configuration controls Plan authority only. Keep Mechanical Checks disabled for untrusted code, or run the entire workflow inside an externally managed container, VM, sandbox, or isolated CI runner. The warning `MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE` makes this boundary explicit.

No findings does not mean the code is absolutely safe. Agent Review assists review; the project owner remains responsible for the final decision. Read the complete [security model](docs/security.md) before enabling command execution.

## Known limitations and roadmap

Local storage does not promise distributed multi-writer or arbitrary power-loss durability. Literal secret redaction cannot guarantee coverage of encoded or transformed values. Basic fallback reduces relationship coverage. Reviewer models remain probabilistic, and candidate execution may access the network or mutate data unless an external environment prevents it.

Future directions include more fixture-backed Packs and parsers, better Evidence discovery, equally tested host integrations, and stronger isolation under a separate threat model. These are directions, not delivery commitments.

## Development

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm arch
pnpm test
pnpm test:contract
pnpm build
pnpm verify
```

CI uses Node 24, pnpm 10.34.5, a frozen lockfile, read-only `contents` permission, no repository secrets, no publishing, and no artifact upload. See [CONTRIBUTING_EN.md](CONTRIBUTING_EN.md).

## License

Copyright © 2026 yibei-wz.

This project is licensed under the [Apache License 2.0](LICENSE). You may use, modify, and distribute it, including for commercial purposes, subject to the license terms. The license includes an explicit patent grant, grants no trademark rights, and provides the software without warranties.

## Documentation

- [Quick start](docs/quick-start.en.md)
- [Review workflow](docs/review-workflow.en.md)
- [Architecture](docs/architecture.md)
- [Protocol and JSON Schemas](docs/protocol.md)
- [Security model](docs/security.md)
- [Apache License 2.0](LICENSE)
- [Mechanical Check Packs](docs/mechanical-check-packs.md)
- [Provider contract](docs/provider-contract.md)
- [Codex integration](integrations/codex/README.md)
- [Bilingual documentation index](docs/README.md)
- [Security policy](SECURITY_EN.md)
- [Contribution guide](CONTRIBUTING_EN.md)
- [Chinese README](README.md)

The design documents explain product boundaries but are not the onboarding entry point; current behavior is defined by the user documentation, implementation, and tests.
