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

/*
 * XUL widgets render as nothing at all - no text, no border, no box - when
 * their bindings do not resolve, and raise no error doing it, which is how
 * AutoAttach also shipped a review dialog that came up uniformly blank. Zotero
 * builds its own current dialogs (citationDialog.xhtml) out of plain HTML.
 */
const XUL_WIDGETS = [
	"window", "vbox", "hbox", "description", "groupbox", "menulist",
	"listbox", "richlistbox", "toolbarbutton", "textbox",
];

for (const rel of ["chrome/content/results.xhtml"]) {
	// Comments in these files explain which XUL widgets were removed and why,
	// so they have to come out before the markup is searched for those names.
	const src = fs.readFileSync(path.join(root, rel), "utf8")
		.replace(/<!--[\s\S]*?-->/g, "");

	for (const tag of XUL_WIDGETS) {
		if (new RegExp(`<${tag}[\\s/>]`).test(src)) {
			console.error(`${rel}  <${tag}> is a XUL widget; it renders as `
				+ `nothing if its binding does not resolve`);
			failed = true;
		}
	}

	// A XUL button takes its caption from label=""; an HTML button ignores it.
	if (/<button[^>]*\slabel=/.test(src)) {
		console.error(`${rel}  <button label="..."> is XUL - an HTML button `
			+ `takes its caption from its text content`);
		failed = true;
	}
}

if (failed) {
	console.error("\nPass Zotero in through the dialog's arguments instead, or "
		+ "resolve it via the @zotero.org/Zotero;1 service. Build dialog markup "
		+ "out of HTML rather than XUL.");
	process.exit(1);
}
console.log(`dialog scope check: ${DIALOG_SCRIPTS.length} script(s) clean, `
	+ `markup is HTML`);
