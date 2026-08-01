# Protocol

> **中文摘要：** 本页是当前协议的英文权威参考。Agent Review 使用 Zod 校验、语言无关的 JSON 对象；普通 V1 Review 保持 Bundle/Report 1.0 与旧 Role Context 形状，启用 Mechanical Checks 的 Review 使用显式的 Bundle、Role Context、Report 1.1。所有外部数据在边界校验前均视为 `unknown`，破坏性变化必须升级版本并提供迁移说明。

Agent Review uses transport-neutral JSON objects validated by Zod. The unchanged V1 public objects carry:

```json
{ "schemaVersion": "1.0" }
```

Mechanical-enabled Reviews use explicit Review Bundle, Role Context, and Review Report 1.1 objects. The language-neutral JSON Schemas in `schemas/` are the public contract.

Legacy V1 schemas:

- `review-request.schema.json`
- `change-set.schema.json`
- `code-intelligence.schema.json`
- `policy.schema.json`
- `evidence-config.schema.json`
- `evidence.schema.json`
- `finding.schema.json`
- `review-bundle.schema.json`
- `review-report.schema.json`

Mechanical configuration and result schemas:

- `check-pack.schema.json`
- `checks-config.schema.json`
- `mechanical-check.schema.json`

Additive public Review schemas:

- `review-bundle-v1.1.schema.json`
- `role-context-v1.schema.json`
- `role-context-v1.1.schema.json`
- `review-report-v1.1.schema.json`

External JSON, YAML, Git, MCP, and provider values remain `unknown` until the owning boundary validates them. TypeScript implementation types, Node paths, MCP SDK result types, and storage details are not part of the cross-language contract.

## MCP tools

The stdio MCP server exposes exactly these V1 tools:

| Tool                  | Purpose                                                |
| --------------------- | ------------------------------------------------------ |
| `prepare_review`      | Freeze selected Git changes into one immutable review. |
| `get_review_bundle`   | Read the immutable bundle and its provenance.          |
| `get_role_context`    | Read a role-scoped reviewer projection.                |
| `submit_findings`     | Validate and persist findings for one role.            |
| `run_evidence_checks` | Run selected allowlisted evidence command IDs.         |
| `finalize_review`     | Build and persist deterministic reports.               |
| `get_review_report`   | Retrieve the finalized JSON and Markdown report.       |

Tool arguments are defined by the server's advertised JSON Schemas. Successful calls return structured content shaped as:

```json
{ "ok": true, "result": {} }
```

Failures return no raw internal error text:

```json
{ "ok": false, "error": { "code": "INVALID_INPUT" } }
```

The MCP envelope is a delivery concern; the object inside `result` continues to follow the versioned protocol schema where applicable.

## Compatibility rules

All existing V1 Schema artifacts remain byte-identical. A Review with Mechanical Checks absent or disabled continues to produce Bundle and Report 1.0; stored 1.0 artifacts are read without rewriting or in-place migration. A Mechanical-enabled Review produces Bundle and Report 1.1.

The legacy Role Context was historically unversioned on the wire. Bundle 1.0 maps to the exact legacy Role Context V1 wire shape. Bundle 1.1 maps to explicit Role Context 1.1. Readers accept those two forms and reject unknown versions.

The checks-config Schema family `"1.0"` is independent from the public Review Bundle, Role Context, and Report family `"1.1"`. Their version numbers are not required to advance together: checks-config 1.0 can produce public Review 1.1 without a downgrade or migration.

Mechanical Diagnostics are candidate observations rather than Product Findings. A location-scoped Diagnostic can support a Finding only when command IDs match and the two use the same normalized repository path and overlapping line intervals. A global Diagnostic is context only and never supports a file-level Finding by command ID alone. Finalization derives this association without mutating the Bundle, Evidence, or Finding.

A breaking field or semantic change requires an explicit schema-version change and migration note; V1 does not silently reinterpret `schemaVersion: "1.0"`. The future Java control plane must consume these language-neutral contracts over separately versioned HTTPS/JSON endpoints rather than sharing TypeScript types or local storage.
