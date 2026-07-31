import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { format } from "prettier";
import { z } from "zod";

import {
  ChangeSetSchema,
  CheckPackSchema,
  CodeIntelligenceSnapshotSchema,
  EvidenceConfigSchema,
  EvidenceSchema,
  FindingSchema,
  MechanicalCheckSnapshotSchema,
  MechanicalChecksConfigSchema,
  PolicyBundleSchema,
  ReviewBundleSchema,
  ReviewBundleV1_1Schema,
  ReviewReportSchema,
  ReviewReportV1_1Schema,
  ReviewRequestSchema,
  RoleContextV1_1Schema,
  RoleContextV1Schema,
} from "../src/protocol/index.js";

const schemaArtifacts = [
  {
    fileName: "check-pack.schema.json",
    id: "https://agent-review.dev/schemas/check-pack/v1",
    schema: CheckPackSchema,
  },
  {
    fileName: "checks-config.schema.json",
    id: "https://agent-review.dev/schemas/checks-config/v1",
    schema: MechanicalChecksConfigSchema,
  },
  {
    fileName: "change-set.schema.json",
    id: "https://agent-review.dev/schemas/change-set/v1",
    schema: ChangeSetSchema,
  },
  {
    fileName: "mechanical-check.schema.json",
    id: "https://agent-review.dev/schemas/mechanical-check/v1",
    schema: MechanicalCheckSnapshotSchema,
  },
  {
    fileName: "code-intelligence.schema.json",
    id: "https://agent-review.dev/schemas/code-intelligence/v1",
    schema: CodeIntelligenceSnapshotSchema,
  },
  {
    fileName: "review-bundle-v1.1.schema.json",
    id: "https://agent-review.dev/schemas/review-bundle/v1.1",
    schema: ReviewBundleV1_1Schema,
  },
  {
    fileName: "evidence-config.schema.json",
    id: "https://agent-review.dev/schemas/evidence-config/v1",
    schema: EvidenceConfigSchema,
  },
  {
    fileName: "review-report-v1.1.schema.json",
    id: "https://agent-review.dev/schemas/review-report/v1.1",
    schema: ReviewReportV1_1Schema,
  },
  {
    fileName: "evidence.schema.json",
    id: "https://agent-review.dev/schemas/evidence/v1",
    schema: EvidenceSchema,
  },
  {
    fileName: "role-context-v1.schema.json",
    id: "https://agent-review.dev/schemas/role-context/v1",
    schema: RoleContextV1Schema,
  },
  {
    fileName: "role-context-v1.1.schema.json",
    id: "https://agent-review.dev/schemas/role-context/v1.1",
    schema: RoleContextV1_1Schema,
  },
  {
    fileName: "finding.schema.json",
    id: "https://agent-review.dev/schemas/finding/v1",
    schema: FindingSchema,
  },
  {
    fileName: "policy.schema.json",
    id: "https://agent-review.dev/schemas/policy/v1",
    schema: PolicyBundleSchema,
  },
  {
    fileName: "review-bundle.schema.json",
    id: "https://agent-review.dev/schemas/review-bundle/v1",
    schema: ReviewBundleSchema,
  },
  {
    fileName: "review-report.schema.json",
    id: "https://agent-review.dev/schemas/review-report/v1",
    schema: ReviewReportSchema,
  },
  {
    fileName: "review-request.schema.json",
    id: "https://agent-review.dev/schemas/review-request/v1",
    schema: ReviewRequestSchema,
  },
];

export async function exportSchemas(outputDirectory: string): Promise<void> {
  await mkdir(outputDirectory, { recursive: true });

  const sortedArtifacts = schemaArtifacts.toSorted((left, right) =>
    left.fileName.localeCompare(right.fileName),
  );

  for (const artifact of sortedArtifacts) {
    const jsonSchema = z.toJSONSchema(artifact.schema);
    const versionedSchema = { ...jsonSchema, $id: artifact.id };
    const contents = await format(JSON.stringify(versionedSchema), {
      parser: "json",
    });

    await writeFile(
      resolve(outputDirectory, artifact.fileName),
      contents,
      "utf8",
    );
  }
}

const entryPoint = process.argv[1];

if (
  entryPoint !== undefined &&
  import.meta.url === pathToFileURL(resolve(entryPoint)).href
) {
  await exportSchemas(resolve("schemas"));
}
