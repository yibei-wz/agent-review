# Codex 产品集成

[English](README.md) · 中文

本目录说明 Codex 如何把 Agent Review 作为产品能力使用。

安装公开 CLI 并确认命令可用后，初始化目标仓库：

```bash
npm install --global @yibei-wz/agent-review@latest
agent-review --version
agent-review --repository /path/to/target setup
```

维护者也可以从源码构建 CLI；[快速开始](../../docs/quick-start.md) 保留了源码和本地 tarball 验证流程。

该命令先只读检测语言并展示一次确认，然后安装 MCP 注册、Skill、四个产品 Reviewer、基础配置和待信任的 Mechanical Packs，最后运行 `doctor`。它不会运行目标仓库代码，也不会提交生成文件。`--yes` 仅用于明确的非交互初始化；Mechanical 配置仍须人工审查并提交，才能成为可信基线。

生成的 MCP 注册会调用 `agent-review`。启动或重启 Codex 前，请在同一环境确认 `agent-review --version` 可用，并确保 npm 全局可执行目录位于 Codex 可见的 `PATH`。后续升级可重新运行上述 npm 安装命令。

安装后的工作流如下：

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
