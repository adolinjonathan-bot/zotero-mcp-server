# Zotero plugins

Add-ons installed **inside** the Zotero desktop application, packaged as `.xpi`
files. Unlike the MCP servers, these run in Zotero's own JavaScript environment
and use Zotero's internal API rather than the Web API - so they work offline and
can act on local files and attachments.

| Plugin | Status | Description |
| --- | --- | --- |
| `pdf-file-attacher` | planned | Match PDFs on disk to library items by content rather than filename, and attach them |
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
