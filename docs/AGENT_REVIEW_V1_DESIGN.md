# Agent Review V1 设计规格

> **English executive summary:** This historical design record defines Agent Review V1 as a local-first, host-native review infrastructure rather than a coding agent or code-graph engine. It freezes Git changes into an immutable ReviewBundle, isolates correctness, security, architecture, and test reviewers, validates transport-neutral Schemas, runs only allowlisted Evidence commands, and stores traceable reports. TypeScript owns the local CLI/MCP runtime; CRG is replaceable and Basic fallback remains explicit. A future Java control plane is a separate post-V1 architecture direction. Current behavior is defined by the user documentation, versioned Schemas, implementation, and tests.

**状态：** 可进入实现
**目标版本：** V1 Local-first / Host-native Review
**项目工作名：** `agent-review`
**主实现语言：** TypeScript
**目标使用者：** 使用 Codex、Claude Code、OpenClaw 等 Coding Agent 的个人开发者和研发团队

---

## 1. 一句话定位

`agent-review` 是一个面向 Coding Agent 的独立代码审查基础设施：它把 Git 变更、代码影响链、团队规则和验证证据整理成不可变的 `ReviewBundle`，再交给 Author 之外的独立 Reviewer Agent 审查，并保存可追踪的 Finding、证据和报告。

它不是新的 Coding Agent，也不是新的代码图谱引擎。

---

## 2. 已确定的关键决策

1. **V1 主语言使用 TypeScript。**
   - 负责本地 CLI、MCP Server、宿主适配、Review 编排协议和报告。
   - 使用 Node.js 24 LTS。
   - 使用 MCP TypeScript SDK 1.x；在 MCP 2.x 正式稳定并完成迁移评估之前，不跟随预发布版本。

2. **CRG 是默认 Code Intelligence Provider。**
   - 它负责 Diff 到 Symbol、Blast Radius、调用关系、测试关系和 Review Context。
   - `agent-review` 不直接 import CRG 的 Python 包，只通过 MCP/进程边界调用。
   - CRG 不可用时，退化到 `basic` Provider，只提供 Git Diff 和有限文件上下文。

3. **CodeGraph 作为可替换 Provider，而不是核心依赖。**
   - V1 架构必须允许后续增加 `CodeGraphProvider`。
   - Provider 的原始响应不得进入 Domain 层。

4. **V1 默认使用宿主原生子 Agent。**
   - Codex、Claude Code、OpenClaw 负责实际启动 Reviewer 子 Agent。
   - `agent-review` 负责固定上下文、角色、Schema、证据和 Ledger。
   - V1 不要求用户提供模型 API Key。

5. **上下文隔离是产品协议，不只是一段 Prompt。**
   - Reviewer 可以看到需求、验收标准、Diff、影响链、规则和验证结果。
   - Reviewer 默认看不到 Author 的完整聊天记录、思考过程、自我评价和辩护。

6. **未来 Java 以 Control Plane 形式接入。**
   - TypeScript 本地执行面继续保留。
   - Java 负责 SSO、多租户、GitLab/GitHub Webhook、组织规则、审计和任务调度。
   - 两者通过版本化 JSON Schema / HTTP API 通信，不共享数据库，不整体重写。

---

## 3. 要解决的问题

### 3.1 Author 自审的相关性偏差

Author Agent 和 Reviewer 若共享完整对话、实现理由和错误假设，Review 很容易变成自我确认。系统需要构建一个独立、可复现、经过裁剪的 Reviewer Context。

### 3.2 Diff 缺少代码链路

单纯把 `git diff` 交给模型，容易漏掉：

- 调用方
- 下游消费者
- 受影响入口
- 测试缺口
- 跨模块契约

CRG/CodeGraph 的职责是提供这部分 Code Intelligence。

### 3.3 团队规则只存在于人脑或 Prompt

规则需要具有：

- 稳定 ID
- 作用范围
- 严重级别
- 不变量
- 安全路径
- 所属角色

规则不应该只以长 Prompt 的形式存在。

### 3.4 Finding 缺少证据与生命周期

系统需要区分：

- 有证据支持的问题
- 合理但尚未验证的问题
- 被驳回的问题
- 已修复、已复验的问题

### 3.5 人工 Review 无法追踪大量 AI 代码

最终输出必须是人能理解的 Change Story：

