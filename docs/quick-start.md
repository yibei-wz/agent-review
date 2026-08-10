# 快速开始

[English](quick-start.en.md) · 中文

本页从公开 npm 包安装开始，完成一次不依赖 CRG 的最小 Review。源码构建和本地 tarball 流程保留给项目开发与打包验证。

## 1. 安装

- Node.js 24–26
- npm
- Git

```bash
node --version
npm --version
git --version
npm install --global @yibei-wz/agent-review@latest
agent-review --version
```

全局安装让 `agent-review` 可以被目标仓库和 Codex MCP 配置直接调用。后续升级时重新运行同一条 npm 安装命令。

### 从源码开发或验证本地 tarball

以下流程额外要求 pnpm 10.34.5：

```bash
pnpm --version
pnpm install --frozen-lockfile
pnpm build
```

在源码仓库内可直接使用：

```bash
node dist/cli/program.js --help
```

如需验证打包安装，把 tarball 写到仓库外：

```bash
PACKAGE_DIR="$(mktemp -d)"
pnpm pack --out "$PACKAGE_DIR/agent-review.tgz"
mkdir "$PACKAGE_DIR/consumer"
cd "$PACKAGE_DIR/consumer"
pnpm init
pnpm add "$PACKAGE_DIR/agent-review.tgz"
pnpm exec agent-review --help
```

## 2. 初始化目标仓库

以下示例假设已构建或安装的 `agent-review` 命令位于 Codex 可见的 `PATH`，待审查 Git 仓库位于 `/path/to/target`：

```bash
AGENT_REVIEW="agent-review"
TARGET_REPOSITORY="/path/to/target"

$AGENT_REVIEW --repository "$TARGET_REPOSITORY" setup
```

`setup` 先只读检测仓库并展示计划，经一次确认后完成：

- `.agent-review/config.yaml`、`policies.yaml` 和 `checks.yaml`；
- 按语言自动选择的 generic、TypeScript 或 Java Mechanical Pack；
- `.agents/skills/review-current-changes/SKILL.md`；
- 四个 `.codex/agents/product-*-reviewer.toml`；
- `.codex/config.toml` 中的 Agent Review MCP 注册；
- 一次 `doctor` 检查。

生成的 MCP 注册使用 `agent-review` 命令。启动或重启 Codex 前，请在同一环境确认 `agent-review --version` 可用，并确保 npm 全局可执行目录位于 Codex 进程可见的 `PATH`。

它不会运行目标仓库的 package script、构建或测试，也不会自动提交。已有的非 Agent Review Codex 配置会原样保留；冲突的受管文件会在任何写入前阻断。自动化环境可使用 `setup --yes`，但仍须人工审查并提交生成的 Mechanical 配置，之后的可信基线 Review 才会执行对应 Preflight。

如果只需要底层 CLI 配置、不接入 Codex，可改用：

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" init
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" doctor --json
```

`init` 创建：

- `.agent-review/config.yaml`：允许列表 Evidence 命令；
- `.agent-review/policies.yaml`：可选项目 Policy。

已有文件默认保留，不会被覆盖。`doctor` 中 CRG 检查为 `ok: false` 代表可选增强不可用；Basic 流程仍可工作。

示例配置位于 [examples/evidence-config.yaml](../examples/evidence-config.yaml) 和 [examples/policies.yaml](../examples/policies.yaml)。复制前先检查命令：Evidence 会在目标仓库中执行代码，不是沙箱。

## 3. 准备审查

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" --json prepare \
  --scope working-tree \
  --provider basic \
  --requirement "重试必须复用调用者提供的幂等键" \
  --acceptance-criterion "相同请求重试不会创建第二次扣款" \
  --change-description "为支付调用增加重试路径" \
  --issue "EXAMPLE-1"
```

输出形状：

```json
{
  "reviewId": "<review-id>",
  "snapshotHash": "<snapshot-hash>",
  "provider": "basic",
  "warnings": [
    {
      "code": "LIMITED_CODE_INTELLIGENCE",
      "message": "<explicit limited-coverage warning>"
    }
  ]
}
```

保存 `reviewId` 和 `snapshotHash`。任何后续提交都必须引用相同哈希。

## 4. 获取四类上下文

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" --json context <review-id> --role correctness
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" --json context <review-id> --role security
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" --json context <review-id> --role architecture
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" --json context <review-id> --role test
```

把四份上下文交给四个相互独立的只读 Reviewer。Reviewer 只返回 Finding 建议，不执行命令、不提交其他角色结果，也不 finalization。

## 5. 提交结构化 Finding

每个角色准备一个仓库内 JSON 文件，内容必须是 `Finding[]`。Finding 的字段以 [finding.schema.json](../schemas/finding.schema.json) 为准；脱敏样例可参考 `tests/fixtures/findings/`。

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" submit <review-id> \
  --role correctness \
  --snapshot-hash <snapshot-hash> \
  --findings review-input/correctness.json

$AGENT_REVIEW --repository "$TARGET_REPOSITORY" submit <review-id> \
  --role security \
  --snapshot-hash <snapshot-hash> \
  --findings review-input/security.json

$AGENT_REVIEW --repository "$TARGET_REPOSITORY" submit <review-id> \
  --role architecture \
  --snapshot-hash <snapshot-hash> \
  --findings review-input/architecture.json

$AGENT_REVIEW --repository "$TARGET_REPOSITORY" submit <review-id> \
  --role test \
  --snapshot-hash <snapshot-hash> \
  --findings review-input/test.json
```

没有 Finding 的角色仍提交空数组 `[]`，表示该角色已经返回，而不是跳过审查。

## 6. 可选 Evidence

只有 `.agent-review/config.yaml` 中已有的稳定 ID 可以运行：

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" evidence <review-id> unit-tests
```

Reviewer 可以建议 `commandId`，但不能提交可执行文件或参数。执行器记录退出码、耗时、独立 stdout/stderr、截断和脱敏结果；这些控制不构成操作系统级沙箱。

## 7. Finalize 和读取报告

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" finalize <review-id>
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" report <review-id>
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" report <review-id> --path
```

本地记录位于 `.agent-review/reviews/<review-id>/`。JSON 与 Markdown 报告来自同一组已验证数据；finalization 不会改写不可变 Bundle。

## 8. Git 范围变体

```bash
# 已暂存变更
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" prepare --scope staged --provider basic

# 分支相对 main 的完整变更
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" prepare --scope branch --base-ref main --provider auto

# 单个提交
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" prepare --scope commit --commit <commit-sha> --provider basic
```

## 9. Codex MCP

推荐使用第 2 节的 `setup` 自动安装 MCP、Skill 和 Reviewer。若需要手工接入，构建或安装 CLI 后，在目标仓库 `.codex/config.toml` 中注册：

```toml
[mcp_servers.agent_review]
command = "agent-review"
args = ["--repository", ".", "mcp"]
startup_timeout_sec = 20
tool_timeout_sec = 120
enabled = true
```

复制打包内的 `.agents/skills/review-current-changes/` 和四个 `.codex/agents/product-*-reviewer.toml` 后，由协调者调用 Skill。详细边界见 [Codex 集成说明](../integrations/codex/README.md)。

## 10. 可选 Mechanical Check Packs

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" checks list
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" checks detect
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" init --check-pack typescript-core
```

初始化后的 `.agent-review/config.yaml` 和 `.agent-review/checks.yaml` 必须先由人审查并提交；只有后续 Review 的可信基线可以启用它们。不要在不可信仓库上本机启用 Mechanical Checks。
