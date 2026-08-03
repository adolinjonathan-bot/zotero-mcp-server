#!/usr/bin/env node
/*
 * Language identification, and the Verify findings built on it.
 *
 *   node test/verify-language.mjs [--verbose]
 *
 * The cases that matter are not the easy ones. A French national report with an
 * English abstract has to come back French-and-mixed, not English; a page of
 * numbers has to come back as nothing rather than as a guess; and an item whose
 * language reads "English" must not be reported as disagreeing with a detected
 * "en".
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
for (const f of ["chrome/content/autoattach.js", "chrome/content/language.js",
	"chrome/content/verify.js"]) {
	vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
}
const L = sandbox.Zotero.AutoAttach.Language;
const V = sandbox.Zotero.AutoAttach.Verify;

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

// --- sample prose ----------------------------------------------------------

const EN = `The use of modern contraceptives in most African countries has been
low despite the high fertility rate and the unmet need for family planning. This
study sought to determine the coverage and determinants of modern contraceptive
use among women of reproductive age in the region, and to identify the factors
that are associated with uptake at both the individual and the community level.

Data were obtained from the Demographic and Health Surveys of twenty-nine
countries, and a multilevel logistic regression model was fitted to the pooled
sample. The results indicate that education, wealth and exposure to media are
all associated with higher use, while distance from a health facility and the
attitudes of partners are associated with lower use.`;

const FR = `L'utilisation des méthodes contraceptives modernes dans la plupart des
pays africains reste faible malgré un taux de fécondité élevé et des besoins non
satisfaits en matière de planification familiale. Cette étude visait à déterminer
la couverture et les déterminants de l'utilisation de la contraception moderne
chez les femmes en âge de procréer.

Les données proviennent des enquêtes démographiques et de santé de vingt-neuf
pays, et un modèle de régression logistique multiniveau a été ajusté sur
l'échantillon groupé. Les résultats montrent que le niveau d'instruction, le
niveau de vie et l'exposition aux médias sont associés à une utilisation plus
élevée, tandis que l'éloignement d'un centre de santé est associé à une
utilisation plus faible.`;

const PT = `A utilização de métodos contraceptivos modernos na maioria dos países
africanos permanece baixa, apesar da elevada taxa de fecundidade e das
necessidades não satisfeitas em matéria de planeamento familiar. Este estudo
procurou determinar a cobertura e os determinantes da utilização de
contracepção moderna entre as mulheres em idade reprodutiva.

Os dados foram obtidos a partir dos inquéritos demográficos e de saúde de vinte
e nove países, e um modelo de regressão logística foi ajustado à amostra. Os
resultados indicam que a educação e o nível de vida estão associados a uma
maior utilização dos serviços de saúde reprodutiva no país.`;

const ES = `La utilización de métodos anticonceptivos modernos en la mayoría de
los países africanos sigue siendo baja, a pesar de la elevada tasa de fecundidad
y de las necesidades no satisfechas en materia de planificación familiar. Este
estudio buscó determinar la cobertura y los determinantes del uso de
anticonceptivos modernos entre las mujeres en edad reproductiva.

Los datos fueron obtenidos de las encuestas demográficas y de salud de
veintinueve países, y se ajustó un modelo de regresión logística a la muestra.
Los resultados indican que la educación y el nivel de riqueza están asociados
con un mayor uso de los servicios.`;

// --- straight classification ----------------------------------------------

check("English prose", L.detect(EN).code, "en");
check("French prose", L.detect(FR).code, "fr");
check("Portuguese prose", L.detect(PT).code, "pt");
check("Spanish prose, which is the hardest to tell from Portuguese",
	L.detect(ES).code, "es");
check("Portuguese is not mistaken for Spanish", L.detect(PT).code !== "es", true);

// --- the case this was built for ------------------------------------------

/*
 * A francophone national report with an English abstract on the front. Routine
 * across West Africa, and the reason a single verdict over the whole text would
 * answer the wrong question.
 */
const MIXED = EN + "\n\n" + FR + "\n\n" + FR;
const mixed = L.detect(MIXED);
check("a French report with an English abstract is French, not English",
	mixed.code, "fr");
check("and is flagged as mixed", mixed.mixed, true);
check("with English named as the other language",
	mixed.others.map(o => o.code), ["en"]);

const pure = L.detect(FR + "\n\n" + FR);
check("a document in one language is not flagged as mixed", pure.mixed, false);

/*
 * A short quotation in another language is not a second language. Only the
 * abstract-sized minority should trip the flag.
 */
const QUOTED = FR + "\n\n" + FR + "\n\n" + FR + "\n\nThe authors note that this "
	+ "is a summary of the findings and that the full report is available.";
check("a passing quotation does not make a document mixed",
	L.detect(QUOTED).mixed, false);

// --- refusing to guess -----------------------------------------------------

check("a page of numbers yields no verdict rather than a guess",
	L.detect("12.4 18.9 22.1 7.3\n\n45 67 89 101 112 134\n\n2019 2020 2021 2022").code, "");
check("a couple of words yields no verdict", L.detect("Table 3").code, "");
check("an empty document yields no verdict", L.detect("").code, "");

// --- existing values are understood ---------------------------------------

for (const [given, want] of [
	["en", "en"], ["EN", "en"], ["English", "en"], ["english", "en"],
	["en-GB", "en"], ["en_US", "en"], ["eng", "en"],
	["fr", "fr"], ["French", "fr"], ["français", "fr"], ["fre", "fr"],
	["pt-BR", "pt"], ["Portuguese", "pt"], ["por", "pt"],
	["Spanish", "es"], ["español", "es"], ["spa", "es"],
	["", ""], ["Klingon", ""],
]) {
	check(`"${given}" normalises to "${want}"`, L.normalise(given), want);
}

// --- the findings ----------------------------------------------------------

const findings = (opts) => V.inspectLanguage(Object.assign({
	language: "", pdfText: FR + "\n\n" + FR, hasPdf: true, pdfLang: "",
}, opts));

check("an empty language field is filled from the document",
	findings().map(f => [f.kind, f.value]), [["language-missing", "fr"]]);

check("a spelled-out language that agrees produces nothing",
	findings({ language: "French" }).length, 0);
check("an ISO code that agrees produces nothing",
	findings({ language: "fr-FR" }).length, 0);

const wrong = findings({ language: "English" });
check("a disagreement is reported", wrong.map(f => f.kind), ["language-mismatch"]);
check("and is fixable but never pre-ticked, because either side could be wrong",
	[wrong[0].needsLook, wrong[0].readOnly, wrong[0].value], [true, undefined, "fr"]);

check("a mixed document also yields a report-only finding",
	findings({ pdfText: MIXED, language: "fr" }).map(f => [f.kind, !!f.readOnly]),
	[["language-mixed", true]]);

check("no PDF means no language finding at all",
	findings({ hasPdf: false, pdfText: "" }).length, 0);
check("a scanned PDF with no text layer yields no language finding",
	findings({ pdfText: "   \n  \n " }).length, 0);

// --- the de-hyphenation fix that replaced font-size title detection --------

const AA = sandbox.Zotero.AutoAttach;
check("a word broken across a line is rejoined, so a hyphenated title is still "
	+ "found in the body text",
	AA.norm("modern contra-\nception coverage").includes("contraception"), true);
check("a real compound on one line keeps its hyphen as a word break",
	AA.norm("cost-effective care"), "cost effective care");
check("a soft hyphen is removed", AA.norm("contra­ception"), "contraception");

console.log(`\n${failures ? "FAILED" : "passed"}: language (${failures} failure(s))`);
process.exitCode = failures ? 1 : 0;
