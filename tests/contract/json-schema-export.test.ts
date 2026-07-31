import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";
import { describe, expect, it } from "vitest";

import { exportSchemas } from "../../scripts/export-schemas.js";

const EXPECTED_SCHEMA_IDS = new Map([
  ["change-set.schema.json", "https://agent-review.dev/schemas/change-set/v1"],
  ["check-pack.schema.json", "https://agent-review.dev/schemas/check-pack/v1"],
  [
    "checks-config.schema.json",
    "https://agent-review.dev/schemas/checks-config/v1",
  ],
  [
    "code-intelligence.schema.json",
    "https://agent-review.dev/schemas/code-intelligence/v1",
  ],
  [
    "evidence-config.schema.json",
    "https://agent-review.dev/schemas/evidence-config/v1",
  ],
  ["evidence.schema.json", "https://agent-review.dev/schemas/evidence/v1"],
  ["finding.schema.json", "https://agent-review.dev/schemas/finding/v1"],
  [
    "mechanical-check.schema.json",
    "https://agent-review.dev/schemas/mechanical-check/v1",
  ],
  ["policy.schema.json", "https://agent-review.dev/schemas/policy/v1"],
  [
    "review-bundle.schema.json",
    "https://agent-review.dev/schemas/review-bundle/v1",
  ],
  [
    "review-bundle-v1.1.schema.json",
    "https://agent-review.dev/schemas/review-bundle/v1.1",
  ],
  [
    "review-report.schema.json",
    "https://agent-review.dev/schemas/review-report/v1",
  ],
  [
    "review-report-v1.1.schema.json",
    "https://agent-review.dev/schemas/review-report/v1.1",
  ],
  [
    "review-request.schema.json",
    "https://agent-review.dev/schemas/review-request/v1",
  ],
  [
    "role-context-v1.schema.json",
    "https://agent-review.dev/schemas/role-context/v1",
  ],
  [
    "role-context-v1.1.schema.json",
    "https://agent-review.dev/schemas/role-context/v1.1",
  ],
]);

const V1_SCHEMA_SHA256 = new Map([
  [
    "change-set.schema.json",
    "4837af59c52c53c80491520873884d1530e3ea8265118b3cc038893d244d168b",
  ],
  [
    "code-intelligence.schema.json",
    "6dd8abb089c3e27585dcde2b8da1a915af1afb0e0f23158ffaa32a5a09ddb23e",
  ],
  [
    "evidence-config.schema.json",
    "837dbd9cc51649803c8b5809dcd3eee2f5f7c163a905dbd2b11aa822bf7aa7b7",
  ],
  [
    "evidence.schema.json",
    "5fb2bec323e73adc3f3607ed2152791b02142870ed90d118a0bbc72aeb2b85a1",
  ],
  [
    "finding.schema.json",
    "297fbabd08975a1e49107863b0c72003a83cc57c96510fbd5629dc6ac7f530e2",
  ],
  [
    "policy.schema.json",
    "ee880e303d3c2dc8982cb23e90c1c9791330448b99d1de8e10c86b53191acb64",
  ],
  [
    "review-bundle.schema.json",
    "cb7fb97be93d8264314bf59059d353a735a8ffa4cb94a305a673dbee18e58102",
  ],
  [
    "review-report.schema.json",
    "1366e86b0abcbe29cde958e8154c3d093fd878d556e63ac3a89cd7a56040745c",
  ],
  [
    "review-request.schema.json",
    "5c320d36e6e9440495395c1700ce3926eb468a4fc09fa12644035324839efd3c",
  ],
]);

const SchemaIdentitySchema = z.looseObject({ $id: z.string() });

const ExportedJsonSchemaDocumentSchema = z.looseObject({
  $schema: z.literal("https://json-schema.org/draft/2020-12/schema"),
  $id: z.string(),
});

const REMOTE_URI_PATHS = [
  "https://example.com/team.yaml",
  "http://example.com/team.yaml",
  "file://example/team.yaml",
  "git+ssh://example.com/team.yaml",
] as const;

const validChecksConfig = {
  schemaVersion: "1.0",
  enabled: true,
  packs: [
    { source: "builtin", id: "java-core" },
    {
      source: "path",
      path: ".agent-review/check-packs/team.yaml",
    },
  ],
  overrides: [],
} as const;

const validMechanicalProvenance = {
  winningSource: {
    source: "TEAM",
    packId: "team-java",
    packVersion: "1",
    contentHash: "sha256:team-java",
    sourcePath: ".agent-review/check-packs/team.yaml",
  },
  fieldSources: {
    commandId: {
      source: "TEAM",
      packId: "team-java",
      packVersion: "1",
      contentHash: "sha256:team-java",
      sourcePath: ".agent-review/check-packs/team.yaml",
    },
  },
  replacedCheckIds: [],
  deduplicatedCheckIds: [],
} as const;

