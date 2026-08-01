# 安全模型

[English](security.md) · 中文

Agent Review V1 把仓库路径、Git 输出、YAML/JSON 文件、MCP 请求、CRG 响应、环境变量、Reviewer 提交和进程结果都视为不可信边界数据。运行时 Schema 会在这些数据进入应用层或领域层前进行校验。

## 控制措施

- 规范化仓库根目录；文件系统访问前校验仓库相对路径和 Review ID；存储层拒绝不安全链接以及逃出目标仓库的路径。
- 使用参数数组和 `shell: false` 调用可执行文件，Reviewer 不能直接提供待执行命令。
- Evidence 只能按 `.agent-review/config.yaml` 中的稳定 ID 选择。每次运行都包含取消、超时、捕获上限、stdout/stderr 分离、时长和退出状态记录。
- 名称包含 `TOKEN`、`SECRET`、`PASSWORD` 或 `KEY` 的环境变量会在 Evidence 截断或持久化前脱敏。保证范围覆盖完整字面值及捕获或截断产生的连续字面前缀；编码、拆分、重排或其他变换后的秘密不在此保证内。
- 不可变 `ReviewBundle` 排除原始环境变量、Author 对话、隐藏推理、自评、身份、模型名和声誉。Reviewer 获得相互独立的角色投影，不共享可变 Reviewer 记忆。
- Finding 经过 Schema 校验，必须携带精确仓库相对位置，并在独立证据支持后才进行后续状态转换。Reviewer 不能验证自己的 Finding。
- 公共 MCP 错误使用稳定错误码，不序列化内部异常或原始进程输出。

## 信任与责任边界

运行 Agent Review 的用户控制目标本地仓库、已安装可执行文件、仓库配置和宿主 Reviewer 编排。CRG 关系与 Reviewer claim 只提供上下文，不证明代码执行或测试通过；只有已记录的确定性 Evidence 才能支持这类结论。

`doctor` 会把 CRG 缺失报告为可选依赖检查失败。普通 `provider: auto` Review 仍能使用 Basic Provider，并明确记录上下文减少。

源码安装、构建、测试、包管理脚本、插件和仓库工具也可能在 Review 之前或之外执行代码。`pnpm install`、`pnpm build`、`pnpm test`、`pnpm verify`、Maven/Gradle 任务及类似命令都应视为候选代码执行。对不可信仓库，只能在没有有价值凭证或可写宿主数据的外部隔离环境中运行这些命令。

## Mechanical Checks 信任边界

Mechanical 执行配置与候选代码是两项独立的信任决策。可信执行配置决定哪些 Pack、命令 ID、模式、Parser、角色和启用状态可以进入 Plan，但不为选定源码树背书：可信执行配置不会让候选代码变得可信。

Review scope 决定可信 Git 对象：

| Review scope   | 可信执行配置                                |
| -------------- | ------------------------------------------- |
| `branch`       | ChangeSet 中记录的已解析 base commit        |
| `commit`       | ChangeSet 中记录的已解析 base/parent commit |
| `working-tree` | 当前 `HEAD`，永远不读取可变工作区配置       |
| `staged`       | 当前 `HEAD`，永远不读取 index 中的候选配置  |

Agent Review 直接从不可变 Git tree 读取 `.agent-review/config.yaml`、`.agent-review/checks.yaml` 和引用的 `.agent-review/check-packs/*.yaml`，不执行 checkout。候选配置只能被校验，不能作为回退来源。可信基线缺少 `checks.yaml` 表示禁用；可信来源不可读或无效时安全失败。候选新增、删除、启用、覆盖、Parser、角色或命令 ID 均不能改变自身 Review；必须先提交配置，后续 Review 才能启用。

选定命令在候选工作区运行。候选控制的 package scripts、Maven/Gradle 插件、wrapper、测试、构建 hook 和运行时代码可以以当前 OS 用户权限执行，并可能启动子进程、访问网络或修改 Diff 之外的数据。

`EvidenceCommandRunner`、可执行文件/参数数组、`shell: false`、离线参数、超时、输出上限、取消、分离捕获与脱敏只约束调用和存储的 Evidence。它们不是操作系统沙箱，也不能证明候选代码安全。稳定 warning `MECHANICAL_CHECKS_EXECUTE_UNSANDBOXED_CANDIDATE_CODE` 会在 JSON 中暴露这一边界，人类输出也会在执行前警告。

对于未知贡献者 PR、恶意仓库或其他不可信候选，应禁用 Mechanical Checks，或在外部管理的容器、沙箱、虚拟机或隔离 CI Runner 中运行 Agent Review。Agent Review 不提供也不编排产品内 OS 沙箱、容器、虚拟机或隔离 CI，也不会自动安装工具、更新依赖、修改构建文件、下载规则集或远程获取 Pack。

## V1 排除项与残余风险

V1 与 Mechanical 扩展不承诺防御同一 OS 用户权限下持续竞争文件系统操作的恶意进程，不承诺任意 `SIGKILL`、断电、NFS/SMB/云同步多写者语义，也不承诺消除所有跨平台 TOCTOU 竞争。它们都不是远程沙箱。

V1 没有托管服务、认证系统、租户隔离、共享数据库或网络控制面。这些能力需要独立架构和威胁模型。
