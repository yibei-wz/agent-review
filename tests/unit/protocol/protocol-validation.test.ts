import { z } from "zod";
import { describe, expect, expectTypeOf, it } from "vitest";

import {
  CheckDefinitionSchema,
  CheckModeSchema,
  CheckPackSchema,
  ChangeScopeSchema,
  ChangeSetSchema,
  ChangedFileSchema,
  ChangedSymbolSchema,
  CodeIntelligenceSnapshotSchema,
  CodeLocationSchema,
  EvidenceCommandDefinitionSchema,
  EvidenceCommandSchema,
  EvidenceConfigSchema,
  EvidenceSchema,
  FindingSchema,
  ImpactPathSchema,
  ImpactRelationSchema,
  ImpactedSymbolSchema,
  MechanicalCheckResultSchema,
  MechanicalCheckSnapshotSchema,
  MechanicalChecksConfigSchema,
  MechanicalDiagnosticSchema,
  MechanicalExecutionObservationSchema,
  MechanicalGateSchema,
  MechanicalProvenanceSchema,
  MechanicalRepositoryPathSchema,
  NonEmptyStringSchema,
  PolicyBundleSchema,
  PolicyScopeSchema,
  ProposedEvidenceSchema,
  RelatedTestSchema,
  RelativePathSchema,
  RepositorySnapshotSchema,
  RequestContextSchema,
  ReviewBundleSchema,
  ReviewBundleV1_1Schema,
  ReviewPolicySchema,
  ReviewProvenanceSchema,
  ReviewReportSchema,
  ReviewRequestSchema,
  ReviewWarningSchema,
  ResolvedCheckPlanEntrySchema,
  SymbolLocationSchema,
} from "../../../src/protocol/index.js";
import type {
  ChangedFile,
  ChangedSymbol,
} from "../../../src/protocol/index.js";

interface BoundarySchema {
  safeParse(value: unknown): { readonly success: boolean };
}

interface StrictObjectCase {
  readonly name: string;
  readonly schema: BoundarySchema;
  readonly value: Readonly<Record<string, unknown>>;
}

const validCodeLocation = {
  path: "src/protocol/finding.ts",
  line: 12,
};

const validWarning = {
  code: "LIMITED_CONTEXT",
  message: "Only local context is available.",
  details: { provider: "basic" },
};

const validWorkingTreeScope = { kind: "working-tree" };
const validStagedScope = { kind: "staged" };
const validBranchScope = { kind: "branch", baseRef: "main" };
const validCommitScope = { kind: "commit", commit: "abc123" };

const validReviewRequest = {
  schemaVersion: "1.0",
  repositoryRoot: ".",
  scope: validWorkingTreeScope,
  provider: "auto",
  acceptanceCriteria: ["Protocol inputs are validated."],
  issueReferences: [],
};

const validChangedFile = {
  path: "src/protocol/finding.ts",
  status: "modified",
  binary: false,
  patch: "@@ -1 +1 @@",
  patchTruncated: false,
};

const validChangeSet = {
  schemaVersion: "1.0",
  scope: validWorkingTreeScope,
  workingTreeFingerprint: "sha256:working-tree",
  files: [validChangedFile],
  warnings: [validWarning],
};

const validSymbolLocation = {
  path: "src/protocol/finding.ts",
  line: 1,
  endLine: 40,
};

const validChangedSymbol = {
  symbolId: "symbol:finding",
  name: "FindingSchema",
  kind: "type",
  location: validSymbolLocation,
};

const validImpactedSymbol = {
  symbolId: "symbol:review-bundle",
  name: "ReviewBundleSchema",
  kind: "type",
  location: {
    path: "src/protocol/review-bundle.ts",
    line: 1,
  },
  reason: "Imports FindingSchema through the report protocol.",
};

const validImpactRelation = {
  fromSymbolId: "symbol:finding",
  toSymbolId: "symbol:review-bundle",
  kind: "import",
};

