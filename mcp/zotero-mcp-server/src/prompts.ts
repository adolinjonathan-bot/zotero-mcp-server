import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/**
 * MCP prompts: reusable workflows the client can offer directly, so a user does
 * not have to describe a multi-step review process from scratch each time.
 * Tools provide capability; these provide method.
 */
export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "screen_for_inclusion",
    {
      title: "Screen items against inclusion criteria",
      description:
        "Walk a set of Zotero items against stated inclusion/exclusion criteria, recording each decision as a tag and a note.",
      argsSchema: {
        criteria: z.string().describe("The inclusion and exclusion criteria, in the reviewer's own words"),
        scope: z
          .string()
          .optional()
          .describe("Which items to screen, e.g. a collection name, a tag, or a search phrase. Defaults to untagged items."),
        decision_tag: z
          .string()
          .optional()
          .describe("Tag prefix for decisions, default 'SCREENING'"),
      },
    },
    ({ criteria, scope, decision_tag }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Screen my Zotero library against these criteria:

${criteria}

Scope: ${scope || "items not yet carrying a screening tag"}
Decision tag prefix: ${decision_tag || "SCREENING"}

How to work:
1. Find the items with zotero_search_items. To find what is still unscreened, filter with tag="-${decision_tag || "SCREENING"}:Included" and similar negations.
2. Judge each item on its title and abstract first. Where that is genuinely insufficient, read the paper with zotero_get_item_fulltext rather than guessing.
3. For each item, decide Included, Excluded, or Maybe, and state the single clearest reason.
4. Show me the decisions in a table BEFORE writing anything. Do not tag until I confirm.
5. Once I confirm, apply tags in batches with zotero_add_tags, and record the reason for each exclusion with zotero_create_note so the audit trail lives in the library rather than only in chat.
6. Finish with counts: screened, included, excluded, maybe - the numbers a PRISMA flow diagram needs.

Be decisive but transparent: when a call is close, say so and explain what tipped it.`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "extract_data",
    {
      title: "Extract structured data from included studies",
      description: "Read the full text of a set of studies and pull the same fields from each, for a review's extraction table.",
      argsSchema: {
        fields: z.string().describe("Fields to extract, e.g. 'population, intervention, comparator, outcome, study design, country, sample size'"),
        scope: z.string().describe("Which items to extract from, e.g. a collection name or tag"),
      },
    },
    ({ fields, scope }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Build an extraction table from my Zotero library.

Scope: ${scope}
Fields: ${fields}

How to work:
1. Resolve the scope to a list of items with zotero_search_items or zotero_get_collection_items.
2. For each item, read the paper with zotero_get_item_fulltext. Long papers come back in chunks - use start_at to continue rather than stopping at the first chunk.
3. Extract each field. Where a paper genuinely does not report something, write "not reported" - never infer a value to fill the cell.
4. Quote the source sentence for any number you extract, so I can verify it.
5. Present the result as a table, one row per study.
6. Tell me plainly which items had no indexed full text, since those need manual extraction.

Accuracy matters more than completeness here: a wrong number in an extraction table propagates into the synthesis.`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "prisma_counts",
    {
      title: "PRISMA record accounting",
      description: "Produce the record counts a PRISMA flow diagram needs, from the current state of the library.",
      argsSchema: {
        collection: z.string().optional().describe("Collection to report on. Omit for the whole library."),
      },
    },
    ({ collection }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Report the PRISMA record counts for ${collection ? `the collection "${collection}"` : "my whole library"}.

Work out, and show as a table:
- Records in scope
- Records by screening decision, from the screening tags in use (check zotero_list_tags for the exact spellings before counting)
- Reports sought for retrieval, and how many have a PDF attached versus none - use zotero_get_item_children, and count only attachments whose content type is actually PDF
- Records currently in the trash (zotero_list_trash)

Two cautions:
- Filter with item_type="-attachment". A library can contain many standalone attachments that are not references, and counting them inflates every total.
- State clearly that "has a PDF attached" is not the same as "full text was retrieved" - a reviewer may have read a paper without saving the file. Report what the library shows and flag the distinction rather than presenting it as certain.

Finish with the numbers laid out in PRISMA flow order, and note any that look internally inconsistent.`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "deduplicate_library",
    {
      title: "Deduplicate references for a systematic review",
      description:
        "Find duplicate items, review which record in each cluster has the richest metadata and attachments, merge tags/collections, and move redundant copies to the trash.",
      argsSchema: {
        collection: z.string().optional().describe("Collection key or name to deduplicate. Omit for the whole library."),
      },
    },
    ({ collection }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Deduplicate ${collection ? `the collection "${collection}"` : "my Zotero library"} for a systematic review.

How to work:
1. If a collection name was given rather than an 8-character key, resolve it first with zotero_list_collections.
2. Run zotero_find_duplicates to identify duplicate clusters by DOI, ISBN, and normalised title + author + year.
3. For each cluster, check zotero_get_item_children on the candidate items so you know which copy has an attached PDF or child notes. Never trash the copy that holds the only PDF or reading notes.
4. Present a clear table of proposed deduplications BEFORE modifying anything:
   - Cluster #
   - Item to KEEP (key, title, year, DOI, attachments)
   - Item(s) to TRASH (key, why it is a duplicate)
   - Any tags or collection memberships that need to be copied onto the kept item first
5. Wait for my confirmation. Do NOT call any write or delete tool until I confirm.
6. Once confirmed:
   - Copy any missing tags onto the kept item with zotero_add_tags, and file it into any missing collections with zotero_add_items_to_collection.
   - Move the redundant items to the Zotero trash with zotero_delete_items (always with permanent=false so they remain recoverable in Trash).
7. Report the final PRISMA deduplication summary: total records scanned, duplicate clusters found, and total duplicate records removed before screening.`,
          },
        },
      ],
    })
  );
}
