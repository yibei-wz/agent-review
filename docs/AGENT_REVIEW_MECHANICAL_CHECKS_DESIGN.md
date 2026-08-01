# Agent Review Mechanical Check Packs Design

> **中文执行摘要：** 本历史设计记录定义 Mechanical Check Packs 阶段，而不是 V1 Task 18。该扩展在 Prepare 中从 scope 对应的可信 Git 基线解析 Pack Plan，复用既有安全命令执行器，产生六态 Mechanical 结果与阻塞 Gate，并通过显式 1.1 协议对象保持 V1 兼容。候选配置不能为自身授权，阻塞 Gate 不跳过四个产品 Reviewer 或最终报告，受控调用也不等于操作系统沙箱。当前行为以用户文档、版本化 Schema、实现和测试为准。

- **Status:** Implemented design record
- **Phase:** Mechanical Check Packs
- **Task namespace:** `MC1`, `MC2`, ...; this phase is not V1 Task 18
- **Historical baseline:** `docs/AGENT_REVIEW_V1_DESIGN.md` and the published
  V1 contracts remain the completed V1 record

## 0. Verified V1 baseline

This design is based on the implemented V1 contracts, not only on the
historical V1 design document.

- `ReviewBundleSchema` already contains `preflightEvidence: Evidence[]`.
- `prepareReview()` currently constructs `preflightEvidence: []`, computes the
  snapshot hash, and calls `ReviewStore.createBundle()` exactly once at the end
  of preparation.
- `SafeCommandRunner` is reusable before persistence. It accepts a validated
  `EvidenceCommand`, uses executable plus argument arrays with `shell: false`,
  applies timeout, cancellation, bounded output, path redaction, and secret
  redaction, and returns a validated `Evidence`.
- `runEvidenceChecks()` is a post-Bundle, Finding-oriented use case. It resolves
  allowlisted command IDs, runs them sequentially, links them to submitted
  Findings, and persists completed Evidence immediately to `evidence.json`.
- `getRoleContext()` currently forwards all `preflightEvidence` unchanged to
  every role. It has no role-specific Mechanical Check summary model.
- The current Role Context Zod shape is internal to
  `src/application/get-role-context.ts`; it has no `schemaVersion` field and no
  exported JSON Schema artifact. Its existing MCP wire shape is therefore the
  legacy V1 compatibility baseline and must be frozen before adding 1.1.
- `buildReviewReport()` already merges Bundle `preflightEvidence` with later
  stored Evidence. The Markdown renderer shows the merged list under
  `Deterministic Check Results`.
- V1 `EvidenceStatus` has only `PASS`, `FAIL`, `ERROR`, and `TIMEOUT`.
- V1 `ReviewReport` has a prose `conclusion`, but no machine-readable blocking
  outcome.
- `.agent-review/config.yaml` is a strict `schemaVersion: "1.0"` allowlist with
  only `evidenceCommands`. `agent-review init` creates that file and
  `policies.yaml`; an absent config loads as an empty valid allowlist.
- The JSON Schema contract test requires every committed V1 Schema to match its
  generated form byte for byte.

These facts create two constraints:

1. Preflight execution can reuse the existing safe runner and Evidence objects
   without a second process framework.
2. Machine-readable `SKIPPED` and `UNAVAILABLE`, role-scoped check metadata,
   and a blocking gate cannot be added by silently changing a strict V1 `"1.0"`
   Schema.

## 1. Problem statement

Agent Review V1 usually asks Product Reviewers to propose a Finding before it
runs targeted deterministic Evidence. That is appropriate for semantic
questions, but it delays objective signals that a repository can already
produce, such as compilation, tests, static analysis, secret scanning, and
architecture rules.

The new phase needs a language-neutral way to:

- discover existing repository-native tools without installing or modifying
  them;
- resolve conservative built-in, repository-native, and team-defined checks
  into one deterministic plan;
- execute enabled checks before Product Reviewers receive context;
- preserve exact tool availability and failure states;
- give each Reviewer only relevant summaries and diagnostics;
- reuse the V1 allowlist, process safety, Evidence, Ledger, and reporting
  infrastructure;
- distinguish advisory results from results that block the final conclusion.

The framework must not become a second arbitrary command runner or a universal
build system.

## 2. Goals

1. Define language-neutral Check Pack and Check Definition models.
2. Support built-in, repository-native, and team-defined sources with
   deterministic resolution.
3. Support `off`, `advisory`, and `blocking` modes.
4. Represent `PASS`, `FAIL`, `SKIPPED`, `UNAVAILABLE`, `TIMEOUT`, and `ERROR`
   without false PASS results.
5. Reuse `.agent-review/config.yaml` command IDs and `SafeCommandRunner`.
6. Run enabled checks before Bundle persistence and before the four existing
   Product Reviewers.
7. Freeze the resolved plan, results, provenance, and mapped Evidence into the
   immutable Reviewer snapshot.
8. Slice summaries and diagnostics by Reviewer role.
9. Preserve Policy as the home of semantic and business constraints while
   leaving mechanical rule libraries in their native tool configurations.
10. Provide extensible parsers, beginning with generic exit code and then
    JUnit XML, Checkstyle XML, and SARIF.
11. Keep repositories with no Mechanical Check configuration on the unchanged
    V1 workflow.
12. Provide CLI-first discovery, validation, explanation, execution, and init
    workflows.

## 3. Non-goals

This phase does not implement:

- a fifth Product Reviewer;
- a Web dashboard;
- a central database, SSO, RBAC, or cloud synchronization;
- a rule marketplace or remote Pack registry;
- automatic tool, dependency, rule, or plugin installation;
- edits to `pom.xml`, `build.gradle`, `package.json`, native tool rules, or
  other project build files;
- a new process execution framework;
- arbitrary commands supplied by a Reviewer or a Pack;
- automatic conversion of every tool diagnostic into a Product Finding;
- a general-purpose multi-language AST or code graph;
- the Java Control Plane;
- all possible language Packs in the first implementation stage;
- compatibility aliases for `.agent-review/config.yaml`;
- changes to the completed V1 Task 1-17 history.

## 4. Terminology and model ownership

### 4.1 Check Pack

A versioned, immutable collection of Check Definitions plus metadata:

- `packId`
- `displayName`
- `packVersion`
- `source`
- supported `languages`
- contained `checks`
- optional repository detection hints
- provenance

Raw Pack files are local configuration/domain inputs. They are not copied
verbatim into the public review protocol.

### 4.2 Check Definition

A declarative description of one deterministic check:

- globally stable `checkId`
- human-readable name and description
- `language`
- `applicability`
- repository-relative `globs`
- allowlisted `commandId`
- `mode`
- `required`
- target `roles`
- `parser`
- capability and replacement metadata used for resolution

A Check Definition never contains an executable or argument array. The
`commandId` must resolve through the existing
`.agent-review/config.yaml.evidenceCommands` allowlist.

### 4.3 Pack source

The three source classes, from lowest to highest customization precedence, are:

1. `BUILTIN`
2. `REPOSITORY_NATIVE`
3. `TEAM`

`REPOSITORY_NATIVE` is synthesized from files already present in the selected
repository. `TEAM` Packs are repository-contained, explicitly referenced local
files. Remote URLs are invalid.

### 4.4 Applicability

Applicability is a pure decision over frozen inputs:

- detected language;
- changed paths or whole-repository scope;
- repository-relative globs;
- required configuration markers;
- the presence of a referenced allowlisted command;
- optional native-tool markers.

Applicability does not execute repository code.

### 4.5 Mechanical Check Plan

The fully resolved, ordered list of checks after validation, source merge,
replacement, deduplication, applicability, and mode resolution. It is the only
plan the preflight executor may run.

### 4.6 Mechanical Check Result

The machine-readable result for one Plan entry. It contains:

- `checkId`
- `commandId`
- `mode`
- `required`
- `roles`
- `status`
- stable reason code
- summary
- parser identity
- bounded diagnostics
- related Evidence IDs
- provenance

It does not duplicate raw process output already stored in Evidence.

### 4.7 Mechanical Diagnostic

A parser-produced, repository-relative observation with a stable fingerprint,
message, rule ID when available, location, and source Evidence ID. It is a
candidate for Reviewer interpretation, not a Product `Finding`.

### 4.8 Public protocol versus local configuration/domain

Public, transport-neutral protocol concepts:

- Check mode
- Check result status and reason
- resolved Plan entry summary
- Mechanical Diagnostic
- Mechanical Check Result
- Mechanical gate summary
- redacted Pack/check provenance
- Mechanical Check snapshot embedded in a new Bundle/Report version

Local configuration/domain concepts:

- raw Pack file layout
- builtin registry implementation
- detector implementation and repository marker details
- merge overlays and `replaces` directives
- local Pack file paths
- command templates used by explicit init
- parser registry wiring

No public protocol object contains a Node path, Commander type, filesystem type,
or parser-library type.

## 5. User journeys

### 5.1 Existing repository with no Mechanical Check configuration

1. The user runs the existing `agent-review prepare` flow.
2. `.agent-review/checks.yaml` is absent.
3. Mechanical Checks are disabled.
4. Agent Review emits the same V1 `"1.0"` Bundle, Role Context, Evidence
   behavior, and Report as before.
5. No tool is installed, discovered command is executed, or project file is
   changed.

### 5.2 Explore available Packs without changing the repository

1. The user runs `agent-review checks list`.
2. The CLI shows packaged built-in Packs and explicitly configured team Packs.
3. The user runs `agent-review checks detect`.
4. The CLI reads repository markers, native configs, lockfiles, scripts, and
   the evidence allowlist.
5. It reports applicable Packs, unavailable commands, and reasons. It executes
   nothing and writes nothing.

### 5.3 Explicitly enable a Pack

1. The user runs `agent-review init --check-pack typescript-core`.
2. Agent Review creates or safely merges `.agent-review/checks.yaml`.
3. It adds only missing, non-conflicting command definitions to
   `.agent-review/config.yaml` after showing the exact selected templates.
4. Existing content is preserved. A conflicting command ID fails without a
   partial write.
5. No `package.json`, lockfile, native rule file, or dependency is modified.

### 5.4 Review with preflight results

1. Git, Policy, and Code Intelligence inputs are collected.
2. Packs and overrides resolve to an immutable Plan.
3. Enabled applicable checks run through the existing safe command runner.
4. Results and Evidence are frozen into the new Bundle before it becomes
   visible in the Ledger.
5. Each of the four Product Reviewers receives only role-relevant summaries and
   diagnostics.
6. Reviewers submit semantic Findings as before.
7. Targeted on-demand Evidence may still run after Findings.
8. Finalization produces JSON and Markdown even if a blocking check failed.

### 5.5 Team custom Pack

1. A team commits a Pack below `.agent-review/check-packs/`.
2. `.agent-review/checks.yaml` explicitly references the repository-relative
   Pack path.
3. `checks validate` rejects unknown fields, escaping paths, remote sources,
   missing command IDs for required checks, replacement cycles, and ambiguous
   conflicts.
4. Team overrides win only through the deterministic merge rules below.

## 6. Architecture

```text
Review Request
     |
     v
Git / Policy / Code Intelligence
     |
     v
CheckConfigLoader + BuiltinPackRegistry + RepositoryDetector
     |
     v
MechanicalCheckPlanResolver (pure domain)
     |
     v
PreflightCheckOrchestrator (application)
     |
     +--> existing EvidenceConfigLoader
     +--> existing SafeCommandRunner
     +--> ParserRegistry
     |
     v
MechanicalCheckSnapshot + Evidence[]
     |
     v
snapshotHash -> ReviewStore.createBundle() once
     |
     v
RoleContext projection -> four existing Product Reviewers
     |
     v
existing on-demand Evidence -> Final Report
```

Dependency direction remains:

```text
protocol <- domain <- application <- adapters/report <- delivery/composition
```

- Protocol contains versioned transport objects.
- Domain owns merge, applicability, status, and gate rules.
- Application coordinates detection, planning, execution, and immutable
  preparation through ports.
- Adapters own YAML, Pack assets, filesystem detection, process execution, and
  parser formats.
- CLI/MCP remain thin.
- The existing `EvidenceCommandRunner` remains the only arbitrary process
  execution port.

## 7. Check Pack model

### 7.1 Local Pack shape

Representative configuration:

```yaml
schemaVersion: "1.0"
packId: team-java
displayName: Team Java checks
packVersion: "1"
languages: [java]
checks:
  - checkId: team-java-checkstyle
    displayName: Checkstyle
    capability: java-style
    language: java
    applicability:
      scope: changed-files
      globs: ["src/**/*.java"]
      requiresFiles: ["config/checkstyle/checkstyle.xml"]
    commandId: java-checkstyle
    mode: advisory
    required: false
    roles: [correctness, architecture]
    parser:
      id: checkstyle-xml
      outputFiles: ["build/reports/checkstyle/*.xml"]
```

