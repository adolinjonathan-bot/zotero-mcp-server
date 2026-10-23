# Zotero MCP Server

Gives an AI client read and write access to your Zotero library: search items, read
notes and attachments, browse collections, and create/update/delete items, notes and
collections.

Talks to the Zotero Web API (`api.zotero.org`), so it works with your synced online
library from any machine - it does not need the Zotero desktop app running.

Requires **Node.js 18 or newer** (uses the built-in `fetch`).

> **Writes are live.** This server can create, edit and delete items in a real Zotero
> library, and Zotero syncs, so changes reach every device signed into the account.
> Deletions go to the Zotero trash by default and are recoverable, but if you only
> want read access, create an API key **without** write access - the 12 write tools
> will then fail cleanly with a 403 and nothing can be modified.

## 1. Get your Zotero API credentials

1. Go to https://www.zotero.org/settings/keys
2. Click **Create new private key**
3. Tick **Allow library access**, and tick **Allow write access** if you want the
   client to create/edit items
4. Save the key somewhere safe - Zotero only shows it once
5. On the same page, note your **user ID** (a number), shown near the top

For a shared group library instead of your personal one, use the group's numeric ID
(visible in the group's URL on zotero.org) and set `ZOTERO_LIBRARY_TYPE=group`.

## 2. Build

```bash
npm install
npm run build
```

Run both from the **repository root** - this is an npm workspace, so one `install`
covers every package. The build produces `mcp/zotero-mcp-server/dist/index.js`,
which is the file your MCP client launches.

## 3. Point an MCP client at it

MCP is an open standard, so this works with any MCP-capable client - Claude Desktop,
Claude Code, Cursor, Zed, Continue, VS Code, LM Studio, or your own, including setups
running local open-source models. Nothing here is vendor-specific.

Most clients use the same JSON shape; consult yours for the file location (commonly
`claude_desktop_config.json`, `.mcp.json`, `~/.claude.json`, or an equivalent
settings file):

```json
{
  "mcpServers": {
    "zotero": {
      "command": "node",
      "args": ["/absolute/path/to/zotero-toolkit/mcp/zotero-mcp-server/dist/index.js"],
      "env": {
        "ZOTERO_API_KEY": "your-api-key-here",
        "ZOTERO_LIBRARY_ID": "your-numeric-user-id",
        "ZOTERO_LIBRARY_TYPE": "user"
      }
    }
  }
}
```

Use an absolute path. On Windows, forward slashes are simplest
(`C:/path/to/zotero-toolkit/mcp/zotero-mcp-server/dist/index.js`); backslashes work
too but must be escaped as `\\`.

Restart the client fully after saving, then ask it something like "search my Zotero
library for items on AI and youth mentorship" to confirm the connection.

## 4. Verify it works

```bash
npm run verify        # protocol + error handling; no credentials needed
npm run verify:live   # also queries the real library, using the ZOTERO_* env vars
```

`verify` launches the server over stdio exactly as an MCP client does, completes the
handshake, checks all 25 tools and 4 prompts are exposed with valid schemas, and confirms that a
missing API key produces a readable error rather than a crash. `verify:live`
additionally lists tags and collections and runs both a text search and a
filter-only search.

Troubleshooting:

| Symptom | Cause |
| --- | --- |
| `Missing ZOTERO_API_KEY` | The key isn't reaching the server process - check the `env` block in your MCP config. |
| `403 ... Invalid key` | Key is wrong, revoked, or lacks library access. |
| `403` on writes only | The key was created without **Allow write access**. |
| `400 ... Bad Request` | Key is malformed - re-copy it; it should be 24 letters and digits. |
| `429` | Zotero rate limit; wait and retry. |

## Tools provided

25 tools and 4 prompts.

**Search and browse**
- `zotero_search_items` - search title, creator and PDF full text, with type/tag/collection filters, boolean syntax, sorting and pagination
- `zotero_find_duplicates` - scan the library or a collection for duplicate references by DOI, ISBN, or normalised title + author + year
- `zotero_get_item` - fetch one item's full metadata
- `zotero_get_item_children` - list an item's attachments and notes
- `zotero_list_collections` - list top-level or nested collections
- `zotero_get_collection_items` - list items filed under a collection
- `zotero_list_tags` - list/search tags in use
- `zotero_list_trash` - list recoverable deleted items

**Content**
- `zotero_get_item_fulltext` - read the indexed text of a PDF, in chunks for long papers
- `zotero_export_items` - export as RIS, BibTeX, BibLaTeX, CSL JSON, CSV, MODS, TEI and more
- `zotero_get_citations` - formatted bibliography and in-text citations in any CSL style

**Batch** (up to 50 items per call)
- `zotero_get_items` - fetch many items in one request
- `zotero_add_tags` / `zotero_remove_tags` - tag many items, merging rather than replacing
- `zotero_delete_items` - trash or permanently delete many items
- `zotero_remove_items_from_collection` - unfile without deleting

**Write**
- `zotero_create_item` - add a new reference
- `zotero_update_item` - partially edit an existing item (version-checked)
- `zotero_delete_item` - trash an item, or permanently delete it (version-checked)
- `zotero_restore_item` - restore a trashed item, collections intact
- `zotero_create_note` - add a standalone or child note
- `zotero_create_collection` / `zotero_delete_collection` - manage folders
- `zotero_add_items_to_collection` - file existing items into a collection

**Schema**
- `zotero_get_item_type_schema` - valid fields and creator types for an item type

## Prompts

Reusable review workflows the client can offer directly. Tools provide capability;
these provide method.

| Prompt | What it does |
| --- | --- |
| `deduplicate_library` | Finds duplicate clusters, checks which record carries the PDF/notes, proposes merges for confirmation, then merges tags/collections and trashes redundant copies |
| `screen_for_inclusion` | Screens items against stated criteria, shows decisions for confirmation *before* writing, then records them as tags and notes |
| `extract_data` | Reads full text and pulls the same fields from every study into an extraction table, quoting the source sentence for each number |
| `prisma_counts` | Produces PRISMA record counts, correctly excluding standalone attachments |

## Editing tags safely

`zotero_update_item` replaces the whole `tags` array, so using it to "add a tag"
silently drops every other tag on the item. `zotero_add_tags` and
`zotero_remove_tags` merge instead, across up to 50 items at once. Prefer them.

The same asymmetry applies to collections: an item's membership is a property of the
**item**, not the collection. `zotero_remove_items_from_collection` edits the item's
`collections` array, because Zotero has no working endpoint for removing a single
item from a collection - that URL answers HTTP 500.

### Searching effectively

`item_type` and `tag` accept Zotero's boolean syntax, which turns search into a
review-management tool:

| Query | Meaning |
| --- | --- |
| `tag="-SCREENING:Included"` | everything **not** yet marked included |
| `item_type="book \|\| thesis"` | either type |
| `item_type="-attachment"` | real references only, excluding standalone files |
| `sort="dateAdded", direction="desc"` | most recently added first |
| `qmode="titleCreatorYear"` | match title/author/year only, ignoring PDF text |

`qmode` defaults to `everything`, which also searches inside attached PDFs - powerful,
but it will match a paper that merely mentions a term in passing.

### Reading full text

`zotero_get_item_fulltext` accepts either a reference key or an attachment key; given
a reference, it finds the indexed attachment itself. It returns Zotero's own search
index rather than re-parsing the file, so a scan without OCR yields nothing - the tool
says so explicitly instead of returning silence. Long documents are read in chunks via
`start_at`.

### Exporting and citing

```
zotero_export_items(export_format="ris", collection_key="ABCD1234")
zotero_get_citations(item_keys=["A","B"], style="vancouver")
```

`ris` suits Covidence, Rayyan, EndNote and Mendeley; `csv` gives one row per item for
Excel or data extraction; `bibtex`/`biblatex` suit LaTeX. Citations render through
Zotero's own CSL engine, so they match the desktop app exactly.

## Notes

- Update and delete require the item's current `version` (returned by
  `zotero_get_item`/`zotero_search_items`) so a change made elsewhere cannot be
  silently clobbered.
