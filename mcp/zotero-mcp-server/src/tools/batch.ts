import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { zoteroRequest, zoteroSchemaRequest, ZoteroApiError } from "../services/zoteroClient.js";
import { truncate, itemsToMarkdown } from "../services/format.js";
import { ZoteroItem, ZoteroItemData, ZoteroWriteResult, ResponseFormat } from "../types.js";

function errorContent(err: unknown) {
  const message = err instanceof ZoteroApiError ? err.message : String(err);
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

const MAX_BATCH = 50;

/** Fetch several items by key in one request. */
async function fetchByKeys(keys: string[]): Promise<ZoteroItem[]> {
  const { data } = await zoteroRequest<ZoteroItem[]>("items", {
    query: { itemKey: keys.join(","), limit: MAX_BATCH },
  });
  return data || [];
}

/**
 * Zotero's multi-object write REPLACES each object with what is sent, so every
 * write here posts the item's complete `data` with only the intended change
 * applied. Sending a partial object would silently erase every other field.
 */
async function writeItems(objects: ZoteroItemData[]): Promise<ZoteroWriteResult> {
  const { data } = await zoteroRequest<ZoteroWriteResult>("items", { method: "POST", body: objects });
  return data;
}

function summarize(result: ZoteroWriteResult, verb: string, requested: number): string {
  const ok = Object.keys(result.successful || {}).length;
  const unchanged = Object.keys(result.unchanged || {}).length;
  const failed = Object.entries(result.failed || {});
  const lines = [`${verb}: ${ok} succeeded, ${unchanged} already as requested, ${failed.length} failed (of ${requested}).`];
  for (const [idx, f] of failed.slice(0, 10)) lines.push(`  - index ${idx}: ${f.message} (code ${f.code})`);
  if (failed.length > 10) lines.push(`  ...and ${failed.length - 10} more`);
  return lines.join("\n");
}

export function registerBatchTools(server: McpServer): void {
  // ---- zotero_get_items ----
  const GetItemsInput = z
    .object({
      item_keys: z.array(z.string().min(1)).min(1).max(MAX_BATCH).describe("Item keys to fetch (max 50)"),
      response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.MARKDOWN),
    })
    .strict();

  server.registerTool(
    "zotero_get_items",
    {
      title: "Get Several Zotero Items",
      description: `Fetch up to 50 items in a single request.

Args:
  - item_keys (string[], required, max 50)
  - response_format ('markdown' | 'json', default 'markdown')

Use instead of calling zotero_get_item repeatedly - one request rather than fifty. Keys that do not exist are simply absent from the result, and the tool reports which.

Does NOT modify anything - read-only.`,
      inputSchema: GetItemsInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof GetItemsInput>) => {
      try {
        const items = await fetchByKeys(params.item_keys);
        const found = new Set(items.map((i) => i.key));
        const missing = params.item_keys.filter((k) => !found.has(k));
        const note = missing.length ? `\n\nNot found (${missing.length}): ${missing.join(", ")}` : "";
        const text =
          params.response_format === ResponseFormat.JSON
            ? JSON.stringify(items, null, 2) + note
            : `${items.length} of ${params.item_keys.length} item(s):\n\n${itemsToMarkdown(items)}${note}`;
        return { content: [{ type: "text", text: truncate(text) }] };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_get_item_type_schema ----
  const SchemaInput = z
    .object({
      item_type: z
        .string()
        .optional()
        .describe("Item type to describe, e.g. 'journalArticle'. Omit to list every available item type."),
    })
    .strict();

  server.registerTool(
    "zotero_get_item_type_schema",
    {
      title: "Get Zotero Item Type Schema",
      description: `List the valid fields and creator types for a Zotero item type, or list all item types.

Args:
  - item_type (string, optional): e.g. 'journalArticle', 'thesis', 'report'. Omit to list all 38 item types.

Zotero rejects fields that do not belong to an item type, and the error does not say which field was wrong. Call this first when creating or updating an unfamiliar type, so the write succeeds on the first attempt - a thesis has no 'publicationTitle', a report has no 'volume'.

Also returns the valid creator types, which differ by item type: a thesis takes 'author' and 'contributor', while a book also takes 'editor' and 'translator'.

Does NOT modify anything - read-only.`,
      inputSchema: SchemaInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof SchemaInput>) => {
      try {
        if (!params.item_type) {
          const types = await zoteroSchemaRequest<{ itemType: string; localized: string }[]>("itemTypes");
          const text = types.map((t) => `${t.itemType} (${t.localized})`).join("\n");
          return { content: [{ type: "text", text: truncate(`${types.length} item types:\n\n${text}`) }] };
        }

        const [fields, creators] = await Promise.all([
          zoteroSchemaRequest<{ field: string; localized: string }[]>("itemTypeFields", { itemType: params.item_type }),
          zoteroSchemaRequest<{ creatorType: string; localized: string }[]>("itemTypeCreatorTypes", {
            itemType: params.item_type,
          }),
        ]);

        const text = [
          `Item type: ${params.item_type}`,
          ``,
          `Valid fields (${fields.length}):`,
          fields.map((f) => `  ${f.field}  (${f.localized})`).join("\n"),
          ``,
          `Valid creator types (${creators.length}):`,
          creators.map((c) => `  ${c.creatorType}  (${c.localized})`).join("\n"),
        ].join("\n");

        return {
          content: [{ type: "text", text: truncate(text) }],
          structuredContent: {
            itemType: params.item_type,
            fields: fields.map((f) => f.field),
            creatorTypes: creators.map((c) => c.creatorType),
          },
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_add_tags / zotero_remove_tags ----
  const TagBatchInput = z
    .object({
      item_keys: z.array(z.string().min(1)).min(1).max(MAX_BATCH).describe("Items to change (max 50)"),
      tags: z.array(z.string().min(1)).min(1).describe("Tag labels"),
    })
    .strict();

  server.registerTool(
    "zotero_add_tags",
    {
      title: "Add Tags To Zotero Items",
      description: `Add one or more tags to up to 50 items at once, keeping their existing tags.

Args:
  - item_keys (string[], required, max 50)
  - tags (string[], required): labels to add

Unlike zotero_update_item - which replaces the whole tags array and so can silently drop tags - this merges: existing tags are preserved and duplicates are ignored. Prefer it whenever the intent is "also tag these".

Typical use: marking screening decisions across a batch of search results.`,
      inputSchema: TagBatchInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof TagBatchInput>) => {
      try {
        const items = await fetchByKeys(params.item_keys);
        if (!items.length) return { content: [{ type: "text", text: "None of those keys matched an item." }], isError: true };

        const objects = items.map((it) => {
          const existing = (it.data.tags || []).map((t) => t.tag);
          const merged = [...existing];
          for (const t of params.tags) if (!merged.includes(t)) merged.push(t);
          return { ...it.data, key: it.key, version: it.version, tags: merged.map((tag) => ({ tag })) };
        });

        const result = await writeItems(objects);
        return {
          content: [{ type: "text", text: truncate(summarize(result, `Added ${params.tags.length} tag(s)`, items.length)) }],
          isError: Object.keys(result.successful || {}).length === 0,
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  server.registerTool(
    "zotero_remove_tags",
    {
      title: "Remove Tags From Zotero Items",
      description: `Remove one or more tags from up to 50 items at once, leaving their other tags intact.

Args:
  - item_keys (string[], required, max 50)
  - tags (string[], required): labels to remove

Tags not present on an item are ignored. Matching is exact and case-sensitive - confirm spelling with zotero_list_tags first.`,
      inputSchema: TagBatchInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof TagBatchInput>) => {
      try {
        const items = await fetchByKeys(params.item_keys);
        if (!items.length) return { content: [{ type: "text", text: "None of those keys matched an item." }], isError: true };

        const drop = new Set(params.tags);
        const objects = items.map((it) => ({
          ...it.data,
          key: it.key,
          version: it.version,
          tags: (it.data.tags || []).filter((t) => !drop.has(t.tag)),
        }));

        const result = await writeItems(objects);
        return {
          content: [{ type: "text", text: truncate(summarize(result, `Removed ${params.tags.length} tag(s)`, items.length)) }],
          isError: Object.keys(result.successful || {}).length === 0,
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_delete_items ----
  const DeleteItemsInput = z
    .object({
      item_keys: z.array(z.string().min(1)).min(1).max(MAX_BATCH).describe("Items to delete (max 50)"),
      permanent: z
        .boolean()
        .default(false)
        .describe(
          "false (default) moves them to the trash, recoverable with zotero_restore_item. true erases them irreversibly."
        ),
    })
    .strict();

  server.registerTool(
    "zotero_delete_items",
    {
      title: "Delete Several Zotero Items",
      description: `Trash or permanently delete up to 50 items in one operation.

Args:
  - item_keys (string[], required, max 50)
  - permanent (boolean, default false): false trashes (recoverable); true erases irreversibly

The library is synced, so deletions reach every device signed into the account. Always confirm the list with the user first - and read it back to them if it came from a file or a search, since a wrong filter can select far more than intended.

Never pass permanent=true unless the user explicitly asked for irreversible deletion.`,
      inputSchema: DeleteItemsInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof DeleteItemsInput>) => {
      try {
        if (params.permanent) {
          // Multi-delete is keyed off the whole library's version, not per item.
          const { lastModifiedVersion } = await zoteroRequest<ZoteroItem[]>("items", { query: { limit: 1 } });
          await zoteroRequest<undefined>("items", {
            method: "DELETE",
            query: { itemKey: params.item_keys.join(",") },
            ifUnmodifiedSinceVersion: Number(lastModifiedVersion),
          });
          return {
            content: [
              {
                type: "text",
                text: `Permanently deleted ${params.item_keys.length} item(s). This cannot be undone and syncs to every device.`,
              },
            ],
          };
        }

        const items = await fetchByKeys(params.item_keys);
        if (!items.length) return { content: [{ type: "text", text: "None of those keys matched an item." }], isError: true };

        const objects = items.map((it) => ({ ...it.data, key: it.key, version: it.version, deleted: 1 }));
        const result = await writeItems(objects);
        const ok = Object.keys(result.successful || {}).length;
        return {
          content: [
            {
              type: "text",
              text: truncate(
                `${summarize(result, "Moved to trash", items.length)}\n\n${ok} item(s) can be restored with zotero_restore_item, or from the Trash in Zotero.`
              ),
            },
          ],
          isError: ok === 0,
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_remove_items_from_collection ----
  const RemoveFromCollectionInput = z
    .object({
      collection_key: z.string().min(1),
      item_keys: z.array(z.string().min(1)).min(1).max(MAX_BATCH).describe("Items to remove from the collection (max 50)"),
    })
    .strict();

  server.registerTool(
    "zotero_remove_items_from_collection",
    {
      title: "Remove Items From Zotero Collection",
      description: `Take items out of a collection without deleting them.

Args:
  - collection_key (string, required)
  - item_keys (string[], required, max 50)

The items stay in the library and in any other collection they belong to - only their membership of this one is removed. This is the inverse of zotero_add_items_to_collection.

Note an item in no collection at all still exists, and is reachable through search or "Unfiled Items" in Zotero. To actually remove an item from the library, use zotero_delete_items.`,
      inputSchema: RemoveFromCollectionInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof RemoveFromCollectionInput>) => {
      try {
        const items = await fetchByKeys(params.item_keys);
        if (!items.length) return { content: [{ type: "text", text: "None of those keys matched an item." }], isError: true };

        // Membership is a property of the item, not of the collection: Zotero has
        // no working endpoint for deleting one item out of a collection (that URL
        // answers 500), so edit each item's `collections` array instead.
        const notIn: string[] = [];
        const objects = items
          .filter((it) => {
            const inIt = (it.data.collections || []).includes(params.collection_key);
            if (!inIt) notIn.push(it.key);
            return inIt;
          })
          .map((it) => ({
            ...it.data,
            key: it.key,
            version: it.version,
            collections: (it.data.collections || []).filter((c) => c !== params.collection_key),
          }));

        if (!objects.length) {
          return {
            content: [
              { type: "text", text: `None of those ${items.length} item(s) were in collection ${params.collection_key}; nothing to do.` },
            ],
          };
        }

        const result = await writeItems(objects);
        const ok = Object.keys(result.successful || {}).length;
        const text =
          `${summarize(result, `Removed from collection ${params.collection_key}`, objects.length)}\n\n` +
          `The items remain in the library and in any other collection they belong to.` +
          (notIn.length ? `\n\n${notIn.length} item(s) were not in that collection and were left alone: ${notIn.join(", ")}` : "");
        return { content: [{ type: "text", text: truncate(text) }], isError: ok === 0 };
      } catch (err) {
        return errorContent(err);
      }
    }
  );
}
