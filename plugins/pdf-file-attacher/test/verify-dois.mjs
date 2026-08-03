#!/usr/bin/env node
/*
 * DOI reverse lookup — the acceptance rule.
 *
 *   node test/verify-dois.mjs [--verbose] [--live]
 *
 * Everything here is about refusing. Finding a DOI when the titles match is the
 * easy half; the half that matters is declining the plausible near-miss, because
 * a wrong DOI in a systematic review propagates into the deduplication, the
 * retraction screening and the final reference list, and nothing downstream will
 * ever question it.
 *
 * The centrepiece is a real result from the live Crossref API. Querying for
 * "Coverage and determinants of modern contraceptive use in sub-Saharan Africa"
 * with author Ahinkorah returns, as its top hit at score 49.6:
 *
 *   Predictors of modern contraceptive use among adolescent girls and young
 *   women in sub-Saharan Africa
 *
 * Same author, same region, same year, high relevance score — different paper.
 * Only the title gate catches it, which is why the score is used for ordering
 * and never as evidence.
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
for (const f of ["chrome/content/autoattach.js", "chrome/content/dois.js"]) {
	vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
}
const D = sandbox.Zotero.AutoAttach.DOIs;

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

const ITEM = {
	title: "Coverage and determinants of modern contraceptive use in sub-Saharan Africa",
	firstAuthor: "Ahinkorah",
	year: "2022",
};
const cand = (over = {}) => Object.assign({
	doi: "10.1186/s12978-022-01332-x",
	title: ITEM.title,
	authors: ["Ahinkorah", "Budu", "Seidu"],
	year: 2022,
	container: "Reproductive Health",
	source: "Crossref",
}, over);

// --- the case this rule exists for ----------------------------------------

const NEAR_MISS = cand({
	doi: "10.1186/s40834-020-00138-1",
	title: "Predictors of modern contraceptive use among adolescent girls and "
		+ "young women in sub-Saharan Africa",
	year: 2021,
});
const nm = D.judge(ITEM, NEAR_MISS);
check("Crossref's real top hit — same author, same year, same region, different "
	+ "paper — is rejected", nm.tier, "reject");
check("and is rejected on the title, not on anything else",
	nm.why, "different title");

// --- accepting ------------------------------------------------------------

check("an exact title with author and year confirmed",
	D.judge(ITEM, cand()).tier, "confirmed");
check("a year one out is still confirmed, because online-first and issue dates "
	+ "routinely differ by one",
	D.judge(ITEM, cand({ year: 2021 })).tier, "confirmed");
check("a middle initial in the author list does not break the author check",
	D.judge(ITEM, cand({ authors: ["Ahinkorah BO", "Budu"] })).tier, "confirmed");

// --- downgrading, where a signal is missing rather than wrong -------------

check("an item with no author is probable, not confirmed",
	D.judge({ ...ITEM, firstAuthor: "" }, cand()).tier, "probable");
check("an item with no year is probable, not confirmed",
	D.judge({ ...ITEM, year: "" }, cand()).tier, "probable");
check("a candidate that returns no authors is probable, not confirmed",
	D.judge(ITEM, cand({ authors: [] })).tier, "probable");
check("a title that is close but not identical is only possible",
	D.judge(ITEM, cand({
		title: "Coverage and determinants of modern contraceptive usage across "
			+ "sub-Saharan Africa",
	})).tier, "possible");

// --- rejecting, where a signal actively disagrees -------------------------

check("a year four out is rejected even on an identical title",
	D.judge(ITEM, cand({ year: 2018 })).tier, "reject");
check("a different author list is rejected even on an identical title — a "
	+ "preprint and its published version share a title, the authors tell them apart",
	D.judge(ITEM, cand({ authors: ["Silva", "Nakamura"] })).tier, "reject");
check("a plainly different title is rejected",
	D.judge(ITEM, cand({ title: "Coral reef recovery in the western Indian Ocean" }))
		.tier, "reject");

/*
 * Asymmetry check. Not knowing a thing must never carry the same weight as
 * knowing it and finding it wrong.
 */
check("an unknown year downgrades", D.judge({ ...ITEM, year: "" }, cand()).tier,
	"probable");