- `zotero_update_item` replaces array fields (`tags`, `collections`) wholesale rather
  than merging - fetch the item first if you want to append rather than overwrite.
- `zotero_delete_item` moves items to the Zotero trash by default (recoverable), by
  flagging them as deleted the way the desktop client does. Passing
  `permanent: true` uses the API's `DELETE` endpoint instead, which bypasses the
  trash and is irreversible.
- **The library is synced.** Any create, update or delete made here propagates to
  zotero.org and down to the desktop app on its next sync. There is no "web only"
  change.
- `zotero_get_item_fulltext` reads Zotero's full-text **index**, not the PDF file
  itself. The server never downloads attachment binaries.
- `zotero_search_items` takes an optional `query`. Omit it to browse by `item_type`,
  `tag`, or `collection_key` alone (e.g. every item tagged "AI literacy").
- Searches use the API's `/top` endpoints, so results are the references themselves
  rather than their child attachments and notes.
- The API key is sent in Zotero's own `Zotero-API-Key` header, and is
  whitespace-trimmed, so a key pasted with a stray space still gives a clear
  "Invalid key" error rather than an opaque HTTP 400.

## Using it without an MCP client

The same code is available as a plain command-line tool, so it is useful with no MCP
client, no AI model, and no network calls to anyone but Zotero. Read-only - nothing
here can modify a library.

```bash
export ZOTERO_API_KEY=...        # Windows PowerShell: $env:ZOTERO_API_KEY="..."
export ZOTERO_LIBRARY_ID=...

node mcp/zotero-mcp-server/dist/cli.js collections
node mcp/zotero-mcp-server/dist/cli.js search "youth employability" --type journalArticle --limit 10
node mcp/zotero-mcp-server/dist/cli.js items --collection ABCD1234
node mcp/zotero-mcp-server/dist/cli.js tags --filter TVET
node mcp/zotero-mcp-server/dist/cli.js item ABCD1234
node mcp/zotero-mcp-server/dist/cli.js children ABCD1234
node mcp/zotero-mcp-server/dist/cli.js fulltext ABCD1234 --max 5000
node mcp/zotero-mcp-server/dist/cli.js export --format ris --collection ABCD1234
node mcp/zotero-mcp-server/dist/cli.js cite ABCD1234 --style apa
node mcp/zotero-mcp-server/dist/cli.js trash
node mcp/zotero-mcp-server/dist/cli.js schema journalArticle
```

Add `--json` to any command for machine-readable output, so it composes with `jq` or
feeds a script:

```bash
node mcp/zotero-mcp-server/dist/cli.js search "TVET" --json | jq -r '.[].data.DOI'
```

## Licence

MIT - see [LICENSE](../../LICENSE).
