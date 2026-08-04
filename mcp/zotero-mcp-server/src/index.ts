#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerReadTools } from "./tools/read.js";
import { registerWriteTools } from "./tools/write.js";
import { registerContentTools } from "./tools/content.js";
import { registerBatchTools } from "./tools/batch.js";
import { registerPrompts } from "./prompts.js";

const server = new McpServer({
  name: "zotero-mcp-server",
  version: "1.2.0",
});

registerReadTools(server);
registerWriteTools(server);
registerContentTools(server);
registerBatchTools(server);
registerPrompts(server);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Zotero MCP server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error starting Zotero MCP server:", error);
  process.exit(1);
});
