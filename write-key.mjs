// Writes ZOTERO_API_KEY into ~/.claude.json. Invoked by set-api-key.ps1.
// The key arrives via the ZOTERO_KEY_INPUT env var, never argv (argv is visible
// to other processes in the process list).
//
// Node is used for this rather than PowerShell because Windows PowerShell 5.1's
// Set-Content -Encoding utf8 emits a UTF-8 BOM, which makes the file unparseable
// by every JSON reader that matters here.
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CFG = join(homedir(), ".claude.json");
const key = process.env.ZOTERO_KEY_INPUT;

if (!key) {
  console.error("No key supplied.");
  process.exit(1);
}

const original = readFileSync(CFG, "utf8");
const cfg = JSON.parse(original); // bail out before touching anything if malformed

if (!cfg.mcpServers?.zotero) {
  console.error("No 'zotero' entry found in mcpServers - run the registration step first.");
  process.exit(1);
}

const backup = CFG + ".bak-setkey";
copyFileSync(CFG, backup);

cfg.mcpServers.zotero.env.ZOTERO_API_KEY = key;

// No BOM, and verify the result parses before we trust it.
const out = JSON.stringify(cfg, null, 2);
JSON.parse(out);
writeFileSync(CFG, out, { encoding: "utf8" });

const after = JSON.parse(readFileSync(CFG, "utf8"));
const beforeObj = JSON.parse(original);

const lostKeys = Object.keys(beforeObj).filter((k) => !(k in after));
const beforeProjects = Object.keys(beforeObj.projects || {}).length;
const afterProjects = Object.keys(after.projects || {}).length;

if (lostKeys.length || beforeProjects !== afterProjects || !after.mcpServers.zotero.env.ZOTERO_API_KEY) {
  copyFileSync(backup, CFG);
  console.error("Sanity check failed - config restored from backup. Nothing changed.");
  process.exit(1);
}

console.log(`  top-level keys preserved: ${Object.keys(after).length}`);
console.log(`  projects preserved:       ${afterProjects}`);
console.log(`  backup:                   ${backup}`);
