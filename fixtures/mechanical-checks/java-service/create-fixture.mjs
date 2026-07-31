import { cp, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { execa } from "execa";

const fixtureRoot = fileURLToPath(new URL(".", import.meta.url));
const baseRoot = join(fixtureRoot, "base");

async function git(repositoryRoot, args) {
  await execa("git", args, { cwd: repositoryRoot, shell: false });
}

async function generate(destination) {
  const repositoryRoot = await realpath(destination);
  if (!(await stat(repositoryRoot)).isDirectory()) {
    throw new Error("Fixture destination must be a directory.");
  }
  if ((await readdir(repositoryRoot)).length !== 0) {
    throw new Error("Fixture destination must be empty.");
  }
  for (const entry of await readdir(baseRoot)) {
    await cp(join(baseRoot, entry), join(repositoryRoot, entry), {
      recursive: true,
    });
  }
  await git(repositoryRoot, ["init", "--quiet", "--initial-branch=main"]);
  await writeFile(
    join(repositoryRoot, ".git", "info", "exclude"),
    "target/\nbuild/\n",
    "utf8",
  );
  await git(repositoryRoot, [
    "config",
    "user.email",
    "agent-review@example.invalid",
  ]);
  await git(repositoryRoot, ["config", "user.name", "Agent Review Fixture"]);
  await git(repositoryRoot, ["add", "--all"]);
  await git(repositoryRoot, [
    "commit",
    "--quiet",
    "--message",
    "base: Java service",
  ]);
}

const destination = process.argv[2];
if (destination === undefined) {
  throw new Error("Usage: node create-fixture.mjs <empty-directory>");
}
await generate(destination);
