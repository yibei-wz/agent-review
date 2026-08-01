# Security Policy

English · [中文](SECURITY.md)

## Supported versions

The current maintenance target is the latest `0.1.x` code on `main`. The project does not yet promise a long-term support lifecycle or a patch-release schedule.

## Reporting a vulnerability

Do not disclose vulnerability details, usable credentials, or real customer data in a public Issue, Pull Request, Discussion, log, or example.

GitHub Private vulnerability reporting is enabled for this repository. Submit reports privately through **[Security → Report a vulnerability](https://github.com/yibei-wz/agent-review/security/advisories/new)**. The project does not publish an unverified security email address.

A useful report includes:

- the affected version or commit;
- a minimal reproduction and the actual impact;
- whether the issue involves untrusted-repository execution, path escape, secret exposure, or protocol validation;
- any temporary mitigation already applied;
- a safe disclosure timeline.

Avoid publishing exploit details before the maintainer has acknowledged and addressed the report. We will not ask reporters to access data they do not own, run destructive tests, or disclose third-party credentials.

## Security boundary

Agent Review process controls are not an operating-system sandbox. Builds, tests, package-manager scripts, plugins, and candidate runtime code may execute with the current user's permissions. Keep Mechanical Checks disabled for untrusted repositories, or run the complete workflow in an externally managed container, virtual machine, or isolated CI environment. See the full [security model](docs/security.md).