const validImpactPath = {
  pathId: "impact:1",
  relations: [validImpactRelation],
};

const validRelatedTest = {
  path: "tests/unit/protocol/protocol-validation.test.ts",
  symbolName: "protocol validation",
  relation: "direct",
};

const validCodeIntelligence = {
  schemaVersion: "1.0",
  provider: "basic",
  changedSymbols: [validChangedSymbol],
  impactedSymbols: [validImpactedSymbol],
  impactPaths: [validImpactPath],
  relatedTests: [validRelatedTest],
  warnings: [validWarning],
};

const validProposedEvidence = {
  type: "TEST",
  description: "Run the protocol validation test.",
  commandId: "test:unit",
};

const validEvidence = {
  schemaVersion: "1.0",
  evidenceId: "evidence-1",
  reviewId: "review-1",
  type: "TEST",
  status: "PASS",
  summary: "Protocol validation passed.",
  source: "test:unit",
  commandId: "test:unit",
  exitCode: 0,
  durationMs: 20,
  outputTruncated: false,
  locations: [validCodeLocation],
  relatedFindingIds: ["finding-1"],
};

const validEvidenceCommandDefinition = {
  id: "typecheck",
  command: "pnpm",
  args: ["typecheck"],
  timeoutSeconds: 120,
};

const validEvidenceCommand = {
  ...validEvidenceCommandDefinition,
  reviewId: "review-1",
};

const validEvidenceConfig = {
  schemaVersion: "1.0",
  evidenceCommands: [validEvidenceCommandDefinition],
};

const validPolicyScope = {
  globs: ["src/**/protocol/**"],
};

const validPolicy = {
  id: "PROTOCOL-001",
  title: "Protocol objects must be strict",
  categories: ["architecture"],
  severity: "HIGH",
  appliesTo: validPolicyScope,
  invariant: "Unknown protocol fields are rejected.",
  safePath: "Use strict Zod objects.",
  requiredEvidence: ["TEST"],
};

const validPolicyBundle = {
  schemaVersion: "1.0",
  rules: [validPolicy],
};

const validFinding = {
  schemaVersion: "1.0",
  findingId: "finding-1",
  reviewId: "review-1",
  role: "correctness",
  severity: "HIGH",
  category: "protocol-validation",
  title: "A protocol boundary is not validated",
  claim: "The boundary accepts an invalid value.",
  locations: [validCodeLocation],
  affectedPaths: ["src/protocol/finding.ts"],
  policyIds: ["PROTOCOL-001"],
  proposedEvidence: [validProposedEvidence],
  confidence: 0.9,
  status: "PROPOSED",
};

const validRepositorySnapshot = {
  vcs: "git",
  name: "agent-review",
};

const validRequestContext = {
  acceptanceCriteria: ["Protocol inputs are validated."],
  issueReferences: [],
};

const validProvenance = {
  changeProvider: "git",
  codeIntelligenceProvider: "basic",
  policyContentHash: "sha256:policies",
  toolVersion: "0.1.0",
};

const validReviewBundle = {
  schemaVersion: "1.0",
  reviewId: "review-1",
  createdAt: "2026-07-23T00:00:00.000Z",
  snapshotHash: "sha256:bundle",
  repository: validRepositorySnapshot,
  requestContext: validRequestContext,
  changeSet: validChangeSet,
  codeIntelligence: validCodeIntelligence,
  applicablePolicies: [validPolicy],
  preflightEvidence: [validEvidence],
  warnings: [validWarning],
  provenance: validProvenance,
};

const validReviewReport = {
  schemaVersion: "1.0",
  reviewId: "review-1",
  createdAt: "2026-07-23T00:00:00.000Z",
  snapshotHash: "sha256:bundle",
  repository: validRepositorySnapshot,
  requestContext: validRequestContext,
  changeSet: validChangeSet,
  codeIntelligence: validCodeIntelligence,
  applicablePolicies: [validPolicy],
  findings: [validFinding],
  unverifiedQuestions: [],
  evidence: [validEvidence],
  warnings: [validWarning],
  provenance: validProvenance,
  conclusion: "No finding means only that no supported issue was found.",
};

