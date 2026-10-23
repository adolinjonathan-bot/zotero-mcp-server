#!/usr/bin/env node
/*
 * Abstracts against the publishers.
 *
 *   node test/verify-authority.mjs [--verbose] [--live]
 *
 * The hazard here is the opposite of the offline check's. There, the risk was
 * missing a real conflict; here it is inventing one. Crossref, Europe PMC and
 * OpenAlex all serve the same publisher-deposited text in three different
 * markups, so a comparison that does not normalise first reports every item in
 * the library as divergent — and a user who sees a hundred false alarms stops
 * reading the list.
 *
 * All three renderings below are real, taken from the live APIs for
 * 10.1186/s12978-022-01332-x.
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verbose = process.argv.includes("--verbose");
const live = process.argv.includes("--live");

const sandbox = {
	Zotero: {
		Prefs: { get: () => undefined, set: () => {} },
		debug: () => {}, logError: () => {},
		HTTP: { request: async () => ({ response: {} }) },
	},
	PathUtils: { filename: p => p.split(/[\\/]/).pop() },
	Services: { prompt: { alert: () => {} } },
	console,
};
vm.createContext(sandbox);
for (const f of ["chrome/content/autoattach.js", "chrome/content/language.js",
	"chrome/content/verify.js", "chrome/content/authority.js"]) {
	vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
}
const A = sandbox.Zotero.AutoAttach.Authority;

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

const TITLE = "Coverage and determinants of modern contraceptive use in "
	+ "sub-Saharan Africa: further analysis of demographic and health surveys";

const BODY = "The use of modern contraceptives (MC) in most African countries "
	+ "has been low despite the high fertility rate and unmet need for family "
	+ "planning. This study sought to determine the coverage and determinants "
	+ "of modern contraceptive use among women of reproductive age (15-49 "
	+ "years) in sub-Saharan Africa (SSA). Data for the study were obtained "
	+ "from the Demographic and Health Surveys of twenty-nine countries.";

/* The same deposited text, as each source actually serves it. */
const AS_CROSSREF = "<jats:title>Abstract</jats:title><jats:sec><jats:title>"
	+ "Background</jats:title><jats:p>" + BODY + "</jats:p></jats:sec>";
const AS_EUROPEPMC = "<h4>Background</h4>" + BODY;
const AS_OPENALEX = "BACKGROUND: " + BODY;

const auth = (over = {}) => Object.assign({
	abstract: AS_CROSSREF, title: TITLE, year: 2022, source: "Crossref",
}, over);

const inspect = (over = {}) => A.inspect(Object.assign({
	title: TITLE, abstract: AS_OPENALEX, auth: auth(),
}, over));

// --- the false-alarm hazard ------------------------------------------------

check("the same abstract in JATS and in OpenAlex's rendering is not a difference",
	inspect().length, 0);
/*
 * The wording agrees, but the item is storing raw HTML. That is a real defect
 * worth reporting - just not a divergence.
 */
const stored = inspect({ abstract: AS_EUROPEPMC, auth: auth({ abstract: AS_CROSSREF }) });
check("markup stored in the item is reported as dirty, not as a difference",
	stored.map(f => f.kind), ["authority-dirty"]);
check("and the proposed value keeps the publisher's wording",
	stored[0].value.startsWith("Background: The use of modern contraceptives"), true);
check("nor plain text against JATS",
	inspect({ abstract: BODY }).length, 0);
check("a clean item against a clean record produces nothing at all",
	inspect({ abstract: BODY, auth: auth({ abstract: BODY }) }).length, 0);

// --- the safe fix ----------------------------------------------------------

const cut = BODY.slice(0, 210);
const trunc = inspect({ abstract: cut });
check("an abstract that is the opening of the deposited one is a truncation",
	trunc.map(f => f.kind), ["authority-truncated"]);
check("and is offered pre-ticked, because replacing it cannot lose anything",
	[trunc[0].needsLook, trunc[0].readOnly], [undefined, undefined]);
check("and carries a 1.00 confidence score rather than raw length ratio",
	trunc[0].score, 1);
check("and proposes the full deposited text",
	trunc[0].value.startsWith("Background: The use of modern contraceptives"), true);

check("a cut landing mid-word is still recognised as a prefix",
	inspect({ abstract: BODY.slice(0, 187) }).map(f => f.kind),
	["authority-truncated"]);

check("a missing abstract is filled from the record",
	inspect({ abstract: "" }).map(f => f.kind), ["authority-missing"]);

