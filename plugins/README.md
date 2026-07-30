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
`manifest.json`, commit, then push a tag **prefixed with the plugin name**:

```bash
git tag pdf-file-attacher-v0.2.2 && git push origin pdf-file-attacher-v0.2.2
```

### Why tags are prefixed

This repository publishes more than one product — the MCP server and each plugin
— into a **single** releases list and a single tag namespace. GitHub has no
per-directory release stream. A bare `v0.2.2` is therefore indistinguishable
from a release of the MCP server, and sitting next to `v1.0.0` it reads as
though the whole toolkit went *backwards*.

Every releasable thing here owns a prefix, and every release title names its
product, so the list stays legible as it grows.

### What the workflow publishes

`.github/workflows/plugin-pdf-file-attacher.yml` refuses the tag if it disagrees
with `manifest.json`, runs the checks, builds the `.xpi`, then publishes two
releases:

- **`pdf-file-attacher-v0.2.2`**, titled *AutoAttach (Zotero plugin) 0.2.2* —
  carries the `.xpi` users download.
- **`pdf-file-attacher-update`** — a permanent tag carrying only `update.json`,
  overwritten on every version. Zotero polls that one stable URL to offer in-app
  updates, so it must never be deleted, and it must match `update_url` in
  `manifest.json`.

The tag names are defined once, in the plugin's `scripts/tags.mjs`. Both the
build and the release script read them from there. Change them and the
workflow trigger and `manifest.json`'s `update_url` must follow.

## Releasing without CI

Actions is not required. `scripts/release-plugin.mjs` does the same work from
your machine through the [GitHub CLI](https://cli.github.com):

```bash
npm run release:plugin -- pdf-file-attacher --dry-run
```

```bash
npm run release:plugin -- pdf-file-attacher
```

It refuses to run on a dirty tree or on commits you have not pushed — a release
whose tag points at a commit nobody can fetch is worse than no release — then
builds, tags, pushes, and publishes both releases.

Before publishing it checks the three references that must agree and never fail
loudly on their own: the git tag, the `update_link` inside `update.json`, and
the `.xpi`'s actual SHA-256. Zotero does not report a hash mismatch; the update
simply never appears.

`--dry-run` publishes nothing and needs no GitHub CLI, so it works as a
standalone check that a version is consistent and ready.

Workflows live at the repository root, not inside the plugin directory: GitHub
only reads `.github/workflows` from the root, so a workflow committed alongside
a plugin looks active but never runs.
