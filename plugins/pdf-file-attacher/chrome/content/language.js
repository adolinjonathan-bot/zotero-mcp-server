/*
 * AutoAttach - language identification.
 *
 * Which language a document is actually written in, from its own text. Offline,
 * no dependencies, no model file: function words are the signal, because they
 * are the most frequent tokens in any prose and they barely overlap between
 * languages.
 *
 * Two things make this worth having rather than a curiosity:
 *
 *   - Language is a standard PRISMA eligibility criterion, and the flow diagram
 *     needs the count excluded for it. Zotero's `language` field is empty or
 *     wrong on most imported items, so that number cannot currently be got out
 *     of the library at all.
 *
 *   - An item recorded as English whose PDF is in French is either the wrong
 *     file or metadata taken from a translated abstract. Same class of finding
 *     as the abstract check, reached by a different route.
 *
 * The document is classified in chunks, not as one blob. A francophone national
 * report with an English abstract is completely routine, and a single verdict
 * over the whole text would answer the wrong question - the dominant language
 * across chunks IS the body language, since the body is always longer than the
 * abstract, and the minority language surfaces as a `mixed` flag rather than
 * being averaged away.
 *
 * Accents are deliberately NOT stripped here, unlike everywhere else in the
 * plugin: ç, ã and ñ are among the strongest signals available.
 */

