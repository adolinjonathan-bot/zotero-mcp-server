#!/usr/bin/env node
/*
 * Loads chrome/content/autoattach.js outside Zotero, with the handful of
 * platform globals stubbed, and runs the matcher over a fixture of real PDF
 * text + real library metadata. Compares the result against a reference plan.
 *
 *   node test/verify-scoring.mjs <fixtures.json> [reference-plan.json]
 *
 * fixtures.json : { candidates: [...], sigs: [...] }
 * reference     : the plan.json emitted by the Python prototype, if you have it
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const verbose = process.env.AA_VERBOSE || process.argv.includes("--verbose");
const fixturesPath = args[0];
const referencePath = args[1];

if (!fixturesPath) {
	console.error("usage: node test/verify-scoring.mjs <fixtures.json> [plan.json]");
	process.exit(1);
}

// --- minimal stubs for the platform globals autoattach.js touches ----------
// Defaults come from the shipped prefs.js so this tests what users actually get.
const PREFS = {};
for (const m of fs.readFileSync(path.join(root, "prefs.js"), "utf8")
	.matchAll(/pref\("([^"]+)",\s*(true|false|-?\d+|"[^"]*")\);/g)) {
	PREFS[m[1]] = m[2] === "true" ? true
		: m[2] === "false" ? false
			: m[2].startsWith('"') ? m[2].slice(1, -1)
				: Number(m[2]);
}
const sandbox = {
	Zotero: {
		Prefs: { get: k => PREFS[k], set: () => {} },
		debug: () => {},
		logError: () => {},
	},
	PathUtils: { filename: p => p.split(/[\\/]/).pop() },
	console,
};
vm.createContext(sandbox);
vm.runInContext(
	fs.readFileSync(path.join(root, "chrome/content/autoattach.js"), "utf8"),
	sandbox,
	{ filename: "autoattach.js" });

const AA = sandbox.Zotero.AutoAttach;

// --- run -------------------------------------------------------------------
const fx = JSON.parse(fs.readFileSync(fixturesPath, "utf8"));
const t0 = Date.now();
const plan = AA.buildPlan(fx.sigs, fx.candidates);
const ms = Date.now() - t0;

const auto = plan.filter(r => r.auto);
console.log(`sigs ${fx.sigs.length}  candidates ${fx.candidates.length}`);
console.log(`matched ${plan.length}  (auto ${auto.length})  in ${ms}ms`);

const byReason = {};
for (const r of auto) {
	const k = r.reason.split("(")[0].split("+")[0].trim();
	byReason[k] = (byReason[k] || 0) + 1;
}
console.log("\nevidence used:");
for (const [k, v] of Object.entries(byReason).sort((a, b) => b[1] - a[1])) {
	console.log(`  ${String(v).padStart(4)}  ${k}`);
}

// Per-row detail. A summary count cannot show that a row was matched to the
// *wrong* item, or that a close contest was correctly left unticked, which is
// most of what there is to get wrong.
if (verbose) {
	console.log("\nplan:");
	for (const r of plan) {
		const tick = r.checked ? "[x]" : "[ ]";
		const flag = r.ambiguous ? "  AMBIGUOUS" : "";
		console.log(`  ${tick} ${r.score.toFixed(2)} +${(r.margin ?? 0).toFixed(2)}`
			+ `  ${r.filename}`);
		console.log(`        -> ${r.itemKey}  ${r.itemTitle}`);
		console.log(`        ${r.reason}${flag}`);
		if (r.rivalTitle) console.log(`        rival: ${r.rivalTitle}`);
	}
	const unmatched = fx.sigs
		.filter(s => !plan.some(r => r.filename === s.filename))
		.map(s => s.filename);
	if (unmatched.length) console.log("\nunmatched files:\n  " + unmatched.join("\n  "));
}

if (!referencePath) process.exit(0);

// --- compare against the reference plan ------------------------------------
const ref = JSON.parse(fs.readFileSync(referencePath, "utf8"));
const refPairs = new Map(ref.matched.map(m => [m.filename, m.itemKey]));
const gotPairs = new Map(plan.map(m => [m.filename, m.itemKey]));
const gotRows = new Map(plan.map(m => [m.filename, m]));

let agree = 0, disagree = 0, missing = 0;
const problems = [];
for (const [file, key] of refPairs) {
	const got = gotPairs.get(file);
	if (got === key) agree++;
	else if (!got) { missing++; problems.push(`  MISSING   ${file}`); }
	else {
		disagree++;
		problems.push(`  DIFFERENT ${file}\n            ref ${key}  got ${got}`);
	}
}

/*
 * Whether a row arrives pre-ticked is a separate assertion from which item it
 * points at, and it is the one the margin rule governs. A reference entry that
 * declares `checked` pins that too - without this, "offered but not ticked"
 * would be a comment rather than a test.
 */
