#!/usr/bin/env node
/**
 * Plain command-line access to the same Zotero calls the MCP tools use.
 *
 * This exists so the project is useful without any MCP client or AI model at all -
 * it is the same code path, driven from a terminal instead of by a tool call.
 * Read-only by design: nothing here can modify a library.
 *
 *   zotero-cli collections
 *   zotero-cli search "youth employability" --type journalArticle --limit 10
 *   zotero-cli tags --filter TVET
 *   zotero-cli item ABCD1234
 *   zotero-cli children ABCD1234
 *
 * Credentials come from the environment:
 *   ZOTERO_API_KEY, ZOTERO_LIBRARY_ID, ZOTERO_LIBRARY_TYPE (user|group, default user)
 */
import { zoteroRequest, ZoteroApiError } from "./services/zoteroClient.js";
import { itemsToMarkdown, itemToMarkdown, collectionsToMarkdown } from "./services/format.js";
import { ZoteroItem, ZoteroCollection } from "./types.js";

const USAGE = `zotero-cli - read your Zotero library from the command line

Usage:
  zotero-cli collections [--parent KEY]
  zotero-cli items --collection KEY [--limit N] [--start N]
  zotero-cli search [QUERY] [--type TYPE] [--tag TAG] [--collection KEY] [--limit N] [--start N]
  zotero-cli item KEY
  zotero-cli children KEY
  zotero-cli tags [--filter TEXT] [--limit N]

Options:
  --json      Print raw JSON instead of formatted text
  --help      Show this message

Environment:
  ZOTERO_API_KEY        Zotero API key (zotero.org/settings/keys)
  ZOTERO_LIBRARY_ID     Numeric user or group ID
  ZOTERO_LIBRARY_TYPE   "user" (default) or "group"
`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}

const command = argv[0];
const positional: string[] = [];
const flags: Record<string, string | boolean> = {};
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith("--")) {
    const name = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) { flags[name] = next; i++; }
    else flags[name] = true;
  } else positional.push(a);
}

const asJson = flags.json === true;
const num = (v: unknown, d: number) => (v === undefined ? d : Number(v));
const out = (formatted: string, raw: unknown) =>
  console.log(asJson ? JSON.stringify(raw, null, 2) : formatted);

try {
  switch (command) {
    case "collections": {
      const path = flags.parent ? `collections/${flags.parent}/collections` : "collections/top";
      const { data } = await zoteroRequest<ZoteroCollection[]>(path, { query: { limit: 100 } });
      out(collectionsToMarkdown(data || []), data);
      break;
    }
    case "items": {
      if (!flags.collection) throw new Error("--collection KEY is required for `items`");
      const { data, totalResults } = await zoteroRequest<ZoteroItem[]>(
        `collections/${flags.collection}/items`,
        { query: { limit: num(flags.limit, 50), start: num(flags.start, 0) } }
      );
      out(`${totalResults ?? (data || []).length} item(s) total\n\n${itemsToMarkdown(data || [])}`, data);
      break;
    }
    case "search": {
      const query = positional[0];
      const hasQuery = !!query && query.trim().length > 0;
      // "/top" keeps child attachments and notes out of the results; see tools/read.ts.
      const path = flags.collection ? `collections/${flags.collection}/items/top` : "items/top";
      const { data, totalResults } = await zoteroRequest<ZoteroItem[]>(path, {
        query: {
          ...(hasQuery ? { q: query, qmode: "everything" } : {}),
          itemType: flags.type as string | undefined,
          tag: flags.tag as string | undefined,
          limit: num(flags.limit, 25),
          start: num(flags.start, 0),
        },
      });
      const items = data || [];
      if (!items.length) { console.log("No items found."); break; }
      out(`Found ${totalResults ?? items.length} item(s), showing ${items.length}\n\n${itemsToMarkdown(items)}`, items);
      break;
    }
    case "item": {
      if (!positional[0]) throw new Error("an item KEY is required");
      const { data } = await zoteroRequest<ZoteroItem>(`items/${positional[0]}`);
      out(itemToMarkdown(data), data);
      break;
    }
    case "children": {
      if (!positional[0]) throw new Error("an item KEY is required");
      const { data } = await zoteroRequest<ZoteroItem[]>(`items/${positional[0]}/children`);
      const kids = data || [];
      if (!kids.length) { console.log("This item has no attachments or notes."); break; }
      out(kids.map((c) => `${c.data.itemType}  ${c.key}  ${c.data.title || ""}`).join("\n"), kids);
      break;
    }
    case "tags": {
      const { data } = await zoteroRequest<{ tag: string }[]>("tags", {
        query: { limit: num(flags.limit, 100), ...(flags.filter ? { q: flags.filter as string } : {}) },
      });
      const tags = (data || []).map((t) => t.tag);
      out(tags.length ? tags.join("\n") : "No tags found.", tags);
      break;
    }
    default:
      console.error(`Unknown command: ${command}\n`);
      console.log(USAGE);
      process.exit(1);
  }
} catch (err) {
  console.error(err instanceof ZoteroApiError ? `Error: ${err.message}` : `Error: ${(err as Error).message}`);
  process.exit(1);
}