check("a wrong year rejects", D.judge(ITEM, cand({ year: 2010 })).tier, "reject");

// --- picking among several -------------------------------------------------

const best = D.best(ITEM, [
	cand({ doi: "10.1/wrong", title: "Something else entirely" }),
	cand({ doi: "10.2/probable", authors: [] }),
	cand({ doi: "10.3/right" }),
]);
check("the strongest surviving candidate wins", best.cand.doi, "10.3/right");
check("and carries its verdict", best.verdict.tier, "confirmed");

check("nothing acceptable yields nothing, rather than the least bad option",
	D.best(ITEM, [
		cand({ title: "Unrelated work on soil chemistry" }),
		cand({ year: 2005 }),
	]), null);

// --- response parsing ------------------------------------------------------

sandbox.Zotero.HTTP.request = async () => ({
	response: {
		message: {
			items: [{
				DOI: "10.1186/S12978-022-01332-X",
				title: ["Coverage and determinants"],
				author: [{ given: "Bright Opoku", family: "Ahinkorah" }],
				issued: { "date-parts": [[2022, 11, 19]] },
				"container-title": ["Reproductive Health"],
				type: "journal-article",
			}],
		},
	},
});
const cr = await D.searchCrossref(ITEM);
check("a Crossref DOI is normalised to lower case",
	cr[0].doi, "10.1186/s12978-022-01332-x");
check("the family name is taken as the surname", cr[0].authors, ["Ahinkorah"]);
check("the year comes out of date-parts", cr[0].year, 2022);

sandbox.Zotero.HTTP.request = async () => ({
	response: {
		results: [{
			doi: "https://doi.org/10.1186/s12978-022-01332-x",
			title: "Coverage and determinants",
			authorships: [{ author: { display_name: "Bright Opoku Ahinkorah" } }],
			publication_year: 2022,
		}],
	},
});
const oa = await D.searchOpenAlex(ITEM);
check("an OpenAlex DOI has its doi.org prefix stripped",
	oa[0].doi, "10.1186/s12978-022-01332-x");
check("a surname is taken from the end of a display name",
	oa[0].authors, ["Ahinkorah"]);

// --- the OpenAlex query, which was silently returning nothing -------------

/*
 * Verified against the live API. `filter=key:value` is parsed on the colon, so
 * a subtitle yields zero results rather than an error — and even with the colon
 * stripped the subtitle words usually prevent a match, because OpenAlex
 * commonly stores only the main title:
 *
 *   "…future of work: The case of Rwanda"  -> 0 results
 *   "…future of work The case of Rwanda"   -> 0 results
 *   "…future of work"                      -> 1 result, the paper
 */
check("a subtitle is dropped, because the filter breaks on the colon and the "
	+ "stored title usually has no subtitle anyway",
	D.searchableTitle("Preparing African youths for the future of work: The case of Rwanda"),
	"Preparing African youths for the future of work");
check("an em-dash subtitle is dropped too",
	D.searchableTitle("Digital labour in Africa — a review of the evidence"),
	"Digital labour in Africa");
check("a comma is removed, since it separates filters",
	D.searchableTitle("Contraception, fertility and unmet need in Ghana"),
	"Contraception fertility and unmet need in Ghana");
check("a pipe is removed, since it separates alternatives",
	D.searchableTitle("Work|life balance among health workers"),
	"Work life balance among health workers");
check("periods inside numbers survive, and are fine for the API",
	D.searchableTitle("Empowering African women through industry 4.0 in the 21st century"),
	"Empowering African women through industry 4.0 in the 21st century");
check("a colon too early to be a subtitle break is not treated as one",
	D.searchableTitle("AI: a review"), "AI a review");
check("an over-long title is capped",
	D.searchableTitle("x".repeat(400)).length, 220);

/*
 * Narrowing the query does not loosen acceptance. The candidate is still judged
 * against the item's FULL title, and titleSimilarity scores containment at
 * 0.97 — so a stored main title clears the bar without the subtitle having to
 * be invented.
 */
check("a stored main title still confirms against the item's full title",
	D.judge({
		title: "Preparing African youths for the future of work: The case of Rwanda",
		firstAuthor: "Dinika", year: "2022",
	}, cand({
		title: "Preparing African youths for the future of work",
		authors: ["Dinika"], year: 2023,
	})).tier, "confirmed");