const validMechanicalProvenance = {
  winningSource: {
    source: "BUILTIN",
    packId: "typescript-core",
    packVersion: "1",
    contentHash: "sha256:typescript-core",
  },
  fieldSources: {
    commandId: {
      source: "BUILTIN",
      packId: "typescript-core",
      packVersion: "1",
      contentHash: "sha256:typescript-core",
    },
  },
  replacedCheckIds: [],
  deduplicatedCheckIds: [],
};

const validCheckApplicability = {
  scope: "changed-files",
  globs: ["src/**/*.ts"],
  requiresFiles: ["tsconfig.json"],
};

const validParserReference = {
  id: "generic-exit-code",
  outputFiles: [],
};

const validCheckDefinition = {
  checkId: "typescript-typecheck",
  displayName: "TypeScript typecheck",
  description: "Run the repository TypeScript compiler.",
  capability: "typescript-typecheck",
  language: "typescript",
  applicability: validCheckApplicability,
  commandId: "typecheck",
  mode: "blocking",
  required: true,
  roles: ["correctness", "architecture"],
  parser: validParserReference,
  replaces: [],
};

const validCheckPack = {
  schemaVersion: "1.0",
  packId: "typescript-core",
  displayName: "TypeScript core checks",
  packVersion: "1",
  languages: ["typescript", "deno"],
  checks: [validCheckDefinition],
};

const validMechanicalChecksConfig = {
  schemaVersion: "1.0",
  enabled: true,
  packs: [
    { source: "builtin", id: "typescript-core" },
    {
      source: "path",
      path: ".agent-review/check-packs/team-typescript.yaml",
    },
  ],
  overrides: [
    {
      checkId: "typescript-typecheck",
      mode: "blocking",
      required: true,
    },
  ],
};

const validResolvedCheckPlanEntry = {
  ...validCheckDefinition,
  applicable: true,
  commandAvailable: true,
  provenance: validMechanicalProvenance,
};

const validMechanicalDiagnostic = {
  fingerprint: "sha256:diagnostic",
  checkId: "typescript-typecheck",
  commandId: "typecheck",
  message: "Type mismatch.",
  ruleId: "TS2322",
  locations: [{ path: "src/example.ts", line: 8 }],
  sourceEvidenceId: "evidence-1",
};

const validMechanicalExecutionObservation = {
  status: "FAIL",
  reasonCode: "NON_ZERO_EXIT",
  summary: "TypeScript reported one error.",
  diagnostics: [validMechanicalDiagnostic],
};

const validMechanicalCheckResult = {
  checkId: "typescript-typecheck",
  commandId: "typecheck",
  applicable: true,
  mode: "blocking",
  required: true,
  roles: ["correctness", "architecture"],
  status: "FAIL",
  reasonCode: "NON_ZERO_EXIT",
  summary: "TypeScript reported one error.",
  parser: validParserReference,
  diagnostics: [validMechanicalDiagnostic],
  evidenceIds: ["evidence-1"],
  provenance: validMechanicalProvenance,
};

const validMechanicalGate = {
  status: "BLOCKED",
  blockingCheckIds: ["typescript-typecheck"],
  summary: "One Mechanical Check blocks completion.",
};

const validMechanicalSnapshot = {
  schemaVersion: "1.0",
  plan: [validResolvedCheckPlanEntry],
  results: [validMechanicalCheckResult],
  gate: validMechanicalGate,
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
};

const REMOTE_URI_PATHS = [
  "https://example.com/team.yaml",
  "http://example.com/team.yaml",
  "file://example/team.yaml",
  "git+ssh://example.com/team.yaml",
] as const;

