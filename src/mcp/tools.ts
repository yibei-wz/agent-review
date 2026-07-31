import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListToolsResultSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { FinalizedReview } from "../application/finalize-review.js";
import type { StoredReviewReport } from "../application/get-review-report.js";
import type { PrepareReviewResult } from "../application/prepare-review.js";
import type { RunEvidenceChecksInput } from "../application/run-evidence-checks.js";
import type {
  SubmitFindingsInput,
  SubmitFindingsResult,
} from "../application/submit-findings.js";
import { DomainError } from "../domain/errors.js";
import type {
  Evidence,
  ReviewerRole,
  ReviewRequest,
  StoredReviewBundle,
  StoredRoleContext,
} from "../protocol/index.js";
import { StoredRoleContextSchema } from "../protocol/index.js";
import {
  GetRoleContextToolInputSchema,
  GetReviewBundleToolOutputSchema,
  GetReviewReportToolOutputSchema,
  FinalizedReviewToolOutputSchema,
  PrepareReviewToolInputSchema,
  PrepareReviewToolOutputSchema,
  ReviewIdToolInputSchema,
  RunEvidenceChecksToolInputSchema,
  SubmitFindingsToolInputSchema,
} from "./tool-schemas.js";

export interface ReviewMcpApplication {
  readonly prepareReview: (
    request: ReviewRequest,
    signal: AbortSignal,
  ) => Promise<PrepareReviewResult>;
  readonly getReviewBundle: (reviewId: string) => Promise<StoredReviewBundle>;
  readonly getRoleContext: (
    reviewId: string,
    role: ReviewerRole,
  ) => Promise<StoredRoleContext>;
  readonly submitFindings: (
    input: SubmitFindingsInput,
  ) => Promise<SubmitFindingsResult>;
  readonly runEvidenceChecks: (
    input: RunEvidenceChecksInput,
    signal: AbortSignal,
  ) => Promise<readonly Evidence[]>;
  readonly finalizeReview: (reviewId: string) => Promise<FinalizedReview>;
  readonly getReviewReport: (reviewId: string) => Promise<StoredReviewReport>;
}

type PublicErrorCode =
  DomainError["code"] | "INTERNAL_ERROR" | "INVALID_INPUT" | "UNKNOWN_TOOL";

function serializedText(value: unknown): string {
  const json = z.json().parse(value);
  return JSON.stringify(json);
}

function successResult(value: unknown): CallToolResult {
  const payload = {
    ok: true as const,
    result: z.json().parse(value),
  };
  return {
    content: [{ type: "text", text: serializedText(payload) }],
    structuredContent: payload,
  };
}

function publicErrorResult(code: PublicErrorCode): CallToolResult {
  const payload = {
    ok: false as const,
    error: { code },
  };
  return {
    content: [{ type: "text", text: serializedText(payload) }],
    structuredContent: payload,
    isError: true,
  };
}

function errorResult(error: unknown): CallToolResult {
  return publicErrorResult(
    error instanceof DomainError ? error.code : "INTERNAL_ERROR",
  );
}

async function execute(
  operation: () => Promise<unknown>,
): Promise<CallToolResult> {
  try {
    return successResult(await operation());
  } catch (error: unknown) {
    return errorResult(error);
  }
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const TOOL_LIST = ListToolsResultSchema.parse({
  tools: [
    {
      name: "prepare_review",
      description:
        "Freeze selected Git changes into one immutable ReviewBundle.",
      inputSchema: z.toJSONSchema(PrepareReviewToolInputSchema),
      annotations: WRITE_ANNOTATIONS,
    },
    {
      name: "get_review_bundle",
      description: "Get the immutable ReviewBundle for one review.",
      inputSchema: z.toJSONSchema(ReviewIdToolInputSchema),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    {
      name: "get_role_context",
      description: "Get read-only role-scoped context for one reviewer.",
      inputSchema: z.toJSONSchema(GetRoleContextToolInputSchema),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    {
      name: "submit_findings",
      description:
        "Validate and store structured findings for one reviewer role.",
      inputSchema: z.toJSONSchema(SubmitFindingsToolInputSchema),
      annotations: WRITE_ANNOTATIONS,
    },
    {
      name: "run_evidence_checks",
      description: "Run selected allowlisted deterministic evidence commands.",
      inputSchema: z.toJSONSchema(RunEvidenceChecksToolInputSchema),
      annotations: WRITE_ANNOTATIONS,
    },
    {
      name: "finalize_review",
      description: "Build and persist deterministic JSON and Markdown reports.",
      inputSchema: z.toJSONSchema(ReviewIdToolInputSchema),
      annotations: WRITE_ANNOTATIONS,
    },
    {
      name: "get_review_report",
      description: "Get the finalized JSON and Markdown review report.",
      inputSchema: z.toJSONSchema(ReviewIdToolInputSchema),
      annotations: READ_ONLY_ANNOTATIONS,
    },
  ],
});

async function parseAndExecute<Input>(
  schema: z.ZodType<Input>,
  input: unknown,
  operation: (parsed: Input) => Promise<unknown>,
): Promise<CallToolResult> {
  const parsed = schema.safeParse(input ?? {});
  return parsed.success
    ? execute(() => operation(parsed.data))
    : publicErrorResult("INVALID_INPUT");
}

function callTool(
  name: string,
  input: unknown,
  signal: AbortSignal,
  application: ReviewMcpApplication,
): Promise<CallToolResult> {
  switch (name) {
    case "prepare_review":
      return parseAndExecute(
        PrepareReviewToolInputSchema,
        input,
        async (parsed) =>
          PrepareReviewToolOutputSchema.parse(
            await application.prepareReview(parsed, signal),
          ),
      );
    case "get_review_bundle":
      return parseAndExecute(ReviewIdToolInputSchema, input, async (parsed) =>
        GetReviewBundleToolOutputSchema.parse(
          await application.getReviewBundle(parsed.reviewId),
        ),
      );
    case "get_role_context":
      return parseAndExecute(
        GetRoleContextToolInputSchema,
        input,
        async (parsed) =>
          StoredRoleContextSchema.parse(
            await application.getRoleContext(parsed.reviewId, parsed.role),
          ),
      );
    case "submit_findings":
      return parseAndExecute(SubmitFindingsToolInputSchema, input, (parsed) =>
        application.submitFindings(parsed),
      );
    case "run_evidence_checks":
      return parseAndExecute(
        RunEvidenceChecksToolInputSchema,
        input,
        (parsed) => application.runEvidenceChecks(parsed, signal),
      );
    case "finalize_review":
      return parseAndExecute(ReviewIdToolInputSchema, input, async (parsed) =>
        FinalizedReviewToolOutputSchema.parse(
          await application.finalizeReview(parsed.reviewId),
        ),
      );
    case "get_review_report":
      return parseAndExecute(ReviewIdToolInputSchema, input, async (parsed) =>
        GetReviewReportToolOutputSchema.parse(
          await application.getReviewReport(parsed.reviewId),
        ),
      );
    default:
      return Promise.resolve(publicErrorResult("UNKNOWN_TOOL"));
  }
}

export function registerReviewTools(
  server: McpServer,
  application: ReviewMcpApplication,
): void {
  server.server.registerCapabilities({ tools: { listChanged: false } });
  server.server.setRequestHandler(ListToolsRequestSchema, () => TOOL_LIST);
  server.server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
    callTool(
      request.params.name,
      request.params.arguments,
      extra.signal,
      application,
    ),
  );
}
