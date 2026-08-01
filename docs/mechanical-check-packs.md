# Mechanical Check Packs

> **中文摘要：** Mechanical Check Packs 是显式启用的 Preflight 扩展。它从 scope 对应的可信 Git 对象解析确定性 Plan，只运行允许列表命令 ID，并把六态结果与 Gate 写入 Review 1.1。缺少或禁用 `.agent-review/checks.yaml` 时，V1 流程保持不变。可信配置只控制 Plan 权限，不会让候选代码可信；对不可信代码应禁用 Mechanical Checks 或使用外部隔离环境。

Mechanical Check Packs are an opt-in preflight extension to Agent Review. They resolve a deterministic Plan from trusted configuration, run only allowlisted command IDs through the existing runner, parse bounded results, and attach a six-state Mechanical snapshot and gate to Review protocol 1.1. With `.agent-review/checks.yaml` absent or disabled, Agent Review uses the unchanged V1 workflow.

This release ships `generic-core`, `typescript-core`, and `java-core`. It does not implement every language: Python, Go, Spring-specific, remote, and organization-specific Packs remain future or operator-authored work.

## Inspect and enable a Pack

The read-only commands do not execute candidate code:

```bash
agent-review checks list
agent-review checks detect
agent-review checks explain typescript-typecheck
agent-review checks validate
```

Enable a built-in Pack explicitly:

```bash
agent-review init --check-pack typescript-core
git diff -- .agent-review/config.yaml .agent-review/checks.yaml
git add .agent-review/config.yaml .agent-review/checks.yaml
git commit -m "chore: enable trusted mechanical checks"
agent-review checks run
```

Initialization creates or updates only Agent Review configuration. There is no automatic installation, dependency update, build-file edit, or ruleset download, and there are no remote Packs. The generated change is pending candidate configuration: commit the configuration before a later Review can activate it from a trusted baseline.

`checks run` and normal Mechanical-enabled `prepare` use the same preflight orchestrator. JSON output includes `MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE`; human output presents the equivalent warning before execution. A blocked gate returns the documented CLI status while still persisting the Bundle and complete Report.

## Trusted execution configuration

Review content and execution authority come from different repository views:

| Review scope   | Trusted execution configuration                               |
| -------------- | ------------------------------------------------------------- |
| `branch`       | resolved trusted base commit recorded in the ChangeSet        |
| `commit`       | resolved trusted base/parent commit recorded in the ChangeSet |
| `working-tree` | current `HEAD`, never the mutable working tree                |
| `staged`       | current `HEAD`, never the index                               |

Agent Review reads `.agent-review/config.yaml`, `.agent-review/checks.yaml`, and explicitly referenced `.agent-review/check-packs/*.yaml` from that immutable Git object without checkout. Candidate versions receive candidate validation only: they may appear as warnings and review content, but they cannot add, remove, enable, disable, override, or replace a command, Pack, parser, role, or mode in the same Review.

Known absence of trusted `checks.yaml` means Mechanical Checks are disabled. Unreadable Git objects, invalid trusted configuration, ambiguous sources, escaping paths, remote URLs, cycles, unknown replacements, or merge conflicts fail safely. Agent Review never falls back to candidate configuration.

Trusted execution configuration controls Plan authority only. The selected allowlisted command still runs in the candidate workspace.

## Configuration and merge rules

`.agent-review/checks.yaml` uses the independent checks-config Schema family `"1.0"`:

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
  - checkId: typescript-lint
    mode: blocking
    required: true
```

The deterministic precedence is:

```text
BUILTIN < REPOSITORY_NATIVE < TEAM PACK < TEAM OVERRIDE
```

Arrays replace as a whole rather than concatenate. Same-priority conflicts, replacement cycles, and unknown replacement targets fail. Only definitions with identical semantic and execution behavior deduplicate. YAML order and filesystem enumeration order do not change the final Plan. Provenance records the trusted commit, configuration content hashes, winning values, and suppressions.

## Author a local team Pack

Place a strictly validated YAML file under `.agent-review/check-packs/` and reference it explicitly from trusted `checks.yaml`:

```yaml
schemaVersion: "1.0"
packId: team-typescript
displayName: Team TypeScript checks
packVersion: "1"
languages: [typescript]
checks:
  - checkId: team-api-lint
    displayName: Team API lint
    language: typescript
    applicability:
      scope: changed-files
      globs: ["src/**/*.ts"]
    commandId: team-api-lint
    mode: advisory
    required: false
    roles: [correctness, architecture]
    parser:
      id: generic-exit-code
```

A Check Definition contains a stable `commandId`, never command text. That ID must already exist in the trusted V1 `.agent-review/config.yaml` allowlist. Supported parsers are `generic-exit-code`, `junit-xml`, `checkstyle-xml`, and `sarif`; artifact paths must remain repository-relative and are bounded before parsing. Remote URLs and repository escapes are rejected.

Pack resolution can produce `PASS`, `FAIL`, `SKIPPED`, `UNAVAILABLE`, `TIMEOUT`, or `ERROR`. Advisory failures do not block. Blocking failures and required execution failures do. `SKIPPED` and `UNAVAILABLE` do not fabricate Evidence; executed checks retain V1 Evidence.

## Execution safety and offline behavior

Candidate-controlled package scripts, Maven/Gradle plugins, wrappers, tests, build hooks, and runtime code may be reached by an allowlisted command. They run with the Agent Review process's OS-user permissions and may spawn children, use the network, or mutate files outside the Diff.

`EvidenceCommandRunner`, executable plus argument arrays, `shell: false`, offline flags, timeout, output limits, cancellation, separate stdout/stderr capture, and redaction are controlled-invocation and evidence-handling safeguards. They are not an OS sandbox and are not proof that candidate code is safe. Offline flags are used where supported, but Agent Review cannot guarantee that candidate-controlled logic will honor them or avoid the network.

For an unknown-contributor PR, malicious repository, or other untrusted code, keep Mechanical Checks disabled or use an externally managed container, sandbox, VM, or isolated CI Runner. This release does not provide OS isolation, sandbox or container orchestration, VM lifecycle, or isolated CI provisioning.

## Protocol compatibility

Checks-config `"1.0"` and the public Review Bundle, Role Context, and Report `"1.1"` are independent Schema families; their numbers do not advance together. A Mechanical-enabled review produces public 1.1 objects, while absent or disabled configuration preserves Bundle/Report 1.0 and the exact legacy Role Context V1 wire shape. No stored V1 file is migrated in place.

Mechanical Diagnostics are bounded candidate observations, not automatic Product Findings. Location-scoped support requires the same command, normalized file, and overlapping lines. Global Diagnostics remain context only.
