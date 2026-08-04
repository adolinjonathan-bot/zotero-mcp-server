import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { zoteroRequest, ZoteroApiError } from "../services/zoteroClient.js";
import { truncate } from "../services/format.js";
import { ZoteroItem } from "../types.js";

function errorContent(err: unknown) {
  const message = err instanceof ZoteroApiError ? err.message : String(err);
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

/** Zotero export translators available through `format=` / `include=`. */
const EXPORT_FORMATS = [
  "bibtex",
  "biblatex",
  "csljson",
  "csv",
  "ris",
  "mods",
  "tei",
  "refer",
  "rdf_zotero",
  "rdf_dc",
  "coins",
  "wikipedia",
] as const;

interface FullTextResponse {
  content?: string;
  indexedPages?: number;
  totalPages?: number;
  indexedChars?: number;
  totalChars?: number;
}

export function registerContentTools(server: McpServer): void {
  // ---- zotero_get_item_fulltext ----
  const FullTextInput = z
    .object({
      item_key: z
        .string()
        .min(1)
        .describe(
          "Item key. May be either a parent reference (its PDF attachment is found automatically) or an attachment key directly."
        ),
      max_characters: z
        .number()
        .int()
        .min(500)
        .max(100000)
        .default(25000)
        .describe("Truncate the returned text at this many characters"),
      start_at: z
        .number()
        .int()
        .min(0)
        .default(0)
        .describe("Character offset to start from, for reading a long document in successive chunks"),
    })
    .strict();

  server.registerTool(
    "zotero_get_item_fulltext",
    {
      title: "Get Zotero Item Full Text",
      description: `Read the indexed full text of an item's PDF (or other indexed attachment).

Args:
  - item_key (string, required): a reference key OR an attachment key. If a reference is given, its indexed attachment is located automatically.
  - max_characters (number, default 25000, max 100000)
  - start_at (number, default 0): character offset, for reading a long paper in chunks

Returns the text Zotero extracted when it indexed the file, along with how many pages were indexed. Use this to actually read a paper - to summarise it, extract data from it, or check a claim - rather than working from the abstract alone.

Note this is Zotero's own search index, not a fresh parse of the file: if Zotero never indexed the attachment, or the PDF is a scan without OCR, there will be no text. The tool says so explicitly rather than returning nothing.

Does NOT modify anything - read-only.

Examples:
  - Use when: "Summarise the methods section of ABCD1234"
  - Use when: "Extract population, intervention and outcome from each included paper"
  - Don't use when: you only need title/authors/abstract (zotero_get_item is far cheaper)`,
      inputSchema: FullTextInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof FullTextInput>) => {
      try {
        let key = params.item_key;
        let note = "";

        // Full text lives on the attachment, not the parent. Try the key as given,
        // then fall back to looking through its children.
        let ft: FullTextResponse | undefined;
        try {
          ({ data: ft } = await zoteroRequest<FullTextResponse>(`items/${key}/fulltext`));
        } catch (err) {
          if (!(err instanceof ZoteroApiError) || err.status !== 404) throw err;

          const { data: children } = await zoteroRequest<ZoteroItem[]>(`items/${key}/children`);
          const candidates = (children || []).filter((c) => c.data.itemType === "attachment");
          const pdf =
            candidates.find((c) => (c.data as { contentType?: string }).contentType === "application/pdf") ||
            candidates[0];

          if (!pdf) {
            return {
              content: [
                {
                  type: "text",
                  text: `Item ${key} has no attachments, so there is no indexed full text. Its metadata and abstract are still available via zotero_get_item.`,
                },
              ],
            };
          }

          key = pdf.key;
          note = `(from attachment ${pdf.key}${pdf.data.title ? ` "${pdf.data.title}"` : ""})\n\n`;
          try {
            ({ data: ft } = await zoteroRequest<FullTextResponse>(`items/${key}/fulltext`));
          } catch (err2) {
            if (err2 instanceof ZoteroApiError && err2.status === 404) {
              return {
                content: [
                  {
                    type: "text",
                    text: `Attachment ${key} has not been indexed by Zotero, so no full text is available. This usually means the file is a scan without OCR, or indexing has not run. The item's metadata is still available via zotero_get_item.`,
                  },
                ],
              };
            }
            throw err2;
          }
        }

        const text = ft?.content || "";
        if (!text.trim()) {
          return {
            content: [
              { type: "text", text: `No indexed text for ${key}. The attachment exists but Zotero's index for it is empty (often an un-OCR'd scan).` },
            ],
          };
        }

        const slice = text.slice(params.start_at, params.start_at + params.max_characters);
        const end = params.start_at + slice.length;
        const more =
          end < text.length
            ? `\n\n[Showing characters ${params.start_at}-${end} of ${text.length}. Call again with start_at=${end} for the next chunk.]`
            : "";
        const pages =
          ft?.indexedPages !== undefined ? `Indexed ${ft.indexedPages} of ${ft.totalPages ?? "?"} pages.\n\n` : "";

        return {
          content: [{ type: "text", text: `${note}${pages}${slice}${more}` }],
          structuredContent: {
            key,
            totalCharacters: text.length,
            returnedFrom: params.start_at,
            returnedTo: end,
            indexedPages: ft?.indexedPages,
            totalPages: ft?.totalPages,
          },
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_export_items ----
  const ExportInput = z
    .object({
      export_format: z
        .enum(EXPORT_FORMATS)
        .describe("Export translator: 'ris' for Covidence/EndNote/Rayyan, 'csv' for Excel, 'bibtex'/'biblatex' for LaTeX, 'csljson' for CSL processors"),
      collection_key: z.string().optional().describe("Export one collection instead of the whole library"),
      tag: z.string().optional().describe("Only items with this tag. Supports Zotero boolean syntax, e.g. '-Excluded' to negate"),
      item_type: z.string().optional().describe("Only this item type. Supports boolean syntax, e.g. 'book || thesis'"),
      item_keys: z
        .array(z.string())
        .max(50)
        .optional()
        .describe("Export exactly these items (max 50). Overrides the collection/tag/type filters."),
      limit: z.number().int().min(1).max(100).default(100).describe("Max items to export (1-100)"),
      start: z.number().int().min(0).default(0).describe("Offset, for exporting more than 100 items in batches"),
    })
    .strict();

  server.registerTool(
    "zotero_export_items",
    {
      title: "Export Zotero Items",
      description: `Export references in a standard bibliographic format, ready to paste into a file or import into another tool.

Args:
  - export_format (required): 'ris' | 'bibtex' | 'biblatex' | 'csljson' | 'csv' | 'mods' | 'tei' | 'refer' | 'rdf_zotero' | 'rdf_dc' | 'coins' | 'wikipedia'
  - collection_key (optional): export one collection
  - tag (optional), item_type (optional): filter; both accept Zotero boolean syntax
  - item_keys (optional, max 50): export exactly these items
  - limit (default 100, max 100), start (default 0): page through larger sets

Which format to pick:
  - 'ris' for systematic review tools (Covidence, Rayyan) and EndNote/Mendeley
  - 'csv' for Excel or data extraction - one row per item with key, type, year, author, title, journal, DOI, abstract
  - 'bibtex' or 'biblatex' for LaTeX
  - 'csljson' for anything that consumes CSL

The response is the raw exported text. Large exports are truncated - use limit/start to page through, and tell the user the total so they know how many batches remain.

Does NOT modify anything - read-only.`,
      inputSchema: ExportInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof ExportInput>) => {
      try {
        const path = params.collection_key ? `collections/${params.collection_key}/items/top` : "items/top";
        const { data, totalResults } = await zoteroRequest<string>(path, {
          query: {
            format: params.export_format,
            ...(params.item_keys?.length ? { itemKey: params.item_keys.join(",") } : {}),
            itemType: params.item_type,
            tag: params.tag,
            limit: params.limit,
            start: params.start,
          },
        });

        const body = typeof data === "string" ? data : JSON.stringify(data, null, 2);
        const shown = Math.min(params.limit, totalResults ?? params.limit);
        const header =
          totalResults !== undefined && totalResults > params.start + shown
            ? `[${params.export_format}] ${totalResults} item(s) match; exported ${shown} from offset ${params.start}. Call again with start=${params.start + shown} for the next batch.\n\n`
            : `[${params.export_format}] exported ${totalResults ?? "?"} item(s).\n\n`;

        return { content: [{ type: "text", text: truncate(header + body) }] };
      } catch (err) {
        return errorContent(err);
      }
    }
  );

  // ---- zotero_get_citations ----
  const CitationInput = z
    .object({
      item_keys: z
        .array(z.string().min(1))
        .min(1)
        .max(50)
        .optional()
        .describe("Items to cite (max 50). Omit to cite a whole collection instead."),
      collection_key: z.string().optional().describe("Cite every item in this collection"),
      style: z
        .string()
        .default("apa")
        .describe(
          "CSL style id, e.g. 'apa', 'vancouver', 'chicago-note-bibliography', 'harvard-cite-them-right', 'nature'. Defaults to 'apa'."
        ),
      locale: z.string().default("en-US").describe("Locale for the citation, e.g. 'en-US', 'en-GB'"),
      limit: z.number().int().min(1).max(100).default(100),
    })
    .strict();

  server.registerTool(
    "zotero_get_citations",
    {
      title: "Get Formatted Zotero Citations",
      description: `Produce formatted citations and bibliography entries in a chosen citation style.

Args:
  - item_keys (string[], max 50) OR collection_key - what to cite
  - style (default 'apa'): any CSL style id, e.g. 'apa', 'vancouver', 'nature', 'chicago-note-bibliography', 'harvard-cite-them-right'
  - locale (default 'en-US')
  - limit (default 100, max 100)

Returns, per item, both the full bibliography entry and the short in-text citation. Zotero renders these with the same CSL engine as the desktop app, so they match what the user would get from Zotero itself.

Use for building a reference list, or for citing sources correctly inside written text.

Does NOT modify anything - read-only.`,
      inputSchema: CitationInput.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (params: z.infer<typeof CitationInput>) => {
      try {
        if (!params.item_keys?.length && !params.collection_key) {
          return {
            content: [{ type: "text", text: "Error: provide either item_keys or collection_key." }],
            isError: true,
          };
        }

        const path = params.collection_key ? `collections/${params.collection_key}/items/top` : "items/top";
        const { data } = await zoteroRequest<(ZoteroItem & { bib?: string; citation?: string })[]>(path, {
          query: {
            include: "bib,citation,data",
            style: params.style,
            locale: params.locale,
            ...(params.item_keys?.length ? { itemKey: params.item_keys.join(",") } : {}),
            limit: params.limit,
          },
        });

        const items = data || [];
        if (!items.length) return { content: [{ type: "text", text: "No matching items to cite." }] };

        // Zotero returns HTML. Strip tags, then decode entities generically - CSL
        // styles emit numeric ones freely (en-dashes in page ranges, curly quotes in
        // titles), so a fixed list of named entities is not enough.
        const NAMED: Record<string, string> = {
          amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
          ndash: "–", mdash: "—", hellip: "…",
          lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
        };
        const clean = (s?: string) =>
          (s || "")
            .replace(/<[^>]+>/g, "")
            .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
            .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
            .replace(/&([a-zA-Z]+);/g, (m, n) => NAMED[n] ?? m)
            .replace(/\s+/g, " ")
            .trim();

        const lines = items.map((it) => {
          const bib = clean(it.bib);
          const cite = clean(it.citation);
          return `${bib || "(no bibliography entry)"}\n   in-text: ${cite || "(none)"}   [key: ${it.key}]`;
        });

        return {
          content: [
            {
              type: "text",
              text: truncate(`${items.length} citation(s), style '${params.style}':\n\n${lines.join("\n\n")}`),
            },
          ],
        };
      } catch (err) {
        return errorContent(err);
      }
    }
  );
}
