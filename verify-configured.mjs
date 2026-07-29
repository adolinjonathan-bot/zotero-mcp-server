#!/usr/bin/env node
/**
 * Runs the live health check using the credentials already stored in ~/.claude.json,
 * so the key never has to be typed, exported, or echoed anywhere.
 *
 *   npm run verify:configured
 *
 * The key is read straight from the config into the child process environment and
 * is never printed.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CFG = join(homedir(), ".claude.json");

let entry;
try {
  entry = JSON.parse(readFileSync(CFG, "utf8")).mcpServers?.zotero;
} catch (e) {
  console.error(`Could not read ${CFG}: ${e.message}`);
  process.exit(1);
}

if (!entry) {
  console.error("No 'zotero' entry in mcpServers - registration step missing.");
  process.exit(1);
}

const env = entry.env || {};
if (!env.ZOTERO_API_KEY || !env.ZOTERO_API_KEY.trim()) {
  console.error("ZOTERO_API_KEY is still empty in your config.");
  console.error("Set it with:  powershell -ExecutionPolicy Bypass -File set-api-key.ps1");
  process.exit(1);
}

console.log(`Using library ${env.ZOTERO_LIBRARY_ID} (${env.ZOTERO_LIBRARY_TYPE || "user"}), key present (${env.ZOTERO_API_KEY.trim().length} chars)\n`);

const r = spawnSync(process.execPath, [join(HERE, "verify.mjs"), "--live"], {
  stdio: "inherit",
  env: { ...process.env, ...env },
});
process.exit(r.status ?? 1);
