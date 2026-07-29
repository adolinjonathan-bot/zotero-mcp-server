#!/usr/bin/env node
/*
 * Stamps your GitHub owner/repo into the files that hard-code it.
 *
 *   node scripts/set-owner.mjs your-username/zotero-autoattach
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = process.argv[2];
if (!repo || !/^[^/]+\/[^/]+$/.test(repo)) {
	console.error("usage: node scripts/set-owner.mjs <owner>/<repo>");
	process.exit(1);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targets = ["manifest.json", "README.md"];

for (const f of targets) {
	const p = path.join(root, f);
	if (!fs.existsSync(p)) continue;
	const before = fs.readFileSync(p, "utf8");
	const after = before.replace(/OWNER\/zotero-autoattach/g, repo);
	if (before !== after) {
		fs.writeFileSync(p, after);
		console.log("updated " + f);
	}
}
console.log("done - homepage_url and update_url now point at " + repo);
