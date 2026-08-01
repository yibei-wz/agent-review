# Feedback and pre-arranged contributions

[English](CONTRIBUTING_EN.md) · 中文

感谢你关注 Agent Review。本仓库当前主要接受问题反馈和技术讨论，暂不接受未经事先沟通的代码贡献。项目代码依据 [Apache License 2.0](LICENSE) 提供；许可证授予的使用权与维护者是否接受某项上游贡献是两个独立问题。

如需提议代码修改，请先通过 Issue 与维护者确认范围和授权安排。以下开发要求仅适用于已事先确认的修改。

## 开发环境

- Node.js 24–26
- pnpm 10.34.5
- Git

```bash
pnpm install --frozen-lockfile
pnpm verify
```

不要通过修改超时、测试范围或断言来掩盖失败。新增行为应先添加失败测试；公共 Schema 变化还必须更新 JSON Schema、兼容性测试和迁移说明。

## 变更边界

- 保持依赖方向：`protocol <- domain <- application <- adapters/report <- delivery/composition`。
- 不要让 MCP SDK、Commander、文件系统或供应商类型进入协议和领域层。
- 不要直接执行 Reviewer 提议的命令。Evidence 只能选择仓库配置中稳定、允许的命令 ID。
- 不要提交 `.agent-review/` 运行数据、`.env`、凭证、日志、构建产物或打包产物。
- 不要把 CRG（代码关系图工具）变成核心流程的强依赖。

## 经事先沟通后提交 Pull Request 前

1. 说明问题、范围、显式不做的内容和安全影响。
2. 保持变更聚焦，并补充相应测试或文档证据。
3. 运行 `pnpm verify` 和 `git diff --check`。
4. 确认没有凭证、个人信息、绝对本机路径或无授权资产。
5. 填写 Pull Request 模板中的验证结果与残余风险。

安全漏洞不要通过公开 Issue 披露；请遵循 [SECURITY.md](SECURITY.md)。参与者还应遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