The exact Schema is produced in MC1. The following invariants are fixed now:

- `packId` and `checkId` are non-empty, stable, and path-independent.
- `checkId` is globally unique in one resolved configuration.
- language is an open, normalized identifier; the framework is not limited to
  an enum of first-stage languages.
- globs and parser output paths are repository-relative POSIX paths.
- `roles` is a non-empty subset of the four existing Reviewer roles.
- `commandId` references the V1 allowlist; it cannot embed command text.
- `parser.id` is a registered stable ID.
- unknown fields are rejected.
- Pack sources and all applied overrides remain visible in provenance.

### 7.2 Required and mode

`mode` controls what a deterministic check result means:

- `off`: do not execute.
- `advisory`: report a failure, but the failure alone does not block.
- `blocking`: a non-PASS applicable result blocks the Mechanical gate.

`required` controls inability to execute:

- optional unavailable checks may become `SKIPPED`;
- required unavailable checks become `UNAVAILABLE`;
- a required `UNAVAILABLE`, `TIMEOUT`, or `ERROR` blocks the Mechanical gate
  even when its deterministic failure mode is otherwise advisory.

Validation rejects `mode: off` with `required: true`.

This separation allows a team to require that a tool successfully runs while
still treating the tool's individual diagnostics as advisory.

## 8. Configuration and merge semantics

### 8.1 Files

- `.agent-review/config.yaml` remains the unchanged V1 command allowlist.
- `.agent-review/policies.yaml` remains the unchanged semantic Policy file.
- `.agent-review/checks.yaml` is the new opt-in Mechanical Check configuration.
- `.agent-review/check-packs/*.yaml` contains explicitly referenced team Packs.
- Built-in Pack assets ship with the package and are read-only.

An absent `checks.yaml` means disabled, not an implicit migration.

Representative `checks.yaml`:

```yaml
schemaVersion: "1.0"
enabled: true
packs:
  - source: builtin
    id: generic-core
  - source: builtin
    id: typescript-core
  - source: path
    path: .agent-review/check-packs/team.yaml
overrides:
  - checkId: typescript-eslint
    mode: blocking
    required: true
```

### 8.2 Trusted execution configuration baseline

The Review has two distinct repository views:

- **review content**: the candidate Diff and candidate files supplied to
  Reviewers;
- **trusted execution configuration**: the Git-tree snapshot allowed to define
  the actual Mechanical Check Plan and commands for this Review.

The trusted execution configuration commit is deterministic by scope:

| Review scope   | Trusted execution configuration                                   |
| -------------- | ----------------------------------------------------------------- |
| `branch`       | the resolved trusted base commit recorded in the ChangeSet        |
| `commit`       | the resolved trusted base/parent commit recorded in the ChangeSet |
| `working-tree` | the current `HEAD` commit, never the mutable working tree         |
| `staged`       | the current `HEAD` commit, never the index                        |

Agent Review reads these files from that Git tree without checking them out:

- `.agent-review/config.yaml`;
- `.agent-review/checks.yaml`;
- every referenced `.agent-review/check-packs/*.yaml` file.

The candidate branch, commit, index, or working tree may add or modify those
files. Candidate versions remain visible in the reviewed Diff and may receive
pure Schema/path/command-safety validation, but they never supply a command,
Pack, enable flag, mode, override, parser, or role to the same Review's
effective Plan.

Candidate repository facts may make a trusted built-in definition applicable,
but repository-native detection cannot synthesize executable configuration
from candidate `.agent-review` files. Every executable Plan entry still comes
from packaged built-ins plus the trusted Git-tree config and its trusted
allowlisted command IDs.

A configuration change becomes eligible only after its commit becomes the
trusted baseline of a later Review. The first implementation does not provide
an out-of-band trust registry or automatic activation shortcut.
`agent-review init --check-pack` writes candidate configuration only; it does
not activate that configuration for a Review whose trusted baseline is still
the prior `HEAD`.

Known absence of `checks.yaml` in a successfully read trusted tree means
Mechanical Checks are disabled. An unresolved baseline commit, unreadable Git
tree, invalid trusted config, escaping Pack path, or ambiguous source fails
Preparation with a stable safe error. Agent Review never falls back to the
candidate config.

This trust decision covers execution configuration only. It proves which
`commandId`, Pack, mode, parser, role, and enablement may enter the Plan; it
does not make the candidate source tree or the code run by that Plan trusted.

### 8.3 Precedence

Field resolution uses:

```text
BUILTIN < REPOSITORY_NATIVE < TEAM PACK < TEAM OVERRIDE
```

Repository-native first is an execution-selection rule inside that precedence:
when a detected repository-native check and a generic built-in check declare
the same `capability`, the native check suppresses the generic fallback.

### 8.4 Merge rules

1. Inputs are sorted by source precedence, then `packId`, then `checkId`.
2. The same `checkId` across different precedence levels is an intentional
   overlay.
3. Scalars supplied by the higher layer replace lower values.
4. Arrays such as `roles`, `globs`, and parser output paths replace as a whole;
   they are never silently concatenated.
5. Omitted fields inherit the lower value.
6. A higher layer may set `mode: off`.
7. A higher layer may explicitly replace another ID with `replaces`.
8. Replacement cycles and references to unknown IDs are validation errors.
9. Two incompatible definitions of the same `checkId` at the same precedence
   are errors; file or list order never selects a winner.
10. Exact duplicate execution fingerprints collapse to one Plan entry only
    when mode, required behavior, roles, parser, and applicability are also
    equal. Provenance records the aliases.
11. Same-command entries with different semantics are conflicts unless an
    explicit `replaces` rule resolves them.
12. Final Plan order is `mode rank`, `checkId`, then command ID; execution does
    not depend on filesystem enumeration or YAML order.

Every resolved field records its winning source. `checks explain <id>` displays
the full overlay chain without exposing absolute paths.

## 9. Detection strategy

Detection is read-only and deterministic.

### 9.1 Inputs

- the frozen ChangeSet and its resolved trusted execution configuration commit;
- trusted `.agent-review` configuration bytes read from that commit's Git tree;
- candidate changed paths and repository marker facts used only for
  applicability;
- native tool configuration facts that built-in detectors can inspect without
  accepting executable configuration from candidate `.agent-review` files;
- package/build metadata that can be parsed without running it;
- lockfiles and wrappers;
- the trusted evidence command allowlist;
- trusted or packaged Pack detection hints;
- a separate pure-validation result for candidate `.agent-review` config.

