# Codex product integration

English · [中文](README.zh-CN.md)

This directory documents how Codex consumes Agent Review as a product.

After `pnpm build`:

1. Use the active `mcp_servers.agent_review` registration in `.codex/config.toml`.
2. Invoke `.agents/skills/review-current-changes/SKILL.md` from the coordinator.
3. The coordinator calls `prepare_review` and records the immutable `reviewId` and `snapshotHash`.
4. It spawns the four product reviewers and gives each only the `reviewId` and assigned role.
5. Each reviewer calls `get_role_context`, reviews its isolated projection, and returns structured findings to the coordinator.
6. After every reviewer returns, the coordinator calls `submit_findings` once per role.
7. The coordinator may run only configured evidence command IDs, then calls `finalize_review` and `get_review_report`.

A blocked Mechanical preflight does not end reviewer orchestration. The Bundle and role contexts remain publishable inputs, all four Product Reviewers still return and submit Findings before finalization, and the final Report records both their Findings and the `BLOCKED_BY_MECHANICAL_CHECKS` gate. Blocking is a Review outcome, not an MCP transport failure.

The coordinator registration allowlists all seven workflow tools. Each product
reviewer overrides that same `agent_review` server with
`enabled_tools = ["get_role_context"]`. These custom-agent overrides are the
MCP capability boundary. The read-only filesystem sandbox remains an independent
safeguard.

The product reviewer profiles are:

- `.codex/agents/product-correctness-reviewer.toml`
- `.codex/agents/product-security-reviewer.toml`
- `.codex/agents/product-architecture-reviewer.toml`
- `.codex/agents/product-test-reviewer.toml`

The Author's transcript, implementation reasoning, self-assessment, identity, and reputation must not be copied into the ReviewBundle or forwarded to a reviewer. Reviewer agents remain read-only; they do not submit, run evidence, or finalize reviews themselves.
