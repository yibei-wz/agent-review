# 审查工作流

[English](review-workflow.en.md) · 中文

Agent Review 把宿主智能体的概率判断与确定性执行内核分开。宿主负责启动 Reviewer；内核负责冻结输入、投影上下文、校验数据、运行允许列表 Evidence 和生成报告。

## 生命周期

```mermaid
sequenceDiagram
    participant H as Host/Coordinator
    participant K as Agent Review Kernel
    participant R as Four Reviewers
    participant E as Evidence Runner

    H->>K: prepare(scope, requirement, provider)
    K-->>H: reviewId + snapshotHash + warnings
    loop correctness/security/architecture/test
        H->>K: get_role_context(reviewId, role)
        K-->>H: isolated read-only context
        H->>R: dispatch one role context
        R-->>H: structured Findings
        H->>K: submit_findings(snapshotHash, role)
    end
    opt selected allowlisted checks
        H->>E: run_evidence_checks(commandIds)
        E-->>K: bounded Evidence
    end
    H->>K: finalize_review(reviewId)
    K-->>H: JSON + Markdown report
```

## 1. Prepare

Prepare 完成以下确定性工作：

1. 规范化并校验目标 Git 仓库；
2. 收集 `working-tree`、`staged`、`branch` 或 `commit` 范围；
3. 选择 Basic、CRG 或 Auto Provider；
4. 匹配 `.agent-review/policies.yaml`；
5. 在显式启用时，从 scope 对应的可信 Git 对象解析 Mechanical Plan；
6. 生成 ReviewBundle、`reviewId` 和内容派生的 `snapshotHash`；
7. 持久化一次，不在后续 Reviewer 之间修改。

Requirement 和验收标准应在此时提供。缺失时，Reviewer 不应发明产品要求；产品符合性疑问应使用 `QUESTION`。

## 2. Role Context

四个角色都来自同一 Bundle，但投影内容不同：

- correctness：Requirement、验收标准、行为相关文件/符号和 Policy；
- security：输入、信任边界、敏感路径、执行和安全 Policy；
- architecture：依赖、关系、影响路径和架构 Policy；
- test：变更、相关测试、Evidence 与覆盖盲区。

角色上下文不会携带 Author 对话、隐藏推理、自评、身份、模型名或其他 Reviewer 的可变记忆。Reviewer 应独立返回一次结果。

## 3. Finding

一个产品 Finding 必须：

- 符合 `FindingSchema`；
- 指向至少一个精确仓库相对位置；
- 只提出一个可证伪 claim；
- 标明角色、类别、严重性和 0–1 confidence；
- 在依赖 Policy 时引用对应 ID；
- 把未确认问题标为 `QUESTION`，而不是伪装成已证明缺陷；
- 只建议 Evidence，不声称未执行命令已经通过。

Finding 提交必须保留原始 `snapshotHash`。如果 Git 状态已变化，应重新 Prepare，而不是把旧结论套到新代码上。

## 4. Evidence

Evidence 是确定性执行记录，不是另一个 LLM Review。命令来自 `.agent-review/config.yaml` 的稳定 ID，并通过参数数组、`shell: false`、超时、输出限制、取消、独立 stdout/stderr 和秘密脱敏运行。

Evidence 可以把 Finding 从 `PROPOSED` 支持到 `SUPPORTED`，但执行者不能把自己的 Finding 标为 `VERIFIED`。验证需要独立证据和单独状态转换。

Mechanical Check Packs 使用同一个执行边界，但其配置必须来自可信 Git 基线。候选代码仍在候选工作区运行，配置可信不等于代码可信。

## 5. Finalize

Finalize 在所有四个角色已提交后构造报告：

- 审查范围与基线；
- Requirement 与验收标准；
- 变更、符号、影响路径与相关测试；
- Policy、Finding、未验证问题和 Evidence；
- Provider 与 Mechanical 来源；
- warning、盲区和结论。

JSON 是结构化记录，Markdown 是对同一数据的可读渲染。报告用于辅助项目所有者做决定；它不代表绝对安全，也不替代代码所有者的责任。

## 失败与重试

- `SNAPSHOT_MISMATCH`：代码或提交哈希不再对应原 Bundle；重新 Prepare。
- CRG 在 `auto` 中失败：记录 warning 并使用 Basic；在 `crg` 中直接失败。
- Evidence `FAIL`、`ERROR` 或 `TIMEOUT`：保留结果与输出边界，不改写成 PASS。
- Mechanical blocking gate：四个 Reviewer 仍继续，final report 明确标记阻塞结果。
- 全局取消：停止准备，不发布部分 ReviewBundle。

## CLI 与 MCP 的职责

CLI 适合本地人工操作、脚本和调试；MCP 让宿主智能体调用同一内核。两者共享 composition root、协议 Schema、存储和报告规则。MCP 工具的 read/write annotation 是协议信号，不等于操作系统权限控制。
