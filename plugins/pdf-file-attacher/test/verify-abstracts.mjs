#!/usr/bin/env node
/*
 * Loads verify.js outside Zotero and runs its pure half - cleaning, truncation
 * detection, abstract extraction and the conflict test - over cases that each
 * pin one behaviour.
 *
 *   node test/verify-abstracts.mjs [--verbose]
 *
 * Every case declares the finding kinds it must produce and, where the fix is
 * deterministic, the exact text it must produce. A case that expects no
 * findings is as much a test as one that expects several: the cost of this
 * check is measured in how often it cries wolf.
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verbose = process.argv.includes("--verbose");

const sandbox = {
	Zotero: { Prefs: { get: () => undefined, set: () => {} }, debug: () => {}, logError: () => {} },
	PathUtils: { filename: p => p.split(/[\\/]/).pop() },
	console,
};
vm.createContext(sandbox);
for (const f of ["chrome/content/autoattach.js", "chrome/content/verify.js"]) {
	vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
}
const V = sandbox.Zotero.AutoAttach.Verify;

// --- a real-ish document to check against ----------------------------------

const PDF = `Reproductive Health Reports
Volume 14, 2022

Coverage and determinants of modern contraceptive use in sub-Saharan Africa

Adjei, K. and Mensah, P.

Abstract

The use of modern contraceptives in most African countries has been low despite
the high fertility rate and unmet need for family planning. This study sought to
determine the coverage and determinants of modern contraceptive use among women
of reproductive age in sub-Saharan Africa. Data were obtained from the
Demographic and Health Surveys of twenty-nine countries, and multilevel logistic
regression was used to identify factors associated with uptake across both
individual and community levels of the sampled population.

Keywords: contraception, family planning, sub-Saharan Africa

1. Introduction

Family planning programmes across the region have expanded considerably.`;

const TITLE = "Coverage and determinants of modern contraceptive use in sub-Saharan Africa";
const FULL_ABSTRACT = V.fromPdf(PDF);

const cases = [
	{
		name: "clean item produces no findings",
		in: { title: TITLE, abstract: FULL_ABSTRACT, pdfText: PDF, hasPdf: true },
		kinds: [],
	},
	{
		name: "missing abstract is recovered from the PDF",
		in: { title: TITLE, abstract: "", pdfText: PDF, hasPdf: true },
		kinds: ["missing"],
		value: FULL_ABSTRACT,
	},
	{
		name: "missing abstract with no PDF is reported, not invented",
		in: { title: TITLE, abstract: "", pdfText: "", hasPdf: false },
		kinds: ["missing-nosource"],
		readOnly: true,
	},
	{
		name: "truncated abstract that prefixes the document is completed",
		in: {
			title: TITLE,
			abstract: FULL_ABSTRACT.slice(0, 240),
			pdfText: PDF,
			hasPdf: true,
		},
		kinds: ["truncated"],
		value: FULL_ABSTRACT,
	},
	{
		name: "abstract that merely looks cut, with no matching source, is only reported",
		in: {
			title: TITLE,
			abstract: "An entirely unrelated opening about soil chemistry and "
				+ "conservation tillage that runs on for long enough to clear the "
				+ "length bar comfortably, yet stops without any terminal punctuation "
				+ "at all, and shares essentially none of its vocabulary with the "
				+ "document it is supposedly describing",
			pdfText: PDF,
			hasPdf: true,
		},
		kinds: ["conflict-abstract", "truncated-nosource"],
		readOnly: true,
	},
	{
		name: "JATS markup and boilerplate are stripped",
		in: {
			title: TITLE,
			abstract: "<jats:title>Background</jats:title><jats:p>The use of modern "
				+ "contraceptives in most African countries has been low despite the "
				+ "high fertility rate and unmet need for family planning.</jats:p> "
				+ "© 2022 Elsevier Ltd. All rights reserved.",
			pdfText: PDF,
			hasPdf: true,
		},
		kinds: ["dirty"],
		valueMatches: /^Background: The use of modern contraceptives.*family planning\.$/s,
	},
	{
		name: "an abstract from another paper is reported, never repaired",
		in: {
			title: TITLE,
			abstract: "We present a randomised trial of a novel corrosion-resistant "
				+ "alloy coating for offshore turbine foundations, measuring pitting "
				+ "depth across eighteen months of North Sea immersion trials.",
			pdfText: PDF,
			hasPdf: true,
		},
		kinds: ["conflict-abstract"],
		readOnly: true,
	},
	{
		name: "a wrong PDF is caught through the title as well",
		in: {
			title: "Corrosion-resistant coatings for offshore turbine foundations",
			abstract: FULL_ABSTRACT,
			pdfText: PDF,
			hasPdf: true,
		},
		kinds: ["conflict-title"],
		readOnly: true,
	},
	{
		name: "title entities and a trailing full stop are tidied",
		in: {
			title: "Malaria &amp; anaemia in children under five.",
			abstract: FULL_ABSTRACT,
			pdfText: "",
			hasPdf: false,
		},
		kinds: ["dirty-title"],
		value: "Malaria & anaemia in children under five",
	},
	{
		name: "a scanned PDF with no text layer never triggers a conflict",
		in: { title: TITLE, abstract: FULL_ABSTRACT, pdfText: "  \n \n ", hasPdf: true },
		kinds: [],
	},
	{
		name: "a title ending in an initial keeps its full stop",
		in: { title: "Health systems research in Ghana: a review by Owusu K.",
			abstract: FULL_ABSTRACT, pdfText: "", hasPdf: false },
		kinds: [],
	},
];

// --- run -------------------------------------------------------------------

let failures = 0;

if (!FULL_ABSTRACT || FULL_ABSTRACT.length < 200) {
	console.error("FAIL  fromPdf() could not read the fixture abstract — "
		+ "every case below depends on it");
	process.exit(1);
}

for (const c of cases) {
	const found = V.inspect(c.in);
	const kinds = found.map(f => f.kind).sort();
	const want = [...c.kinds].sort();
	const problems = [];

	if (kinds.join(",") !== want.join(",")) {
		problems.push(`kinds: wanted [${want}], got [${kinds}]`);
	}
	if (c.readOnly && found.some(f => !f.readOnly)) {
		problems.push("expected every finding to be report-only, but one was fixable");
	}
	if (c.value !== undefined) {
		const fix = found.find(f => f.value !== undefined);
		if (!fix) problems.push("expected a proposed value, got none");
		else if (fix.value !== c.value) {
			problems.push(`value mismatch\n      wanted: ${JSON.stringify(c.value.slice(0, 90))}`
				+ `\n      got:    ${JSON.stringify(String(fix.value).slice(0, 90))}`);
		}
	}
	if (c.valueMatches) {
		const fix = found.find(f => f.value !== undefined);
		if (!fix) problems.push("expected a proposed value, got none");
		else if (!c.valueMatches.test(fix.value)) {
			problems.push(`value did not match ${c.valueMatches}`
				+ `\n      got: ${JSON.stringify(String(fix.value).slice(0, 140))}`);
		}
	}

	if (problems.length) {
		failures++;
		console.error(`FAIL  ${c.name}`);
		for (const p of problems) console.error("      " + p);
	}
	else {
		console.log(`ok    ${c.name}`);
		if (verbose) {
			for (const f of found) {
				console.log(`        ${f.readOnly ? "[report]" : "[fix]   "} `
					+ `${f.kind}: ${f.label}`);
				console.log(`                  ${f.detail}`);
			}
		}
	}
}

console.log(`\n${cases.length - failures}/${cases.length} abstract checks passed`);
process.exit(failures ? 1 : 0);
