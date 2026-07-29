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

  if (!live) {
    const r = await rpc("tools/call", { name: "zotero_list_tags", arguments: {} });
    check("missing credentials produce a clean tool error, not a crash",
      r.result?.isError === true && /ZOTERO_API_KEY/.test(textOf(r)), textOf(r).slice(0, 90));

    const q = await rpc("tools/call", { name: "zotero_search_items", arguments: { tag: "anything" } });
    check("filter-only search passes schema validation",
      !/validation error/i.test(textOf(q)), textOf(q).slice(0, 90));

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