Detection output labels every fact as `TRUSTED_EXECUTION_CONFIG`,
`CANDIDATE_APPLICABILITY`, or `CANDIDATE_CONFIG_VALIDATION`. Only the first two
may influence applicability, and only `TRUSTED_EXECUTION_CONFIG` may define
command IDs, modes, required behavior, Packs, overrides, parsers, or roles.
Candidate validation findings are Reviewer context only.

Initial language markers include:

- TypeScript/JavaScript: `package.json`, `tsconfig*.json`, lockfiles, ESLint
  config.
- Java: `pom.xml`, `build.gradle*`, Maven/Gradle wrappers, Checkstyle, PMD,
  SpotBugs, and ArchUnit declarations or conventional files.

Later Packs may add Python and Go markers without changing the planner.

### 9.2 Prohibitions

Detection does not:

- read effective Agent Review execution configuration from the candidate
  branch, commit, index, or working tree;
- run a compiler, package manager, wrapper, or version command;
- install or download a tool, dependency, plugin, or ruleset;
- mutate build files;
- follow a Pack URL;
- infer PASS from file presence;
- treat an executable name mentioned by a Pack as allowlisted.

### 9.3 Availability

Availability has two separate facts:

1. The `commandId` exists in `.agent-review/config.yaml`.
2. Its executable can be resolved locally without executing it.

The command ID check always uses the trusted baseline allowlist. A candidate
allowlist addition cannot make a command available in the same Review. Missing
facts are carried into planning. Optional missing tools are skipped; required
or blocking missing tools are unavailable.

## 10. Preflight lifecycle

### 10.1 Order

```text
Review Request
-> collect and normalize Git changes
-> resolve one trusted execution configuration commit from Review scope
-> read and validate Agent Review execution config from that Git tree
-> purely validate candidate Agent Review config without activating it
-> select Code Intelligence
-> load and match Policy
-> allocate reviewId
-> detect applicability and resolve Plan from trusted execution config
-> run enabled applicable checks sequentially
-> parse bounded outputs and create results/Evidence
-> verify the reviewed workspace fingerprint did not change
-> compute snapshotHash
-> create the immutable Bundle and Ledger exactly once
-> expose role contexts
```

Sequential execution is the conservative first-stage behavior. It preserves
deterministic ordering and avoids unbounded repository load. Parallel
execution is deferred.

The trusted commit is resolved to an immutable object ID once. Config and Pack
loaders consume a Git-tree reader bound to that object ID, not arbitrary
working-directory paths. The Mechanical snapshot records the trusted commit,
scope-to-baseline rule, config content hashes, and candidate-validation
warnings. Candidate config bytes and validation warnings may enter Reviewer
context; candidate command definitions and Plan fields may not.

The selected command still runs in the live candidate-code workspace so that
it can compile, test, lint, or analyze the code under Review. Candidate code
can therefore influence package scripts, Maven/Gradle plugins, wrappers,
tests, build hooks, and runtime code reached by the command. Trusted execution
configuration constrains who selected the command; it does not attest or
sandbox the code the command invokes.

The only preparation-time repository execution exception is the Mechanical
Preflight defined by MC5A/MC5B. It must use the scope-selected trusted Plan and
allowlist plus the existing `EvidenceCommandRunner`; candidate configuration,
Reviewer proposals, unallowlisted commands, and every other preparation step
remain non-executable.

### 10.2 Immutability

Preflight never creates a visible draft Bundle and never updates a persisted
Bundle. Results are accumulated in memory and persisted as part of the single
`createBundle()` transaction.

- Executed checks produce V1 Evidence objects.
- Those Evidence objects are stored in `Bundle.preflightEvidence`.
- Non-executed `SKIPPED` and `UNAVAILABLE` results have no fake Evidence.
- The Mechanical Check snapshot records all six statuses.
- Later targeted Evidence continues to use `evidence.json`.
- Final reporting merges both sources as V1 already does.

If the process is globally cancelled before `createBundle()`, no Review is
created. Crash recovery for an unpublished preflight draft is not introduced.

### 10.3 Snapshot hash

For the new Bundle version, `snapshotHash` covers:

- all existing V1 snapshot material;
- the resolved Mechanical Check Plan;
- Mechanical Check Results and diagnostics;
- Pack/detection/override provenance;
- the trusted execution configuration commit and content hashes;
- candidate Agent Review config validation results, without activating them;
- preflight Evidence, including redacted captured output.

The hash excludes only the hash field and creation timestamp. Because Evidence
has review-scoped identity and runtime duration, two separately executed
Reviews of equal Git content are not required to share a snapshot hash.

### 10.4 Workspace drift

Checks run against the live selected repository while the Bundle describes an
earlier collected ChangeSet. The orchestrator must revalidate the reviewed Git
fingerprint before persistence.

- Equal fingerprint: persist normally.
- Changed reviewed content: fail preparation with
  `WORKSPACE_CHANGED_DURING_PREFLIGHT`; do not publish mismatched Evidence.
- Changed or unresolved working/staged `HEAD` after the trusted object ID was
  selected: fail preparation; never reload mutable candidate config.
- Ignored build artifacts that do not change the reviewed scope do not count
  as drift.

This is a local-first consistency check, not protection against a hostile
same-user process continuously racing filesystem operations.

### 10.5 Check failures versus preparation failures

`FAIL`, `UNAVAILABLE`, `TIMEOUT`, and per-check `ERROR` are review data. They do
not prevent Bundle creation or the four Product Reviews.

Invalid configuration, ambiguous resolution, unsafe paths, snapshot drift, and
global cancellation are preparation failures because a trustworthy immutable
context cannot be produced.

## 11. Relationship with Policy and Evidence

### 11.1 Policy

Policy continues to express:

- business invariants;
- semantic architecture rules;
- important team constraints;
- required evidence categories or stable check references.

Policy does not copy Checkstyle, PMD, ESLint, Ruff, import-order, formatting, or
other native rule libraries.

In this first phase, Policy continues to require objective signal categories
through its existing `requiredEvidence` values. The strict V1 Policy Schema has
no `checkId` field and is not reinterpreted. A future explicit Policy version
may add structured `checkId` references; until then, a team documents the
relationship in Mechanical Check configuration/provenance without writing it
into V1 Policy data.

### 11.2 Evidence

Mechanical Checks reuse V1 Evidence as follows:

- `PASS`, `FAIL`, `TIMEOUT`, and execution `ERROR` always have at least one
  command Evidence item from `SafeCommandRunner`.
- Structured parsers may add bounded `TEST` or `STATIC_ANALYSIS` Evidence
  derived from that command.