// --- a failing source is not a negative result ----------------------------

/*
 * The mistake this guards against is the one the retraction command was built
 * to avoid and which had crept back in here: a source erroring on every request
 * looks exactly like a source that looked and found nothing, and the run then
 * reports "no DOI found" for items it never checked.
 */
const counters = () => ({
	requests: 0, errors: 0, sources: new Set(), failures: {}, lastError: "",
});

sandbox.Zotero.HTTP.request = async () => { throw new Error("503 Service Unavailable"); };
let c = counters();
const dead = await D.find(ITEM, c);
check("when nothing answers, no source is recorded as having been asked",
	dead.asked, 0);
check("and both failures are named", dead.failed, ["Crossref", "OpenAlex"]);
check("and the per-source tally is kept, so a systemic failure can be reported "
	+ "once rather than ninety times",
	[c.failures.Crossref, c.failures.OpenAlex], [1, 1]);
check("and the error text is kept for the user to see",
	/503/.test(c.lastError), true);
check("a request that threw is never counted as a request made", c.requests, 0);

let calls = 0;
sandbox.Zotero.HTTP.request = async () => {
	calls++;
	if (calls === 1) return { response: { message: { items: [] } } };
	throw new Error("403 Forbidden");
};
c = counters();
const partial = await D.find(ITEM, c);
check("one source answering is enough to call the item checked", partial.asked, 1);
check("and the source that did not answer is still named",
	partial.failed, ["OpenAlex"]);

// --- entity decoding -------------------------------------------------------

const AA = sandbox.Zotero.AutoAttach;
check("an ampersand entity is decoded, as Crossref returns them inside JSON",
	AA.decodeEntities("2024 ASEE Annual Conference &amp; Exposition Proceedings"),
	"2024 ASEE Annual Conference & Exposition Proceedings");
check("angle brackets and quotes are decoded",
	AA.decodeEntities("&lt;i&gt;Plasmodium&lt;/i&gt; &quot;falciparum&quot;"),
	'<i>Plasmodium</i> "falciparum"');
check("text with no entities is returned untouched",
	AA.decodeEntities("Plain title with & a bare ampersand"),
	"Plain title with & a bare ampersand");
check("an unknown entity is left alone rather than mangled",
	AA.decodeEntities("A &weirdthing; here"), "A &weirdthing; here");

// --- optional: the real APIs ----------------------------------------------

if (live) {
	console.log("\n--- live Crossref ---");
	const url = "https://api.crossref.org/works?query.bibliographic="
		+ encodeURIComponent(ITEM.title)
		+ "&query.author=Ahinkorah&rows=5"
		+ "&select=DOI,title,author,issued,container-title,type";
	const body = await (await fetch(url)).json();
	const items = (body.message || {}).items || [];
	check("the live API still returns message.items", items.length > 0, true);

	const parsed = items.map(w => ({
		doi: sandbox.Zotero.AutoAttach.normDOI(w.DOI || ""),
		title: (w.title || [])[0] || "",
		authors: (w.author || []).map(a => a.family || ""),
		year: (((w.issued || {})["date-parts"] || [])[0] || [])[0] || null,
	})).filter(c => c.doi && c.title);

	const picked = D.best(ITEM, parsed);
	if (verbose) {
		for (const p of parsed) {
			console.log(`        ${D.judge(ITEM, p).tier.padEnd(9)} ${p.title.slice(0, 70)}`);
		}
	}
	// Either it finds the actual paper, or it declines. What it must never do is
	// hand back the high-scoring near-miss.
	check("the live top hit is never accepted just for scoring highest",
		!picked || picked.cand.doi !== "10.1186/s40834-020-00138-1", true);
	if (picked) {
		check("anything accepted from live data has a near-identical title",
			picked.verdict.titleSim >= D.MIN_TITLE, true);
	}
	else {
		console.log("ok    declined every live candidate, which is a valid outcome");
	}
}

console.log(`\n${failures ? "FAILED" : "passed"}: DOI lookup (${failures} failure(s))`);
process.exitCode = failures ? 1 : 0;
