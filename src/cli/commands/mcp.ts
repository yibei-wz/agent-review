import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Command } from "commander";

import { createAgentReviewMcpServer } from "../../mcp/server.js";
import type { CliCommandContext } from "../output.js";

export function createMcpCommand(context: CliCommandContext): Command {
  return new Command("mcp")
    .description("Serve the Agent Review MCP protocol over stdio.")
    .action(async () => {
      const server = createAgentReviewMcpServer(context.application());
      await server.connect(new StdioServerTransport());
    });
}
