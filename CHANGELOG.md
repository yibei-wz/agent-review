# Changelog

本文件记录对外可观察的变化，并为每个版本提供中英文摘要。版本遵循语义化版本原则。

This file records externally observable changes with Chinese and English summaries. Versions follow Semantic Versioning.

## [Unreleased]

### Features / 功能

- 新增 `agent-review setup`，通过一次确认完成基础配置、Codex MCP、Review Skill、四个只读 Reviewer 和按语言选择的 Mechanical Check Packs。
- Add `agent-review setup` to configure the base files, Codex MCP, Review Skill, four read-only reviewers, and language-selected Mechanical Check Packs after one confirmation.
- 初始化不会运行目标仓库代码或自动提交；Mechanical 配置在人工审查并提交前保持待信任状态。
- Setup does not execute target-repository code or commit files; Mechanical configuration remains pending until a human reviews and commits it.

### Packaging / 打包

- 为计划中的首次 npm 发布准备 scoped 包名 `@yibei-wz/agent-review` 和公开访问元数据；本次变更不执行发布。
- Prepare the scoped package name `@yibei-wz/agent-review` and public-access metadata for a future first npm release; this change does not publish the package.

### Documentation / 文档

- 项目采用 Apache License 2.0，并同步 npm 包元数据与中英文授权说明。
- Adopt the Apache License 2.0 and align the npm package metadata and bilingual licensing guidance.
- 补齐核心用户路径、社区文件和 GitHub 模板的中英文入口，并为技术参考增加另一语言摘要。
- Add Chinese and English entry points for core user journeys, community files, and GitHub templates, plus second-language summaries for technical references.
- 更新安全报告说明，使其反映已启用的 GitHub Private vulnerability reporting。
- Update security-reporting guidance to reflect enabled GitHub Private vulnerability reporting.

## Public portfolio publication / 个人公开展示仓库发布 - 2026-08-01

- 公开个人作品展示仓库，并保留独立的单根提交历史。
- Publish the public portfolio repository with an independent single-root history.
- 提供中英文项目入口、快速开始、审查流程、社区、安全、Issue、Pull Request 和最小 CI 文件。
- Provide bilingual project entry points, onboarding, workflow, community, security, Issue, Pull Request, and minimal CI documentation.
- 补齐仓库、问题追踪、主页和关键词元数据；不发布 npm 包。
- Complete repository, issue-tracker, homepage, and keyword metadata without publishing the npm package.
- 本仓库用于作品展示、技术交流和招聘评估，未采用开源许可证，也不授予开源使用权。
- This repository is published for portfolio presentation, technical discussion, and recruitment evaluation; it has no open-source license and grants no open-source usage rights.

## [0.1.0] - 2026-07-29

这是当前实现版本的日期；公开仓库发布与 npm 包发布是不同事件，当前未执行 npm publish。

This is the implementation version date. Public repository publication and npm package publication are separate events; `npm publish` has not been performed.

### Available

- 本地 CLI 与 stdio MCP 服务。
- 四种 Git 审查范围、不可变 ReviewBundle、四类角色上下文和结构化 Finding。
- Basic、CRG、Auto 代码智能模式。
- 允许列表 Evidence、JSON/Markdown 报告和本地审查台账。
- 可选 Mechanical Check Packs，内置 generic、TypeScript 和 Java Pack。

### Explicitly not included

- 操作系统级沙箱、托管多租户服务、自动修复闭环和除 Codex 外的同等级宿主集成。
- No operating-system sandbox, hosted multi-tenant service, automatic remediation loop, or equally tested non-Codex host integration.
