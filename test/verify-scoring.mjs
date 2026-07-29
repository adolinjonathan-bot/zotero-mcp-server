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
const fixturesPath = process.argv[2];
const referencePath = process.argv[3];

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

if (!referencePath) process.exit(0);

// --- compare against the reference plan ------------------------------------
const ref = JSON.parse(fs.readFileSync(referencePath, "utf8"));
const refPairs = new Map(ref.matched.map(m => [m.filename, m.itemKey]));
const gotPairs = new Map(plan.map(m => [m.filename, m.itemKey]));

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
const extra = [...gotPairs.keys()].filter(f => !refPairs.has(f)).length;

console.log(`\nagainst reference (${refPairs.size} pairs):`);
console.log(`  agree      ${agree}`);
console.log(`  different  ${disagree}`);
console.log(`  missing    ${missing}`);
console.log(`  extra      ${extra}   (new pairs the reference did not have)`);
if (problems.length) console.log("\n" + problems.slice(0, 20).join("\n"));

process.exit(disagree + missing === 0 ? 0 : 1);