- `SKIPPED` and `UNAVAILABLE` do not fabricate Evidence or exit codes.
- Check Results reference Evidence IDs; Evidence remains immutable.
- Raw output is stored once in Evidence, not copied into every Check Result.
- Later on-demand Evidence keeps its existing meaning and storage lifecycle.

Preflight and on-demand execution share the same allowlist, runner, redaction,
timeout, output limits, and cancellation behavior. They differ only in when
their Evidence becomes part of the Ledger.

## 12. Role Context integration

There remain exactly four Product Reviewer roles.

| Role         | Included Mechanical categories                                 |
| ------------ | -------------------------------------------------------------- |
| correctness  | compile, typecheck, tests, static defects                      |
| security     | secret, dependency, and security scanning                      |
| architecture | dependency and architecture rules                              |
| test         | test execution, test diagnostics, and coverage-related results |

The resolved Check Definition owns `roles`; the table supplies conservative
built-in defaults.

### 12.1 Role Context protocol versions

`get_role_context` is a public MCP output boundary and is versioned explicitly:

- `RoleContextV1Schema` freezes the existing legacy MCP wire shape exactly.
  The current implementation did not include a `schemaVersion` field, so MC1
  must not add one to legacy output under the name of compatibility.
- `RoleContextV1_1Schema` includes `schemaVersion: "1.1"` and the new
  role-scoped Mechanical fields.
- `StoredRoleContextSchema` is a strict reader union: it accepts the exact
  legacy V1 shape or explicit 1.1 and rejects unknown versions/fields.
- Bundle 1.0 produces only Role Context V1; Bundle 1.1 produces only Role
  Context 1.1.
- The existing exported application type `RoleContext` retains its legacy V1
  meaning. The compatibility protocol export `RoleContextSchema` introduced by
  MC1 aliases `RoleContextV1Schema`; new union-aware call sites use explicit
  new names, avoiding unrelated repository-wide type churn.

MC1 exports and freezes the legacy Role Context JSON Schema and fixture before
introducing 1.1. MC6A updates `get_role_context`; its MCP contract must assert
the exact Bundle-to-Role-Context version mapping.

### 12.2 Role projection

For a Mechanical-enabled Review, Role Context contains:

- role-relevant result summaries;
- role-relevant bounded diagnostics and repository locations;
- referenced Evidence IDs and command IDs;
- status, mode, required behavior, parser, and provenance;
- no unrelated tool stdout/stderr.

The immutable Bundle may contain all preflight Evidence, but
`getRoleContext()` projects only selected summaries and Evidence metadata.
Review agents receive Role Context, not the complete Bundle.

Mechanical Diagnostics do not automatically become Product Findings.
Reviewers remain responsible for:

- relating an objective diagnostic to the requirement and business impact;
- rejecting or lowering false positives;
- selecting severity;
- identifying semantic issues no mechanical tool can find.

A Reviewer can reference existing V1 `ProposedEvidence.commandId` and location.

### 12.3 Diagnostic and Finding association

Association is deterministic and never command-wide:

- A **location-scoped Diagnostic** has at least one repository-relative
  location. It may support a Finding only when the proposed `commandId`
  matches, the Finding primary location and Diagnostic use the same normalized
  path, and their line intervals overlap. A missing `endLine` is treated as a
  single-line interval.
- A **global Diagnostic** has no repository location, such as an overall build,
  compile, full-test, coverage, or aggregate result. It may be displayed as
  related context for one or many Findings, but command ID equality alone
  never changes a file-level Finding to `SUPPORTED`.
- Same command with a different file does not support.
- Same location with a different command does not support.
- One global result related to multiple Findings does not support any of them
  without separate location-scoped Evidence or another existing support rule.

Finalization derives these associations without mutating the Bundle or
Evidence. Policy and graph-path support rules remain unchanged and separately
auditable.

## 13. Result and blocking semantics

### 13.1 Status table

| Status        | Meaning                                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------------- |
| `PASS`        | The applicable check ran, parsing succeeded, and its success condition held.                                   |
| `FAIL`        | The applicable check ran and deterministically reported a violation or non-zero failure result.                |
| `SKIPPED`     | The check intentionally did not run because it was off, not applicable, or optional with an unavailable tool.  |
| `UNAVAILABLE` | An applicable required or blocking check could not start because its allowlisted command/tool was unavailable. |
| `TIMEOUT`     | The allowlisted command exceeded its configured timeout.                                                       |
| `ERROR`       | Execution or required parsing failed in a way that is neither a deterministic tool finding nor timeout.        |

No state other than a completed successful run may be rendered as PASS.

Stable reason codes distinguish, for example:

- `MODE_OFF`
- `NOT_APPLICABLE`
- `OPTIONAL_TOOL_UNAVAILABLE`
- `REQUIRED_COMMAND_NOT_ALLOWLISTED`
- `EXECUTABLE_NOT_FOUND`
- `NON_ZERO_EXIT`
- `PARSER_OUTPUT_MISSING`
- `PARSER_INVALID_OUTPUT`
- `COMMAND_TIMEOUT`
- `SAFE_EXECUTION_ERROR`

### 13.2 Gate algorithm

The Mechanical gate is:

- `NOT_RUN` when Mechanical Checks are disabled, or when they are enabled but
  no check executes and no blocking condition exists;
- `CLEAR` when at least one check executes and no blocking condition exists;
- `BLOCKED` when at least one blocking condition exists.

A blocking condition is:

1. an applicable `mode: blocking` result with `FAIL`, `UNAVAILABLE`,
   `TIMEOUT`, or `ERROR`; or
2. an applicable `required: true` result with `UNAVAILABLE`, `TIMEOUT`, or
   `ERROR`.

`SKIPPED` because a check is `off` or not applicable does not block. Validation
ensures that an applicable required/blocking missing tool is `UNAVAILABLE`, not
`SKIPPED`.

Blocking conditions take precedence over the zero-execution `NOT_RUN` fallback.
When an enabled Plan produces no execution evidence, the Bundle and Report also
record the stable `NO_EXECUTED_MECHANICAL_CHECKS` warning, and CLI/Markdown
output exposes configured, applicable, runnable, executed, skipped, and
unavailable counts. Zero execution must not be presented as an unqualified
successful pass.

Advisory `FAIL` appears in Role Context and Report but does not block.

### 13.3 Final report outcome

The new Report version contains a machine-readable outcome:

- `REVIEW_COMPLETED`
- `BLOCKED_BY_MECHANICAL_CHECKS`

