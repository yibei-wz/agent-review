# Codex 产品集成

[English](README.md) · 中文

本目录说明 Codex 如何把 Agent Review 作为产品能力使用。

完成 `pnpm build` 后：

1. 使用 `.codex/config.toml` 中启用的 `mcp_servers.agent_review` 注册。
2. 由协调者调用 `.agents/skills/review-current-changes/SKILL.md`。
3. 协调者调用 `prepare_review`，记录不可变 `reviewId` 与 `snapshotHash`。
4. 协调者启动四个产品 Reviewer，并只向每个 Reviewer 提供 `reviewId` 和分配角色。
5. 每个 Reviewer 调用 `get_role_context`，审查隔离投影，并向协调者返回结构化 Findings。
6. 全部 Reviewer 返回后，协调者按角色各调用一次 `submit_findings`。
7. 协调者只能运行已配置的 Evidence 命令 ID，随后调用 `finalize_review` 和 `get_review_report`。

Mechanical Preflight 阻塞不会终止 Reviewer 编排。Bundle 与角色上下文仍可作为输入，四个产品 Reviewer 仍会在 Finalize 前返回并提交 Findings，最终报告同时记录 Findings 与 `BLOCKED_BY_MECHANICAL_CHECKS` Gate。阻塞是 Review 结果，不是 MCP 传输失败。

协调者注册允许全部七个工作流工具。每个产品 Reviewer 会覆盖同一个 `agent_review` Server，并设置 `enabled_tools = ["get_role_context"]`。这些自定义 Agent 覆盖构成 MCP 能力边界；只读文件系统沙箱是独立防护层。

产品 Reviewer 配置包括：

- `.codex/agents/product-correctness-reviewer.toml`
- `.codex/agents/product-security-reviewer.toml`
- `.codex/agents/product-architecture-reviewer.toml`
- `.codex/agents/product-test-reviewer.toml`

不得把 Author 对话、实现推理、自评、身份或声誉复制进 ReviewBundle 或转发给 Reviewer。Reviewer Agent 保持只读，不自行提交 Finding、运行 Evidence 或 Finalize Review。