const validMechanicalSnapshot = {
  schemaVersion: "1.0",
  plan: [
    {
      checkId: "team-java-checkstyle",
      displayName: "Checkstyle",
      description: "Run the repository Checkstyle configuration.",
      capability: "java-style",
      language: "java",
      applicability: {
        scope: "changed-files",
        globs: ["src/**/*.java"],
        requiresFiles: ["config/checkstyle/checkstyle.xml"],
      },
      commandId: "java-checkstyle",
      mode: "advisory",
      required: false,
      roles: ["correctness", "architecture"],
      parser: {
        id: "checkstyle-xml",
        outputFiles: ["build/reports/checkstyle/*.xml"],
      },
      replaces: [],
      applicable: true,
      commandAvailable: true,
      provenance: validMechanicalProvenance,
    },
  ],
  results: [
    {
      checkId: "team-java-checkstyle",
      commandId: "java-checkstyle",
      applicable: true,
      mode: "advisory",
      required: false,
      roles: ["correctness", "architecture"],
      status: "FAIL",
      reasonCode: "NON_ZERO_EXIT",
      summary: "Checkstyle reported one violation.",
      parser: {
        id: "checkstyle-xml",
        outputFiles: ["build/reports/checkstyle/*.xml"],
      },
      diagnostics: [
        {
          fingerprint: "sha256:checkstyle-diagnostic",
          checkId: "team-java-checkstyle",
          commandId: "java-checkstyle",
          message: "Line exceeds the configured limit.",
          ruleId: "LineLength",
          locations: [{ path: "src/main/java/App.java", line: 8 }],
          sourceEvidenceId: "evidence-checkstyle",
        },
      ],
      evidenceIds: ["evidence-checkstyle"],
      provenance: validMechanicalProvenance,
    },
  ],
  gate: {
    status: "CLEAR",
    blockingCheckIds: [],
    summary: "No blocking Mechanical Check result.",
  },
  trustedExecutionConfig: {
    commit: "trusted-base-commit",
    baselineRule: "working-tree-head",
    contentHashes: [
      {
        path: ".agent-review/config.yaml",
        contentHash: "sha256:evidence-config",
      },
    ],
  },
  candidateConfigWarnings: [],
  warnings: [],
} as const;

async function loadExportedJsonSchema(fileName: string) {
  const source = await readFile(
    join(process.cwd(), "schemas", fileName),
    "utf8",
  );
  const parsedDocument: unknown = JSON.parse(source);
  const document = ExportedJsonSchemaDocumentSchema.parse(parsedDocument);
  return z.fromJSONSchema(document);
}

function mechanicalSnapshotsWithRemotePath(path: string): readonly unknown[] {
  const planEntry = validMechanicalSnapshot.plan[0];
  const result = validMechanicalSnapshot.results[0];
  const diagnostic = result.diagnostics[0];

  return [
    {
      ...validMechanicalSnapshot,
      plan: [
        {
          ...planEntry,
          provenance: {
            ...planEntry.provenance,
            winningSource: {
              ...planEntry.provenance.winningSource,
              sourcePath: path,
            },
          },
        },
      ],
    },
    {
      ...validMechanicalSnapshot,
      results: [
        {
          ...result,
          diagnostics: [
            {
              ...diagnostic,
              locations: [{ path, line: 8 }],
            },
          ],
        },
      ],
    },
    {
      ...validMechanicalSnapshot,
      trustedExecutionConfig: {
        ...validMechanicalSnapshot.trustedExecutionConfig,
        contentHashes: [
          {
            path,
            contentHash: "sha256:remote-config",
          },
        ],
      },
    },
  ];
}

describe("JSON Schema export", () => {
  it("keeps every existing V1 Schema byte-identical", async () => {
    for (const [fileName, expectedHash] of V1_SCHEMA_SHA256) {
      const source = await readFile(join(process.cwd(), "schemas", fileName));
      expect(createHash("sha256").update(source).digest("hex"), fileName).toBe(
        expectedHash,
      );
    }
  });

  it("matches every committed versioned schema byte for byte", async () => {
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), "agent-review-schemas-"),
    );

    try {
      await exportSchemas(temporaryDirectory);

      const expectedFileNames = [...EXPECTED_SCHEMA_IDS.keys()].sort();
      const committedDirectory = join(process.cwd(), "schemas");
      const generatedFileNames = (await readdir(temporaryDirectory)).sort();
      const committedFileNames = (await readdir(committedDirectory)).sort();

      expect(generatedFileNames).toEqual(expectedFileNames);
      expect(committedFileNames).toEqual(expectedFileNames);

      for (const fileName of generatedFileNames) {
        const generated = await readFile(
          join(temporaryDirectory, fileName),
          "utf8",
        );
        const committed = await readFile(
          join(committedDirectory, fileName),
          "utf8",
        );
        const expectedId = EXPECTED_SCHEMA_IDS.get(fileName);

        if (expectedId === undefined) {
          throw new Error(`Missing expected schema ID for ${fileName}`);
        }

        const parsedDocument: unknown = JSON.parse(generated);
        const identity = SchemaIdentitySchema.parse(parsedDocument);

        expect(identity.$id).toBe(expectedId);
        expect(generated.endsWith("\n")).toBe(true);
        expect(generated).toBe(committed);
      }
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it("semantically validates repository-local paths in the exported checks config Schema", async () => {
    const schema = await loadExportedJsonSchema("checks-config.schema.json");

    expect(schema.safeParse(validChecksConfig).success).toBe(true);
    for (const path of REMOTE_URI_PATHS) {
      expect(
        schema.safeParse({
          ...validChecksConfig,
          packs: [{ source: "path", path }],
        }).success,
      ).toBe(false);
    }
  });

  it("semantically validates repository-local paths in the exported Mechanical Check Schema", async () => {
    const schema = await loadExportedJsonSchema("mechanical-check.schema.json");

    expect(schema.safeParse(validMechanicalSnapshot).success).toBe(true);
    for (const path of REMOTE_URI_PATHS) {
      for (const invalidSnapshot of mechanicalSnapshotsWithRemotePath(path)) {
        expect(schema.safeParse(invalidSnapshot).success).toBe(false);
      }
    }
  });
});