const STRICT_OBJECT_CASES: readonly StrictObjectCase[] = [
  {
    name: "CodeLocation",
    schema: CodeLocationSchema,
    value: validCodeLocation,
  },
  { name: "ReviewWarning", schema: ReviewWarningSchema, value: validWarning },
  {
    name: "working-tree ChangeScope",
    schema: ChangeScopeSchema,
    value: validWorkingTreeScope,
  },
  {
    name: "staged ChangeScope",
    schema: ChangeScopeSchema,
    value: validStagedScope,
  },
  {
    name: "branch ChangeScope",
    schema: ChangeScopeSchema,
    value: validBranchScope,
  },
  {
    name: "commit ChangeScope",
    schema: ChangeScopeSchema,
    value: validCommitScope,
  },
  {
    name: "ReviewRequest",
    schema: ReviewRequestSchema,
    value: validReviewRequest,
  },
  { name: "ChangedFile", schema: ChangedFileSchema, value: validChangedFile },
  { name: "ChangeSet", schema: ChangeSetSchema, value: validChangeSet },
  {
    name: "SymbolLocation",
    schema: SymbolLocationSchema,
    value: validSymbolLocation,
  },
  {
    name: "ChangedSymbol",
    schema: ChangedSymbolSchema,
    value: validChangedSymbol,
  },
  {
    name: "ImpactedSymbol",
    schema: ImpactedSymbolSchema,
    value: validImpactedSymbol,
  },
  {
    name: "ImpactRelation",
    schema: ImpactRelationSchema,
    value: validImpactRelation,
  },
  { name: "ImpactPath", schema: ImpactPathSchema, value: validImpactPath },
  { name: "RelatedTest", schema: RelatedTestSchema, value: validRelatedTest },
  {
    name: "CodeIntelligenceSnapshot",
    schema: CodeIntelligenceSnapshotSchema,
    value: validCodeIntelligence,
  },
  {
    name: "ProposedEvidence",
    schema: ProposedEvidenceSchema,
    value: validProposedEvidence,
  },
  { name: "Evidence", schema: EvidenceSchema, value: validEvidence },
  {
    name: "EvidenceCommandDefinition",
    schema: EvidenceCommandDefinitionSchema,
    value: validEvidenceCommandDefinition,
  },
  {
    name: "EvidenceCommand",
    schema: EvidenceCommandSchema,
    value: validEvidenceCommand,
  },
  {
    name: "EvidenceConfig",
    schema: EvidenceConfigSchema,
    value: validEvidenceConfig,
  },
  { name: "PolicyScope", schema: PolicyScopeSchema, value: validPolicyScope },
  { name: "ReviewPolicy", schema: ReviewPolicySchema, value: validPolicy },
  {
    name: "PolicyBundle",
    schema: PolicyBundleSchema,
    value: validPolicyBundle,
  },
  { name: "Finding", schema: FindingSchema, value: validFinding },
  {
    name: "RepositorySnapshot",
    schema: RepositorySnapshotSchema,
    value: validRepositorySnapshot,
  },
  {
    name: "RequestContext",
    schema: RequestContextSchema,
    value: validRequestContext,
  },
  {
    name: "ReviewProvenance",
    schema: ReviewProvenanceSchema,
    value: validProvenance,
  },
  {
    name: "ReviewBundle",
    schema: ReviewBundleSchema,
    value: validReviewBundle,
  },
  {
    name: "ReviewReport",
    schema: ReviewReportSchema,
    value: validReviewReport,
  },
  {
    name: "CheckDefinition",
    schema: CheckDefinitionSchema,
    value: validCheckDefinition,
  },
  { name: "CheckPack", schema: CheckPackSchema, value: validCheckPack },
  {
    name: "MechanicalChecksConfig",
    schema: MechanicalChecksConfigSchema,
    value: validMechanicalChecksConfig,
  },
  {
    name: "ResolvedCheckPlanEntry",
    schema: ResolvedCheckPlanEntrySchema,
    value: validResolvedCheckPlanEntry,
  },
  {
    name: "MechanicalExecutionObservation",
    schema: MechanicalExecutionObservationSchema,
    value: validMechanicalExecutionObservation,
  },
  {
    name: "MechanicalDiagnostic",
    schema: MechanicalDiagnosticSchema,
    value: validMechanicalDiagnostic,
  },
  {
    name: "MechanicalProvenance",
    schema: MechanicalProvenanceSchema,
    value: validMechanicalProvenance,
  },
  {
    name: "MechanicalCheckResult",
    schema: MechanicalCheckResultSchema,
    value: validMechanicalCheckResult,
  },
  {
    name: "MechanicalGate",
    schema: MechanicalGateSchema,
    value: validMechanicalGate,
  },
  {
    name: "MechanicalCheckSnapshot",
    schema: MechanicalCheckSnapshotSchema,
    value: validMechanicalSnapshot,
  },
];

