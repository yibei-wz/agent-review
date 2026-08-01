# Feedback and pre-arranged contributions

English · [中文](CONTRIBUTING.md)

Thank you for your interest in Agent Review. This repository primarily accepts issue reports and technical discussion. Unsolicited code contributions are not currently accepted. The code is available under the [Apache License 2.0](LICENSE); the rights granted by that license are separate from whether the maintainer accepts a proposed upstream contribution.

Before proposing a code change, use an Issue to agree with the maintainer on scope and authorization. The development requirements below apply only to changes arranged in advance.

## Development environment

- Node.js 24–26
- pnpm 10.34.5
- Git

```bash
pnpm install --frozen-lockfile
pnpm verify
```

Do not hide failures by changing timeouts, test scope, or assertions. Add a failing test before implementing new behavior. A public Schema change must also update the JSON Schema, compatibility tests, and migration guidance.

## Change boundaries

- Preserve the dependency direction: `protocol <- domain <- application <- adapters/report <- delivery/composition`.
- Do not leak MCP SDK, Commander, filesystem, or provider-specific types into protocol or domain layers.
- Never execute a command proposed directly by a Reviewer. Evidence may select only stable command IDs already allowed by repository configuration.
- Do not commit `.agent-review/` runtime data, `.env` files, credentials, logs, build output, or package archives.
- Do not turn CRG into a required dependency of the core workflow.

## Before an agreed Pull Request

1. State the problem, scope, explicit exclusions, and security impact.
2. Keep the change focused and add the corresponding tests or documentation evidence.
3. Run `pnpm verify` and `git diff --check`.
4. Check for credentials, personal information, absolute local paths, and unauthorized assets.
5. Complete the Pull Request template with verification results and residual risks.

Do not disclose security vulnerabilities through a public Issue. Follow [SECURITY_EN.md](SECURITY_EN.md), and observe the [Code of Conduct](CODE_OF_CONDUCT_EN.md).
