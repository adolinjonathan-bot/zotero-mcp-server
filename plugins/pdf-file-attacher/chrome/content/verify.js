/*
 * AutoAttach - Check Titles & Abstracts (offline).
 *
 * Answers two questions about the metadata already in the library, without
 * contacting anything:
 *
 *   1. Is this abstract damaged?  - markup, publisher boilerplate, PDF
 *      extraction artefacts, or a hard cut from a database export. All of that
 *      is visible in the text itself and repairable in place.
 *
 *   2. Does this abstract belong to this paper?  - answered by comparing it
 *      against the item's own attached PDF. This is the check that matters
 *      most and the one nothing else performs: PRISMA screening happens on
 *      title and abstract, so an abstract belonging to a different paper is a
 *      wrong include/exclude decision that nothing downstream will ever catch.
 *
 * A conflict is never repaired, only reported. If an abstract disagrees with
 * its own PDF, either the abstract is wrong or the PDF is - and this cannot
 * tell which, so guessing would be worse than saying so.
 *
 * The authority half of the check - comparing against Crossref, Europe PMC and
 * OpenAlex - lives in authority.js so this command stays completely offline.
 */

Zotero.AutoAttach.Verify = {

	get AA() { return Zotero.AutoAttach; },

	// ------------------------------------------------------------ cleaning --

	ENTITIES: {
		"&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'",
		"&nbsp;": " ", "&#39;": "'", "&#x27;": "'", "&ndash;": "–",
		"&mdash;": "—", "&hellip;": "…", "&deg;": "°",
		"&plusmn;": "±", "&times;": "×", "&le;": "≤",
		"&ge;": "≥", "&alpha;": "α", "&beta;": "β",
	},

	/* Trailing matter that is about the publication, not about the study. */
	BOILERPLATE: [
		// The spans either side of the publisher name have to be able to cross a
		// full stop - "© 2022 Elsevier Ltd. All rights reserved." contains two -
		// so they match any character, bounded so a runaway cannot swallow the
		// abstract itself. Anchored to the end, because a copyright line in the
		// middle of a text is part of it.
		/\s*(?:©|\(c\)|copyright)\s*\d{4}[\s\S]{0,120}?(?:all rights reserved|elsevier|springer|wiley|taylor\s*&\s*francis|sage publications|oxford university press|the authors?)[\s\S]{0,60}$/i,
		/\s*this article is protected by copyright[^]*$/i,
		/\s*publisher'?s note[:\s][^]*$/i,
		/\s*(?:declaration of )?competing interests?[:\s][^]*$/i,
		/\s*crown copyright[^]*$/i,
		/\s*all rights reserved\.?\s*$/i,
	],

	/*
	 * Markup, entities and extraction damage removed; structured-abstract
	 * headings flattened to a common "LABEL: " form.
	 *
	 * The three sources this will eventually be compared against render the
	 * same structured abstract three different ways - JATS <jats:title>,
	 * HTML <h4>, and a bare "BACKGROUND:" prefix - so normalising the shape
	 * here is what stops a rendering difference reading as a content
	 * difference later.
	 */
	clean(raw) {
		const why = [];
		let s = String(raw || "");
		const before = s;
		if (!s.trim()) return { text: "", why, changed: false };

		// Section headings -> "Label: ". Done before tag stripping, which would
		// otherwise run the heading into the paragraph after it.
		const heads = /<\s*(?:jats:)?(?:title|h[1-6])\s*>\s*([^<]{2,40}?)\s*:?\s*<\s*\/\s*(?:jats:)?(?:title|h[1-6])\s*>/gi;
		if (heads.test(s)) {
			s = s.replace(heads, (m, label) => "\n" + label.trim() + ": ");
			why.push("section headings");
		}

		if (/<[^>]+>/.test(s)) {
			s = s.replace(/<\s*(?:jats:)?p\s*>/gi, "\n")
				.replace(/<br\s*\/?>/gi, "\n")
				.replace(/<[^>]+>/g, "");
			if (!why.includes("section headings")) why.push("markup");
			else why.push("markup");
		}

		if (/&[a-z#0-9]{2,8};/i.test(s)) {
			s = s.replace(/&[a-z#0-9]{2,8};/gi,
				m => Object.prototype.hasOwnProperty.call(this.ENTITIES, m.toLowerCase())
					? this.ENTITIES[m.toLowerCase()] : m);
			why.push("HTML entities");
		}

		// Ligatures and the mojibake that a UTF-8/Latin-1 round trip leaves.
		if (/[ﬀ-ﬆ]|â€|Ã©|Â/.test(s)) {
			s = s.replace(/ﬀ/g, "ff").replace(/ﬁ/g, "fi")
				.replace(/ﬂ/g, "fl").replace(/ﬃ/g, "ffi")
				.replace(/ﬄ/g, "ffl").replace(/ﬅ/g, "st")
				.replace(/ﬆ/g, "st")
				.replace(/â€œ|â€/g, '"').replace(/â€™/g, "'")
				.replace(/â€"/g, "—").replace(/Â/g, "");
			why.push("ligatures or encoding damage");
		}

		// Hyphenation introduced by a line break in the source PDF. Only when a
		// newline follows: a real compound such as "cost-effective" has none.
		if (/[a-z]-\s*\n\s*[a-z]/i.test(s)) {
			s = s.replace(/([a-z])-\s*\n\s*([a-z])/gi, "$1$2");
			why.push("split words");
		}

		// A leading "Abstract" heading is the field's own name, not content.
		const lead = /^\s*(?:abstract|summary|r[ée]sum[ée])\s*[:.—-]?\s+/i;
		if (lead.test(s)) { s = s.replace(lead, ""); why.push("leading heading"); }

		for (const re of this.BOILERPLATE) {
			if (re.test(s)) { s = s.replace(re, ""); why.push("publisher boilerplate"); }
		}

		s = s.replace(/[ \t ]+/g, " ")
			.replace(/\s*\n\s*/g, "\n")
			// A section label and the paragraph it introduces were separate
			// elements in the source. On one line the label reads as the
			// heading it is, rather than as a stranded word above the text.
			.replace(/:[ \t]*\n+[ \t]*/g, ": ")
			.replace(/\n{3,}/g, "\n\n")
			.trim();

		if (s !== before.trim() && !why.length) why.push("whitespace");
		return {
			text: s,
			why: [...new Set(why)],
			changed: s !== before,
		};
	},

	// ---------------------------------------------------------- truncation --

	/* Lengths that betray a hard cut in an export rather than a real ending. */
	ROUND_LENGTHS: [250, 300, 500, 1000, 1500, 2000, 2500, 4000, 5000],

	/*
	 * Signs that an abstract stops before it finished, none of which need an
	 * outside source to spot.
	 */
	truncationSigns(s) {
		const why = [];
		const t = String(s || "").trim();
		if (!t) return why;

		if (/(…|\.\.\.|\[\.\.\.\]|\[truncated\]|\(truncated\))$/i.test(t)) {
			why.push("ends with an ellipsis");
		}
		// Long enough to be a real abstract, yet stops without punctuation.
		if (t.length > 200 && !/[.!?"'”’)\]]$/.test(t)) {
			why.push(/[a-z]$/i.test(t) ? "ends mid-word" : "ends without punctuation");
		}
		if (this.ROUND_LENGTHS.includes(t.length)) {
			why.push(`exactly ${t.length} characters, which is a hard cut`);
		}
		return why;
	},

	// ------------------------------------------------- abstract from a PDF --

	/* Where an abstract stops and the paper proper begins. */
	ABSTRACT_END: /\n\s*(?:key\s?words?|keywords|introduction|1\s*[.\)]\s+introduction|background\s*$|jel\s+classification|article\s+info|©)/i,

	/*
	 * The abstract as printed in the document, or "" if it cannot be found
	 * confidently. Used only to offer a replacement for one that is missing or
	 * truncated - never to overrule one that is merely different.
	 */
	fromPdf(text) {
		const head = String(text || "").slice(0, 12000);
		const m = head.match(/\n\s*(?:abstract|summary|r[ée]sum[ée])\s*[:.—-]?\s*/i);
		if (!m) return "";
		let body = head.slice(m.index + m[0].length);

		const end = body.match(this.ABSTRACT_END);
		if (end) body = body.slice(0, end.index);
		if (body.length > 4000) body = body.slice(0, 4000);

		const out = this.clean(body).text;
		// Too short to be an abstract, or so long the end marker was missed.
		if (out.length < 200) return "";
		return out;
	},

	// ------------------------------------------------------------ verdicts --

	CONFLICT_AT: 0.30,

	/*
	 * What fraction of a field's words appear in the document it is supposed to
	 * describe.
	 *
	 * Containment, not Dice, and the distinction is not academic. Dice divides
	 * by the combined size of both sides, so measuring an eight-word title
	 * against several hundred words of page text scores about 0.04 even when
	 * every single word of the title is present - the document's own length
	 * drowns the signal. Used as a conflict test it would condemn nearly every
	 * correctly filed item in the library.
	 *
	 * The question here is one-directional - "is this field's content in that
	 * document" - so the denominator is the field alone. A document is expected
	 * to contain far more than the field; that is not evidence of anything.
	 *
	 * Compared on token sets rather than raw strings, because an abstract from
	 * the publisher and the same abstract as printed share their words but
	 * almost none of their punctuation or section markup.
	 */
	coverage(field, document) {
		const AA = this.AA;
		const a = AA.tokens(field);
		if (!a.size) return 1;
		const b = AA.tokens(document);
		if (!b.size) return 0;
		let hit = 0;
		for (const t of a) if (b.has(t)) hit++;
		return hit / a.size;
	},

	/*
	 * Every finding for one item. Returns an array because an item can be
	 * wrong in more than one way at once, and merging them would hide one.
	 */
	/*
	 * Language findings, from the document's own text.
	 *
	 * Kept separate from inspect() because the questions are independent: an
	 * abstract can be damaged in a document whose language is recorded
	 * perfectly, and vice versa.
	 */
	inspectLanguage({ language, pdfText, hasPdf, pdfLang }) {
		const L = this.AA.Language;
		const found = [];
		if (!hasPdf || String(pdfText || "").trim().length <= 60) return found;

		const got = L.detect(pdfText);
		if (!got.code || got.confidence < L.MIN_CONFIDENCE) return found;

		const have = L.normalise(language);
		const declared = L.normalise(pdfLang);
		const pct = n => Math.round(n * 100) + "%";

		if (!have) {
			found.push({
				kind: "language-missing",
				score: got.confidence,
				label: `Fill blank Language field: ${got.name} ("${got.code}")`,
				detail: `Detected ${got.name} (${pct(got.dominance)} of text)`
					+ (declared === got.code ? ", matching PDF metadata" : "")
					+ (got.mixed
						? `; also contains ${got.others.map(o => o.name).join(" and ")}`
						: ""),
				value: got.code,
				field: "language",
			});
		}
		else if (have !== got.code) {
			found.push({
				kind: "language-mismatch",
				score: got.confidence,
				needsLook: true,
				label: `Language mismatch: recorded as ${L.name(have)}, but PDF is in ${got.name}`,
				detail: `PDF text is ${pct(got.dominance)} ${got.name} — update Language to "${got.code}" or check if the wrong PDF is attached`,
				value: got.code,
				field: "language",
			});
		}

		if (got.mixed) {
			found.push({
				kind: "language-mixed",
				readOnly: true,
				score: got.dominance,
				label: `Mixed-language PDF — primarily ${got.name}`,
				detail: `Contains ${got.others.map(o => `${pct(o.share)} ${o.name}`).join(", ")} alongside ${pct(got.dominance)} ${got.name}`,
			});
		}

		return found;
	},

	inspect({ title, abstract, pdfText, hasPdf }) {
		const found = [];
		const abs = String(abstract || "").trim();
		const cleaned = this.clean(abs);
		const pdf = String(pdfText || "");
		// A PDF with no text layer cannot answer anything; treat it as absent
		// rather than as evidence of a conflict.
		const usablePdf = hasPdf && pdf.trim().length > 60;

		// -- title tidying -------------------------------------------------
		if (title) {
			const t = this.cleanTitle(title);
			if (t.changed) {
				found.push({
					kind: "dirty-title",
					score: 1,
					label: "Clean title (" + t.why.join(", ") + ")",
					detail: "Proposed: " + t.text,
					value: t.text,
					field: "title",
				});
			}
		}

		// -- the abstract belongs to another paper -------------------------
		if (abs.length > 120 && usablePdf) {
			const cov = this.coverage(cleaned.text, pdf);
			if (cov < this.CONFLICT_AT) {
				found.push({
					kind: "conflict-abstract",
					readOnly: true,
					score: cov,
					label: "Abstract does not match the attached PDF",
					detail: `Only ${Math.round(cov * 100)}% of the abstract's words appear in the PDF — check whether the right PDF is attached`,
				});
			}
		}

		if (title && usablePdf) {
			const cov = this.coverage(title, pdf.slice(0, 6000));
			if (cov < this.CONFLICT_AT) {
				found.push({
					kind: "conflict-title",
					readOnly: true,
					score: cov,
					label: "Title does not appear on the first pages of the attached PDF",
					detail: `Only ${Math.round(cov * 100)}% of the title's words appear on the first pages — the wrong PDF may be attached`,
				});
			}
		}

		// -- missing ------------------------------------------------------
		if (!abs) {
			const fromDoc = usablePdf ? this.fromPdf(pdf) : "";
			if (fromDoc) {
				found.push({
					kind: "missing",
					score: 1,
					label: "Fill missing abstract from attached PDF",
					detail: `Extracted from PDF (${fromDoc.length} chars): ${fromDoc.slice(0, 140)}…`,
					value: fromDoc,
					field: "abstractNote",
				});
			}
			else {
				found.push({
					kind: "missing-nosource",
					readOnly: true,
					label: "Missing abstract (not found in PDF)",
					detail: hasPdf
						? "No 'Abstract' section could be read from the attached PDF — try 'Check Titles & Abstracts Online'"
						: "No PDF attached — try 'Check Titles & Abstracts Online'",
				});
			}
			return found;
		}

		// -- truncated ----------------------------------------------------
		const cut = this.truncationSigns(cleaned.text);
		if (cut.length) {
			const fromDoc = usablePdf ? this.fromPdf(pdf) : "";
			const AA = this.AA;
			const isPrefix = fromDoc
				&& AA.norm(fromDoc).startsWith(AA.norm(cleaned.text).slice(0, 120))
				&& fromDoc.length > cleaned.text.length + 40;
			if (isPrefix) {
				found.push({
					kind: "truncated",
					score: 1,
					label: "Complete truncated abstract from attached PDF",
					detail: `Replaces cut-off abstract (${cleaned.text.length} chars, ${cut.join(", ")}) with full text from PDF (${fromDoc.length} chars)`,
					value: fromDoc,
					field: "abstractNote",
				});
				return found;
			}
			found.push({
				kind: "truncated-nosource",
				readOnly: true,
				label: "Abstract appears cut short (cannot auto-complete offline)",
				detail: cut.join("; ")
					+ (fromDoc
						? " — PDF abstract differs in wording; try 'Check Titles & Abstracts Online'"
						: " — no longer abstract found in PDF; try 'Check Titles & Abstracts Online'"),
			});
		}

		// -- dirty --------------------------------------------------------
		if (cleaned.changed && cleaned.text) {
			found.push({
				kind: "dirty",
				score: 1,
				label: "Clean abstract (" + cleaned.why.join(", ") + ")",
				detail: `Removes ${cleaned.why.join(", ")} (${abs.length} → ${cleaned.text.length} chars)`,
				value: cleaned.text,
				field: "abstractNote",
			});
		}

		return found;
	},

	/*
	 * Titles take a narrower set of damage than abstracts, and the repairs have
	 * to be more conservative: a title is what everything else keys off, and an
	 * over-eager fix to one is far more visible than a stray space in an
	 * abstract. Case is deliberately left alone - restoring it correctly needs
	 * to know proper nouns, acronyms and species names, which this cannot.
	 */
	cleanTitle(raw) {
		const why = [];
		let s = String(raw || "");
		const before = s;

		if (/<[^>]+>/.test(s)) {
			s = s.replace(/<[^>]+>/g, "");
			why.push("markup");
		}
		if (/&[a-z#0-9]{2,8};/i.test(s)) {
			s = s.replace(/&[a-z#0-9]{2,8};/gi,
				m => Object.prototype.hasOwnProperty.call(this.ENTITIES, m.toLowerCase())
					? this.ENTITIES[m.toLowerCase()] : m);
			why.push("HTML entities");
		}
		if (/\s{2,}|\n/.test(s)) {
			s = s.replace(/\s+/g, " ");
			why.push("stray whitespace");
		}
		s = s.trim();
		// A single trailing full stop, which several exports add. Never touched
		// when the title ends in an abbreviation or an ellipsis.
		if (/[a-z0-9)\]]\.$/i.test(s) && !/\b[A-Z]\.$/.test(s) && !/\.\.\.$/.test(s)) {
			s = s.slice(0, -1);
			why.push("a trailing full stop");
		}

		return { text: s, why: [...new Set(why)], changed: s !== before };
	},

	// ------------------------------------------------------- Zotero side ----

	/*
	 * First-pages text of an item's own PDF, via the shared signature cache -
	 * so an item whose PDF the matcher already read costs nothing here.
	 */
	async pdfTextFor(item) {
		const AA = this.AA;
		const kids = await Zotero.Items.getAsync(item.getAttachments());
		for (const k of kids) {
			if (k.attachmentContentType !== "application/pdf") continue;
			let path;
			try { path = await k.getFilePathAsync(); }
			catch (e) { continue; }
			// Absent is not the same as missing: with on-demand file sync a
			// stored PDF may simply not be downloaded on this machine yet.
			if (!path || !(await IOUtils.exists(path))) continue;
			try {
				const sig = await AA.readPdfCached(path);
				return { text: sig.text || "", path, pdfLang: sig.pdfLang || "" };
			}
			catch (e) {
				Zotero.debug("AutoAttach/Verify: could not read " + path + " - " + e);
			}
		}
		return { text: "", path: "", pdfLang: "" };
	},

	async run(window) {
		const AA = this.AA;
		const items = AA.resolveTargetItems(window);
		if (!items.length) return;

		const pw = new Zotero.ProgressWindow({ closeOnClick: false });
		pw.changeHeadline("AutoAttach: checking " + items.length + " items");
		const progress = new pw.ItemProgress("", "Starting…");
		pw.show();

		const findings = [];
		let withPdf = 0, noText = 0;
		try {
			for (let n = 0; n < items.length; n++) {
				const item = items[n];
				progress.setText((n + 1) + " / " + items.length);
				progress.setProgress(Math.round(((n + 1) / items.length) * 100));

				const { text, path } = await this.pdfTextFor(item);
				if (path) withPdf++;
				if (path && text.trim().length <= 60) noText++;

				const title = item.getField("title") || "";
				const findingsFor = this.inspect({
					title,
					abstract: item.getField("abstractNote") || "",
					pdfText: text,
					hasPdf: !!path,
				});
				for (const f of findingsFor) {
					findings.push(Object.assign(f, {
						itemID: item.id,
						itemKey: item.key,
						itemTitle: title,
						itemAuthor: (item.getCreators()[0] || {}).lastName || "",
						itemDOI: item.getField("DOI") || "",
						filePath: path || "",
						pdfText: (text || "").trim().slice(0, 3500),
						currentValue: f.field ? (item.getField(f.field) || "") : (item.getField("abstractNote") || title),
					}));
				}
			}
			await AA.saveCache();
		}
		finally {
			try { pw.close(); } catch (e) { /* already closed */ }
		}

		if (!findings.length) {
			Services.prompt.alert(window, "AutoAttach",
				`Checked ${items.length} item${items.length === 1 ? "" : "s"} `
				+ `against ${withPdf} attached PDF${withPdf === 1 ? "" : "s"}.\n\n`
				+ "All titles and abstracts are clean.");
			return;
		}

		const rank = { "conflict-abstract": 0, "conflict-title": 1,
			"truncated-nosource": 2, "missing-nosource": 3,
			"truncated": 4, "missing": 5,
			"dirty": 6, "dirty-title": 7 };
		findings.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));

		const fixable = findings.filter(f => !f.readOnly).length;
		const flagged = findings.length - fixable;
		const unticked = findings.filter(f => !f.readOnly && f.needsLook).length;
		const notes = [];
		if (unticked) {
			notes.push(`${unticked} fix${unticked === 1 ? " is" : "es are"} left unticked for your confirmation`);
		}
		if (flagged) {
			notes.push(`${flagged} issue${flagged === 1 ? " requires" : "s require"} manual review (cannot be auto-fixed offline)`);
		}
		if (noText) {
			notes.push(`${noText} PDF${noText === 1 ? " has" : "s have"} no selectable text (scanned image)`);
		}
		if (withPdf < items.length) {
			notes.push(`${items.length - withPdf} item${items.length - withPdf === 1 ? " has" : "s have"} no attached PDF`);
		}

		const accepted = await AA.present(window, {
			spec: {
				title: "AutoAttach — titles & abstracts",
				verb: "Fix",
				autoLabel: "Safe fixes only",
				summary: `Checked ${items.length} item${items.length === 1 ? "" : "s"}`
					+ ` — ${findings.length} finding${findings.length === 1 ? "" : "s"}`
					+ (fixable ? ` (${fixable} fixable)` : ""),
				notes,
				columns: { left: "Item", right: "Finding" },
				legend: "reported, not changed",
			},
			rows: findings.map((f, i) => ({
				ref: i,
				readOnly: !!f.readOnly,
				// needsLook rows are fixable but never pre-ticked: the fix is
				// obvious, which side is wrong is not.
				checked: !f.readOnly && !f.needsLook,
				auto: !f.readOnly && !f.needsLook,
				ambiguous: !!f.needsLook,
				score: typeof f.score === "number" ? f.score : null,
				left: {
					name: f.itemTitle || "(untitled)",
					note: f.itemAuthor,
				},
				right: {
					name: f.label,
					note: f.detail,
				},
				detail: {
					kind: "verify",
					filePath: f.filePath || "",
					pdfText: f.pdfText || "",
					itemID: f.itemID,
					itemKey: f.itemKey,
					itemTitle: f.itemTitle,
					itemAuthor: f.itemAuthor,
					itemDOI: f.itemDOI || "",
					fieldName: f.field || "abstractNote",
					currentValue: f.currentValue || "",
					proposedValue: f.value || "",
				},
			})),
		});
		const chosen = (accepted || []).map(i => findings[i]);
		const { ok, failed } = chosen.length
			? await this.apply(window, chosen)
			: { ok: 0, failed: 0 };

		// Written whether or not anything was applied: "these forty abstracts
		// were checked and left alone" is as much a result as a repair, and a
		// cancelled review still establishes what the library looked like.
		const report = await AA.Report.safely(() => AA.Report.forVerify({
			findings, accepted: chosen,
		}));

		if (!chosen.length) {
			if (report) AA.finished("Nothing changed", report);
			return;
		}
		AA.finished("Updated " + ok + (failed ? ", " + failed + " failed" : ""),
			report);
	},

	async apply(window, chosen) {
		const Journal = this.AA.Journal;
		const run = Journal.begin("verify", "Check titles & abstracts");
		let ok = 0, failed = 0;
		for (const f of chosen) {
			if (f.readOnly || !f.field) continue;
			try {
				const item = await Zotero.Items.getAsync(f.itemID);
				if (!item) { failed++; continue; }
				// Read before the write. This is the only moment the previous
				// value exists anywhere, and without it undo has nothing to
				// restore.
				const from = item.getField(f.field) || "";
				if (from === f.value) continue;

				item.setField(f.field, f.value);
				await item.saveTx();

				Journal.record(run, {
					type: "field",
					libraryID: item.libraryID,
					itemID: item.id,
					itemKey: item.key,
					itemTitle: f.itemTitle,
					field: f.field,
					from,
					to: f.value,
					why: f.label,
				});
				ok++;
			}
			catch (e) {
				failed++;
				Zotero.logError(e);
			}
		}
		await Journal.commit(run);
		// The completion notice belongs to run(), which knows whether a report
		// was written and can say so in the same message.
		return { ok, failed };
	},
};
