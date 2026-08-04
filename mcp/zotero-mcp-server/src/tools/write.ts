import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { zoteroRequest, ZoteroApiError } from "../services/zoteroClient.js";
import { truncate, itemToMarkdown } from "../services/format.js";
import { ZoteroItem, ZoteroWriteResult, ZoteroCollection } from "../types.js";

function errorContent(err: unknown) {
  const message = err instanceof ZoteroApiError ? err.message : String(err);
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

function summarizeWriteResult(result: ZoteroWriteResult): string {
  const ok = Object.values(result.successful || {});
  const failed = Object.entries(result.failed || {});
  const lines: string[] = [];
  if (ok.length) {
    lines.push(`Created/updated ${ok.length} item(s):`);
    for (const item of ok) lines.push(itemToMarkdown(item));
  }
  if (failed.length) {
    lines.push(`\n${failed.length} failed:`);
    for (const [idx, f] of failed) lines.push(`- index ${idx}: ${f.message} (code ${f.code})`);
  }
  return lines.join("\n");
}

export function registerWriteTools(server: McpServer): void {
  // ---- zotero_create_item ----
  const CreatorSchema = z.object({
    creatorType: z.string().describe("e.g. 'author', 'editor', 'contributor'"),
    firstName: z.string().optional(),
    lastName: z.string().optional(),
    name: z.string().optional().describe("Use instead of firstName/lastName for single-field names (institutions, etc.)"),
  });

  const CreateItemInput = z
    .object({
      item_type: z
        .string()
        .min(1)
        .describe("Zotero item type, e.g. 'journalArticle', 'book', 'report', 'webpage', 'conferencePaper'"),
      title: z.string().optional(),
      creators: z.array(CreatorSchema).optional(),
      date: z.string().optional().describe("Free-form date string, e.g. '2026' or '2026-03-15'"),
      abstract_note: z.string().optional(),
      url: z.string().optional(),
      doi: z.string().optional(),
      tags: z.array(z.string()).optional().describe("Tag labels to attach to the new item"),
      collection_keys: z.array(z.string()).optional().describe("Collection keys to file the new item under"),
      extra_fields: z
        .record(z.string())
        .optional()
        .describe("Any other valid Zotero field for this item type not covered above, e.g. {publicationTitle: 'Journal of X', volume: '12'}"),
    })
    .strict();

  server.registerTool(
    "zotero_create_item",
    {
      title: "Create Zotero Item",
      description: `Create a new top-level item (reference) in the Zotero library.

Args:
  - item_type (string, required): Zotero item type, e.g. "journalArticle", "book", "report", "webpage"
  - title, creators, date, abstract_note, url, doi (optional)
  - tags (string[], optional): tag labels to attach
  - collection_keys (string[], optional): file the item into these collections immediately
  - extra_fields (object, optional): any other valid Zotero field for the item type, e.g. {"publicationTitle": "Journal of X", "volume": "12", "issue": "3", "pages": "1-10"}

Returns the created item's key and version. This is a destructive/write operation - it permanently adds to the user's library.

Examples:
  - Use when: "Add this journal article to my Zotero library" -> item_type="journalArticle", title=..., creators=[...], extra_fields={publicationTitle: ..., volume: ...}
  - Don't use when: the item might already exist (search first with zotero_search_items to avoid duplicates)`,
      inputSchema: CreateItemInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params: z.infer<typeof CreateItemInput>) => {
      try {
        const data: Record<string, unknown> = {
          itemType: params.item_type,
          ...(params.title ? { title: params.title } : {}),
          ...(params.creators ? { creators: params.creators } : {}),
          ...(params.date ? { date: params.date } : {}),
          ...(params.abstract_note ? { abstractNote: params.abstract_note } : {}),
          ...(params.url ? { url: params.url } : {}),
          ...(params.doi ? { DOI: params.doi } : {}),
          ...(params.tags ? { tags: params.tags.map((t) => ({ tag: t })) } : {}),
          ...(params.collection_keys ? { collections: params.collection_keys } : {}),
          ...(params.extra_fields || {}),
        };

        const { data: result } = await zoteroRequest<ZoteroWriteResult>("items", {
          method: "POST",
          body: [data],
        });

        const failedCount = Object.keys(result.failed || {}).length;
        return {
          content: [{ type: "text", text: truncate(summarizeWriteResult(result)) }],
          isError: failedCount > 0 && Object.keys(result.successful || {}).length === 0,
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_update_item ----
  const UpdateItemInput = z
    .object({
      item_key: z.string().min(1).describe("The Zotero key of the item to update"),
      current_version: z
        .number()
        .int()
        .describe("The item's current 'version', from zotero_get_item or zotero_search_items - required to prevent overwriting concurrent changes"),
      fields: z
        .record(z.unknown())
        .describe(
          "Partial field updates to apply, e.g. {\"title\": \"New Title\", \"tags\": [{\"tag\": \"reviewed\"}]}. Only listed fields are changed; array fields like 'tags' and 'collections' are replaced wholesale, not merged - fetch the item first if you need to append rather than overwrite."
        ),
    })
    .strict();

  server.registerTool(
    "zotero_update_item",
    {
      title: "Update Zotero Item",
      description: `Apply a partial update to an existing Zotero item.

Args:
  - item_key (string, required)
  - current_version (number, required): the item's version at the time you last read it (from zotero_get_item). Prevents accidentally overwriting a concurrent edit.
  - fields (object, required): the fields to change, e.g. {"title": "Corrected Title", "date": "2026"}. Array-valued fields (tags, collections) are REPLACED entirely, so include the full desired array, not just the additions.

Returns the updated item. Fails with a version-mismatch error if the item changed since current_version was read - in that case, call zotero_get_item again and retry.

Don't use when: adding the item to a collection is the only goal - zotero_add_items_to_collection is simpler and avoids the version-conflict risk.`,
      inputSchema: UpdateItemInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof UpdateItemInput>) => {
      try {
        await zoteroRequest<undefined>(`items/${params.item_key}`, {
          method: "PATCH",
          body: params.fields,
          ifUnmodifiedSinceVersion: params.current_version,
        });
        const { data: updated } = await zoteroRequest<ZoteroItem>(`items/${params.item_key}`);
        return { content: [{ type: "text", text: truncate(`Updated:\n\n${itemToMarkdown(updated)}`) }] };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_delete_item ----
  const DeleteItemInput = z
    .object({
      item_key: z.string().min(1),
      current_version: z
        .number()
        .int()
        .describe("The item's current 'version', from zotero_get_item - required to confirm you are deleting the version you intended"),
      permanent: z
        .boolean()
        .default(false)
        .describe(
          "false (default) moves the item to the Zotero trash, where the user can restore it. true deletes it outright with NO way to recover it. Only pass true if the user explicitly asked for permanent/irreversible deletion."
        ),
    })
    .strict();

  server.registerTool(
    "zotero_delete_item",
    {
      title: "Delete Zotero Item",
      description: `Delete an item from the Zotero library.

Args:
  - item_key (string, required)
  - current_version (number, required): the item's version from zotero_get_item, to confirm you're deleting the version you expect
  - permanent (boolean, default false): false moves the item to the trash (recoverable); true erases it irreversibly

This is a destructive operation, and the library is synced - the deletion propagates to the user's desktop Zotero and any other synced device. Always confirm with the user before calling this. Never pass permanent=true unless the user has explicitly asked for irreversible deletion; the default trash behaviour leaves them able to undo it.`,
      inputSchema: DeleteItemInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof DeleteItemInput>) => {
      try {
        if (params.permanent) {
          // The API's DELETE is a hard delete - it bypasses the trash entirely.
          await zoteroRequest<undefined>(`items/${params.item_key}`, {
            method: "DELETE",
            ifUnmodifiedSinceVersion: params.current_version,
          });
          return {
            content: [
              {
                type: "text",
                text: `Permanently deleted item ${params.item_key}. This cannot be undone, and will sync to all the user's devices.`,
              },
            ],
          };
        }

        // Default: flag as trashed, which is what the Zotero desktop client does.
        await zoteroRequest<undefined>(`items/${params.item_key}`, {
          method: "PATCH",
          body: { deleted: 1 },
          ifUnmodifiedSinceVersion: params.current_version,
        });
        return {
          content: [
            {
              type: "text",
              text: `Moved item ${params.item_key} to the Zotero trash. It can be restored from the trash in Zotero; emptying the trash makes it permanent.`,
            },
          ],
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_restore_item ----
  const RestoreItemInput = z
    .object({
      item_key: z.string().min(1).describe("Key of a trashed item, from zotero_list_trash"),
      current_version: z
        .number()
        .int()
        .describe("The item's current 'version', from zotero_list_trash or zotero_get_item"),
    })
    .strict();

  server.registerTool(
    "zotero_restore_item",
    {
      title: "Restore Zotero Item From Trash",
      description: `Restore a trashed item back into the library.

Args:
  - item_key (string, required): from zotero_list_trash
  - current_version (number, required): the item's version, to avoid acting on a stale read

The item returns to whichever collections it belonged to before deletion - Zotero keeps that membership while an item sits in the trash, so nothing needs re-filing afterwards.

This is the inverse of zotero_delete_item with permanent=false. An item deleted with permanent=true is gone and cannot be restored.`,
      inputSchema: RestoreItemInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof RestoreItemInput>) => {
      try {
        await zoteroRequest<undefined>(`items/${params.item_key}`, {
          method: "PATCH",
          body: { deleted: 0 },
          ifUnmodifiedSinceVersion: params.current_version,
        });
        const { data: restored } = await zoteroRequest<ZoteroItem>(`items/${params.item_key}`);
        const collections = restored.data.collections || [];
        return {
          content: [
            {
              type: "text",
              text: truncate(
                `Restored from trash:\n\n${itemToMarkdown(restored)}\n\n${
                  collections.length
                    ? `Back in ${collections.length} collection(s): ${collections.join(", ")}`
                    : "This item is not in any collection."
                }`
              ),
            },
          ],
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_create_note ----
  const CreateNoteInput = z
    .object({
      note_html: z.string().min(1).describe("Note content as HTML, e.g. '<p>This paper argues...</p>'"),
      parent_item_key: z
        .string()
        .optional()
        .describe("If set, attach the note as a child of this item; omit to create a standalone note"),
      tags: z.array(z.string()).optional(),
    })
    .strict();

  server.registerTool(
    "zotero_create_note",
    {
      title: "Create Zotero Note",
      description: `Create a standalone note or a child note attached to an existing item.

Args:
  - note_html (string, required): note content as HTML (sanitised automatically by Zotero)
  - parent_item_key (string, optional): attach as a child note under this item; omit for a standalone note
  - tags (string[], optional)

Use for recording reading notes, screening decisions, or extraction summaries against a reference.`,
      inputSchema: CreateNoteInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params: z.infer<typeof CreateNoteInput>) => {
      try {
        const data: Record<string, unknown> = {
          itemType: "note",
          note: params.note_html,
          ...(params.parent_item_key ? { parentItem: params.parent_item_key } : {}),
          ...(params.tags ? { tags: params.tags.map((t) => ({ tag: t })) } : {}),
        };
        const { data: result } = await zoteroRequest<ZoteroWriteResult>("items", {
          method: "POST",
          body: [data],
        });
        const failedCount = Object.keys(result.failed || {}).length;
        return {
          content: [{ type: "text", text: truncate(summarizeWriteResult(result)) }],
          isError: failedCount > 0 && Object.keys(result.successful || {}).length === 0,
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_create_collection ----
  const CreateCollectionInput = z
    .object({
      name: z.string().min(1),
      parent_collection_key: z.string().optional().describe("Omit to create a top-level collection"),
    })
    .strict();

  server.registerTool(
    "zotero_create_collection",
    {
      title: "Create Zotero Collection",
      description: `Create a new collection (folder) in the Zotero library.

Args:
  - name (string, required)
  - parent_collection_key (string, optional): nest under this collection; omit for a top-level collection

Returns the new collection's key, for use with zotero_add_items_to_collection.`,
      inputSchema: CreateCollectionInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params: z.infer<typeof CreateCollectionInput>) => {
      try {
        const body = [
          {
            name: params.name,
            ...(params.parent_collection_key ? { parentCollection: params.parent_collection_key } : {}),
          },
        ];
        const { data: result } = await zoteroRequest<{
          successful: Record<string, ZoteroCollection>;
          failed: Record<string, { code: number; message: string }>;
        }>("collections", { method: "POST", body });

        const created = Object.values(result.successful || {});
        if (!created.length) {
          const failed = Object.values(result.failed || {})[0];
          return { content: [{ type: "text", text: `Error: ${failed?.message || "collection was not created"}` }], isError: true };
        }
        const c = created[0];
        return { content: [{ type: "text", text: `Created collection '${c.data.name}' with key ${c.key}.` }] };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_delete_collection ----
  const DeleteCollectionInput = z
    .object({
      collection_key: z.string().min(1),
      current_version: z
        .number()
        .int()
        .describe("The collection's current 'version', from zotero_list_collections"),
    })
    .strict();

  server.registerTool(
    "zotero_delete_collection",
    {
      title: "Delete Zotero Collection",
      description: `Delete a collection (folder).

Args:
  - collection_key (string, required)
  - current_version (number, required): from zotero_list_collections

The items inside are NOT deleted - they stay in the library and in any other collection they belong to, and become unfiled if this was their only one. Deleting a collection removes the folder, not its contents.

Sub-collections of the deleted collection are removed with it. Check with zotero_list_collections(parent_collection_key=...) first if that matters.

This is destructive and syncs to every device. Confirm with the user before calling.`,
      inputSchema: DeleteCollectionInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof DeleteCollectionInput>) => {
      try {
        await zoteroRequest<undefined>(`collections/${params.collection_key}`, {
          method: "DELETE",
          ifUnmodifiedSinceVersion: params.current_version,
        });
        return {
          content: [
            {
              type: "text",
              text: `Deleted collection ${params.collection_key}. Any items it held remain in the library.`,
            },
          ],
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_add_items_to_collection ----
  const AddItemsToCollectionInput = z
    .object({
      collection_key: z.string().min(1),
      item_keys: z.array(z.string().min(1)).min(1).max(50).describe("Up to 50 item keys to file into the collection"),
    })
    .strict();

  server.registerTool(
    "zotero_add_items_to_collection",
    {
      title: "Add Items To Zotero Collection",
      description: `Add one or more existing items to a Zotero collection, without needing to fetch or manage version numbers.

Args:
  - collection_key (string, required)
  - item_keys (string[], required, max 50)

This adds to the collection; it does not remove the items from any collection they're already in, and does not affect other items already in the target collection.`,
      inputSchema: AddItemsToCollectionInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof AddItemsToCollectionInput>) => {
      try {
        await zoteroRequest<undefined>(`collections/${params.collection_key}/items`, {
          method: "POST",
          body: params.item_keys.join(" "),
        });
        return {
          content: [
            {
              type: "text",
              text: `Added ${params.item_keys.length} item(s) to collection ${params.collection_key}.`,
            },
          ],
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );
}
