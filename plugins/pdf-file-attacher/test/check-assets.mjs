#!/usr/bin/env node
/*
 * Guards the icon assets against the failure that produced 0.2.2's blank
 * dialog: chrome resources that resolve to nothing, silently, with no error
 * anywhere. A menu icon fails the same way - the menuitem simply renders
 * without one, and nothing in the log says why.
 *
 * Two things are checked:
 *
 *   1. Every chrome:// asset referenced from JS or markup actually exists.
 *   2. No SVG loaded through a XUL `image` attribute uses a CSS system colour.
 *      Those SVGs have no document to resolve against, so `fill="Canvas"`
 *      is not a theme-aware background - it is an invalid value that paints
 *      black.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const contentDir = path.join(root, "chrome/content");
const problems = [];

// --- 1. referenced chrome:// assets exist ----------------------------------

const sources = [
	...fs.readdirSync(contentDir)
		.filter(f => /\.(js|xhtml|css)$/.test(f))
		.map(f => path.join(contentDir, f)),
	path.join(root, "bootstrap.js"),
];

const referenced = new Set();
for (const file of sources) {
	const text = fs.readFileSync(file, "utf8");
	for (const m of text.matchAll(/chrome:\/\/autoattach\/content\/([\w.-]+)/g)) {
		referenced.add(m[1]);
		if (!fs.existsSync(path.join(contentDir, m[1]))) {
			problems.push(`missing asset ${m[1]}, referenced from ${path.basename(file)}`);
		}
	}
}

// manifest.json points at icons by relative path, not chrome://
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
for (const rel of Object.values(manifest.icons || {})) {
	if (!fs.existsSync(path.join(root, rel))) {
		problems.push(`missing asset ${rel}, referenced from manifest.json`);
	}
	referenced.add(path.basename(rel));
}

// --- 2. no system colours in menu icons ------------------------------------

const SYSTEM_COLOURS = /\b(?:fill|stroke)\s*=\s*"(Canvas|CanvasText|Field|FieldText|ButtonFace|ButtonText|AccentColor|AccentColorText|LinkText|Highlight|HighlightText)"/;

for (const f of fs.readdirSync(contentDir).filter(f => f.endsWith(".svg"))) {
	const text = fs.readFileSync(path.join(contentDir, f), "utf8");
	const m = text.match(SYSTEM_COLOURS);
	if (m) {
		problems.push(`${f} uses the system colour ${m[1]} — an SVG loaded as an `
			+ `image has no document to resolve it against and will paint black`);
	}
	if (!text.trim().startsWith("<svg") || !text.trim().endsWith("</svg>")) {
		problems.push(`${f} is not a well-formed standalone SVG document`);
	}
}

// --- report ----------------------------------------------------------------

const orphans = fs.readdirSync(contentDir)
	.filter(f => f.endsWith(".svg") && !referenced.has(f));

if (problems.length) {
	console.error("asset check FAILED:");
	for (const p of problems) console.error("  " + p);
	process.exit(1);
}

console.log(`asset check: ${referenced.size} referenced asset(s) present, `
	+ `${fs.readdirSync(contentDir).filter(f => f.endsWith(".svg")).length} SVG(s) clean`);
if (orphans.length) {
	// Not a failure - an icon can be shipped ahead of the command that uses it -
	// but worth saying, since dead assets are how icon sets rot.
	console.log("  unreferenced: " + orphans.join(", "));
}
