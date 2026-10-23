#!/usr/bin/env node
/*
 * CSV writing, checked outside Zotero.
 *
 *   node test/verify-report.mjs [--verbose]
 *
 * Two things here are not cosmetic. Quoting decides whether a title containing
 * a comma silently shifts every later column; the leading apostrophe decides
 * whether a spreadsheet evaluates a field instead of showing it. Bibliographic
 * data contains commas, quotes, line breaks and leading dashes as a matter of
 * course, so both get exercised against real-shaped input.
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verbose = process.argv.includes("--verbose");

const written = new Map();
const sandbox = {
	Zotero: {
		Prefs: { get: () => true, set: () => {} },
		debug: () => {}, logError: () => {},
		DataDirectory: { dir: "/data" },
		File: { reveal: () => {} },
	},
	PathUtils: {
		filename: p => p.split(/[\\/]/).pop(),
		join: (...a) => a.join("/"),
	},
	IOUtils: {
		makeDirectory: async () => {},
		writeUTF8: async (p, s) => { written.set(p, s); },
		getChildren: async () => [],
	},
	Services: { prompt: { alert: () => {} } },
	console,
};
vm.createContext(sandbox);
for (const f of ["chrome/content/autoattach.js", "chrome/content/report.js"]) {
	vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
}
const R = sandbox.Zotero.AutoAttach.Report;

let failures = 0;
const check = (name, got, want) => {
	if (got === want) {
		console.log("ok    " + name);
		if (verbose) console.log("        " + JSON.stringify(got));
	}
	else {
		failures++;
		console.error("FAIL  " + name);
		console.error("      wanted " + JSON.stringify(want));
		console.error("      got    " + JSON.stringify(got));
	}
};

// --- field quoting ---------------------------------------------------------

check("plain text is left alone", R.field("Maternal health"), "Maternal health");
check("a comma forces quoting",
	R.field("Ghana, Nigeria and Kenya"), '"Ghana, Nigeria and Kenya"');
check("internal quotes are doubled",
	R.field('The "unmet need" framing'), '"The ""unmet need"" framing"');
check("a line break forces quoting",
	R.field("Background:\nWe report"), '"Background:\nWe report"');
check("empty and null become empty", R.field(null) + R.field(undefined) + R.field(""), "");
check("numbers survive", R.field(0.93), "0.93");

// --- formula injection -----------------------------------------------------

check("a leading equals is defused",
	R.field("=1+1"), "'=1+1");
check("a leading minus is defused, which subtitles routinely start with",
	R.field("-a study of rural districts"), "'-a study of rural districts");
check("a leading plus is defused", R.field("+44 trial registry"), "'+44 trial registry");
check("a leading at is defused", R.field("@author"), "'@author");
check("a defused field that also needs quoting gets both",
	R.field("=SUM(A1,A2)"), `"'=SUM(A1,A2)"`);
check("an interior equals is not touched",
	R.field("n=1240 participants"), "n=1240 participants");

// --- whole file ------------------------------------------------------------

const p = await R.write("out.csv", ["a", "b"], [
	{ a: "one", b: "two, three" },
	{ a: 'say "hi"', b: "" },
]);
const text = written.get(p);

check("written to the reports folder", p, "/data/autoattach-reports/out.csv");
check("starts with a UTF-8 BOM, or Excel mangles accented names",
	text.charCodeAt(0), 0xFEFF);
check("header and rows, CRLF terminated",
	text.slice(1),
	'a,b\r\none,"two, three"\r\n"say ""hi""",\r\n');

// --- a report that has to survive real data --------------------------------

const csv = written.get(await R.forVerify({
	findings: [
		{
			kind: "conflict-abstract", readOnly: true, score: 0.12,
			itemKey: "ABCD1234", itemAuthor: "Achieng",
			itemTitle: "Contraception, fertility and unmet need: a review",
			label: "Abstract does not match this item's own PDF",
			detail: "only 12% of its words appear in the attached PDF",
		},
		{
			kind: "dirty", field: "abstractNote", score: 1,
			itemKey: "EFGH5678", itemAuthor: "Traore", itemTitle: "-A baseline survey",
			label: "Abstract carries markup", detail: "cleaned",
			value: 'Background: We say "hello"\nand then stop.',
		},
	],
	accepted: [],
}));

const lines = csv.split("\r\n");
check("a report keeps one header line", lines[0].startsWith("﻿decision,finding"), true);
// The decision column is single-word by design, so it never needs quoting and
// stays sortable. If that ever regresses these records stop starting the line.
check("an embedded newline in a value does not become a new record",
	csv.split("\r\n").filter(l => /^(reported|declined|fixed),/.test(l)).length, 2);
check("a title starting with a dash is defused inside a report",
	csv.includes(",'-A baseline survey,"), true);
check("read-only findings are labelled as reported, not as declined",
	/^reported,conflict-abstract/m.test(csv), true);
check("verify report preserves item_key on each row",
	/^reported,conflict-abstract,ABCD1234,/m.test(csv) && /^declined,dirty,EFGH5678,/m.test(csv), true);
check("a fixable finding that was not accepted reads as declined",
	/^declined,dirty,/m.test(csv), true);

// --- the match report accounts for everything, not just the matches --------

/*
 * The reason this report exists. "Sixty-four of 104 items were matched" is only
 * defensible next to an account of the other forty, so every file read and
 * every candidate item has to appear on exactly one line.
 */
