export interface ZoteroCreator {
  creatorType: string;
  firstName?: string;
  lastName?: string;
  name?: string;
}

export interface ZoteroItemData {
  key?: string;
  version?: number;
  itemType?: string;
  title?: string;
  creators?: ZoteroCreator[];
  abstractNote?: string;
  date?: string;
  DOI?: string;
  url?: string;
  tags?: { tag: string }[];
  collections?: string[];
  parentItem?: string;
  note?: string;
  [key: string]: unknown;
}

export interface ZoteroItem {
  key: string;
  version: number;
  library: { type: string; id: number; name: string };
  data: ZoteroItemData;
  meta?: {
    creatorSummary?: string;
    parsedDate?: string;
    numChildren?: number;
  };
}

export interface ZoteroCollection {
  key: string;
  version: number;
  data: {
    key: string;
    version: number;
    name: string;
    parentCollection?: string | false;
  };
  meta?: {
    numItems?: number;
  };
}

export interface ZoteroWriteResult {
  successful: Record<string, ZoteroItem>;
  unchanged: Record<string, unknown>;
  failed: Record<string, { code: number; message: string }>;
}

export enum ResponseFormat {
  MARKDOWN = "markdown",
  JSON = "json",
}
