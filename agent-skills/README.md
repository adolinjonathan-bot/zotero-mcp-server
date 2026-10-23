# Agent skills

Reusable instruction sets that teach an AI agent a specific research workflow.
A skill is a `SKILL.md` file (with optional reference files and scripts) that the
agent loads on demand.

| Skill | Status | Description |
| --- | --- | --- |
| [`literature-review`](literature-review/SKILL.md) | **ready** | Deduplication, screening, inclusion/exclusion decisions, and PRISMA-style record accounting |
| [`document-analysis`](document-analysis/SKILL.md) | **ready** | Extracting structured data from papers - population, intervention, outcome, with verbatim quotes |
| [`research-assistant`](research-assistant/SKILL.md) | **ready** | General search, synthesis, schema-checked filing, and CSL citation workflow over a Zotero library |

## Note

These are **not** npm packages and are deliberately excluded from the workspace
configuration in the root `package.json`. They are documentation and prompts, not
code to build - `npm run build` should not try to compile them.

Skills pair naturally with [`../mcp/zotero-mcp-server`](../mcp/zotero-mcp-server):
the MCP server provides the tools, and a skill provides the method for using them.
