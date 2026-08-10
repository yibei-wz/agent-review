# Quick start

English · [中文](quick-start.md)

This guide starts with the public npm package and completes a minimal Review without CRG. Source builds and the local-tarball flow remain available for project development and package validation.

## 1. Installation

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

The global installation makes `agent-review` directly available to target repositories and the Codex MCP configuration. Re-run the same npm install command to upgrade later.

### Source development or local-tarball validation

The following workflow additionally requires pnpm 10.34.5:

```bash
pnpm --version
pnpm install --frozen-lockfile
pnpm build
```

From the source repository, run:

```bash
node dist/cli/program.js --help
```

To validate a packed installation, write the tarball outside the repository:

```bash
PACKAGE_DIR="$(mktemp -d)"
pnpm pack --out "$PACKAGE_DIR/agent-review.tgz"
mkdir "$PACKAGE_DIR/consumer"
cd "$PACKAGE_DIR/consumer"
pnpm init
pnpm add "$PACKAGE_DIR/agent-review.tgz"
pnpm exec agent-review --help
```

## 2. Initialize a target repository

The following example assumes that a built or installed `agent-review` command is on the `PATH` visible to Codex and that the Git repository to review is located at `/path/to/target`:

```bash
AGENT_REVIEW="agent-review"
TARGET_REPOSITORY="/path/to/target"

$AGENT_REVIEW --repository "$TARGET_REPOSITORY" setup
```

`setup` first inspects the repository without writing and displays a plan. After one confirmation, it creates:

- `.agent-review/config.yaml`, `policies.yaml`, and `checks.yaml`;
- generic, TypeScript, or Java Mechanical Packs selected from detected languages;
- `.agents/skills/review-current-changes/SKILL.md`;
- four `.codex/agents/product-*-reviewer.toml` profiles;
- the Agent Review MCP registration in `.codex/config.toml`;
- one final `doctor` check.

The generated MCP registration invokes `agent-review`. Before starting or restarting Codex, confirm that `agent-review --version` works in the same environment and that npm's global executable directory is on the `PATH` visible to the Codex process.

The command does not run target-repository package scripts, builds, or tests, and it does not commit files. Existing Codex configuration not managed by Agent Review is preserved. Conflicts in managed files stop the operation before any write. Automation may use `setup --yes`, but a human must still review and commit the generated Mechanical configuration before a later trusted-baseline Review can execute its Preflight.

If only the lower-level CLI configuration is needed without Codex integration, use:

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" init
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" doctor --json
```

`init` creates:

- `.agent-review/config.yaml`: allowlisted Evidence commands;
- `.agent-review/policies.yaml`: optional project Policies.

Existing files are preserved by default and are not overwritten. A CRG check with `ok: false` in `doctor` means that the optional enhancement is unavailable; the Basic workflow still works.

Example configuration is available in [examples/evidence-config.yaml](../examples/evidence-config.yaml) and [examples/policies.yaml](../examples/policies.yaml). Review every command before copying it: Evidence executes code in the target repository and is not a sandbox.

## 3. Prepare a Review

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" --json prepare \
  --scope working-tree \
  --provider basic \
  --requirement "Retries must reuse the idempotency key supplied by the caller" \
  --acceptance-criterion "Retrying the same request does not create a second charge" \
  --change-description "Add a retry path to the payment call" \
  --issue "EXAMPLE-1"
```

Output shape:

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

Keep the `reviewId` and `snapshotHash`. Every later submission must reference the same hash.

## 4. Read four role contexts

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" --json context <review-id> --role correctness
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" --json context <review-id> --role security
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" --json context <review-id> --role architecture
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" --json context <review-id> --role test
```

Give the contexts to four independent, read-only Reviewers. A Reviewer returns Finding proposals only; it does not execute commands, submit another role's result, or finalize the Review.

## 5. Submit structured Findings

Prepare one repository-local JSON file per role. Each file must contain a `Finding[]` that conforms to [finding.schema.json](../schemas/finding.schema.json). Sanitized examples are available under `tests/fixtures/findings/`.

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

A role with no Findings still submits an empty array, `[]`. That records that the role returned rather than being skipped.

## 6. Optional Evidence

Only stable IDs already declared in `.agent-review/config.yaml` may run:

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" evidence <review-id> unit-tests
```

A Reviewer may suggest a `commandId`, but it cannot supply an executable or arguments. The runner records exit code, duration, separate stdout/stderr, truncation, and redaction. These controls do not constitute an operating-system sandbox.

## 7. Finalize and read the report

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" finalize <review-id>
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" report <review-id>
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" report <review-id> --path
```

Local records are stored under `.agent-review/reviews/<review-id>/`. JSON and Markdown reports are rendered from the same validated data; finalization does not rewrite the immutable Bundle.

## 8. Git scope variants

```bash
# Staged changes
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" prepare --scope staged --provider basic

# Complete branch changes relative to main
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" prepare --scope branch --base-ref main --provider auto

# One commit
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" prepare --scope commit --commit <commit-sha> --provider basic
```

## 9. Codex MCP

The recommended path is to use `setup` from section 2 to install the MCP registration, Skill, and reviewers automatically. For manual integration, register the built or installed CLI in the target repository's `.codex/config.toml`:

```toml
[mcp_servers.agent_review]
command = "agent-review"
args = ["--repository", ".", "mcp"]
startup_timeout_sec = 20
tool_timeout_sec = 120
enabled = true
```

Copy the packaged `.agents/skills/review-current-changes/` directory and the four `.codex/agents/product-*-reviewer.toml` files, then let the coordinator invoke the Skill. See the [Codex integration guide](../integrations/codex/README.md) for the complete boundary.

## 10. Optional Mechanical Check Packs

```bash
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" checks list
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" checks detect
$AGENT_REVIEW --repository "$TARGET_REPOSITORY" init --check-pack typescript-core
```

The generated `.agent-review/config.yaml` and `.agent-review/checks.yaml` must be reviewed and committed before a later Review can use them from a trusted baseline. Do not enable Mechanical Checks locally for an untrusted repository.