const plan = [
	{ fileIndex: 0, filename: "a.pdf", path: "/d/a.pdf", score: 1, margin: 0.8,
		reason: "DOI exact", auto: true, ambiguous: false, rivalTitle: "",
		itemKey: "K1", itemTitle: "First paper", itemAuthor: "Adjei", itemYear: "2021" },
	{ fileIndex: 1, filename: "b.pdf", path: "/d/b.pdf", score: 0.82, margin: 0,
		reason: "title ~81%", auto: false, ambiguous: true, rivalTitle: "Sibling paper",
		itemKey: "K2", itemTitle: "Second paper", itemAuthor: "Osei", itemYear: "2022" },
];
const matchCsv = written.get(await R.forMatch({
	plan,
	accepted: [plan[0]],
	sigs: [
		{ filename: "a.pdf", path: "/d/a.pdf" },
		{ filename: "b.pdf", path: "/d/b.pdf" },
		{ filename: "c.pdf", path: "/d/c.pdf" },
		{ filename: "d.pdf", path: "/d/d.pdf", error: "no extractable text" },
	],
	candidates: [
		{ key: "K1", title: "First paper", firstAuthor: "Adjei", year: "2021", doi: "10.1/a" },
		{ key: "K2", title: "Second paper", firstAuthor: "Osei", year: "2022", doi: "" },
		{ key: "K3", title: "Never matched", firstAuthor: "Silva", year: "2019", doi: "" },
	],
}));

const decisions = matchCsv.split("\r\n").slice(1).filter(Boolean)
	.map(l => l.split(",")[0]);
check("the attached file is recorded as attached",
	decisions.filter(d => d === "attached").length, 1);
check("a row offered but not ticked is recorded as review",
	decisions.filter(d => d === "review").length, 1);
check("a file that scored against nothing is recorded as unmatched",
	decisions.filter(d => d === "unmatched").length, 1);
check("an unreadable file is distinguished from one that simply did not match",
	decisions.filter(d => d === "unreadable").length, 1);
check("every item still lacking a PDF is listed, including the one that was "
	+ "offered and declined",
	decisions.filter(d => d === "still-no-pdf").length, 2);
check("every file read and every item appears exactly once",
	decisions.length, 4 + 2);
check("a close call carries its rival across", matchCsv.includes("Sibling paper"), true);

console.log(`\n${failures ? "FAILED" : "passed"}: CSV report (${failures} failure(s))`);
process.exit(failures ? 1 : 0);
