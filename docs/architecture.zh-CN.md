# 架构

[English](architecture.md) · 中文

本文描述当前已实现架构。未来 Java 控制面不属于当前运行时。

Agent Review V1 是一个本地进程，提供 `agent-review` CLI 和 stdio MCP 服务两个交付入口。二者都是同一应用组合根之上的薄适配层，并把审查状态保存在选定的 Git 仓库中。

## 依赖方向

自动化架构检查强制执行以下依赖方向：

```text
protocol <- domain <- application <- adapters/report <- delivery/composition
```

- `src/protocol`：版本化 Zod Schema 与由其推导的传输无关类型。
- `src/domain`：确定性规则、哈希和状态转换，不依赖 Node API 或 Provider SDK。
- `src/application`：协调 Git 变更、代码智能、Policy、Evidence、持久化和角色上下文投影端口，不导入具体适配器。
- `src/adapters`：集成 Git、CRG、YAML 配置、Evidence 进程和本地文件。
- `src/report`：渲染协议或领域对象已表达的数据。
- `src/cli`、`src/mcp`、`src/composition-root.ts`：交付与装配层。

MCP SDK、Commander、Execa、文件系统和 CRG 专属类型必须停留在适配器或交付边界。

## 审查生命周期

```text
Git 快照 + 请求
        |
        v
不可变 ReviewBundle ----> 按角色隔离的 Reviewer 上下文
        |                              |
        |                              v
        |                       已校验 Findings
        v                              |
允许列表 Evidence --------------------+
        |
        v
确定性 JSON + Markdown 报告
```

Prepare 会规范化目标仓库、收集指定 Git 范围、选择代码智能 Provider、匹配项目 Policy，并持久化带内容派生 `snapshotHash` 的唯一 Bundle。后续操作通过 `reviewId` 寻址，Finding 提交必须保留该快照哈希。角色上下文是只读投影，不是可变共享会话。

本地存储使用 `.agent-review/reviews/<reviewId>/` 保存 Bundle、Findings、Evidence 和最终报告。读写均进行运行时校验，报告不会替换不可变 Bundle。

## Mechanical Preflight 扩展

Mechanical Checks 在不改变分层方向的前提下增加一个可选准备阶段：

```text
按 scope 选定的可信 Git 对象 -> 已校验 Pack Plan
候选工作区                    -> 受控顺序命令
Evidence + Parser 输出         -> 六态结果 -> Gate
                                      |
                                      v
                              不可变 Bundle 1.1
```

Git 适配器从不可变可信对象读取执行配置；Pack、配置加载和可执行文件解析属于适配器；应用层复用现有 `EvidenceCommandRunner`；六态分类与 Gate 是纯领域规则；协议 Schema 承载结果快照。候选文件系统只是命令工作目录，不是执行配置的回退来源。

Prepare 在内存中累积全部检查、验证工作区指纹，并只创建一次 Bundle。单个检查失败、超时、不可用、错误或阻塞不会停止后续 Plan 条目；只有全局取消才停止流程并禁止发布部分 Bundle。阻塞 Gate 仍允许四个产品 Reviewer 与确定性最终报告继续执行。

## 代码智能

代码智能通过 `CodeIntelligenceProvider` 进入应用层。Basic Provider 始终可用，只提供变更源码文件，并明确报告覆盖有限。CRG 适配器把 Provider 专属 MCP 结果转换成同一 `CodeIntelligenceSnapshot`。

`provider: auto` 在 CRG 不可用或失败时回退到 Basic，并记录 `CRG_UNAVAILABLE` 或 `CRG_FALLBACK`；`provider: crg` 则直接失败。领域模型和公开应用端口均不依赖 CRG。

## 本地优先边界

V1 没有应用服务器、数据库服务器、队列、模型 API Key 或共享 Reviewer 记忆。Reviewer 编排属于 Codex 等宿主；Agent Review 只提供不可变输入、校验、确定性 Evidence 执行和报告。远程 Java 控制面仅作为未来方向记录，不属于当前运行时。
