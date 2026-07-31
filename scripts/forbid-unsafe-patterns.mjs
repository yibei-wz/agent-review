import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const sourceRoot = path.resolve("src");
const forbiddenPatterns = [
  { label: "@ts-ignore", pattern: /@ts-ignore/u },
  { label: "@ts-nocheck", pattern: /@ts-nocheck/u },
  { label: "as any", pattern: /\sas\s+any\b/u },
  { label: ": any", pattern: /:\s*any\b/u },
  {
    label: "shell: true",
    pattern:
      /(?:\bshell\b|["']shell["']|\[\s*["']shell["']\s*\])\s*:\s*true\b/u,
  },
];

async function listSourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await listSourceFiles(entryPath)));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(entryPath);
    }
  }

  return files;
}

const violations = [];
const sourceFiles = await listSourceFiles(sourceRoot);

for (const filePath of sourceFiles) {
  const contents = await readFile(filePath, "utf8");
  const relativePath = path.relative(process.cwd(), filePath);

  for (const { label, pattern } of forbiddenPatterns) {
    if (pattern.test(contents)) {
      violations.push(`${relativePath}: forbidden pattern ${label}`);
    }
  }
}

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exitCode = 1;
}