- 改了什么
- 影响哪些链路
- 哪些规则适用
- Reviewer 发现了什么
- 证据是什么
- 哪些仍然不确定

---

## 4. 产品目标

V1 必须实现：

1. 审查本地 Git 仓库的 staged、unstaged、untracked、branch diff 和 commit diff。
2. 生成不可变、带 Provenance 的 `ReviewBundle`。
3. 使用 CRG 提供影响范围；CRG 不可用时可退化运行。
4. 从 `.agent-review/policies.yaml` 加载并匹配团队规则。
5. 通过 MCP 给 Codex 等宿主提供角色化上下文。
6. 接收结构化 `Finding[]`，拒绝不符合 Schema 的模型输出。
7. 执行配置允许的确定性检查，并记录 Evidence。
8. 保存本地 Review Ledger。
9. 生成 Markdown 和 JSON 报告。
10. 提供 Codex 项目级 Skill 和只读 Reviewer Agent 配置。

---

## 5. V1 非目标

V1 不实现：

- 新的通用 Coding Agent
- 服务端多租户
- SSO / SAML / OIDC
- GitHub/GitLab Webhook Bot
- 自动修改代码的 Fixer Agent
- 自动生成并执行任意测试代码
- 自研多语言 AST / Call Graph
- Dashboard
- Java 服务
- 跨仓库调用图
- 自动判定“代码绝对安全”

这些能力有明确的后续扩展点，但不进入 V1 验收范围。

---

## 6. 系统原则

### 6.1 Generation 与 Evaluation 解耦

Author 只产生变更。Reviewer 使用重新构造的 Review Context，不继承 Author 的完整推理历史。

### 6.2 Diff-first, Graph-expanded, Evidence-bounded

先从 Diff 出发，再沿调用、依赖、测试关系扩展；最终 Finding 必须落到具体代码位置和证据上。

### 6.3 协议优先

所有跨边界对象都由 Zod Schema 定义，并导出 JSON Schema。TypeScript、未来 Java、MCP 和文件存储都使用同一版本化协议。

### 6.4 Provider 中立

Domain 层只理解 `CodeIntelligenceSnapshot`，不知道 CRG 或 CodeGraph 的原始工具名和响应结构。

### 6.5 Local-first

本地 Review 不需要云服务，不上传仓库，不要求数据库或模型 API Key。

### 6.6 Evidence over opinion

模型输出首先是 `PROPOSED`。只有存在规则、图路径、命令结果、测试或人工确认时，才可以升级状态。

---

## 7. 总体架构

```text
Codex / Claude Code / OpenClaw / CLI
                  |
                  | MCP / local process
                  v
+--------------------------------------------------+
| TypeScript Edge Runtime                          |
|                                                  |
|  ChangeProvider                                  |
|       |                                          |
|       v                                          |
|  ReviewBundleBuilder ---- PolicyEngine           |
|       |                     |                    |
|       |                     v                    |
|       +---- CodeIntelligenceProvider             |
|       |          |                               |
|       |          +-- CRG Provider                |
|       |          +-- Basic Provider              |
|       |          +-- CodeGraph Provider (later)  |
|       v                                          |
|  Immutable ReviewBundle                          |
|       |                                          |
|  RoleContextService                              |
|       |                                          |
|  FindingService ---- EvidenceRunner              |
|       |                                          |
|  ReviewLedger ---- ReportRenderer                |
+--------------------------------------------------+
                  |
                  | future HTTPS API
                  v
+--------------------------------------------------+
| Java Control Plane (future)                      |
| SSO / Tenant / GitLab / GitHub / Policy / Audit  |
+--------------------------------------------------+
```

---

## 8. V1 运行模式

### 8.1 Host-native 模式（V1 默认）

```text
Author Agent 完成代码
       |
       v
主 Agent 调用 prepare_review
       |
       v
agent-review 冻结 ReviewBundle
       |
       v
主 Agent 启动 4 个只读子 Agent
       |
       +-- correctness
       +-- security
       +-- architecture
       +-- test
       |
       v
各子 Agent 获取角色上下文并 submit_findings
       |
       v
主 Agent 调用 finalize_review
       |
       v
Markdown + JSON Report
```

优点：

- 不需要模型 API Key
- 使用用户已有 Codex/CC/OpenClaw 订阅
- Reviewer 线程可见
- 最适合本地开发

### 8.2 Managed 模式（后续）

