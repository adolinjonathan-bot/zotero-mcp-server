import {
  ZOTERO_API_BASE,
  ZOTERO_API_VERSION,
  ZOTERO_API_KEY,
  ZOTERO_LIBRARY_ID,
  ZOTERO_LIBRARY_TYPE,
} from "../constants.js";

export class ZoteroApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body?: string
  ) {
    super(message);
    this.name = "ZoteroApiError";
  }
}

function assertConfigured(): void {
  if (!ZOTERO_API_KEY) {
    throw new ZoteroApiError(
      "Missing ZOTERO_API_KEY environment variable. Create a key at https://www.zotero.org/settings/keys and set it in your MCP server config.",
      401
    );
  }
  if (!ZOTERO_LIBRARY_ID) {
    throw new ZoteroApiError(
      "Missing ZOTERO_LIBRARY_ID environment variable. Find your numeric user ID at https://www.zotero.org/settings/keys (for group libraries, use the group ID and set ZOTERO_LIBRARY_TYPE=group).",
      401
    );
  }
}

function libraryPrefix(): string {
  const kind = ZOTERO_LIBRARY_TYPE === "group" ? "groups" : "users";
  return `${kind}/${ZOTERO_LIBRARY_ID}`;
}

export interface ZoteroRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** Required for PATCH/DELETE on a single object: the object's current `version`. */
  ifUnmodifiedSinceVersion?: number;
}

export interface ZoteroResponse<T> {
  data: T;
  totalResults?: number;
  lastModifiedVersion?: string | null;
}

/**
 * Low-level request helper for the Zotero Web API.
 * Path is relative to the library prefix, e.g. "items", "collections/ABCD1234/items".
 */
export async function zoteroRequest<T>(
  path: string,
  options: ZoteroRequestOptions = {}
): Promise<ZoteroResponse<T>> {
  assertConfigured();

  const { method = "GET", query = {}, body, ifUnmodifiedSinceVersion } = options;

  const url = new URL(`${ZOTERO_API_BASE}/${libraryPrefix()}/${path}`);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }

  const headers: Record<string, string> = {
    "Zotero-API-Version": ZOTERO_API_VERSION,
    // Zotero's own key header, preferred over `Authorization: Bearer` because a
    // slightly malformed key yields a clear 403 "Invalid key" rather than an
    // opaque 400 "Invalid Authorization header format".
    "Zotero-API-Key": ZOTERO_API_KEY as string,
  };
  const isRawString = typeof body === "string";
  if (body !== undefined) {
    headers["Content-Type"] = isRawString ? "text/plain" : "application/json";
  }
  if (ifUnmodifiedSinceVersion !== undefined) {
    headers["If-Unmodified-Since-Version"] = String(ifUnmodifiedSinceVersion);
  }

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method,
      headers,
      body: body === undefined ? undefined : isRawString ? (body as string) : JSON.stringify(body),
    });
  } catch (err) {
    throw new ZoteroApiError(
      `Network error contacting Zotero API: ${err instanceof Error ? err.message : String(err)}`,
      0
    );
  }

  const totalResults = response.headers.get("Total-Results");
  const lastModifiedVersion = response.headers.get("Last-Modified-Version");

  if (response.status === 204) {
    return { data: undefined as T, totalResults: totalResults ? Number(totalResults) : undefined, lastModifiedVersion };
  }

  const text = await response.text();
  let parsed: unknown = undefined;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    const message = actionableErrorMessage(response.status, text);
    throw new ZoteroApiError(message, response.status, text);
  }

  return {
    data: parsed as T,
    totalResults: totalResults ? Number(totalResults) : undefined,
    lastModifiedVersion,
  };
}

/**
 * Request a schema endpoint that is not scoped to a library, e.g. `itemTypes` or
 * `itemTypeFields?itemType=book`. These describe Zotero itself rather than the
 * user's data, so they take no library prefix.
 */
export async function zoteroSchemaRequest<T>(
  path: string,
  query: Record<string, string | undefined> = {}
): Promise<T> {
  const url = new URL(`${ZOTERO_API_BASE}/${path}`);
  for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, v);

  let response: Response;
  try {
    response = await fetch(url.toString(), { headers: { "Zotero-API-Version": ZOTERO_API_VERSION } });
  } catch (err) {
    throw new ZoteroApiError(
      `Network error contacting Zotero API: ${err instanceof Error ? err.message : String(err)}`,
      0
    );
  }

  const text = await response.text();
  if (!response.ok) throw new ZoteroApiError(actionableErrorMessage(response.status, text), response.status, text);
  return JSON.parse(text) as T;
}

function actionableErrorMessage(status: number, body: string): string {
  switch (status) {
    case 400:
      return `Zotero API rejected the request as Bad Request (400): ${body || "no response body"}. If this mentions the key or authorization, re-copy ZOTERO_API_KEY from https://www.zotero.org/settings/keys - it should be 24 letters and digits with no spaces.`;
    case 403:
      return "Zotero API rejected the request as Forbidden (403). Check that ZOTERO_API_KEY is valid and has library access - and write permission, if this was a write request.";
    case 404:
      return "Zotero API returned Not Found (404). Check the item/collection key and that ZOTERO_LIBRARY_ID / ZOTERO_LIBRARY_TYPE point at the right library.";
    case 412:
      return "Zotero API returned Precondition Failed (412): the item has changed since it was last read (version mismatch). Re-fetch the item to get its current version, then retry the edit.";
    case 429:
      return "Zotero API rate limit exceeded (429). Wait a moment before retrying.";
    default:
      return `Zotero API error (${status}): ${body || "no response body"}`;
  }
}
