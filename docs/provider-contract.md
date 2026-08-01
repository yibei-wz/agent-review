# Code-intelligence provider contract

> **中文摘要：** 代码智能通过应用层拥有的 `CodeIntelligenceProvider` 端口提供可选增强。Provider 必须支持取消、校验外部数据、返回确定排序和仓库相对位置，并保留来源与 warning；不能为了 Prepare 执行仓库代码。Basic 始终可用且明确有限覆盖，CRG 失败时 `auto` 显式回退，`crg` 模式则失败。

Code intelligence is optional enrichment behind the application-owned `CodeIntelligenceProvider` port:

```ts
interface CodeIntelligenceProvider {
  readonly id: string;
  available(repositoryRoot: string, signal: AbortSignal): Promise<boolean>;
  analyze(
    changeSet: ChangeSet,
    signal: AbortSignal,
  ): Promise<CodeIntelligenceSnapshot>;
}
```

Implementations must:

- honor cancellation before and during external work;
- report availability without leaking provider-specific types;
- validate all external data before normalization;
- return a `schemaVersion: "1.0"` `CodeIntelligenceSnapshot` with repository-relative locations;
- identify the selected provider and preserve explicit warnings and provenance;
- produce deterministic ordering for equivalent input;
- avoid executing repository code merely to prepare a review.

Every implementation must pass the shared provider contract suite for valid snapshots, warnings, deterministic output, and path safety. Cancellation is covered by provider-specific tests.

## V1 providers

`BasicCodeIntelligenceProvider` is always available. It represents changed source files as file symbols and emits `LIMITED_CODE_INTELLIGENCE`; it does not claim symbol extraction, impact paths, or related-test discovery.

`CrgCodeIntelligenceProvider` owns CRG MCP startup, tool sequencing, validation, and normalization. Raw CRG tool names, arguments, nodes, edges, and errors do not cross the adapter boundary. CRG availability, startup, protocol, and tool-execution failures remain distinguishable at the adapter boundary.

Provider selection is explicit:

- `basic` always uses Basic;
- `crg` requires CRG and fails when unavailable;
- `auto` prefers CRG, falls back to Basic on absence or analysis failure, and records `CRG_UNAVAILABLE` or `CRG_FALLBACK` in the snapshot and bundle warnings.

## Adding a provider

A future provider should implement the existing port and normalization contract, add shared contract tests and focused adapter tests, and be wired only in the composition root and selector. It must not add provider fields to public V1 objects or make application/domain code depend on a provider SDK. A breaking public capability requires a separately approved protocol version.