未来由 Java 或 TypeScript 服务端直接调用多个模型。V1 仅保留协议扩展点，不实现模型 Provider。

---

## 9. CRG 在系统中的职责

CRG 只负责 Code Intelligence：

- 更新代码图
- 将变更映射到函数、类、文件
- 提供 Blast Radius
- 提供调用者、被调用者、测试和依赖
- 提供受影响 Flow 或路径候选
- 提供图谱版本和上下文信息

CRG 不负责：

- 决定业务逻辑是否正确
- 决定团队规则是否违反
- 组织多个 Reviewer
- 验证 Finding
- 保存 Review 生命周期
- 给出最终治理结论

Provider 输出必须被归一化为：

```ts
export interface CodeIntelligenceSnapshot {
  readonly provider: string;
  readonly providerVersion?: string;
  readonly graphRevision?: string;
  readonly changedSymbols: readonly ChangedSymbol[];
  readonly impactedSymbols: readonly ImpactedSymbol[];
  readonly impactPaths: readonly ImpactPath[];
  readonly relatedTests: readonly RelatedTest[];
  readonly warnings: readonly ReviewWarning[];
}
```

---

## 10. Change Source

V1 的主要 Change Source 是本地 Git。

```ts
export interface ChangeProvider {
  collect(request: ChangeRequest, signal: AbortSignal): Promise<ChangeSet>;
}
```

支持的 Scope：

```ts
export type ChangeScope =
  | { readonly kind: "working-tree" }
  | { readonly kind: "staged" }
  | { readonly kind: "branch"; readonly baseRef: string }
  | { readonly kind: "commit"; readonly commit: string };
```

内部 Git 仓库只要已经 clone 到本地，就与公开仓库使用相同流程，不需要网络访问。

V1 对 Diff 的限制：

- 单文件 patch 最大 256 KiB
- Review 总 patch 最大 2 MiB
- 二进制文件只记录路径和状态
- 超限内容生成 Warning，不静默截断
- 保存 base commit、head commit 或 working tree hash
- untracked 文件使用完整内容构造新增文件 patch

---

## 11. ReviewBundle

`ReviewBundle` 是 Reviewer 唯一可信的初始上下文，并在创建后不可修改。

核心结构：

```ts
export interface ReviewBundle {
  readonly schemaVersion: "1.0";
  readonly reviewId: string;
  readonly createdAt: string;
  readonly snapshotHash: string;
  readonly repository: RepositorySnapshot;
  readonly requestContext: RequestContext;
  readonly changeSet: ChangeSet;
  readonly codeIntelligence: CodeIntelligenceSnapshot;
  readonly applicablePolicies: readonly ReviewPolicy[];
  readonly preflightEvidence: readonly Evidence[];
  readonly warnings: readonly ReviewWarning[];
  readonly provenance: ReviewProvenance;
}
```

`snapshotHash` 必须覆盖：

- Diff
- base/head 信息
- requirement
- acceptance criteria
- policy content hash
- provider revision

工作区后续发生变化时，已有 Bundle 不随之改变。

---

## 12. Author Context Policy

Reviewer 需要知道“要实现什么”，但默认不需要知道“Author 为什么认为自己是对的”。

### 12.1 Reviewer 可见

- 原始需求
- 验收标准
- 用户提供的中性 Change Description
- Git Diff
- Commit / Branch 元数据
- CRG 影响链
- 适用规则
- 测试、编译、Lint 等客观结果

### 12.2 Reviewer 默认不可见

- Author 完整聊天记录
- Author 的隐式或显式 Chain of Thought
- Author 的自我评价
- “这段代码已经没问题”的结论
- Author 对潜在 Finding 的提前辩护
- Author 的个人身份、资历、绩效信息

### 12.3 V1 协议

`prepare_review` 不接受聊天 Transcript 字段。若上层宿主拥有 Author 对话，也不得写入 Bundle。

```ts
export interface RequestContext {
  readonly requirement?: string;
  readonly acceptanceCriteria: readonly string[];
  readonly changeDescription?: string;
  readonly issueReferences: readonly string[];
}
```

Author Identity 不进入 V1 的 Role Context。

---

## 13. Reviewer Role

V1 固定四个角色：

### 13.1 correctness

关注：

- 行为回归
- 边界条件
- 状态转换
- 并发、幂等、事务
- 错误处理
- API 契约

### 13.2 security

关注：

- 认证授权
- 数据泄漏
- 注入
- 不可信输入
- Secret
- 路径与命令执行

