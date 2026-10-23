import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { zoteroRequest, ZoteroApiError } from "../services/zoteroClient.js";
import {
  truncate,
  itemsToMarkdown,
  itemToMarkdown,
  collectionsToMarkdown,
  collectionToMarkdown,
} from "../services/format.js";
import { ZoteroItem, ZoteroCollection, ResponseFormat } from "../types.js";

const FormatSchema = z
  .nativeEnum(ResponseFormat)
  .default(ResponseFormat.MARKDOWN)
  .describe("Output format: 'markdown' for human-readable or 'json' for machine-readable");

function errorContent(err: unknown) {
  const message = err instanceof ZoteroApiError ? err.message : String(err);
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in",
  "into", "is", "of", "on", "or", "the", "to", "with", "case", "study",
  "using", "via",
]);

function normText(s?: string): string {
  return (s || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normDOI(d?: string): string {
  return (d || "")
    .trim()
    .toLowerCase()
    .replace(/^\s*(https?:\/\/)?(dx\.)?doi\.org\//, "")
    .replace(/^doi:\s*/, "")
    .replace(/[).,;:\]}>'"]+$/, "");
}

function normISBN(s?: string): string {
  return (s || "").replace(/[^0-9xX]/g, "").toLowerCase();
}

function titleTokens(s?: string): Set<string> {
  const out = new Set<string>();
  for (const w of normText(s).split(" ")) {
    if (w.length > 2 && !STOPWORDS.has(w)) out.add(w);
  }
  return out;
}

function bigramRatio(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  const ga = grams(a);
  const gb = grams(b);
  let inter = 0;
  let total = 0;
  for (const [g, n] of ga) {
    total += n;
    if (gb.has(g)) inter += Math.min(n, gb.get(g)!);
  }
  for (const n of gb.values()) total += n;
  return total ? (2 * inter) / total : 0;
}

function titleSimilarity(a?: string, b?: string): number {
  const na = normText(a);
  const nb = normText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if ((na.length >= 25 && nb.includes(na)) || (nb.length >= 25 && na.includes(nb))) {
    return 0.97;
  }
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  let inter = 0;
  for (const x of ta) if (tb.has(x)) inter++;
  const dice = ta.size && tb.size ? (2 * inter) / (ta.size + tb.size) : 0;
  return 0.45 * bigramRatio(na, nb) + 0.55 * dice;
}

function firstSurname(item: ZoteroItem): string {
  const c = (item.data.creators || [])[0];
  if (!c) return "";
  if (c.lastName) return normText(c.lastName);
  const parts = normText(c.name).split(" ").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

function extractYear(date?: string): number | null {
  const m = String(date || "").match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : null;
}

function completenessScore(item: ZoteroItem): number {
  const d = item.data;
  let score = 0;
  if (d.DOI) score += 4;
  if (d.abstractNote && d.abstractNote.length > 80) score += 3;
  if (d.date) score += 1;
  if (d.url) score += 1;
  score += Math.min(3, (d.creators || []).length);
  score += Math.min(2, (d.tags || []).length);
  score += Math.min(2, (d.collections || []).length);
  return score;
}

export function registerReadTools(server: McpServer): void {
  // ---- zotero_search_items ----
  const SearchItemsInput = z
    .object({
      query: z
        .string()
        .optional()
        .describe(
          "Search text, matched against title, creators, and full text (Zotero 'quicksearch'). Omit to list items filtered only by item_type/tag/collection_key."
        ),
      item_type: z
        .string()
        .optional()
        .describe(
          "Restrict to a Zotero item type, e.g. 'journalArticle'. Boolean syntax: 'book || thesis' for either, '-attachment' to exclude."
        ),
      tag: z
        .string()
        .optional()
        .describe(
          "Restrict by tag. Boolean syntax: '-Screened' for items WITHOUT that tag, 'a || b' for either. Exact match, so check spelling with zotero_list_tags."
        ),
      collection_key: z
        .string()
        .optional()
        .describe("Restrict the search to a single collection, by its key"),
      qmode: z
        .enum(["everything", "titleCreatorYear"])
        .default("everything")
        .describe(
          "'everything' also searches the full text of attached PDFs; 'titleCreatorYear' matches only title, creator and year, which is far more precise"
        ),
      sort: z
        .enum([
          "dateAdded", "dateModified", "title", "creator", "date", "itemType",
          "publisher", "publicationTitle", "journalAbbreviation", "language",
          "accessDate", "libraryCatalog", "callNumber", "rights",
        ])
        .optional()
        .describe("Field to sort by. Omit for Zotero's default (relevance for searches, dateModified otherwise)."),
      direction: z.enum(["asc", "desc"]).optional().describe("Sort direction; defaults to Zotero's per-field default"),
      include_trashed: z
        .boolean()
        .default(false)
        .describe("Include items currently in the trash"),
      limit: z.number().int().min(1).max(100).default(25).describe("Max results to return (1-100)"),
      start: z.number().int().min(0).default(0).describe("Offset for pagination"),
      response_format: FormatSchema,
    })
    .strict();

  server.registerTool(
    "zotero_search_items",
    {
      title: "Search Zotero Items",
      description: `Search the Zotero library for items (references), matching against title, creator names, and full text of attached PDFs.

Args:
  - query (string, optional): search text. Omit it to browse by filter alone.
  - item_type (string, optional): item type filter; supports boolean syntax
  - tag (string, optional): tag filter; supports boolean syntax
  - collection_key (string, optional): search within one collection only
  - qmode ('everything' | 'titleCreatorYear', default 'everything')
  - sort (optional) and direction ('asc' | 'desc', optional)
  - include_trashed (boolean, default false)
  - limit (number, default 25, max 100)
  - start (number, default 0): pagination offset
  - response_format ('markdown' | 'json', default 'markdown')

Returns matching items with key, title, creators, date, tags, and abstract. Use the item 'key' with zotero_get_item, zotero_get_item_fulltext, zotero_update_item, or zotero_get_item_children for further work.

Boolean filter syntax (item_type and tag):
  - '-x'      NOT: items lacking that tag/type - e.g. tag="-SCREENING:Included" finds everything not yet included
  - 'x || y'  either one - e.g. item_type="book || thesis"

Note 'everything' mode also matches text inside attached PDFs, which is powerful but noisy; use 'titleCreatorYear' when the user means the title or author specifically.

Does NOT create or modify anything - read-only.

Examples:
  - Use when: "Find items about digital youth mentorship" -> query="digital youth mentorship"
  - Use when: "Show journal articles tagged 'AI literacy'" -> omit query, item_type="journalArticle", tag="AI literacy"
  - Use when: "What haven't I screened yet?" -> omit query, tag="-SCREENING:Included"
  - Use when: "The 20 most recently added items" -> omit query, sort="dateAdded", direction="desc", limit=20
  - Don't use when: you already have the item key (use zotero_get_item instead)`,
      inputSchema: SearchItemsInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof SearchItemsInput>) => {
      try {
        // "/top" restricts results to parent items. Without it the API also returns
        // child attachments and notes, so a search would surface "Full Text PDF"
        // rows instead of the references they belong to. Full-text matches inside an
        // attachment still resolve to the parent item.
        const path = params.collection_key
          ? `collections/${params.collection_key}/items/top`
          : "items/top";
        const hasQuery = !!params.query && params.query.trim().length > 0;
        const { data, totalResults } = await zoteroRequest<ZoteroItem[]>(path, {
          query: {
            // Sending an empty q with qmode=everything makes Zotero return nothing;
            // omit both so type/tag/collection filters can be used on their own.
            ...(hasQuery ? { q: params.query, qmode: params.qmode } : {}),
            itemType: params.item_type,
            tag: params.tag,
            sort: params.sort,
            direction: params.direction,
            ...(params.include_trashed ? { includeTrashed: 1 } : {}),
            limit: params.limit,
            start: params.start,
          },
        });

        const items = data || [];
        if (!items.length) {
          const criteria = [
            hasQuery ? `matching '${params.query}'` : undefined,
            params.item_type ? `of type '${params.item_type}'` : undefined,
            params.tag ? `tagged '${params.tag}'` : undefined,
          ].filter(Boolean);
          return {
            content: [
              { type: "text", text: `No items found${criteria.length ? " " + criteria.join(", ") : ""}.` },
            ],
          };
        }

        const output = {
          total: totalResults ?? items.length,
          count: items.length,
          start: params.start,
          has_more: (totalResults ?? 0) > params.start + items.length,
          items: items.map((it) => ({
            key: it.key,
            version: it.version,
            itemType: it.data.itemType,
            title: it.data.title,
            creators: it.data.creators,
            date: it.data.date,
            tags: (it.data.tags || []).map((t) => t.tag),
          })),
        };

        const text =
          params.response_format === ResponseFormat.JSON
            ? JSON.stringify(output, null, 2)
            : `Found ${output.total} item(s), showing ${output.count} from offset ${output.start}:\n\n${itemsToMarkdown(items)}`;

        return { content: [{ type: "text", text: truncate(text) }], structuredContent: output };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_get_item ----
  const GetItemInput = z
    .object({
      item_key: z.string().min(1).describe("The Zotero item key, e.g. 'ABCD1234'"),
      response_format: FormatSchema,
    })
    .strict();

  server.registerTool(
    "zotero_get_item",
    {
      title: "Get Zotero Item",
      description: `Fetch full metadata for a single Zotero item by its key.

Args:
  - item_key (string, required)
  - response_format ('markdown' | 'json', default 'markdown')

Returns all fields for the item, including the current 'version' number, which is required for zotero_update_item and zotero_delete_item to avoid overwriting concurrent changes.

Error Handling:
  - Returns "Error: ... Not Found (404)" if the key does not exist in this library`,
      inputSchema: GetItemInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof GetItemInput>) => {
      try {
        const { data: item } = await zoteroRequest<ZoteroItem>(`items/${params.item_key}`);
        const text =
          params.response_format === ResponseFormat.JSON
            ? JSON.stringify(item, null, 2)
            : itemToMarkdown(item);
        return { content: [{ type: "text", text: truncate(text) }], structuredContent: item as unknown as Record<string, unknown> };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_get_item_children ----
  const GetChildrenInput = z
    .object({
      item_key: z.string().min(1).describe("The parent item's Zotero key"),
      response_format: FormatSchema,
    })
    .strict();

  server.registerTool(
    "zotero_get_item_children",
    {
      title: "Get Zotero Item Children",
      description: `List the child items (attachments and notes) of a parent Zotero item.

Args:
  - item_key (string, required): the parent item's key
  - response_format ('markdown' | 'json', default 'markdown')

Returns attachments (PDFs, links) and notes attached to the item, each with its own key. Use this to find a PDF attachment's key or to read existing notes before adding a new one.`,
      inputSchema: GetChildrenInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof GetChildrenInput>) => {
      try {
        const { data } = await zoteroRequest<ZoteroItem[]>(`items/${params.item_key}/children`);
        const children = data || [];
        if (!children.length) {
          return { content: [{ type: "text", text: "This item has no attachments or notes." }] };
        }
        const text =
          params.response_format === ResponseFormat.JSON
            ? JSON.stringify(children, null, 2)
            : children
                .map(
                  (c) =>
                    `### ${c.data.itemType}${c.data.title ? `: ${c.data.title}` : ""}\n- key: ${c.key}\n- version: ${c.version}` +
                    (c.data.note ? `\n- note preview: ${String(c.data.note).replace(/<[^>]+>/g, "").slice(0, 200)}` : "")
                )
                .join("\n\n");
        return { content: [{ type: "text", text: truncate(text) }] };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_list_collections ----
  const ListCollectionsInput = z
    .object({
      parent_collection_key: z
        .string()
        .optional()
        .describe("If set, list sub-collections of this collection instead of top-level collections"),
      response_format: FormatSchema,
    })
    .strict();

  server.registerTool(
    "zotero_list_collections",
    {
      title: "List Zotero Collections",
      description: `List collections (folders) in the Zotero library.

Args:
  - parent_collection_key (string, optional): list sub-collections of this collection; omit for top-level collections
  - response_format ('markdown' | 'json', default 'markdown')

Returns each collection's key, name, and item count. Use a collection's key with zotero_get_collection_items or zotero_add_items_to_collection.`,
      inputSchema: ListCollectionsInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof ListCollectionsInput>) => {
      try {
        const path = params.parent_collection_key
          ? `collections/${params.parent_collection_key}/collections`
          : "collections/top";
        const { data } = await zoteroRequest<ZoteroCollection[]>(path, { query: { limit: 100 } });
        const collections = data || [];
        const text =
          params.response_format === ResponseFormat.JSON
            ? JSON.stringify(collections, null, 2)
            : collectionsToMarkdown(collections);
        return { content: [{ type: "text", text: truncate(text) }] };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_get_collection_items ----
  const GetCollectionItemsInput = z
    .object({
      collection_key: z.string().min(1).describe("The collection's Zotero key"),
      limit: z.number().int().min(1).max(100).default(50),
      start: z.number().int().min(0).default(0),
      response_format: FormatSchema,
    })
    .strict();

  server.registerTool(
    "zotero_get_collection_items",
    {
      title: "Get Items In Zotero Collection",
      description: `List the items filed under a specific Zotero collection.

Args:
  - collection_key (string, required)
  - limit (number, default 50, max 100)
  - start (number, default 0): pagination offset
  - response_format ('markdown' | 'json', default 'markdown')

Returns the items in the collection (not sub-collections). For a broader text search restricted to a collection, use zotero_search_items with collection_key instead.`,
      inputSchema: GetCollectionItemsInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof GetCollectionItemsInput>) => {
      try {
        const { data, totalResults } = await zoteroRequest<ZoteroItem[]>(
          `collections/${params.collection_key}/items`,
          { query: { limit: params.limit, start: params.start } }
        );
        const items = data || [];
        if (!items.length) {
          return { content: [{ type: "text", text: "This collection has no items." }] };
        }
        const header = `${totalResults ?? items.length} item(s) total, showing ${items.length} from offset ${params.start}:\n\n`;
        const text =
          params.response_format === ResponseFormat.JSON
            ? JSON.stringify(items, null, 2)
            : header + itemsToMarkdown(items);
        return { content: [{ type: "text", text: truncate(text) }] };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_list_trash ----
  const ListTrashInput = z
    .object({
      limit: z.number().int().min(1).max(100).default(50),
      start: z.number().int().min(0).default(0),
      response_format: FormatSchema,
    })
    .strict();

  server.registerTool(
    "zotero_list_trash",
    {
      title: "List Zotero Trash",
      description: `List the items currently in the Zotero trash.

Args:
  - limit (number, default 50, max 100)
  - start (number, default 0)
  - response_format ('markdown' | 'json', default 'markdown')

Returns deleted items with their keys and versions, which zotero_restore_item needs. Zotero never empties the trash automatically, so anything deleted is still here until the user empties it manually.

Use before restoring, to confirm what is recoverable, and to check what a deletion actually removed.

Does NOT modify anything - read-only.`,
      inputSchema: ListTrashInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof ListTrashInput>) => {
      try {
        const { data, totalResults } = await zoteroRequest<ZoteroItem[]>("items/trash", {
          query: { limit: params.limit, start: params.start },
        });
        // Child notes/attachments are trashed alongside their parents; listing only
        // top-level entries keeps the count meaningful.
        const items = (data || []).filter((i) => !i.data.parentItem);
        if (!items.length) {
          return { content: [{ type: "text", text: "The trash is empty." }] };
        }
        const text =
          params.response_format === ResponseFormat.JSON
            ? JSON.stringify(items, null, 2)
            : `${totalResults ?? items.length} entr(ies) in trash, ${items.length} of them top-level items:\n\n${itemsToMarkdown(items)}`;
        return { content: [{ type: "text", text: truncate(text) }] };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_list_tags ----
  const ListTagsInput = z
    .object({
      filter: z.string().optional().describe("Only return tags containing this substring"),
      limit: z.number().int().min(1).max(200).default(100),
    })
    .strict();

  server.registerTool(
    "zotero_list_tags",
    {
      title: "List Zotero Tags",
      description: `List tags used in the Zotero library, optionally filtered by substring.

Args:
  - filter (string, optional): only return tags containing this text
  - limit (number, default 100, max 200)

Useful for discovering the exact tag spelling before using it in zotero_search_items or zotero_update_item.`,
      inputSchema: ListTagsInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof ListTagsInput>) => {
      try {
        const { data } = await zoteroRequest<{ tag: string }[]>("tags", {
          query: { limit: params.limit, ...(params.filter ? { q: params.filter } : {}) },
        });
        const tags = (data || []).map((t) => t.tag);
        if (!tags.length) {
          return { content: [{ type: "text", text: "No tags found." }] };
        }
        return { content: [{ type: "text", text: truncate(tags.join(", ")) }] };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_find_duplicates ----
  const FindDuplicatesInput = z
    .object({
      collection_key: z
        .string()
        .optional()
        .describe("Restrict duplicate detection to a single collection; omit to scan the library"),
      item_type: z
        .string()
        .default("-attachment")
        .describe("Item type filter (supports Zotero boolean syntax). Defaults to '-attachment' so standalone files are excluded."),
      tag: z
        .string()
        .optional()
        .describe("Optional tag filter (supports Zotero boolean syntax)"),
      title_threshold: z
        .number()
        .min(0.75)
        .max(1.0)
        .default(0.9)
        .describe("Minimum normalised title similarity (0.75-1.0, default 0.90) for matching items that do not share an identifier"),
      max_items: z
        .number()
        .int()
        .min(10)
        .max(500)
        .default(200)
        .describe("Maximum number of top-level items to scan (10-500, default 200)"),
      response_format: FormatSchema,
    })
    .strict();

  server.registerTool(
    "zotero_find_duplicates",
    {
      title: "Find Duplicate Zotero Items",
      description: `Scan the Zotero library (or a collection) for duplicate references.

Args:
  - collection_key (string, optional): scan one collection; omit for the whole library
  - item_type (string, default '-attachment'): item type filter
  - tag (string, optional): tag filter
  - title_threshold (number, default 0.90): minimum title similarity for non-DOI matches
  - max_items (number, default 200, max 500): max items to scan
  - response_format ('markdown' | 'json', default 'markdown')

Groups duplicate candidates using three signals:
  1. Exact normalised DOI match
  2. Exact normalised ISBN match
  3. High normalised title similarity (>= title_threshold) with no conflicting DOI, corroborated by first-author surname and publication year (+/-1 year) where present

Each cluster ranks its items by metadata completeness (DOI, abstract, creators, tags, collections) and recommends which key to keep and which to merge/trash.

Does NOT modify or delete anything - read-only. Essential for PRISMA record deduplication.`,
      inputSchema: FindDuplicatesInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof FindDuplicatesInput>) => {
      try {
        const path = params.collection_key
          ? `collections/${params.collection_key}/items/top`
          : "items/top";
        const all: ZoteroItem[] = [];
        let totalAvailable = 0;

        while (all.length < params.max_items) {
          const batchLimit = Math.min(100, params.max_items - all.length);
          const { data, totalResults } = await zoteroRequest<ZoteroItem[]>(path, {
            query: {
              itemType: params.item_type,
              tag: params.tag,
              limit: batchLimit,
              start: all.length,
            },
          });
          if (totalResults !== undefined) totalAvailable = totalResults;
          const page = data || [];
          all.push(...page);
          if (page.length < batchLimit || (totalResults !== undefined && all.length >= totalResults)) {
            break;
          }
        }

        if (all.length < 2) {
          return { content: [{ type: "text", text: `Scanned ${all.length} item(s); no duplicates found.` }] };
        }

        const prep = all.map((item) => ({
          item,
          doi: normDOI(item.data.DOI),
          isbn: normISBN(typeof item.data.ISBN === "string" ? item.data.ISBN : ""),
          title: item.data.title || "",
          normTitle: normText(item.data.title),
          author: firstSurname(item),
          year: extractYear(item.data.date),
          completeness: completenessScore(item),
        }));

        const parent = prep.map((_, i) => i);
        const find = (x: number): number => {
          while (parent[x] !== x) {
            parent[x] = parent[parent[x]];
            x = parent[x];
          }
          return x;
        };
        const reasons = new Map<number, Set<string>>();
        const union = (a: number, b: number, reason: string) => {
          const ra = find(a);
          const rb = find(b);
          const root = Math.min(ra, rb);
          parent[Math.max(ra, rb)] = root;
          const set = reasons.get(root) || new Set<string>();
          if (reasons.has( Math.max(ra, rb) )) {
            for (const r of reasons.get(Math.max(ra, rb))!) set.add(r);
          }
          set.add(reason);
          reasons.set(root, set);
        };

        for (let i = 0; i < prep.length; i++) {
          for (let j = i + 1; j < prep.length; j++) {
            const a = prep[i];
            const b = prep[j];

            if (a.doi && b.doi) {
              if (a.doi === b.doi) {
                union(i, j, `exact DOI (${a.doi})`);
              }
              // Disjoint primary DOIs (unless one is a preprint and the user lowers the bar) should not merge silently
              continue;
            }

            if (a.isbn && b.isbn && a.isbn.length >= 10 && a.isbn === b.isbn) {
              union(i, j, `exact ISBN (${a.isbn})`);
              continue;
            }

            if (!a.normTitle || !b.normTitle || a.normTitle.length < 12 || b.normTitle.length < 12) {
              continue;
            }

            const sim = titleSimilarity(a.title, b.title);
            if (sim < params.title_threshold) continue;

            // Check for author or year contradiction
            if (a.author && b.author && a.author !== b.author && !a.author.includes(b.author) && !b.author.includes(a.author)) {
              continue;
            }
            if (a.year && b.year && Math.abs(a.year - b.year) > 1) {
              continue;
            }

            const corroborated = (a.author && b.author) || (a.year && b.year) || sim >= 0.96;
            if (!corroborated) continue;

            const detail = [
              `title ${Math.round(sim * 100)}%`,
              a.author && b.author ? `author ${a.author}` : undefined,
              a.year && b.year ? `year ${a.year}` : undefined,
            ]
              .filter(Boolean)
              .join(" + ");
            union(i, j, detail);
          }
        }

        const groups = new Map<number, typeof prep>();
        for (let i = 0; i < prep.length; i++) {
          const r = find(i);
          const g = groups.get(r) || [];
          g.push(prep[i]);
          groups.set(r, g);
        }

        const clusters = [...groups.entries()]
          .filter(([, members]) => members.length > 1)
          .map(([root, members]) => {
            const sorted = [...members].sort((a, b) => b.completeness - a.completeness);
            const keep = sorted[0].item;
            const duplicateKeys = sorted.slice(1).map((m) => m.item.key);
            const allTags = [...new Set(sorted.flatMap((m) => (m.item.data.tags || []).map((t) => t.tag)))];
            const allCollections = [...new Set(sorted.flatMap((m) => m.item.data.collections || []))];
            return {
              evidence: [...(reasons.get(root) || [])].join("; "),
              recommended_keep_key: keep.key,
              duplicate_keys: duplicateKeys,
              merged_tags: allTags,
              merged_collections: allCollections,
              items: sorted.map((m) => ({
                key: m.item.key,
                version: m.item.version,
                itemType: m.item.data.itemType,
                title: m.item.data.title,
                date: m.item.data.date,
                DOI: m.item.data.DOI,
                has_abstract: Boolean(m.item.data.abstractNote && m.item.data.abstractNote.length > 0),
                tags: (m.item.data.tags || []).map((t) => t.tag),
                collections: m.item.data.collections || [],
              })),
            };
          });

        const redundantCount = clusters.reduce((acc, c) => acc + c.duplicate_keys.length, 0);
        const output = {
          scanned: all.length,
          total_in_scope: totalAvailable || all.length,
          cluster_count: clusters.length,
          redundant_item_count: redundantCount,
          clusters,
        };

        if (!clusters.length) {
          return {
            content: [
              {
                type: "text",
                text: `Scanned ${all.length} item(s)${totalAvailable > all.length ? ` (of ${totalAvailable} in scope)` : ""}; no duplicate clusters found.`,
              },
            ],
            structuredContent: output,
          };
        }

        if (params.response_format === ResponseFormat.JSON) {
          return { content: [{ type: "text", text: truncate(JSON.stringify(output, null, 2)) }], structuredContent: output };
        }

        const mdLines = [
          `Scanned ${output.scanned} item(s)${output.total_in_scope > output.scanned ? ` of ${output.total_in_scope}` : ""}: found **${clusters.length} duplicate cluster(s)** (${redundantCount} redundant record(s)).`,
          "",
        ];
        clusters.forEach((c, idx) => {
          mdLines.push(`### Cluster ${idx + 1} — ${c.evidence}`);
          mdLines.push(`- **Recommended to keep:** \`${c.recommended_keep_key}\``);
          mdLines.push(`- **Duplicates to merge/trash:** ${c.duplicate_keys.map((k) => `\`${k}\``).join(", ")}`);
          if (c.merged_tags.length) mdLines.push(`- **Combined tags:** ${c.merged_tags.join(", ")}`);
          if (c.merged_collections.length) mdLines.push(`- **Combined collections:** ${c.merged_collections.join(", ")}`);
          for (const it of c.items) {
            mdLines.push(
              `  - \`${it.key}\` (v${it.version}, ${it.itemType}) "${it.title || "(untitled)"}"` +
                (it.date ? ` [${it.date}]` : "") +
                (it.DOI ? ` DOI:${it.DOI}` : "") +
                (it.has_abstract ? " +abstract" : "")
            );
          }
          mdLines.push("");
        });

        return { content: [{ type: "text", text: truncate(mdLines.join("\n")) }], structuredContent: output };
      } catch (err) {
        return errorContent(err);
      }
    }
  );
}