describe("protocol validation", () => {
  it("accepts valid baseline protocol values", () => {
    expect(FindingSchema.safeParse(validFinding).success).toBe(true);
    expect(ReviewRequestSchema.safeParse(validReviewRequest).success).toBe(
      true,
    );
    expect(ReviewWarningSchema.safeParse(validWarning).success).toBe(true);
    expect(
      RelativePathSchema.safeParse("src/protocol/finding.ts").success,
    ).toBe(true);
  });

  it("rejects a finding without a code location", () => {
    expect(
      FindingSchema.safeParse({ ...validFinding, locations: [] }).success,
    ).toBe(false);
  });

  it("rejects a finding confidence greater than one", () => {
    expect(
      FindingSchema.safeParse({ ...validFinding, confidence: 1.01 }).success,
    ).toBe(false);
  });

  it.each([0, -1, 3601, 1.5])(
    "rejects evidence timeoutSeconds %s",
    (timeoutSeconds) => {
      expect(
        EvidenceCommandDefinitionSchema.safeParse({
          ...validEvidenceCommandDefinition,
          timeoutSeconds,
        }).success,
      ).toBe(false);
    },
  );

  it.each([
    "transcript",
    "authorReasoning",
    "authorSelfAssessment",
    "authorIdentity",
  ])("rejects the forbidden ReviewRequest field %s", (field) => {
    expect(
      ReviewRequestSchema.safeParse({
        ...validReviewRequest,
        [field]: "private context",
      }).success,
    ).toBe(false);
  });

  it("requires ReviewBundle schemaVersion 1.0", () => {
    expect(ReviewBundleSchema.safeParse(validReviewBundle).success).toBe(true);
    expect(
      ReviewBundleSchema.safeParse({
        ...validReviewBundle,
        schemaVersion: "2.0",
      }).success,
    ).toBe(false);

    const { schemaVersion, ...withoutSchemaVersion } = validReviewBundle;
    expect(schemaVersion).toBe("1.0");
    expect(ReviewBundleSchema.safeParse(withoutSchemaVersion).success).toBe(
      false,
    );
  });

  it("keeps Mechanical fields out of ReviewBundle 1.0", () => {
    expect(
      ReviewBundleSchema.safeParse({
        ...validReviewBundle,
        mechanicalChecks: validMechanicalSnapshot,
      }).success,
    ).toBe(false);
  });

  it("requires a Mechanical snapshot for ReviewBundle 1.1", () => {
    const mechanicalBundle = {
      ...validReviewBundle,
      schemaVersion: "1.1",
      mechanicalChecks: validMechanicalSnapshot,
    };

    expect(ReviewBundleV1_1Schema.safeParse(mechanicalBundle).success).toBe(
      true,
    );
    const withoutSnapshot = {
      ...validReviewBundle,
      schemaVersion: "1.1",
    };
    expect(ReviewBundleV1_1Schema.safeParse(withoutSnapshot).success).toBe(
      false,
    );
  });

  it.each(["PASS", "FAIL", "SKIPPED", "UNAVAILABLE", "TIMEOUT", "ERROR"])(
    "accepts Mechanical Check result status %s",
    (status) => {
      expect(
        MechanicalCheckResultSchema.safeParse({
          ...validMechanicalCheckResult,
          status,
        }).success,
      ).toBe(true);
    },
  );

  it("keeps the three approved Mechanical Check modes", () => {
    expect(CheckModeSchema.options).toEqual(["off", "advisory", "blocking"]);
  });

  it("rejects mode off with required true", () => {
    expect(
      CheckDefinitionSchema.safeParse({
        ...validCheckDefinition,
        mode: "off",
        required: true,
      }).success,
    ).toBe(false);
  });

  it.each([
    "/absolute/**/*.ts",
    "../outside/**/*.ts",
    "src/../../outside.ts",
    "C:/absolute/**/*.ts",
  ])("rejects unsafe Check glob %s", (glob) => {
    expect(
      CheckDefinitionSchema.safeParse({
        ...validCheckDefinition,
        applicability: {
          ...validCheckApplicability,
          globs: [glob],
        },
      }).success,
    ).toBe(false);
  });

  it.each([
    "/absolute/result.xml",
    "../outside/result.xml",
    "build/../../outside.xml",
    "C:\\absolute\\result.xml",
  ])("rejects unsafe parser output path %s", (outputFile) => {
    expect(
      CheckDefinitionSchema.safeParse({
        ...validCheckDefinition,
        parser: {
          ...validParserReference,
          outputFiles: [outputFile],
        },
      }).success,
    ).toBe(false);
  });

  it.each([
    ["command", "pnpm"],
    ["args", ["typecheck"]],
  ])("rejects executable field %s in a Check Definition", (field, value) => {
    expect(
      CheckDefinitionSchema.safeParse({
        ...validCheckDefinition,
        [field]: value,
      }).success,
    ).toBe(false);
  });

  it("rejects a remote Pack source", () => {
    expect(
      CheckPackSchema.safeParse({
        ...validCheckPack,
        source: "https://example.com/team-pack.yaml",
      }).success,
    ).toBe(false);
    expect(
      MechanicalChecksConfigSchema.safeParse({
        ...validMechanicalChecksConfig,
        packs: [
          {
            source: "path",
            path: "https://example.com/team-pack.yaml",
          },
        ],
      }).success,
    ).toBe(false);
  });

  it.each(REMOTE_URI_PATHS)(
    "rejects the remote URI-shaped Mechanical path %s",
    (path) => {
      expect(MechanicalRepositoryPathSchema.safeParse(path).success).toBe(
        false,
      );
    },
  );

  it.each([
    ".agent-review/check-packs/team.yaml",
    "src/**/*.java",
    "build/reports/checkstyle/*.xml",
  ])("accepts the repository-local Mechanical path %s", (path) => {
    expect(MechanicalRepositoryPathSchema.safeParse(path).success).toBe(true);
  });

  it.each([
    {
      name: "Mechanical provenance sourcePath",
      schema: MechanicalProvenanceSchema,
      value: {
        ...validMechanicalProvenance,
        winningSource: {
          ...validMechanicalProvenance.winningSource,
          sourcePath: "https://example.com/team-pack.yaml",
        },
      },
    },
    {
      name: "Mechanical diagnostic location",
      schema: MechanicalDiagnosticSchema,
      value: {
        ...validMechanicalDiagnostic,
        locations: [
          {
            path: "https://example.com/diagnostic.ts",
            line: 1,
          },
        ],
      },
    },
    {
      name: "trusted execution config content hash path",
      schema: MechanicalCheckSnapshotSchema,
      value: {
        ...validMechanicalSnapshot,
        trustedExecutionConfig: {
          ...validMechanicalSnapshot.trustedExecutionConfig,
          contentHashes: [
            {
              path: "https://example.com/config.yaml",
              contentHash: "sha256:remote-config",
            },
          ],
        },
      },
    },
  ] satisfies readonly StrictObjectCase[])(
    "rejects a remote URL in $name",
    ({ schema, value }) => {
      expect(schema.safeParse(value).success).toBe(false);
    },
  );

  it.each(["kotlin", "rust", "cpp23"])(
    "accepts the open normalized language identifier %s",
    (language) => {
      expect(
        CheckDefinitionSchema.safeParse({
          ...validCheckDefinition,
          language,
        }).success,
      ).toBe(true);
    },
  );

  it.each(["TypeScript", " java", "java ", "java/script"])(
    "rejects non-normalized language identifier %s",
    (language) => {
      expect(
        CheckDefinitionSchema.safeParse({
          ...validCheckDefinition,
          language,
        }).success,
      ).toBe(false);
    },
  );

  it.each(STRICT_OBJECT_CASES)(
    "accepts a valid $name and rejects its unknown fields",
    ({ schema, value }) => {
      expect(schema.safeParse(value).success).toBe(true);
      expect(
        schema.safeParse({ ...value, unexpectedProtocolField: true }).success,
      ).toBe(false);
    },
  );

  it.each([
    "/absolute/path.ts",
    "C:/absolute/path.ts",
    "C:\\absolute\\path.ts",
    "\\\\server\\share\\path.ts",
    "..",
    "../outside.ts",
    "src/..",
    "src/../outside.ts",
    "src\\windows-path.ts",
  ])("rejects unsafe repository path %s", (path) => {
    expect(RelativePathSchema.safeParse(path).success).toBe(false);
  });

  it.each([".", "src/file.ts", "src/**/protocol/**"])(
    "accepts repository-relative POSIX path %s",
    (path) => {
      expect(RelativePathSchema.safeParse(path).success).toBe(true);
    },
  );

  it("does not normalize non-empty protocol strings", () => {
    expect(NonEmptyStringSchema.safeParse("   ").success).toBe(false);
    expect(NonEmptyStringSchema.parse(" value ")).toBe(" value ");
    expect(z.toJSONSchema(NonEmptyStringSchema).pattern).toBe("\\S");
  });

  it("deeply freezes a parsed ReviewBundle", () => {
    const bundle = ReviewBundleSchema.parse(validReviewBundle);

    expectTypeOf(bundle.changeSet.files).toEqualTypeOf<
      readonly ChangedFile[]
    >();
    expectTypeOf(bundle.codeIntelligence.changedSymbols).toEqualTypeOf<
      readonly ChangedSymbol[]
    >();

    const nestedValues: readonly object[] = [
      bundle,
      bundle.repository,
      bundle.requestContext,
      bundle.requestContext.acceptanceCriteria,
      bundle.requestContext.issueReferences,
      bundle.changeSet,
      bundle.changeSet.scope,
      bundle.changeSet.files,
      ...bundle.changeSet.files,
      bundle.changeSet.warnings,
      ...bundle.changeSet.warnings,
      bundle.codeIntelligence,
      bundle.codeIntelligence.changedSymbols,
      ...bundle.codeIntelligence.changedSymbols,
      bundle.codeIntelligence.impactedSymbols,
      ...bundle.codeIntelligence.impactedSymbols,
      bundle.codeIntelligence.impactPaths,
      ...bundle.codeIntelligence.impactPaths,
      ...bundle.codeIntelligence.impactPaths.map((path) => path.relations),
      bundle.codeIntelligence.relatedTests,
      ...bundle.codeIntelligence.relatedTests,
      bundle.codeIntelligence.warnings,
      ...bundle.codeIntelligence.warnings,
      bundle.applicablePolicies,
      ...bundle.applicablePolicies,
      bundle.preflightEvidence,
      ...bundle.preflightEvidence,
      bundle.warnings,
      ...bundle.warnings,
      bundle.provenance,
    ];

    for (const value of nestedValues) {
      expect(Object.isFrozen(value)).toBe(true);
    }
  });
});
