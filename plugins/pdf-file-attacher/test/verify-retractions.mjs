#!/usr/bin/env node
/*
 * Retraction screening, against a stubbed OpenAlex.
 *
 *   node test/verify-retractions.mjs [--verbose] [--live]
 *
 * --live also runs one real request against OpenAlex, to catch the API
 * changing shape underneath us. Off by default so CI stays offline and
 * deterministic.
 *
 * The property worth pinning is the accounting: an item that could not be
 * checked must never be counted as sound. A screening pass that quietly drops
 * the items without a DOI reads as a clean bill of health, which is the one
 * failure mode that would actually mislead a reviewer.
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verbose = process.argv.includes("--verbose");
const live = process.argv.includes("--live");

// --- stubs -----------------------------------------------------------------

const requested = [];
const OPENALEX = {
	"10.1016/s0140-6736(97)11096-0": { is_retracted: true, title: "Ileal-lymphoid…" },
	"10.1186/s12978-022-01332-x": { is_retracted: false, title: "Coverage…" },
	"10.1111/already-tagged": { is_retracted: true, title: "Already flagged" },
};

const sandbox = {
	Zotero: {
		Prefs: { get: () => undefined, set: () => {} },
		debug: () => {}, logError: () => {},
		DataDirectory: { dir: "/data" },
		HTTP: {
			request: async (method, url) => {
				requested.push(url);
				const filter = decodeURIComponent(
					(url.match(/filter=doi:([^&]+)/) || [])[1] || "");
				const results = filter.split("|")
					.map(d => d.toLowerCase())
					.filter(d => OPENALEX[d])
					.map(d => Object.assign({ doi: "https://doi.org/" + d }, OPENALEX[d]));
				return { response: { results, meta: { count: results.length } } };
			},
		},
	},
	PathUtils: { filename: p => p, join: (...a) => a.join("/") },
	IOUtils: { makeDirectory: async () => {}, writeUTF8: async () => {} },
	Services: { prompt: { alert: () => {} } },
	console,
};
vm.createContext(sandbox);
for (const f of ["chrome/content/autoattach.js", "chrome/content/retractions.js"]) {
	vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
}
const R = sandbox.Zotero.AutoAttach.Retractions;

let failures = 0;
const check = (name, got, want) => {
	if (JSON.stringify(got) === JSON.stringify(want)) {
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

// --- DOIs that must not be sent -------------------------------------------

check("an ordinary DOI is usable", R.usable("10.1186/s12978-022-01332-x"), true);
check("a DOI with parentheses is usable, and they are common in Lancet DOIs",
	R.usable("10.1016/s0140-6736(97)11096-0"), true);
check("a DOI containing the OR separator is refused, because it would silently "
	+ "change what the rest of the batch means",
	R.usable("10.1/a|b"), false);
check("a DOI containing a comma is refused", R.usable("10.1/a,b"), false);
check("a DOI containing a space is refused", R.usable("10.1/a b"), false);
check("an empty DOI is refused", R.usable(""), false);

// --- lookup round trip -----------------------------------------------------

const { found, requests } = await R.lookup([
	"10.1016/s0140-6736(97)11096-0",
	"10.1186/s12978-022-01332-x",
	"10.9999/not-in-openalex",
]);

check("one request covers a batch under the ceiling", requests, 1);
check("a retracted DOI comes back flagged",
	found.get("10.1016/s0140-6736(97)11096-0").is_retracted, true);
check("a sound DOI comes back unflagged",
	found.get("10.1186/s12978-022-01332-x").is_retracted, false);
check("a DOI OpenAlex does not know is simply absent, not an error",
	found.has("10.9999/not-in-openalex"), false);
check("the https://doi.org/ prefix is stripped when matching back, or every "
	+ "result would look unknown",
	[...found.keys()].every(k => !k.includes("doi.org")), true);

// --- batching --------------------------------------------------------------

requested.length = 0;
const many = Array.from({ length: 120 }, (_, i) => `10.5555/paper${i}`);
const big = await R.lookup(many);
check("120 DOIs go out in three requests, not 120", big.requests, 3);
check("no request exceeds the documented ceiling",
	requested.every(u => (decodeURIComponent(u.match(/filter=doi:([^&]+)/)[1])
		.split("|").length) <= R.BATCH), true);

// --- politeness ------------------------------------------------------------

check("no mailto is sent when no address is configured",
	requested[0].includes("mailto="), false);

sandbox.Zotero.Prefs.get = k =>
	k.endsWith("contactEmail") ? "someone@example.org" : undefined;
requested.length = 0;
await R.lookup(["10.1186/s12978-022-01332-x"]);
check("a configured address is sent as mailto",
	requested[0].includes("mailto=someone%40example.org"), true);

sandbox.Zotero.Prefs.get = k =>
	k.endsWith("contactEmail") ? "not an email" : undefined;
requested.length = 0;
await R.lookup(["10.1186/s12978-022-01332-x"]);
check("a malformed address is not sent rather than sent broken",
	requested[0].includes("mailto="), false);

// --- the accounting property ----------------------------------------------

/*
 * Mirrors what run() does when it sorts items into buckets. The numbers have to
 * add up to the selection: anything that falls out of the arithmetic is an item
 * silently presumed sound.
 */
const selection = [
	{ doi: "10.1016/s0140-6736(97)11096-0" },   // retracted
	{ doi: "10.1186/s12978-022-01332-x" },      // clean
	{ doi: "10.9999/not-in-openalex" },         // unknown
	{ doi: "" },                                // no DOI
	{ doi: "10.1/a|b" },                        // unusable
];
const checkable = selection.filter(s => s.doi && R.usable(s.doi));
const res = await R.lookup(checkable.map(s => s.doi));
let retracted = 0, clean = 0, unknown = 0;
for (const s of checkable) {
	const w = res.found.get(s.doi);
	if (!w) unknown++;
	else if (w.is_retracted) retracted++;
	else clean++;
}
const unverifiable = unknown + (selection.length - checkable.length);

check("one retracted", retracted, 1);
check("one clean", clean, 1);
check("three could not be verified — unknown, missing DOI, unusable DOI",
	unverifiable, 3);
check("every selected item is accounted for exactly once",
	retracted + clean + unverifiable, selection.length);
check("an item that could not be checked is never counted as clean",
	clean < selection.length - retracted, true);

// --- optional: the real API ------------------------------------------------

if (live) {
	console.log("\n--- live OpenAlex ---");
	const realURL = "https://api.openalex.org/works?filter=doi:"
		+ "10.1016/S0140-6736(97)11096-0&select=doi,is_retracted";
	const res = await fetch(realURL);
	const body = await res.json();
	const w = (body.results || [])[0];
	check("the live API still returns is_retracted as a boolean",
		typeof (w || {}).is_retracted, "boolean");
	check("the known retracted paper is still flagged", (w || {}).is_retracted, true);
	check("the live API still returns doi as a doi.org URL",
		/^https?:\/\/doi\.org\//.test((w || {}).doi || ""), true);
}

console.log(`\n${failures ? "FAILED" : "passed"}: retractions (${failures} failure(s))`);

/*
 * exitCode rather than exit(). Calling process.exit() while fetch's keep-alive
 * socket is still closing trips a libuv assertion on Windows and reports 127 -
 * a crash exit code for a run where every check passed. Letting Node drain
 * costs a second or two on --live and nothing at all offline.
 */
process.exitCode = failures ? 1 : 0;
