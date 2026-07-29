# Shared code

Libraries used by more than one package in this repository.

| Package | Status | Description |
| --- | --- | --- |
| `zotero-utils` | not yet extracted | Zotero Web API client, response formatting, shared types |

## Why this is still empty

The Zotero API client, formatters and types currently live inside
[`../mcp/zotero-mcp-server/src/`](../mcp/zotero-mcp-server/src/), where they have
exactly one consumer.

Extracting them now would add a package boundary, a build step and a version to
keep in sync, in exchange for nothing - the usual result is a "shared" package
shaped entirely around its only caller, which then fits the second caller badly.

Extract when a **second** package genuinely needs the same code. Note that the
Zotero plugins are unlikely to be that caller: they run inside Zotero and use its
internal API, not the Web API, so they need different code rather than shared code.
The likely first real consumer is a second MCP server.