Blocking does not suppress Findings, Evidence, warnings, or Markdown. MCP
finalization succeeds and returns the completed Report with a blocked outcome.
CLI `checks run` may exit non-zero after persisting and printing the result.

The conclusion still states that a clear gate and no Findings do not prove
absolute safety.

## 14. Parser extension model

### 14.1 Port

The application-facing parser port consumes validated, bounded inputs:

```ts
interface MechanicalCheckParser {
  readonly id: string;
  parse(
    input: MechanicalParserInput,
    signal: AbortSignal,
  ): Promise<MechanicalParserOutput>;
}
```

Input contains the resolved Plan entry, command Evidence, and explicitly
allowed output artifacts. It does not expose an arbitrary filesystem API.

Output contains:

- normalized status when structured output determines it;
- bounded summary;
- normalized diagnostics;
- optional derived Evidence;
- warnings.

### 14.2 Initial parser order

1. `generic-exit-code`
2. `junit-xml`
3. `checkstyle-xml`
4. `sarif`

Generic exit code is the mandatory first implementation and works for any
language. XML and SARIF are format adapters, not tool-specific branches.

### 14.3 Artifact safety

- Output artifact globs come from validated Check Definitions.
- Resolved files must remain below the canonical repository root.
- Symlink escapes, absolute paths, and `..` are rejected.
- File count and per-file/aggregate byte limits apply.
- XML entity expansion and external entity resolution are disabled.
- SARIF and XML documents enter as `unknown` and are runtime validated.
- Absolute tool locations are normalized only when they fall inside the
  repository; outside locations are dropped with warnings.
- Messages are redacted before becoming protocol or report data.
- Parser failures produce `ERROR`; they never convert a failed or unknown check
  to PASS.

### 14.4 Display, candidates, and Finding linkage

Three levels remain distinct:

1. Every Check Result is displayed as a deterministic result.
2. Structured parser diagnostics are candidate observations supplied to
   relevant Reviewers; they are not Findings.
3. Reviewer Findings may explicitly link to existing Mechanical Evidence
   through command ID plus location. Finalization derives the association
   without mutating the Bundle or Evidence.

Automatic creation of Product Findings is deferred.

## 15. Security model

### 15.1 Trust boundaries

- Repository files, Pack YAML, native config, parser output, process output,
  and environment values are untrusted inputs.
- Candidate `.agent-review` config is review content, never trusted execution
  configuration for the same Review.
- A Git object ID selected by the scope rules is the only repository-owned
  execution-config trust anchor; mutable path contents are not.
- The execution-config trust anchor controls only `commandId`, Pack, mode,
  parser, role, and enablement. It does not make candidate code trusted.
- Mechanical commands run in the candidate workspace. Candidate-controlled
  package scripts, Maven/Gradle plugins, wrappers, tests, build hooks, and
  runtime code may execute with the local process's OS permissions.
- Team Pack authors may select only pre-allowlisted command IDs.
- Existing allowlisted repository commands are an explicit user trust
  decision and may execute repository code.
- Product Reviewers cannot add Packs, change modes, or propose executable
  commands.

### 15.2 Required controls

1. Strict Zod validation for every Pack, config, result, and parser boundary.
2. Canonical repository paths and no path traversal or symlink escape.
3. No command text in a Check Definition.
4. No execution outside the existing `EvidenceCommandRunner`.
5. `shell: false`, timeout, output limit, cancellation, separate stdout/stderr,
   and redaction for every process.
6. No automatic install, dependency update, build-file change, remote Pack, or
   rule download.
7. Built-in Maven/Gradle templates use offline flags where supported.
8. Parser artifact limits and safe XML/SARIF handling.
9. Provenance and reports contain repository-relative paths only.
10. Role Context omits unrelated raw output.
11. Config, enablement, overrides, and Pack paths are loaded from the trusted
    Git tree; candidate versions receive validation only.
12. The trusted baseline object ID and config hashes are recorded in
    provenance and snapshot hashing.
13. Baseline resolution/read/validation ambiguity fails closed or produces an
    explicit disabled Mechanical state only when trusted `checks.yaml` is
    proven absent; candidate config is never a fallback.

`EvidenceCommandRunner` is a controlled invocation boundary, not an OS sandbox.
Argument arrays, `shell: false`, offline flags, timeout, output limits,
cancellation, and redaction reduce command-construction and evidence-handling
risk; they do not make candidate code safe or prevent its child processes,
plugins, hooks, or runtime code from using the host permissions or network.

Agent Review guarantees that it performs no automatic download and that
built-in templates use offline flags where supported. It does not guarantee
that an explicitly allowlisted command or candidate-controlled build logic
cannot access the network or mutate files outside the reviewed Diff.

### 15.3 Threat-model boundary

The phase protects against malformed or hostile repository/config/parser data
within a normal local-first process. It does not claim database-grade
durability, distributed filesystem semantics, or formal elimination of every
race with another hostile process running as the same OS user.

Mechanical Preflight is intended only for local candidate code that the user
is willing to execute on the machine with the current OS-user privileges. For
an unknown-contributor PR, a malicious repository, or any other untrusted
candidate code, the operator must disable Mechanical Checks or run Agent
Review inside an externally managed container, sandbox, VM, or isolated CI
Runner. This phase does not provision or verify that isolation.

Safe execution of untrusted candidate code, OS-level sandboxing, container
orchestration, and isolated-runner lifecycle management are outside the first
implementation and remain deferred work.

## 16. Backward compatibility and protocol decision

### 16.1 Decision

A controlled additive protocol evolution is required for Mechanical-enabled
Reviews. Existing V1 `"1.0"` Schemas must not be reinterpreted.

Reasons:

- V1 Evidence cannot represent `SKIPPED` or `UNAVAILABLE`.
- V1 Bundle has no resolved Check Plan, role/provenance metadata, diagnostics,
  or gate.
- V1 Report has no machine-readable blocking outcome.
- Encoding these facts into summary strings or Warning details would be
  non-contractual and would defeat cross-language consumers.

### 16.2 Version strategy

- Keep every existing V1 JSON Schema artifact byte-identical.
- Keep `Evidence` 1.0 unchanged.
- Add a separately versioned Mechanical Check protocol.
- Add explicit `ReviewBundle` 1.1, `RoleContext` 1.1, and `ReviewReport` 1.1
  Schemas containing the appropriate Mechanical snapshot, role projection,
  and gate/outcome.
- Freeze the current unversioned-on-wire Role Context shape as the legacy
  `RoleContextV1Schema`/V1 artifact; do not add a field to that legacy output.
- Export named V1 and V1.1 schemas plus a reader union for storage/application
  code.
