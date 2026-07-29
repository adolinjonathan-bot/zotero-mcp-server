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
        .describe("Restrict to a Zotero item type, e.g. 'journalArticle', 'book', 'report'"),
      tag: z.string().optional().describe("Restrict to items with this exact tag"),
      collection_key: z
        .string()
        .optional()
        .describe("Restrict the search to a single collection, by its key"),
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
  - item_type (string, optional): filter to one Zotero item type (e.g. "journalArticle")
  - tag (string, optional): filter to items carrying this exact tag
  - collection_key (string, optional): search within one collection only
  - limit (number, default 25, max 100)
  - start (number, default 0): pagination offset
  - response_format ('markdown' | 'json', default 'markdown')

Returns matching items with key, title, creators, date, tags, and abstract. Use the item 'key' with zotero_get_item, zotero_update_item, or zotero_get_item_children for further work.

Does NOT create or modify anything - read-only.

Examples:
  - Use when: "Find items in my library about digital youth mentorship" -> query="digital youth mentorship"
  - Use when: "Show journal articles tagged 'AI literacy'" -> omit query, item_type="journalArticle", tag="AI literacy"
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
            ...(hasQuery ? { q: params.query, qmode: "everything" } : {}),
            itemType: params.item_type,
            tag: params.tag,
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
}
