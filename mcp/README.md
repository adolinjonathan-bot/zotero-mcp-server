# MCP servers

Model Context Protocol servers that expose Zotero to AI clients (Claude Desktop,
Claude Code, Cursor, Zed, Continue, VS Code, LM Studio, local models).

| Package | Status | Description |
| --- | --- | --- |
| [`zotero-mcp-server`](zotero-mcp-server/) | released (**v1.3.0**) | 25 tools + 4 prompts for reading and writing a Zotero library via the Zotero Web API, plus a standalone read-only CLI |

These are npm workspaces. From the repository root:

```bash
npm install        # once, covers every package
npm run build
npm run verify
```

## Cutting a release

Bump `version` in the server's `package.json`, commit, then push a tag prefixed
with the package name:

```bash
git tag zotero-mcp-server-v1.3.0 && git push origin zotero-mcp-server-v1.3.0
```

`.github/workflows/mcp-zotero-mcp-server-release.yml` refuses the tag if it
disagrees with `package.json`, installs, builds, runs `verify`, then publishes a
release titled *Zotero MCP Server 1.3.0* with an installable tarball attached:

```bash
npm i -g zotero-mcp-server-1.3.0.tgz    # puts the server and zotero-cli on PATH
```

### Why tags are prefixed

This repository publishes several products — this server, each plugin under
[`../plugins`](../plugins) — into a **single** releases list and a single tag
namespace, because GitHub has no per-directory release stream. A bare `v1.1.0`
is indistinguishable from a plugin release, so every releasable thing owns a
prefix and names itself in its release title.

The existing `v1.0.0` tag predates this convention and is left as it is:
retagging would break the URLs of a release that is already public. It is also
the only release with no assets — installing it means cloning and building.