- Read old 1.0 Ledger data without rewriting it.
- Do not migrate files in place.
- Continue producing 1.0 when `.agent-review/checks.yaml` is absent or
  disabled.
- Produce 1.1 only for an explicitly Mechanical-enabled review.
- Map Bundle 1.0 to legacy Role Context V1 and Bundle 1.1 to explicit Role
  Context 1.1.
- Preserve existing Review Request, Finding, Evidence command, CLI command
  names, and MCP tool names.

The existing `prepare_review` input and concise result remain compatible.
Mechanical details are read from the versioned Bundle/Role Context/Report or
the new CLI checks commands.

Schema contracts must prove:

- committed V1 artifacts did not change;
- V1.1 artifacts regenerate byte for byte;
- legacy Bundle, Role Context, and Report fixtures still load, finalize, and
  render;
- the Role Context reader accepts only legacy V1 or explicit 1.1 and rejects an
  unknown `schemaVersion`;
- a clean packed installation supports both disabled V1 and enabled V1.1
  workflows.

### 16.3 Schema-family version names

Version numbers are local to a Schema family:

- `.agent-review/checks.yaml` with `schemaVersion: "1.0"` is version 1.0 of the
  Mechanical configuration-file format.
- `ReviewBundle`, `RoleContext`, and `ReviewReport` with
  `schemaVersion: "1.1"` are version 1.1 of the public Review protocol family.

The numbers are not required to advance together. A checks-config 1.0 file can
produce a Review protocol 1.1 Bundle/Context/Report. This is not a downgrade or
implicit migration.

## 17. CLI UX

The first explicit Pack-enablement path and every command-execution path must
make the local-code trust decision visible. Human-readable output for
`init --check-pack` and `checks run` states that Mechanical Checks execute
candidate repository code on the current machine and do not provide an OS
sandbox. `checks run` presents that warning before starting Preflight.

JSON output represents the same boundary through a stable warning code:
`MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE`. The warning is not a
claim that trusted execution configuration makes candidate code trustworthy.
No list/detect/explain/validate operation starts candidate code merely to
produce the warning.

### `agent-review checks list`

Lists Pack IDs, source, version, language, configured state, and default modes.
It does not inspect applicability deeply or execute commands.

### `agent-review checks detect`

Shows detected languages, native tools/configs, command allowlist availability,
applicable Pack recommendations, and deterministic reasons. Read-only.

### `agent-review checks explain <id>`

Shows one Pack or Check, its resolved values, applicability, overlay chain,
replacement/deduplication decisions, command ID, parser, roles, and provenance.
No absolute paths.

### `agent-review checks validate`

Validates:

- checks config and Pack schemas;
- contained paths;
- unique IDs;
- command references;
- parser IDs;
- replacement cycles;
- merge conflicts;
- blocking/required invariants.

It does not execute checks.

### `agent-review checks run`

Uses the same preparation and preflight orchestration as normal Review. It
creates an immutable review Ledger, returns the review ID and gate, and does
not create a second standalone execution lifecycle. It may finalize a
Finding-empty report for inspection. It is appropriate only when the user is
willing to execute the candidate code locally; otherwise Mechanical Checks
must remain disabled or the whole command must run in an externally isolated
environment.

### `agent-review init --check-pack <pack>`

Explicitly enables a Pack and safely adds required configuration:

- preview/validate the selected built-in Pack;
- atomically create or merge `checks.yaml` and missing allowlist entries;
- preserve unrelated existing content and comments where practical;
- fail on command ID conflicts;
- never modify repository build or native rule files.

The command does not mark its own uncommitted output as trusted. For
working-tree/staged Review, the new configuration becomes eligible only after
it is committed and therefore part of a later Review's `HEAD` baseline.
Enabling a Pack also displays the unsandboxed-candidate-code warning because a
later trusted-baseline Review may execute the selected command against
candidate code.

Plain `agent-review init` retains its current V1 output and behavior.

All commands support existing `--json` conventions and stable exit codes.

## 18. Built-in Pack strategy

### 18.1 Conservative defaults

Built-in Packs are definitions and detection hints, not bundled tool binaries.
They run only through a locally available, explicitly allowlisted command ID.

`generic-core` provides language-neutral capabilities for already allowlisted
build, test, lint/static-analysis, and secret-scan commands. Missing optional
commands are skipped.

### 18.2 Repository-native first

- `typescript-core` prefers existing package-manager scripts and ESLint/
  TypeScript configuration.
- `java-core` prefers repository wrappers and existing Checkstyle, PMD,
  SpotBugs, and ArchUnit configuration.
- Native configuration files remain the rule source of truth.
- Built-in fallback definitions are suppressed when the same capability is
  already provided by a detected native check.

### 18.3 First implementation scope

The first release implements:

- `generic-core`;
- `typescript-core`;
- `java-core`;
- TypeScript and Java fixtures proving native detection, optional unavailability,
  advisory failure, blocking failure, and no project mutation.

`java-spring`, `python-core`, `go-core`, and organization-specific Packs are
deferred, while the framework must accept those future language IDs.

## 19. Failure and degradation behavior

| Scenario                                                   | Behavior                                                                                                                          |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Trusted `checks.yaml` proven absent/disabled               | Use unchanged V1 workflow and Schema 1.0; candidate config cannot enable it.                                                      |
| Candidate adds/changes Agent Review execution config       | Validate and review it, but resolve the Plan from the trusted baseline only.                                                      |
| Trusted base/HEAD commit cannot be resolved or read        | Fail Preparation with a stable safe error; never fall back to candidate files.                                                    |
| Trusted execution config is invalid or source is ambiguous | Fail Preparation before execution.                                                                                                |
| Candidate execution config is invalid                      | Record candidate-validation diagnostics for Reviewers; do not alter an otherwise valid trusted Plan.                              |
| Optional command/tool missing                              | `SKIPPED`; never PASS.                                                                                                            |
| Required or blocking command/tool missing                  | `UNAVAILABLE`; gate blocks.                                                                                                       |
| Advisory command exits non-zero                            | `FAIL`; report and reviewers see it; gate remains clear unless another required rule blocks.                                      |
| Blocking command exits non-zero                            | `FAIL`; gate blocks; Bundle, Reviews, and Report still proceed.                                                                   |
| Command times out                                          | `TIMEOUT`; apply mode/required gate rules.                                                                                        |
| Command cannot execute safely                              | `ERROR`; retain redacted Evidence when available.                                                                                 |
| Required parser output absent/malformed                    | `ERROR`; retain command Evidence; never PASS.                                                                                     |
| Check not applicable to frozen changes                     | `SKIPPED/NOT_APPLICABLE`; does not block.                                                                                         |
| Enabled Plan has no executed check and no blocker          | Gate is `NOT_RUN`; emit `NO_EXECUTED_MECHANICAL_CHECKS` and expose execution counts.                                              |
| Invalid Pack/config/conflict                               | Preparation or `checks validate` fails before execution.                                                                          |
| Parser diagnostic path escapes repository                  | Drop diagnostic, add warning; fail the check if the parser contract cannot produce trustworthy output.                            |
| Workspace changes during preflight                         | Fail preparation; publish no mismatched Bundle.                                                                                   |
| Global cancellation                                        | Stop; publish no partial Bundle.                                                                                                  |
| CRG unavailable                                            | Existing Basic fallback remains independent of Mechanical Checks.                                                                 |
| Report finalization after blocked gate                     | Generate and persist complete JSON/Markdown with blocked outcome.                                                                 |
| Candidate code is not trusted for local execution          | Keep Mechanical Checks disabled, or run the entire workflow in an external sandbox/container/isolated CI Runner.                  |
| Mechanical Preflight is explicitly enabled                 | Warn that the allowlisted command runs candidate code without an OS sandbox; trusted config does not change candidate-code trust. |

