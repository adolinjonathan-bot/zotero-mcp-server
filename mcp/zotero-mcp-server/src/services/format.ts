import { CHARACTER_LIMIT } from "../constants.js";
import { ZoteroItem, ZoteroCollection } from "../types.js";

export function truncate(text: string): string {
  if (text.length <= CHARACTER_LIMIT) return text;
  return (
    text.slice(0, CHARACTER_LIMIT) +
    `\n\n[Output truncated at ${CHARACTER_LIMIT} characters. Narrow your query or use pagination (limit/start) to see more.]`
  );
}

export function creatorsToString(item: ZoteroItem): string {
  const creators = item.data.creators || [];
  if (!creators.length) return "";
  return creators
    .map((c) => c.name || [c.firstName, c.lastName].filter(Boolean).join(" "))
    .filter(Boolean)
    .join("; ");
}

export function itemToMarkdown(item: ZoteroItem): string {
  const d = item.data;
  const creators = creatorsToString(item);
  const tags = (d.tags || []).map((t) => t.tag).join(", ");
  const lines = [
    `### ${d.title || "(untitled)"}`,
    `- key: ${item.key}`,
    `- version: ${item.version}`,
    `- type: ${d.itemType}`,
    creators ? `- creators: ${creators}` : undefined,
    d.date ? `- date: ${d.date}` : undefined,
    d.DOI ? `- DOI: ${d.DOI}` : undefined,
    d.url ? `- url: ${d.url}` : undefined,
    tags ? `- tags: ${tags}` : undefined,
    d.abstractNote ? `- abstract: ${d.abstractNote}` : undefined,
  ].filter(Boolean);
  return lines.join("\n");
}

export function itemsToMarkdown(items: ZoteroItem[]): string {
  if (!items.length) return "No items found.";
  return items.map(itemToMarkdown).join("\n\n");
}

export function collectionToMarkdown(c: ZoteroCollection): string {
  const lines = [
    `### ${c.data.name}`,
    `- key: ${c.key}`,
    `- version: ${c.version}`,
    c.data.parentCollection ? `- parent: ${c.data.parentCollection}` : `- parent: (top-level)`,
    c.meta?.numItems !== undefined ? `- items: ${c.meta.numItems}` : undefined,
  ].filter(Boolean);
  return lines.join("\n");
}

export function collectionsToMarkdown(collections: ZoteroCollection[]): string {
  if (!collections.length) return "No collections found.";
  return collections.map(collectionToMarkdown).join("\n\n");
}
