# Security model

English · [中文](security.zh-CN.md)

Agent Review V1 treats repository paths, Git output, YAML and JSON files, MCP requests, CRG responses, environment variables, reviewer submissions, and process results as untrusted boundary data. Runtime schemas validate those values before they enter application or domain code.

## Controls

- Repository roots are canonicalized. Repository-relative paths and review IDs are validated before filesystem access, and review storage rejects unsafe links or paths outside the selected repository.
- Executables are invoked with argument arrays and `shell: false`. A reviewer cannot supply a command to execute.
- Evidence commands are selected only by stable ID from `.agent-review/config.yaml`. Every execution has cancellation, timeout, capture limits, separate stdout/stderr, and duration and exit-state recording.
- Environment variables whose names include `TOKEN`, `SECRET`, `PASSWORD`, or `KEY` are redacted before Evidence truncation or persistence. This covers complete literal values and continuous literal prefixes produced by capture or Evidence truncation; encoded, split, reordered, or otherwise transformed secrets are outside this guarantee.
- The immutable `ReviewBundle` excludes raw environment values, the Author's transcript, hidden reasoning, self-assessment, identity, model name, and reputation. Reviewers receive independent role-scoped projections and no mutable shared reviewer memory.
- Findings are schema-validated, carry precise repository-relative locations, and remain proposed or questioned until independent evidence supports later state transitions. A reviewer cannot verify its own claim.
- Public MCP errors use stable codes rather than serializing internal exceptions or raw process output.

## Trust and responsibility boundaries

The user running Agent Review controls the selected local repository, installed executables, repository configuration, and host reviewer orchestration. CRG relations and reviewer claims provide context; they are not proof that code executed or a test passed. Only recorded deterministic evidence supports those claims.

`doctor` reports missing CRG as a failed optional-dependency check. Normal `provider: auto` reviews remain available through the Basic provider and explicitly record reduced context.

Source installation, builds, tests, package-manager scripts, plugins, and repository tooling can also execute code before or outside a Review. `pnpm install`, `pnpm build`, `pnpm test`, `pnpm verify`, Maven/Gradle tasks, and similar commands must be treated as candidate-code execution. For an untrusted repository, run those commands only in an externally isolated environment with no valuable credentials or writable host data.

## Mechanical Checks trust boundary

Mechanical execution configuration and candidate code are separate trust decisions. The trusted execution configuration chooses the Pack, command ID, mode, parser, roles, and enablement that may enter the Plan. It does not attest the selected source tree: trusted execution configuration does not make candidate code trusted.

The trusted Git object is fixed by Review scope:

| Review scope   | Trusted execution configuration                       |
| -------------- | ----------------------------------------------------- |
| `branch`       | resolved base commit recorded in the ChangeSet        |
| `commit`       | resolved base/parent commit recorded in the ChangeSet |
| `working-tree` | current `HEAD`, never the mutable working tree        |
| `staged`       | current `HEAD`, never the index                       |

Agent Review reads `.agent-review/config.yaml`, `.agent-review/checks.yaml`, and referenced `.agent-review/check-packs/*.yaml` from that immutable Git tree without checkout. Candidate configuration receives validation only and is never a fallback. A missing trusted `checks.yaml` means disabled; an unreadable or invalid trusted source fails safely. Candidate additions, removals, enablement, overrides, parsers, roles, or command IDs cannot alter their own Review. Commit the configuration before a later Review can activate it.

The selected command runs in the candidate workspace. Candidate-controlled package scripts, Maven/Gradle plugins, wrappers, tests, build hooks, and runtime code can execute with the current OS-user permissions and may start child processes, access the network, or mutate data outside the Diff.

`EvidenceCommandRunner`, executable/argument arrays, `shell: false`, offline flags, timeout, output limits, cancellation, separate capture, and redaction constrain invocation and stored Evidence. They are not an OS sandbox and do not prove candidate code safe. The stable warning code `MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE` exposes this boundary in JSON; human output warns before execution.

For an unknown-contributor PR, a malicious repository, or any other untrusted candidate, disable Mechanical Checks or run Agent Review in an externally managed container, sandbox, VM, or isolated CI Runner. Agent Review does not provide or orchestrate an in-product OS sandbox, container, VM, or isolated CI Runner. It also performs no automatic tool installation, dependency update, build-file edit, ruleset download, or remote Pack fetch.

## V1 exclusions and residual risk

V1 and the Mechanical extension do not promise protection from a hostile process with the same OS-user privileges continuously racing filesystem operations, arbitrary `SIGKILL` or power-loss durability, NFS/SMB/cloud-synced multi-writer semantics, or elimination of every cross-platform TOCTOU race. Neither is a remote sandbox.

There is no hosted service, authentication system, tenant isolation, shared database, or network control plane in V1. Those concerns require a separate architecture and threat model.
