# Zotero plugins

Add-ons installed **inside** the Zotero desktop application, packaged as `.xpi`
files. Unlike the MCP servers, these run in Zotero's own JavaScript environment
and use Zotero's internal API rather than the Web API - so they work offline and
can act on local files and attachments.

| Plugin | Status | Description |
| --- | --- | --- |
| [`pdf-file-attacher`](pdf-file-attacher/) | released (v0.2.2) | Match PDFs on disk to library items by content rather than filename, and attach them |
| `metadata-repair` | planned | Find and fix incomplete or malformed item metadata |
| `duplicate-cleaner` | planned | Detect and merge duplicate references |

## Packaging note

**Do not commit built `.xpi` files to this directory.** A `.xpi` is a build
artifact: committing it bloats the repository, and every rebuild produces a new
binary blob in the history that git cannot diff or compress.

Instead, attach the `.xpi` to a GitHub Release. Users then download one file and
drag it into Zotero, and the release page records exactly which source commit it
was built from. `.gitignore` excludes `*.xpi` for this reason.

Each plugin directory should contain its source, a `manifest.json`, and a build
script that emits the `.xpi` into its own `build/` output.

## Cutting a release

Releases are driven entirely by tags. Bump `version` in the plugin's
`manifest.json`, commit, then push a matching `v*` tag:

```bash
git tag v0.2.2 && git push origin v0.2.2
```

`.github/workflows/plugin-pdf-file-attacher.yml` then refuses the tag if it
disagrees with `manifest.json`, builds the `.xpi`, and publishes two releases:

- **`v0.2.2`** — carries the `.xpi` users download.
- **`release`** — a permanent tag carrying only `update.json`, overwritten on
  every version. Zotero polls that one stable URL to offer in-app updates, which
  is why it must never be deleted.

Workflows live at the repository root, not inside the plugin directory: GitHub
only reads `.github/workflows` from the root, so a workflow committed alongside
a plugin looks active but never runs.
