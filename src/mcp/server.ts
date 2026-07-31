import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { registerReviewTools, type ReviewMcpApplication } from "./tools.js";

const SERVER_INSTRUCTIONS =
  "Prepare one immutable review before delegating. Give reviewer agents only the reviewId and role. Reviewers are read-only and must submit structured findings. Do not pass the author's chat transcript or reasoning into reviewer tasks.\n\nUse the seven review tools in workflow order. Evidence commands must be selected by allowlisted command ID.";

export function createAgentReviewMcpServer(
  application: ReviewMcpApplication,
): McpServer {
  const server = new McpServer(
    { name: "agent-review", version: "0.1.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );
  registerReviewTools(server, application);
  return server;
}