let tickWrong = 0;
for (const m of ref.matched) {
	if (typeof m.checked !== "boolean") continue;
	const row = gotRows.get(m.filename);
	if (!row || row.itemKey !== m.itemKey) continue;
	if (!!row.checked !== m.checked) {
		tickWrong++;
		problems.push(`  TICK      ${m.filename}\n`
			+ `            expected checked=${m.checked}, got ${!!row.checked}`
			+ ` (score ${row.score}, margin ${row.margin})`);
	}
}

/* Items that must never be matched to anything - decoys planted in the fixture. */
let decoy = 0;
for (const key of ref.mustNotMatch || []) {
	const hit = plan.find(r => r.itemKey === key);
	if (hit) {
		decoy++;
		problems.push(`  DECOY     ${key} should never match, but took ${hit.filename}`);
	}
}

const extra = [...gotPairs.keys()].filter(f => !refPairs.has(f)).length;

console.log(`\nagainst reference (${refPairs.size} pairs):`);
console.log(`  agree      ${agree}`);
console.log(`  different  ${disagree}`);
console.log(`  missing    ${missing}`);
console.log(`  extra      ${extra}   (new pairs the reference did not have)`);
console.log(`  tick wrong ${tickWrong}`);
console.log(`  decoy hit  ${decoy}`);
if (problems.length) console.log("\n" + problems.slice(0, 20).join("\n"));

// --- targeted checks for DOI conflict guard and optimal assignment swap ----
let unitFailures = 0;
function assert(name, cond, detail = "") {
	if (cond) {
		console.log(`  ok    ${name}`);
	} else {
		unitFailures++;
		console.error(`  FAIL  ${name}${detail ? " -- " + detail : ""}`);
	}
}
console.log("\nadditional matcher invariants:");

// 1. DOI conflict guard: same title, different primary DOIs -> offered unticked with doiConflict set
{
	const conflictPlan = AA.buildPlan(
		[{
			path: "/d/commentary.pdf",
			filename: "commentary.pdf",
			metaTitle: "",
			doi: "10.1000/commentary-99",
			arxiv: "",
			text: "Journal of Health\n2023\nSmith\ndoi:10.1000/commentary-99\nClimate resilience in coastal clinics: a longitudinal cohort study",
		}],
		[{
			id: 1,
			key: "CONF1111",
			title: "Climate resilience in coastal clinics: a longitudinal cohort study",
			doi: "10.1000/original-01",
			url: "",
			extra: "",
			year: "2023",
			firstAuthor: "Smith",
		}]
	);
	assert("DOI conflict row is still surfaced for review", conflictPlan.length === 1);
	assert("DOI conflict row carries doiConflict", conflictPlan[0]?.doiConflict === "10.1000/commentary-99", JSON.stringify(conflictPlan[0]));
	assert("DOI conflict row is never pre-ticked despite 0.99 title score", conflictPlan[0]?.checked === false && conflictPlan[0]?.auto === false && conflictPlan[0]?.ambiguous === true);
}

// 2. Augmenting swap: File A matches X (0.99) and Y (0.92); File B only matches X (0.92).
// Greedy would give X to A and strand B (total 0.99). Optimal gives Y to A and X to B (total 1.84).
{
	const swapPlan = AA.buildPlan(
		[
			{
				path: "/d/fileA.pdf",
				filename: "fileA.pdf",
				metaTitle: "",
				doi: "",
				arxiv: "",
				text: "2022\nMensah\nDigital microfinance adoption among rural women entrepreneurs in northern Ghana\n\nAlso discusses: Agricultural extension services and smallholder yield gaps in eastern Uganda",
			},
			{
				path: "/d/fileB.pdf",
				filename: "fileB.pdf",
				metaTitle: "",
				doi: "",
				arxiv: "",
				text: "Digital microfinance adoption among rural women entrepreneurs in northern Ghana",
			},
		],
		[
			{
				id: 10,
				key: "ITEM_X",
				title: "Digital microfinance adoption among rural women entrepreneurs in northern Ghana",
				doi: "",
				url: "",
				extra: "",
				year: "2022",
				firstAuthor: "Mensah",
			},
			{
				id: 20,
				key: "ITEM_Y",
				title: "Agricultural extension services and smallholder yield gaps in eastern Uganda",
				doi: "",
				url: "",
				extra: "",
				year: "2020",
				firstAuthor: "Okello",
			},
		]
	);
	const byFile = new Map(swapPlan.map(r => [r.filename, r.itemKey]));
	assert("optimal swap matches both files instead of stranding fileB",
		swapPlan.length === 2 && byFile.get("fileA.pdf") === "ITEM_Y" && byFile.get("fileB.pdf") === "ITEM_X",
		JSON.stringify([...byFile.entries()]));
}

process.exit(disagree + missing + tickWrong + decoy + unitFailures === 0 ? 0 : 1);
