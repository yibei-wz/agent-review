# Security Policy

[English](SECURITY_EN.md) · 中文

## 支持范围

当前维护目标是 `main` 分支上的最新 `0.1.x` 代码。项目尚未承诺长期支持周期或补丁发布时间。

## 报告漏洞

不要在公开 Issue、Pull Request、Discussion、日志或示例中提交漏洞细节、可用凭证或真实客户数据。

本仓库已启用 GitHub Private vulnerability reporting。请使用 **[Security → Report a vulnerability](https://github.com/yibei-wz/agent-review/security/advisories/new)** 私密提交安全报告；不要在公开 Issue、Pull Request 或 Discussion 中披露漏洞细节。本项目不提供未经确认的安全邮箱。

报告建议包含：

- 受影响的版本或提交；
- 最小复现和实际影响；
- 是否涉及不可信仓库执行、路径逃逸、秘密泄露或协议验证；
- 已采取的临时缓解措施；
- 可安全公开的时间窗口。

维护者确认并修复前，请避免公开利用细节。我们不会要求报告者访问不属于自己的数据、运行破坏性测试或泄露第三方凭证。

## 安全边界

Agent Review 的进程执行控制不是操作系统级沙箱。构建、测试、包管理脚本、插件和候选运行时代码可能以当前用户权限执行。对不可信仓库，应禁用 Mechanical Checks，或在外部管理的容器、虚拟机或隔离 CI 中运行完整流程。完整边界见 [docs/security.md](docs/security.md)。