Zotero.AutoAttach.Language = {

	get AA() { return Zotero.AutoAttach; },

	/* ISO 639-1, because that is what CSL consumes. */
	NAMES: {
		en: "English", fr: "French", pt: "Portuguese", es: "Spanish",
		de: "German", it: "Italian", nl: "Dutch", sw: "Swahili",
		ar: "Arabic", ru: "Russian", zh: "Chinese",
	},

	/*
	 * Function words, ~40 per language. Chosen for frequency first and
	 * distinctiveness second - overlap between languages is fine and expected,
	 * because the verdict is a comparison of totals rather than a search for a
	 * unique marker.
	 */
	WORDS: {
		en: `the of and to in that is was for with as are be this have from by not
			but they which their has been were would there we our between among
			these when than its also may more other such into both during each
			however therefore while`,
		fr: `le la les de des du et à en un une dans pour que qui sur par avec au
			aux ce cette ces est sont ont plus ne pas ou nous leur leurs entre
			selon dont être été aussi mais cependant ainsi chez lors tout tous`,
		pt: `o a os as de do da dos das e em no na nos nas um uma para que com por
			se é são foi foram mais não ou sua seu seus suas entre pelo pela como
			ao aos às também mas sobre ser está`,
		es: `el la los las de del y en un una para que con por se es son fue fueron
			más no o su sus entre como al este esta estos estas pero sobre ha han
			también ser está están desde cuando`,
		de: `der die das und in den von zu mit für ist sind war auf im dem des ein
			eine nicht auch als bei aus nach wurde werden durch über oder wie zum
			zur einer einem können sich`,
		it: `il lo la i gli le di del della dei delle e in un una per che con da su
			sono è stato non più come tra fra anche questo questa negli nella al
			alla dei suoi`,
		nl: `de het een van en in is dat op te zijn met voor niet aan door ook als
			maar om bij uit naar over worden werd deze dit heeft hebben er nog
			tot onder tussen`,
		sw: `na ya wa kwa katika ni za la kwamba hii hizi hizo ambao ambayo kila
			pia lakini hata sana baada kabla watu wote hivyo kama yake zao kuwa
			ili bila mwaka wakati kutoka`,
	},

	/*
	 * Characters and endings that only a few languages produce. A modest bonus,
	 * not a verdict - one stray ç in an English document must not outweigh
	 * forty English function words.
	 */
	MARKS: {
		fr: /[çœàèêôû]/g,
		pt: /[ãõ]|ção|ções/g,
		es: /[ñ¿¡]|ción|ciones/g,
		de: /[äöüß]/g,
		it: /[àèìòù]/g,
		nl: /ij/g,
	},

	/* Scripts settle the question before any word counting happens. */
	SCRIPTS: [
		[/[؀-ۿݐ-ݿ]/g, "ar"],
		[/[Ѐ-ӿ]/g, "ru"],
		[/[一-鿿぀-ヿ]/g, "zh"],
	],

	_sets: null,

	sets() {
		if (this._sets) return this._sets;
		this._sets = {};
		for (const [code, words] of Object.entries(this.WORDS)) {
			this._sets[code] = new Set(words.split(/\s+/).filter(Boolean));
		}
		return this._sets;
	},

	name(code) {
		return this.NAMES[code] || code || "";
	},

	/*
	 * A language value reduced to a bare ISO 639-1 code, so that "English",
	 * "eng", "en-GB" and "en" all compare equal. Without this every item whose
	 * language is spelled out would read as disagreeing with a detected code.
	 */
	normalise(v) {
		const s = String(v || "").trim().toLowerCase();
		if (!s) return "";
		const two = s.slice(0, 2);
		// Three-letter and locale-tagged forms.
		const three = {
			eng: "en", fre: "fr", fra: "fr", por: "pt", spa: "es", ger: "de",
			deu: "de", ita: "it", dut: "nl", nld: "nl", swa: "sw", ara: "ar",
			rus: "ru", chi: "zh", zho: "zh",
		};
		if (three[s.slice(0, 3)] && /^[a-z]{3}\b/.test(s)) return three[s.slice(0, 3)];
		for (const [code, label] of Object.entries(this.NAMES)) {
			if (s === label.toLowerCase() || s.startsWith(label.toLowerCase())) return code;
		}
		// French/Portuguese/Spanish endonyms, which imported metadata often uses.
		const endonym = {
			"français": "fr", francais: "fr", "português": "pt", portugues: "pt",
			"español": "es", espanol: "es", castellano: "es", deutsch: "de",
			italiano: "it", nederlands: "nl", kiswahili: "sw",
		};
		if (endonym[s]) return endonym[s];
		return /^[a-z]{2}$/.test(two) && this.NAMES[two] ? two : "";
	},

	// ------------------------------------------------------------- scoring --

	tokens(text) {
		return String(text || "").toLowerCase().match(/\p{L}+/gu) || [];
	},

	/*
	 * One verdict for one span of text: { code, score, runnerUp }.
	 * score is the fraction of tokens that are function words of the winner,
	 * which is also a usable confidence - prose sits around 0.25-0.45, a table
	 * of numbers sits near zero.
	 */
	classifyChunk(text) {
		const s = String(text || "");
		for (const [re, code] of this.SCRIPTS) {
			const hits = (s.match(re) || []).length;
			if (hits > 20 && hits > s.length / 20) {
				return { code, score: 1, runnerUp: 0 };
			}
		}

		const toks = this.tokens(s);
		if (toks.length < 20) return { code: "", score: 0, runnerUp: 0 };

		const sets = this.sets();
		const scores = {};
		for (const code of Object.keys(sets)) scores[code] = 0;
		for (const t of toks) {
			for (const [code, set] of Object.entries(sets)) {
				if (set.has(t)) scores[code]++;
			}
		}
		for (const code of Object.keys(scores)) scores[code] /= toks.length;

		const lower = s.toLowerCase();
		for (const [code, re] of Object.entries(this.MARKS)) {
			const hits = (lower.match(re) || []).length;
			if (hits) scores[code] += Math.min(0.05, hits / toks.length);
		}

		const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
		return {
			code: ranked[0][1] > 0 ? ranked[0][0] : "",
			score: ranked[0][1],
			runnerUp: ranked[1] ? ranked[1][1] : 0,
		};
	},

	/* Windows of roughly `size` characters, split on paragraph breaks. */
	chunk(text, size = 700) {
		const paras = String(text || "").split(/\n\s*\n/).map(p => p.trim())
			.filter(p => p.length > 40);
		const out = [];
		let buf = "";
		for (const p of paras) {
			buf = buf ? buf + "\n\n" + p : p;
			if (buf.length >= size) { out.push(buf); buf = ""; }
		}
		if (buf.length > 120) out.push(buf);
		// No paragraph structure survived extraction; fall back to fixed slices.
		if (!out.length) {
			const flat = String(text || "").trim();
			for (let i = 0; i < flat.length; i += size) {
				const piece = flat.slice(i, i + size);
				if (piece.length > 120) out.push(piece);
			}
		}
		return out;
	},

	// Normal prose is 25-40% function words; affiliation blocks and tables sit
	// below 15% and should not be guessed on.
	MIN_CONFIDENCE: 0.15,
	/* A minority language has to hold this much of the text to count as a real
	   second language rather than a quotation or a reference list. */
	MIXED_AT: 0.25,

	/*
	 * The whole document.
	 *
	 *   { code, name, confidence, dominance, mixed, others: [{code, share}], chunks }
	 *
	 * `code` is the body language: chunks are weighted by length, so the body
	 * outvotes an abstract in another language without either needing to be
	 * located. That minority then shows up in `others` and sets `mixed`.
	 */
	detect(text) {
		const chunks = this.chunk(text);
		const weight = {};
		let total = 0, scored = 0, sumScore = 0;

		for (const c of chunks) {
			const v = this.classifyChunk(c);
			total += c.length;
			if (!v.code || v.score < this.MIN_CONFIDENCE) continue;
			weight[v.code] = (weight[v.code] || 0) + c.length;
			scored += c.length;
			sumScore += v.score * c.length;
		}

		if (!scored || !total) {
			return { code: "", name: "", confidence: 0, mixed: false, others: [], chunks: chunks.length };
		}

		const ranked = Object.entries(weight).sort((a, b) => b[1] - a[1]);
		const [code, share] = ranked[0];
		const others = ranked.slice(1)
			.map(([c, w]) => ({ code: c, name: this.name(c), share: w / scored }))
			.filter(o => o.share >= this.MIXED_AT);

		const rawDensity = sumScore / scored;
		const dominance = share / scored;
		// Normalize function-word density (~0.32 in clean prose) into a [0, 1]
		// confidence score so UI badges show 0.95-1.00 on unambiguous prose
		// instead of the raw 0.30-0.38 stopword ratio.
		const normConfidence = Math.min(1, Math.round(Math.min(1, rawDensity / 0.30) * dominance * 100) / 100);

		return {
			code,
			name: this.name(code),
			confidence: normConfidence,
			rawDensity,
			dominance,
			mixed: others.length > 0,
			others,
			chunks: chunks.length,
		};
	},

	// ------------------------------------------------------------ command ---

	async run(window) {
		const AA = this.AA;
		const V = AA.Verify;
		const items = AA.resolveTargetItems(window);
		if (!items.length) return;

		const pw = new Zotero.ProgressWindow({ closeOnClick: false });
		pw.changeHeadline("AutoAttach: checking PDF languages for " + items.length + " items");
		const progress = new pw.ItemProgress("", "Starting…");
		pw.show();

		const findings = [];
		let withPdf = 0, englishCount = 0, nonEnglishCount = 0, unreadable = 0;
		try {
			for (let n = 0; n < items.length; n++) {
				const item = items[n];
				progress.setText((n + 1) + " / " + items.length);
				progress.setProgress(Math.round(((n + 1) / items.length) * 100));

				const { text, path, pdfLang } = await V.pdfTextFor(item);
				if (!path) continue;
				withPdf++;
				if (text.trim().length < 50) {
					unreadable++;
					continue;
				}

				const got = this.detect(text);
				if (!got.code) continue;

				if (got.code === "en" && !got.mixed) englishCount++;
				else nonEnglishCount++;

				const rawLang = item.getField("language") || "";
				const have = this.normalise(rawLang);
				const title = item.getField("title") || "(untitled)";
				const author = (item.getCreators()[0] || {}).lastName || "";
				const doi = item.getField("DOI") || "";
				const pct = x => Math.round(x * 100) + "%";

				// 1. Flag non-English PDFs prominently so English-only reviews can spot them,
				//    and offer to fill or update Zotero's Language field if needed.
				if (!have) {
					findings.push({
						kind: got.code === "en" ? "lang-fill-en" : "lang-fill-non-en",
						score: got.confidence,
						needsLook: got.code !== "en",
						itemID: item.id,
						itemKey: item.key,
						libraryID: item.libraryID,
						itemTitle: title,
						itemAuthor: author,
						itemDOI: doi,
						filePath: path,
						pdfText: text.trim().slice(0, 3500),
						currentValue: "(blank)",
						value: got.code,
						field: "language",
						label: got.code === "en"
							? `PDF is in English — fill blank Language field ("en")`
							: `Non-English PDF detected: ${got.name} (${got.code}) — Language field is blank`,
						detail: got.code === "en"
							? `Detected ${got.name} (${pct(got.dominance)} of text)`
							: `⚠ Written in ${got.name} (${pct(got.dominance)} of text)`
								+ (got.mixed ? `; also contains ${got.others.map(o => o.name).join(", ")}` : ""),
					});
				}
				else if (have !== got.code) {
					findings.push({
						kind: "lang-mismatch",
						score: got.confidence,
						needsLook: true,
						itemID: item.id,
						itemKey: item.key,
						libraryID: item.libraryID,
						itemTitle: title,
						itemAuthor: author,
						itemDOI: doi,
						filePath: path,
						pdfText: text.trim().slice(0, 3500),
						currentValue: `${this.name(have)} (${rawLang})`,
						value: got.code,
						field: "language",
						label: `Language mismatch: recorded as ${this.name(have)}, but PDF is in ${got.name}`,
						detail: `⚠ PDF text is ${pct(got.dominance)} ${got.name} — update Language field to "${got.code}" or check if the wrong PDF is attached`,
					});
				}
				else if (got.code !== "en" || got.mixed) {
					// Already recorded as non-English (or mixed), but surface it as a
					// read-only notice so the user can see all non-English papers in one place.
					findings.push({
						kind: "lang-non-en-info",
						readOnly: true,
						score: got.confidence,
						itemID: item.id,
						itemKey: item.key,
						libraryID: item.libraryID,
						itemTitle: title,
						itemAuthor: author,
						itemDOI: doi,
						filePath: path,
						pdfText: text.trim().slice(0, 3500),
						currentValue: `${this.name(have)} (${rawLang})`,
						value: "",
						field: "language",
						label: got.mixed
							? `Mixed-language PDF — primarily ${got.name} (${got.code})`
							: `Non-English PDF — ${got.name} (${got.code}, already recorded)`,
						detail: got.mixed
							? `Contains ${got.others.map(o => `${pct(o.share)} ${o.name}`).join(", ")} alongside ${pct(got.dominance)} ${got.name}`
							: `Language field is already set to "${rawLang}" — flagged for English-only screening`,
					});
				}
			}
			await AA.saveCache();
		}
		finally {
			try { pw.close(); } catch (e) { /* already closed */ }
		}

		if (!withPdf) {
			Services.prompt.alert(window, "AutoAttach",
				"None of the selected items have an attached PDF to check.");
			return;
		}

		if (!findings.length) {
			Services.prompt.alert(window, "AutoAttach",
				`Checked ${withPdf} attached PDF${withPdf === 1 ? "" : "s"}.\n\n`
				+ `All ${englishCount} readable PDF${englishCount === 1 ? " is" : "s are"} in English and already have "en" recorded in the Language field.`);
			return;
		}

		const rank = {
			"lang-mismatch": 0,
			"lang-fill-non-en": 1,
			"lang-non-en-info": 2,
			"lang-fill-en": 3,
		};
		findings.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));

		const fixable = findings.filter(f => !f.readOnly).length;
		const notes = [
			`${englishCount} English PDF${englishCount === 1 ? "" : "s"}, ${nonEnglishCount} Non-English or mixed-language PDF${nonEnglishCount === 1 ? "" : "s"}`,
		];
		if (nonEnglishCount > 0) {
			notes.push(`⚠ ${nonEnglishCount} non-English PDF${nonEnglishCount === 1 ? " is" : "s are"} highlighted at the top for review`);
		}
		if (unreadable > 0) {
			notes.push(`${unreadable} PDF${unreadable === 1 ? " had" : "s had"} no selectable text (scanned image)`);
		}

		const accepted = await AA.present(window, {
			spec: {
				title: "AutoAttach — check PDF languages",
				verb: "Update Language",
				autoLabel: "Confirmed English only",
				summary: `Checked ${withPdf} attached PDF${withPdf === 1 ? "" : "s"} — ${englishCount} English, ${nonEnglishCount} Non-English`
					+ (fixable ? ` (${fixable} Language field${fixable === 1 ? "" : "s"} to update)` : ""),
				notes,
				columns: { left: "Item", right: "Detected Language & Status" },
				legend: "non-English or mismatch",
			},
			rows: findings.map((f, i) => ({
				ref: i,
				readOnly: !!f.readOnly,
				checked: !f.readOnly && !f.needsLook,
				auto: !f.readOnly && !f.needsLook,
				ambiguous: !!f.needsLook,
				score: f.score,
				left: {
					name: f.itemTitle,
					note: f.itemAuthor,
				},
				right: {
					name: f.label,
					note: f.detail,
				},
				detail: {
					kind: "language",
					filePath: f.filePath,
					pdfText: f.pdfText,
					itemID: f.itemID,
					itemKey: f.itemKey,
					itemTitle: f.itemTitle,
					itemAuthor: f.itemAuthor,
					itemDOI: f.itemDOI,
					fieldName: "Language",
					currentValue: f.currentValue,
					proposedValue: f.value ? `${this.name(f.value)} (${f.value})` : "",
				},
			})),
		});

		const chosen = (accepted || []).map(i => findings[i]);
		if (!chosen.length) return;

		const { ok, failed } = await V.apply(window, chosen);
		AA.finished(`Updated Language field on ${ok} item${ok === 1 ? "" : "s"}`
			+ (failed ? `, ${failed} failed` : ""));
	},
};