### 13.3 architecture

关注：

- 依赖方向
- 跨层调用
- Provider 泄漏
- 过度耦合
- 兼容性和扩展边界

### 13.4 test

关注：

- 验收标准是否被测试
- 负向路径
- 回归测试
- 测试是否只验证实现细节
- 关键影响链是否缺少验证

角色上下文通过：

```ts
get_role_context(reviewId, role)
```

返回。它只包含该角色需要的政策和上下文切片。

---

## 14. Finding 协议

```ts
export type FindingStatus =
  | "PROPOSED"
  | "SUPPORTED"
  | "QUESTION"
  | "DISMISSED"
  | "FIXED"
  | "VERIFIED";

export interface Finding {
  readonly schemaVersion: "1.0";
  readonly findingId: string;
  readonly reviewId: string;
  readonly role: ReviewerRole;
  readonly severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  readonly category: string;
  readonly title: string;
  readonly claim: string;
  readonly locations: readonly CodeLocation[];
  readonly affectedPaths: readonly string[];
  readonly policyIds: readonly string[];
  readonly proposedEvidence: readonly ProposedEvidence[];
  readonly confidence: number;
  readonly status: FindingStatus;
}
```

提交约束：

- `locations` 至少一个
- 路径必须位于仓库根目录内
- 行号必须大于 0
- `confidence` 在 0 到 1 之间
- Reviewer 只能提交 `PROPOSED` 或 `QUESTION`
- Reviewer 不能自行标记 `SUPPORTED`、`FIXED`、`VERIFIED`
- Finding 必须引用具体 Claim，不能只写“代码质量不好”

---

## 15. Policy Engine

配置文件：

```text
.agent-review/policies.yaml
```

V1 规则格式：

```yaml
schemaVersion: "1.0"
rules:
  - id: PAYMENT-001
    title: Payment mutation must preserve idempotency
    categories: [correctness, architecture]
    severity: HIGH
    appliesTo:
      globs:
        - "src/**/payment/**"
    invariant: >-
      A retried payment request must not create a second charge.
    safePath: >-
      Reuse an idempotency key or reject duplicate requests before charging.
    requiredEvidence:
      - TEST
      - CODE_PATH
```

V1 只实现 Glob 作用域，不实现任意表达式 DSL。

规则匹配结果进入 Bundle；Reviewer Finding 可引用 `policyIds`。

格式、命名等机械规则仍交给 Linter，不应大量写入 Policy。

---

## 16. Evidence

V1 支持以下 Evidence：

```ts
export type EvidenceType =
  | "CODE_PATH"
  | "POLICY"
  | "COMMAND"
  | "TEST"
  | "STATIC_ANALYSIS"
  | "HUMAN";
```

### 16.1 允许的确定性命令

文件：

```text
.agent-review/config.yaml
```

示例：

```yaml
schemaVersion: "1.0"
evidenceCommands:
  - id: typecheck
    command: pnpm
    args: ["typecheck"]
    timeoutSeconds: 120
  - id: test
    command: pnpm
    args: ["test", "--run"]
    timeoutSeconds: 300
```

安全要求：

- 模型不能提交任意 Shell 字符串
- 只能执行配置文件预先定义的命令 ID
- 使用参数数组启动进程，不使用 `shell: true`
- 命令有超时、输出大小限制和退出码
- stdout/stderr 需要脱敏后存储

### 16.2 状态升级

- 有适用 Policy 或 Graph Path：可标记为 `SUPPORTED`
- 只有合理怀疑、无验证：保持 `QUESTION`
- V1 不自动声称 Finding 已被完全证明
- `FIXED` 和 `VERIFIED` 由后续版本或人工流程使用

---

## 17. Review Ledger

V1 不引入数据库，使用原子文件存储：

```text
.agent-review/
├── config.yaml
├── policies.yaml
└── reviews/
    └── <reviewId>/
        ├── bundle.json
        ├── findings.json
        ├── evidence.json
        ├── report.json
        └── report.md
```

要求：

- 所有写入先写临时文件，再 rename
- 每次读取都通过 Zod Schema
- 文件包含 `schemaVersion`
- 不能把绝对路径、Secret 或环境变量写入报告
- 仓库根路径只在本机内部对象中使用；报告用仓库相对路径

---

## 18. 报告结构

Markdown 报告必须包含：