## 20. Acceptance criteria

1. V1 historical design and Task 1-17 plan remain unchanged.
2. No Mechanical Check configuration preserves the existing V1 CLI/MCP flow
   and produces Schema 1.0.
3. Mechanical Checks are explicitly enabled and produce versioned 1.1 Bundle,
   Role Context, and Report objects.
4. Existing V1 JSON Schema artifacts remain byte-identical.
5. Legacy V1 Ledger fixtures load and finalize without migration.
6. Pack, Check, config, result, diagnostic, provenance, and gate schemas reject
   unknown fields.
7. The framework accepts language identifiers beyond first-stage languages.
8. Merge output is independent of YAML order and filesystem enumeration.
9. Same-precedence incompatible conflicts fail instead of last-write-wins.
10. Repository-native capabilities suppress equivalent generic fallbacks.
11. Team overrides deterministically win and remain visible in provenance.
12. No Pack can provide executable text or bypass the evidence allowlist.
13. Detection executes no repository command and performs no write or network
    download.
14. Optional missing tools are SKIPPED; required/blocking missing tools are
    UNAVAILABLE.
15. PASS is emitted only after a completed successful run and required parse.
16. Every executed check uses the existing safe Evidence runner.
17. Preflight command output remains bounded and redacted.
18. A Mechanical-enabled Bundle is persisted once after preflight; it is never
    silently mutated.
19. Snapshot hash changes when the Plan, results, diagnostics, provenance, or
    preflight Evidence changes.
20. Workspace drift during preflight prevents publishing mismatched Evidence.
21. Each Reviewer receives only check summaries and diagnostics for its role.
22. No fifth Reviewer is introduced.
23. Mechanical diagnostics do not automatically become Product Findings.
24. Explicit command-and-location linkage can associate a Reviewer Finding
    with preflight Evidence without mutating the Bundle.
25. Advisory failures do not block the final outcome.
26. Blocking failures and required execution failures do block the final
    outcome.
27. A blocked outcome still produces deterministic JSON and Markdown Reports.
28. On-demand V1 Evidence command semantics remain unchanged.
29. Policy files retain semantic rules; native mechanical rule sets are not
    copied into Policy.
30. Generic exit code, JUnit XML, Checkstyle XML, and SARIF parsers share one
    parser port and bounded artifact reader.
31. CLI list/detect/explain/validate operations are read-only.
32. `checks run` and normal prepare use the same preflight orchestrator.
33. `init --check-pack` makes only explicit, atomic Agent Review config changes
    and never edits project build files.
34. The packed CLI passes clean-install V1 and Mechanical-enabled contract
    scenarios on Node 24 without CRG.
35. Branch and commit Reviews load `.agent-review/config.yaml`, `checks.yaml`,
    and referenced team Packs only from the resolved trusted base commit.
36. Working-tree and staged Reviews load execution configuration only from the
    resolved current `HEAD`, never the mutable working tree or index.
37. Candidate Agent Review config changes remain reviewable and purely
    validated but cannot influence their own Review's Plan or executed command.
38. Missing/invalid/ambiguous trusted sources fail safely or disable Mechanical
    Checks only when trusted `checks.yaml` absence is proven; candidate config
    is never a fallback.
39. The Mechanical snapshot and hash record the trusted execution-config commit
    and content hashes.
40. Legacy Bundle 1.0 produces the exact legacy Role Context V1 shape; Bundle
    1.1 produces explicit Role Context 1.1.
41. Legacy Role Context V1 artifacts remain byte-stable, and the reader union
    rejects unknown versions.
42. A location-scoped Diagnostic supports a Finding only for matching command,
    normalized file, and overlapping lines.
43. A global/no-location Diagnostic is context only and never command-wide
    support for one or many file-level Findings.
44. Checks-config Schema 1.0 and public Review protocol 1.1 are independent
    Schema families whose version numbers need not match.
45. Trusted execution configuration controls Plan authority but does not mark
    candidate source or command-reachable code as trusted.
46. Mechanical commands run in the candidate workspace only through the
    existing controlled runner; that runner and its safeguards are not an OS
    sandbox.
47. Pack enablement and `checks run` expose the unsandboxed-candidate-code
    boundary in human-readable output and through the stable JSON warning code
    `MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE`.
48. Documentation tells operators to disable Mechanical Checks for untrusted
    candidate code or execute Agent Review inside external isolation; the
    phase does not claim to provide that isolation.

## 21. Deferred work

- `java-spring`, `python-core`, and `go-core` Pack implementations.
- Remote or signed Pack registries.
- Independent out-of-band activation/trust registry for uncommitted execution
  configuration; the first implementation trusts Git baselines only.
- Structured Policy-to-`checkId` references through a future explicit Policy
  version.
- Automatic Product Finding creation from Mechanical Diagnostics.
- Parallel preflight scheduling and resource budgets.
- Incremental or cached check results.
- Coverage format normalization beyond initial parser scope.
- Cross-repository checks.
- OS-level network/process sandboxing, container orchestration, and isolated
  CI Runner lifecycle for untrusted candidate-code execution.
- Dashboard, central Ledger, SSO/RBAC, and Java Control Plane.
- Hosted policy/Pack distribution.

No deferred item is an implicit requirement for MC1-MC10.