// --- offered, but not pre-ticked ------------------------------------------

const REWRITTEN = "This study examined how often women of reproductive age in "
	+ "sub-Saharan Africa use modern contraceptives, and which factors predict "
	+ "that use, drawing on Demographic and Health Survey data from twenty-nine "
	+ "countries across the region during the study period.";
const div = inspect({ abstract: REWRITTEN });
check("a differently worded abstract that is not a truncation is divergent",
	div.map(f => f.kind), ["authority-divergent"]);
check("and is never pre-ticked — the deposited copy is not automatically better",
	div[0].needsLook, true);

// --- reported only ---------------------------------------------------------

const conflict = inspect({
	abstract: "We present a randomised trial of a corrosion-resistant alloy "
		+ "coating for offshore turbine foundations, measuring pitting depth "
		+ "across eighteen months of North Sea immersion trials.",
});
check("an abstract from another paper is a conflict", conflict.map(f => f.kind),
	["authority-conflict"]);
check("and is reported, never repaired", conflict[0].readOnly, true);

/*
 * The check that audits the DOI fetcher. If the registered title bears no
 * relation to the item's, the DOI is the thing that is wrong — and dois.js
 * cannot detect that about its own output.
 */
const wrongDOI = inspect({
	auth: auth({ title: "Coral reef recovery in the western Indian Ocean" }),
});
check("a title unrelated to the registered one points at a wrong DOI",
	wrongDOI.map(f => f.kind), ["authority-title"]);
check("and is reported, never repaired", wrongDOI[0].readOnly, true);
check("and suppresses the abstract comparison, which would be meaningless",
	wrongDOI.length, 1);

check("no abstract on either side is recorded rather than passed over",
	inspect({ abstract: "", auth: auth({ abstract: "" }) }).map(f => f.kind),
	["authority-none"]);
check("no record at all yields nothing to say", inspect({ auth: null }).length, 0);

// --- OpenAlex's inverted index --------------------------------------------

check("an inverted index is put back in order",
	A.reconstruct({ "The": [0, 4], "use": [1], "of": [2], "modern": [3], "study": [5] }),
	"The use of modern The study");
check("a damaged index with gaps does not render undefined",
	A.reconstruct({ "alpha": [0], "gamma": [2] }), "alpha gamma");
check("an absent index is an empty string", A.reconstruct(null), "");
check("an empty index is an empty string", A.reconstruct({}), "");

// --- live ------------------------------------------------------------------

if (live) {
	console.log("\n--- live sources ---");
	const doi = "10.1186/s12978-022-01332-x";

	const oa = await (await fetch("https://api.openalex.org/works?filter=doi:"
		+ doi + "&select=doi,title,abstract_inverted_index")).json();
	const oaAbs = A.reconstruct((oa.results || [{}])[0].abstract_inverted_index);
	check("OpenAlex still returns a reconstructable abstract", oaAbs.length > 200, true);

	const cr = await (await fetch("https://api.crossref.org/works/" + doi)).json();
	const crAbs = ((cr.message || {}).abstract) || "";
	check("Crossref still returns a JATS abstract", /<jats:/.test(crAbs), true);

	const ep = await (await fetch("https://www.ebi.ac.uk/europepmc/webservices/rest/"
		+ 'search?query=' + encodeURIComponent('DOI:"' + doi + '"')
		+ "&resultType=core&format=json&pageSize=1")).json();
	const epAbs = (((ep.resultList || {}).result || [{}])[0].abstractText) || "";
	check("Europe PMC still returns an abstract", epAbs.length > 200, true);

	/*
	 * The whole design rests on this: three sources, three markups, one text.
	 * If they ever stop agreeing after normalisation, the thresholds are wrong.
	 */
	const V = sandbox.Zotero.AutoAttach.Verify;
	const pairs = [["OpenAlex/Crossref", oaAbs, crAbs],
		["OpenAlex/Europe PMC", oaAbs, epAbs],
		["Crossref/Europe PMC", crAbs, epAbs]];
	for (const [name, a, b] of pairs) {
		const sim = A.dice(V.clean(a).text, V.clean(b).text);
		if (verbose) console.log(`        ${name}: ${sim.toFixed(3)}`);
		check(`${name} agree once normalised`, sim >= A.SAME_AT, true);
	}
}

console.log(`\n${failures ? "FAILED" : "passed"}: authority (${failures} failure(s))`);
process.exitCode = failures ? 1 : 0;