1. Review Scope
2. Requirement / Acceptance Criteria
3. Change Summary
4. Code Intelligence Provider 和 Provenance
5. Affected Symbols / Paths / Tests
6. Applicable Policies
7. Findings，按严重级别排序
8. 每个 Finding 的位置、Claim、证据和状态
9. Unverified Questions
10. Deterministic Check Results
11. Warnings / Blind Spots
12. 结论说明：没有 Finding 不等于代码绝对安全

---

## 19. MCP 工具

V1 暴露以下工具：

```text
prepare_review
get_review_bundle
get_role_context
submit_findings
run_evidence_checks
finalize_review
get_review_report
```

### prepare_review

输入：

- repositoryRoot
- scope
- requirement
- acceptanceCriteria
- changeDescription
- provider (`auto | crg | basic`)

输出：

- reviewId
- snapshotHash
- provider
- warnings

### get_role_context

输入：

- reviewId
- role

输出：

- role-specific Review Context
- Finding 输出要求

### submit_findings

输入：

- reviewId
- role
- findings

行为：

- Schema 校验
- 路径校验
- 去重
- 持久化

### finalize_review

行为：

- 聚合 Finding
- 关联 Evidence
- 生成 JSON / Markdown Report

所有 MCP 输入和输出必须从 `unknown` 开始解析。

---

## 20. CLI

V1 命令：

```text
agent-review init
agent-review prepare
agent-review context
agent-review submit
agent-review evidence
agent-review finalize
agent-review report
agent-review mcp
agent-review doctor
```

典型用法：

```bash
agent-review init
agent-review prepare --scope working-tree --provider auto
agent-review report <review-id>
```

`doctor` 检查：

- Node 版本
- Git 是否可用
- 是否在 Git 仓库
- CRG 是否安装
- CRG MCP 是否可启动
- 配置和 Policy 是否可解析

---

## 21. Codex 集成

仓库提供：

```text
.codex/config.toml
.codex/agents/product-*-reviewer.toml
.agents/skills/review-current-changes/SKILL.md
```

### 21.1 产品运行时 Reviewer Agents

用户项目安装后可包含：

- `product-correctness-reviewer`
- `product-security-reviewer`
- `product-architecture-reviewer`
- `product-test-reviewer`

所有 Reviewer：

- `sandbox_mode = "read-only"`
- 只接收 `reviewId + role`
- 通过 MCP 获取 Role Context
- 不修改代码
- 不继承 Author 的解释文本

## 22. TypeScript 工程约束

必须启用：

```json
{
  "strict": true,
  "noImplicitAny": true,
  "noUncheckedIndexedAccess": true,
  "exactOptionalPropertyTypes": true,
  "noImplicitReturns": true,
  "noImplicitOverride": true,
  "noFallthroughCasesInSwitch": true,
  "noPropertyAccessFromIndexSignature": true,
  "useUnknownInCatchVariables": true,
  "forceConsistentCasingInFileNames": true
}
```

禁止：

- `any`
- `@ts-ignore`
- `@ts-nocheck`
- 非空断言 `!`
- 无依据类型断言
- 空 `catch {}`
- 未处理 Promise
- `shell: true`
- Provider SDK 类型进入 Domain

外部数据原则：

```text
unknown -> Schema.parse -> Domain
```

---

## 23. 代码边界

```text
protocol
   ^
domain
   ^
application
   ^
adapters
   ^
cli / mcp
```

约束：

- `domain` 不 import Node API、MCP SDK、CRG、Git、文件系统
- `application` 只依赖 Domain 接口
- `adapters` 实现外部集成
- `cli` 和 `mcp` 只做输入输出、授权和调用 Application Use Case
- 原始 MCP/CRG 响应只能存在于 Adapter 内

---

## 24. 目录结构

```text
agent-review/
├── package.json
├── pnpm-lock.yaml
├── tsconfig.json
├── eslint.config.mjs
├── dependency-cruiser.cjs
├── schemas/
├── src/
│   ├── protocol/
│   ├── domain/
│   ├── application/
│   ├── adapters/
│   │   ├── git/
│   │   ├── code-intelligence/
│   │   ├── policy/
│   │   ├── evidence/
│   │   └── storage/
│   ├── mcp/
│   ├── cli/
│   └── index.ts
├── tests/
│   ├── unit/
│   ├── contract/
│   └── e2e/
├── fixtures/
│   └── java-service/
├── integrations/
│   └── codex/
├── .codex/
│   ├── config.toml
│   └── agents/
├── .agents/
│   └── skills/
└── docs/
```

