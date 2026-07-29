#!/usr/bin/env node
/*
 * Scripts loaded into a dialog opened with openDialog run in their own scope,
 * where `Zotero` is NOT a global. Referencing it there throws ReferenceError,
 * and if the reference sits in a catch block it destroys the error report too -
 * which is exactly how AutoAttach shipped a dialog that rendered blank with no
 * explanation.
 *
 * This fails the build if a dialog script reaches for a bare `Zotero`.
 *
 *   node test/check-dialog-scope.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Files loaded into their own window scope, not the main Zotero window.
const DIALOG_SCRIPTS = ["chrome/content/results.js"];

let failed = false;

for (const rel of DIALOG_SCRIPTS) {
	const src = fs.readFileSync(path.join(root, rel), "utf8");
	src.split("\n").forEach((line, i) => {
		const code = line.replace(/\/\/.*$/, "");
		// Allowed: Z.debug(...) via the injected reference, or the word inside
		// a string or a property name such as `Zotero,` in an object literal.
		if (/(^|[^.\w"'])Zotero\s*\./.test(code)) {
			console.error(`${rel}:${i + 1}  bare Zotero reference in a dialog `
				+ `scope\n    ${line.trim()}`);
			failed = true;
		}
	});
}

if (failed) {
	console.error("\nPass Zotero in through the dialog's arguments instead, or "
		+ "resolve it via the @zotero.org/Zotero;1 service.");
	process.exit(1);
}
console.log(`dialog scope check: ${DIALOG_SCRIPTS.length} file(s) clean`);
