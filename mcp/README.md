# MCP servers

Model Context Protocol servers that expose Zotero to AI clients (Claude Desktop,
Claude Code, Cursor, Zed, Continue, VS Code, LM Studio, local models).

| Package | Status | Description |
| --- | --- | --- |
| [`zotero-mcp-server`](zotero-mcp-server/) | released (v1.0.0) | 12 tools for reading and writing a Zotero library via the Zotero Web API, plus a standalone read-only CLI |

These are npm workspaces. From the repository root:

```bash
npm install        # once, covers every package
npm run build
npm run verify
```
