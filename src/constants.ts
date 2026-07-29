export const ZOTERO_API_BASE = "https://api.zotero.org";
export const ZOTERO_API_VERSION = "3";

// Truncate large text responses so a single tool call cannot blow the context budget.
export const CHARACTER_LIMIT = 25000;

// Trimmed: keys and IDs are usually pasted by hand, and a trailing space or newline
// otherwise surfaces as a confusing HTTP 400 rather than a clear configuration error.
export const ZOTERO_API_KEY = process.env.ZOTERO_API_KEY?.trim();
export const ZOTERO_LIBRARY_ID = process.env.ZOTERO_LIBRARY_ID?.trim();
// "user" (personal library) or "group" (shared group library). Defaults to "user".
export const ZOTERO_LIBRARY_TYPE = (process.env.ZOTERO_LIBRARY_TYPE || "user").trim().toLowerCase();