---

## 25. 错误与退化策略

| 场景 | 行为 |
|---|---|
| CRG 未安装 | 使用 Basic Provider，添加 Warning |
| CRG 启动失败 | 使用 Basic Provider，保存错误类别，不保存敏感 stderr |
| Git 非仓库 | 失败并给出明确错误码 `NOT_A_GIT_REPOSITORY` |
| Diff 为空 | 失败并给出 `EMPTY_CHANGE_SET` |
| Patch 超限 | 继续 Review，但加入 `PATCH_TRUNCATED` Warning |
| Policy 无效 | prepare 失败；不得忽略规则错误 |
| Reviewer 输出无效 | 拒绝整个提交并返回字段级错误 |
| Evidence 命令超时 | 记录 `TIMEOUT`，不阻塞报告生成 |
| Bundle hash 不匹配 | 拒绝后续写入，返回 `SNAPSHOT_MISMATCH` |
| Workspace 已变化 | 已有 Review 继续基于旧 Bundle；报告显示 Stale Warning |

---

## 26. 安全要求

1. Repository Root 必须 canonicalize，并阻止路径逃逸。
2. 所有命令通过 executable + args 数组执行。
3. 不接受模型传入任意命令。
4. 默认禁止网络。
5. 不索引或报告 `.env`、private key、credential 文件。
6. 报告输出需要对 Token、Authorization Header、常见 Secret 模式脱敏。
7. Reviewer MCP 工具没有写代码能力。
8. 绝对路径不得出现在可分享报告中。
9. 所有外部输入必须 Schema parse。
10. CRG/CodeGraph 进程必须有超时和退出清理。

---

## 27. V1 验收标准

### 27.1 Vertical Slice

在 fixture Java 仓库中：

1. 修改 Service 方法。
2. 运行 `agent-review prepare --scope working-tree`。
3. 成功生成 ReviewBundle。
4. CRG 可用时包含 changed symbol 和至少一个 impacted symbol。
5. CRG 不可用时使用 Basic Provider，并显示 Warning。
6. 四个 Role Context 不包含 Author transcript 字段。
7. 提交一个有效 Finding 后可生成 Report。
8. 提交无位置 Finding 时被拒绝。
9. Evidence 命令结果出现在报告中。
10. `report.md` 和 `report.json` 可重复生成且内容稳定。

### 27.2 Quality Gate

以下命令必须全部通过：

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm arch
pnpm test
pnpm test:contract
pnpm build
```

### 27.3 Codex Gate

每个 Task：

- 先写失败测试
- 最小实现
- 全量 Verification
- 三个独立只读 Reviewer
- 无未解决 HIGH/CRITICAL Finding
- 单独 Commit

---

## 28. 后续阶段

### V1.1

- CodeGraph Provider
- Provider 对比 Benchmark
- Claude Code Agent/Skill 安装器
- OpenClaw Skill/Tool 安装器

### V1.2

- Fix Attempt 和 Fresh Verifier
- `FIXED -> VERIFIED` 生命周期
- SARIF 输出
- GitHub/GitLab 本地 CLI 适配

### V2 Java Control Plane

新增 Java/Spring 服务，负责：

- SSO/OIDC/SAML
- 组织和用户
- RBAC
- GitHub/GitLab Webhook
- 中心 Policy Registry
- Runner 注册与 Job Lease
- 中心 Review Ledger
- 审计和报表

TypeScript Runner 新增以下客户端接口即可：

```ts
export interface ControlPlaneClient {
  registerRunner(request: RegisterRunnerRequest): Promise<void>;
  pullPolicies(request: PullPoliciesRequest): Promise<PolicyBundle>;
  leaseJob(request: LeaseJobRequest): Promise<ReviewJob | null>;
  submitResult(request: SubmitResultRequest): Promise<void>;
}
```

Java 不直接操作本地 Git，不直接嵌入 Node，也不与 TypeScript 共用数据库。

---

## 29. 成功定义

V1 成功不是“AI 能找出所有 Bug”，而是：

> 对同一个代码变更，不论由 Codex、Claude Code 还是其他宿主执行，系统都能提供一致、隔离、可验证、可追踪的 Review 协议，并让人只阅读关键影响链和有证据的 Finding。
