# Changelog

本文件记录对外可观察的变化。版本遵循语义化版本原则；在首次公开发布前，条目仍可能调整。

## [Unreleased]

### Public-readiness candidate

- 新增中英文项目入口、快速开始、完整审查流程和公开发布清单。
- 补充社区、安全、Issue、Pull Request 和最小 CI 文件。
- 补齐 npm 包的仓库、问题追踪、主页和关键词元数据。
- 从当前树移除过期的 `agent-review-v1-kit.zip`；Git 历史未改写。
- 许可证仍等待代码权属人工确认，因此本候选版本尚不构成公开发布授权。

## [0.1.0] - 2026-07-29

这是当前实现版本的日期，不代表仓库已经公开或 npm 包已经发布。

### Available

- 本地 CLI 与 stdio MCP 服务。
- 四种 Git 审查范围、不可变 ReviewBundle、四类角色上下文和结构化 Finding。
- Basic、CRG、Auto 代码智能模式。
- 允许列表 Evidence、JSON/Markdown 报告和本地审查台账。
- 可选 Mechanical Check Packs，内置 generic、TypeScript 和 Java Pack。

### Explicitly not included

- 操作系统级沙箱、托管多租户服务、自动修复闭环和除 Codex 外的同等级宿主集成。
