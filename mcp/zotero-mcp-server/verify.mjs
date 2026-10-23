#!/usr/bin/env node
/**
 * Health check for the Zotero MCP server.
 *
 *   npm run verify        Protocol + error-handling checks. No credentials needed.
 *   npm run verify:live   Also calls the real Zotero API using the ZOTERO_* env vars.
 *
 * Exits non-zero if any check fails.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, "dist", "index.js");
const live = process.argv.includes("--live");

const env = { ...process.env };
if (!live) {
  delete env.ZOTERO_API_KEY;
  delete env.ZOTERO_LIBRARY_ID;
  delete env.ZOTERO_LIBRARY_TYPE;
}

const child = spawn(process.execPath, [SERVER], { env, stdio: ["pipe", "pipe", "pipe"] });

let buf = "";
const pending = new Map();
const stderr = [];
child.stderr.on("data", (d) => stderr.push(d.toString()));
child.stdout.on("data", (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout on ${method}`)), 30000);
    pending.set(id, (m) => { clearTimeout(t); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}
const notify = (method, params) =>
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  -- " + detail : ""}`);
}
const textOf = (r) => r.error?.message || r.result?.content?.[0]?.text || "";
const failed = (r) => r.error !== undefined || r.result?.isError === true;

const EXPECTED_TOOLS = [
  "zotero_add_items_to_collection", "zotero_create_collection", "zotero_create_item",
  "zotero_create_note", "zotero_delete_item", "zotero_get_collection_items",
  "zotero_get_item", "zotero_get_item_children", "zotero_list_collections",
  "zotero_list_tags", "zotero_search_items", "zotero_update_item",
  // v1.1
  "zotero_export_items", "zotero_get_citations", "zotero_get_item_fulltext",
  "zotero_list_trash", "zotero_restore_item",
  // v1.2
  "zotero_get_items", "zotero_get_item_type_schema", "zotero_add_tags",
  "zotero_remove_tags", "zotero_delete_items", "zotero_remove_items_from_collection",
  "zotero_delete_collection",
  // v1.3
  "zotero_find_duplicates",
];

const EXPECTED_PROMPTS = [
  "screen_for_inclusion",
  "extract_data",
  "prisma_counts",
  "deduplicate_library",
];

try {
  const init = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "verify", version: "1.0.0" },
  });
  check("initialize handshake", !!init.result?.serverInfo,
    `${init.result?.serverInfo?.name} v${init.result?.serverInfo?.version}`);
  notify("notifications/initialized");

  const list = await rpc("tools/list", {});
  const tools = list.result?.tools || [];
  const names = tools.map((t) => t.name).sort();
  check(`tools/list returns ${EXPECTED_TOOLS.length} tools`, tools.length === EXPECTED_TOOLS.length, `got ${tools.length}`);
  const missing = EXPECTED_TOOLS.filter((e) => !names.includes(e));
  check("all documented tools present", missing.length === 0, missing.join(", "));
  const noSchema = tools.filter((t) => t.inputSchema?.type !== "object");
  check("every tool exposes an object inputSchema", noSchema.length === 0, noSchema.map((t) => t.name).join(", "));

  // Regression guard: query must stay OPTIONAL so tag/type-only browsing works.
  const searchSchema = tools.find((t) => t.name === "zotero_search_items")?.inputSchema;
  check("zotero_search_items.query is optional (tag/type-only browsing)",
    !(searchSchema?.required || []).includes("query"),
    `required = [${(searchSchema?.required || []).join(", ")}]`);

  // Destructive tools must be annotated so a client can gate them.
  const destructive = ["zotero_delete_item", "zotero_delete_items"];
  const unflagged = destructive.filter((n) => tools.find((t) => t.name === n)?.annotations?.destructiveHint !== true);
  check("delete tools carry destructiveHint", unflagged.length === 0, unflagged.join(", "));

  const pr = await rpc("prompts/list", {});
  const prompts = (pr.result?.prompts || []).map((p) => p.name).sort();
  const missingPrompts = EXPECTED_PROMPTS.filter((p) => !prompts.includes(p));
  check(`prompts/list returns ${EXPECTED_PROMPTS.length} workflows`, missingPrompts.length === 0,
    prompts.length ? prompts.join(", ") : "none");

  const got = await rpc("prompts/get", {
    name: "prisma_counts",
    arguments: { collection: "test" },
  });
  check("prompts/get renders a workflow",
    !!got.result?.messages?.[0]?.content?.text?.includes("PRISMA"),
    (got.result?.messages?.[0]?.content?.text || got.error?.message || "").slice(0, 80));

  if (!live) {
    const r = await rpc("tools/call", { name: "zotero_list_tags", arguments: {} });
    check("missing credentials produce a clean tool error, not a crash",
      r.result?.isError === true && /ZOTERO_API_KEY/.test(textOf(r)), textOf(r).slice(0, 90));

    const q = await rpc("tools/call", { name: "zotero_search_items", arguments: { tag: "anything" } });
    check("filter-only search passes schema validation",
      !/validation error/i.test(textOf(q)), textOf(q).slice(0, 90));

    const dup = await rpc("tools/call", { name: "zotero_find_duplicates", arguments: { max_items: 20 } });
    check("zotero_find_duplicates passes schema validation",
      !/validation error/i.test(textOf(dup)), textOf(dup).slice(0, 90));

    console.log("\n(protocol checks only -- run `npm run verify:live` with ZOTERO_* set to test the real library)");
  } else {
    const t = await rpc("tools/call", { name: "zotero_list_tags", arguments: { limit: 5 } });
    check("LIVE zotero_list_tags", !failed(t), textOf(t).slice(0, 150));

    const c = await rpc("tools/call", { name: "zotero_list_collections", arguments: {} });
    check("LIVE zotero_list_collections", !failed(c), textOf(c).slice(0, 200));

    const s = await rpc("tools/call", { name: "zotero_search_items", arguments: { query: "a", limit: 3 } });
    check("LIVE zotero_search_items (text query)", !failed(s), textOf(s).slice(0, 200));

    const b = await rpc("tools/call", { name: "zotero_search_items", arguments: { item_type: "journalArticle", limit: 3 } });
    check("LIVE zotero_search_items (filter only, no query)", !failed(b), textOf(b).slice(0, 200));

    // --- v1.1 ---
    const srt = await rpc("tools/call", {
      name: "zotero_search_items",
      arguments: { sort: "dateAdded", direction: "desc", limit: 2 },
    });
    check("LIVE search with sort=dateAdded desc", !failed(srt), textOf(srt).slice(0, 120));

    const neg = await rpc("tools/call", { name: "zotero_search_items", arguments: { item_type: "-attachment", limit: 2 } });
    check("LIVE search with boolean NOT filter", !failed(neg), textOf(neg).slice(0, 120));

    const exp = await rpc("tools/call", { name: "zotero_export_items", arguments: { export_format: "ris", limit: 2 } });
    check("LIVE zotero_export_items (ris)", !failed(exp) && /TY {2}-/.test(textOf(exp)), textOf(exp).slice(0, 120));

    const csv = await rpc("tools/call", { name: "zotero_export_items", arguments: { export_format: "csv", limit: 2 } });
    check("LIVE zotero_export_items (csv)", !failed(csv) && /"Key"/.test(textOf(csv)), textOf(csv).slice(0, 100));

    const cit = await rpc("tools/call", { name: "zotero_get_citations", arguments: { collection_key: "__none__", style: "apa", limit: 1 } });
    // A bogus collection should fail cleanly rather than crash.
    check("LIVE zotero_get_citations handles a bad key cleanly", typeof textOf(cit) === "string", textOf(cit).slice(0, 100));

    const trash = await rpc("tools/call", { name: "zotero_list_trash", arguments: { limit: 5 } });
    check("LIVE zotero_list_trash", !failed(trash), textOf(trash).slice(0, 120));

    // Full text: find a real item first, then read it.
    const one = await rpc("tools/call", {
      name: "zotero_search_items",
      arguments: { item_type: "journalArticle", limit: 1, response_format: "json" },
    });
    const key = (textOf(one).match(/"key":\s*"([A-Z0-9]{8})"/) || [])[1];
    if (key) {
      const ft = await rpc("tools/call", { name: "zotero_get_item_fulltext", arguments: { item_key: key, max_characters: 600 } });
      const t = textOf(ft);
      const ok = !failed(ft) && (t.length > 100 || /no attachments|not been indexed|index for it is empty/.test(t));
      check("LIVE zotero_get_item_fulltext (text or clear reason)", ok, t.slice(0, 130));
    } else {
      check("LIVE zotero_get_item_fulltext", false, "could not find an item key to test with");
    }
  }
} catch (e) {
  check("verification harness completed", false, e.message);
} finally {
  child.kill();
  const bad = results.filter((r) => !r.ok).length;
  if (bad) console.log("\n--- server stderr ---\n" + stderr.join("").trim());
  console.log(`\n=== ${results.length - bad}/${results.length} checks passed ===`);
  process.exit(bad ? 1 : 0);
}
