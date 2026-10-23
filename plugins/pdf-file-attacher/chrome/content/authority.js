/*
 * AutoAttach - Check Titles & Abstracts Online.
 *
 * The authority half of the verification pass. Where the offline command
 * (verify.js) compares an item against its own PDF, this compares it against
 * what the publisher deposited.
 *
 * The two answer different questions and neither replaces the other. The PDF
 * says whether the abstract belongs to this paper at all. The publisher's copy
 * says whether it is complete, and whether it is the one the publisher
 * actually issued.
 *
 * It also audits the DOI fetcher, which is worth saying plainly: if an item's
 * title bears no relation to the title registered against its DOI, the most
 * likely explanation is that the DOI is wrong. That is the one failure mode
 * dois.js cannot detect about itself.
 *
 * Source order, and why it is not the order the roadmap proposed:
 *
 *   1. OpenAlex, batched fifty DOIs at a time. Three requests for a hundred
 *      items rather than a hundred. The roadmap put Europe PMC first on
 *      coverage grounds, which was written before batching was on the table -
 *      and all three sources return the same publisher-deposited text anyway,
 *      differing only in markup.
 *   2. Europe PMC, per item, for whatever OpenAlex had no abstract for. Best
 *      coverage of health literature, and structured abstracts survive intact.
 *   3. Crossref, per item, for the remainder. Publisher-deposited JATS.
 */

Zotero.AutoAttach.Authority = {

	get AA() { return Zotero.AutoAttach; },
	get Verify() { return Zotero.AutoAttach.Verify; },

	OPENALEX: "https://api.openalex.org/works",
	EUROPEPMC: "https://www.ebi.ac.uk/europepmc/webservices/rest/search",
	CROSSREF: "https://api.crossref.org/works/",

	BATCH: 50,
	PAUSE_MS: 150,

	/* Dice over content words. Both sides are abstracts of comparable length
	   here, which is the case Dice is actually for - unlike the offline check,
	   where a short field is measured against a whole document and containment
	   is the only sane metric. */
	SAME_AT: 0.95,
	CONFLICT_AT: 0.30,
	/* Below this a title is not the same work, and the DOI is suspect. */
	TITLE_CONFLICT_AT: 0.60,

	async pause(ms) {
		try { await new Promise(r => setTimeout(r, ms)); }
		catch (e) { /* no timer in this scope */ }
	},

	contact() {
		const mail = String(this.AA.getPref("contactEmail") || "").trim();
		return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail) ? mail : "";
	},

	usable(doi) {
		return !!doi && !/[|,\s]/.test(doi);
	},

	// ------------------------------------------------------------- sources --

	/*
	 * OpenAlex stores abstracts as a word -> positions map rather than as text,
	 * so it has to be put back in order. Sparse gaps are possible if the index
	 * is damaged; those become empty slots and are dropped rather than
	 * rendering as "undefined".
	 */
	reconstruct(index) {
		if (!index || typeof index !== "object") return "";
		const words = [];
		for (const [word, positions] of Object.entries(index)) {
			for (const p of positions || []) words[p] = word;
		}
		return words.filter(w => w != null).join(" ").replace(/\s+/g, " ").trim();
	},

	async fromOpenAlex(dois, counters) {
		const out = new Map();
		for (let i = 0; i < dois.length; i += this.BATCH) {
			const chunk = dois.slice(i, i + this.BATCH);
			const params = [
				"filter=doi:" + chunk.join("|"),
				"select=doi,title,abstract_inverted_index,publication_year",
				"per-page=" + this.BATCH,
			];
			const mail = this.contact();
			if (mail) params.push("mailto=" + encodeURIComponent(mail));
			try {
				const req = await Zotero.HTTP.request("GET",
					this.OPENALEX + "?" + params.join("&"),
					{ responseType: "json", timeout: 30000 });
				counters.requests++;
				counters.sources.add("OpenAlex");
				for (const w of (req.response || {}).results || []) {
					const key = this.AA.normDOI(w.doi || "");
					if (!key) continue;
					out.set(key, {
						abstract: this.reconstruct(w.abstract_inverted_index),
						title: w.title || "",
						year: w.publication_year || null,
						source: "OpenAlex",
					});
				}
			}
			catch (e) {
				counters.errors++;
				Zotero.debug("AutoAttach/Authority: OpenAlex batch failed - " + e);
			}
			if (i + this.BATCH < dois.length) await this.pause(this.PAUSE_MS);
		}
		return out;
	},

	async fromEuropePMC(doi, counters) {
		const url = this.EUROPEPMC + "?query=" + encodeURIComponent('DOI:"' + doi + '"')
			+ "&resultType=core&format=json&pageSize=1";
		const req = await Zotero.HTTP.request("GET", url,
			{ responseType: "json", timeout: 30000 });
		counters.requests++;
		counters.sources.add("Europe PMC");
		const r = (((req.response || {}).resultList || {}).result || [])[0];
		if (!r) return null;
		return {
			abstract: r.abstractText || "",
			title: r.title || "",
			year: r.pubYear ? Number(r.pubYear) : null,
			source: "Europe PMC",
		};
	},

	async fromCrossref(doi, counters) {
		const mail = this.contact();
		const url = this.CROSSREF + encodeURIComponent(doi)
			+ (mail ? "?mailto=" + encodeURIComponent(mail) : "");
		const req = await Zotero.HTTP.request("GET", url,
			{ responseType: "json", timeout: 30000 });
		counters.requests++;
		counters.sources.add("Crossref");
		const m = (req.response || {}).message;
		if (!m) return null;
		return {
			// Crossref hands back entity-encoded text inside plain JSON.
			abstract: this.AA.decodeEntities(m.abstract || ""),
			title: this.AA.decodeEntities((m.title || [])[0] || ""),
			year: (((m.issued || {})["date-parts"] || [])[0] || [])[0] || null,
			source: "Crossref",
		};
	},

	// ------------------------------------------------------------ judgement --

	dice(a, b) {
		const AA = this.AA;
		return AA.dice(AA.tokens(a), AA.tokens(b));
	},

	/*
	 * Whether what the item holds is the opening of what the publisher issued.
	 *
	 * The final token is dropped before comparing, because a hard cut from a
	 * database export usually lands mid-word - "…and unmet need for family pla"
	 * is a prefix of the real abstract everywhere except its last four letters.
	 */
	/* How far into the deposited text the item's opening may start and still
	   count as its beginning. Enough for a section label, not enough to match
	   something buried in the middle. */
	LEAD_SLACK: 80,

	isPrefix(itemAbs, authAbs) {
		const AA = this.AA;
		const a = AA.norm(itemAbs), b = AA.norm(authAbs);
		if (!a || !b || b.length <= a.length + 20) return false;
		const cut = a.lastIndexOf(" ");
		const trimmed = cut > 0 ? a.slice(0, cut) : a;
		if (trimmed.length <= 60) return false;
		/*
		 * Not startsWith. The publisher's copy usually opens with a structured
		 * section label - "Background:", "Objectives:" - that the database
		 * export the item came from stripped, so the item's first words begin a
		 * little way in. Requiring position zero rejected exactly the ordinary
		 * truncation this test exists to catch, and reported it as a rewrite.
		 */
		const at = b.indexOf(trimmed);
		return at >= 0 && at <= this.LEAD_SLACK;
	},

	/*
	 * Findings for one item against one authority record.
	 *
	 * Both abstracts are run through Verify.clean() first. The three sources
	 * render the same deposited text three different ways - JATS from Crossref,
	 * <h4> from Europe PMC, a bare "BACKGROUND:" prefix from OpenAlex - so
	 * comparing raw strings would report every item in the library as
	 * divergent.
	 */
	inspect({ title, abstract, auth }) {
		const found = [];
		if (!auth) return found;
		const V = this.Verify;
		const AA = this.AA;

		// -- title, which is really a check on the DOI ----------------------
		if (title && auth.title) {
			const sim = AA.titleSimilarity(title, auth.title);
			if (sim < this.TITLE_CONFLICT_AT) {
				found.push({
					kind: "authority-title",
					readOnly: true,
					score: sim,
					label: "Title does not match the record for this DOI",
					detail: `${Math.round(sim * 100)}% similar to what `
						+ `${auth.source} has registered — the DOI is probably wrong\n`
						+ auth.title,
					authorityTitle: auth.title,
				});
				// A DOI this suspect makes any abstract comparison meaningless.
				return found;
			}
		}

		const mine = V.clean(abstract).text;
		const theirs = V.clean(auth.abstract).text;

		if (!theirs) {
			if (!mine) {
				found.push({
					kind: "authority-none",
					readOnly: true,
					label: "No abstract here and none on record",
					detail: `${auth.source} has no abstract for this DOI either`,
				});
			}
			return found;
		}

		if (!mine) {
			found.push({
				kind: "authority-missing",
				score: 1,
				label: `No abstract — ${auth.source} has one`,
				detail: `${theirs.length} characters, as deposited by the publisher`,
				value: theirs,
				field: "abstractNote",
				authorityAbstract: theirs,
			});
			return found;
		}

		const sim = this.dice(mine, theirs);

		if (sim >= this.SAME_AT) {
			// Same text. Only worth a finding if ours is the damaged rendering.
			const damaged = V.clean(abstract);
			if (damaged.changed) {
				found.push({
					kind: "authority-dirty",
					score: sim,
					label: "Abstract matches the publisher's, but carries "
						+ damaged.why.join(", "),
					detail: "cleaned in place; the wording is unchanged",
					value: mine,
					field: "abstractNote",
				});
			}
			return found;
		}

		if (this.isPrefix(mine, theirs)) {
			found.push({
				kind: "authority-truncated",
				score: sim,
				label: `Abstract is cut short — ${auth.source} has the rest`,
				detail: `what you have is the opening of the deposited abstract, `
					+ `${mine.length} characters against ${theirs.length}; `
					+ "replacing it cannot lose anything",
				value: theirs,
				field: "abstractNote",
				authorityAbstract: theirs,
			});
			return found;
		}

		if (sim < this.CONFLICT_AT) {
			found.push({
				kind: "authority-conflict",
				readOnly: true,
				score: sim,
				label: "Abstract bears no relation to the one on record",
				detail: `only ${Math.round(sim * 100)}% shared wording with `
					+ `${auth.source} — either this abstract or this DOI belongs `
					+ "to another paper\n" + theirs.slice(0, 300),
				authorityAbstract: theirs,
			});
			return found;
		}

		/*
		 * Overlapping but not a prefix: a different edition, a different
		 * rendering of a structured abstract, or an author-corrected version.
		 * Offered, never pre-ticked - the publisher's copy is not automatically
		 * the better one, and an abstract corrected by hand must not be
		 * silently reverted to it.
		 */
		found.push({
			kind: "authority-divergent",
			score: sim,
			needsLook: true,
			label: `Differs from the ${auth.source} version`,
			detail: `${Math.round(sim * 100)}% shared wording, and not simply the `
				+ `opening of it — read both before replacing\n` + theirs.slice(0, 300),
			value: theirs,
			field: "abstractNote",
			authorityAbstract: theirs,
		});
		return found;
	},

	// ------------------------------------------------------------- command --

	async run(window) {
		const AA = this.AA;
		const items = AA.resolveTargetItems(window);
		if (!items.length) return;

		const targets = [];
		const findings = [];
		for (const item of items) {
			const doi = AA.normDOI(item.getField("DOI") || "");
			const base = {
				itemID: item.id,
				itemKey: item.key,
				libraryID: item.libraryID,
				itemTitle: item.getField("title") || "",
				itemAuthor: (item.getCreators()[0] || {}).lastName || "",
				doi,
			};
			if (!doi || !this.usable(doi)) {
				findings.push(Object.assign(base, {
					kind: "no-doi", readOnly: true,
					label: "No usable DOI — could not be checked",
					detail: "the publisher's copy is looked up by DOI; run Find "
						+ "Missing DOIs first",
				}));
				continue;
			}
			targets.push(Object.assign(base, {
				title: base.itemTitle,
				abstract: item.getField("abstractNote") || "",
			}));
		}

		if (!targets.length) {
			Services.prompt.alert(window, "AutoAttach",
				"None of the selected items have a DOI, so there is nothing to "
				+ "look up.\n\nRun Find Missing DOIs first.");
			return;
		}

		const pw = new Zotero.ProgressWindow({ closeOnClick: false });
		pw.changeHeadline("AutoAttach: checking " + targets.length + " items");
		const progress = new pw.ItemProgress("", "Asking OpenAlex…");
		pw.show();

		const counters = { requests: 0, errors: 0, sources: new Set() };
		let checked = 0, sound = 0;
		try {
			// One sweep for everything, then per-item calls only for the gaps.
			const batched = await this.fromOpenAlex(targets.map(t => t.doi), counters);

			for (let n = 0; n < targets.length; n++) {
				const t = targets[n];
				progress.setText((n + 1) + " / " + targets.length + "  "
					+ t.itemTitle.slice(0, 40));
				progress.setProgress(Math.round(((n + 1) / targets.length) * 100));

				let auth = batched.get(t.doi) || null;
				if (!auth || !auth.abstract) {
					for (const fn of [this.fromEuropePMC, this.fromCrossref]) {
						try {
							const alt = await fn.call(this, t.doi, counters);
							if (alt && alt.abstract) { auth = alt; break; }
							if (alt && !auth) auth = alt;
						}
						catch (e) {
							counters.errors++;
							Zotero.debug("AutoAttach/Authority: " + e);
						}
						await this.pause(this.PAUSE_MS);
					}
				}

				if (!auth) {
					findings.push(Object.assign({}, t, {
						kind: "not-on-record", readOnly: true,
						label: "Not found at any source",
						detail: t.doi + " returned no record from OpenAlex, "
							+ "Europe PMC or Crossref",
					}));
					continue;
				}

				checked++;
				const got = this.inspect({
					title: t.title, abstract: t.abstract, auth,
				});
				// No findings means the item agrees with what was deposited.
				// Those are counted, not listed - a hundred rows saying "fine"
				// would bury the handful that are not.
				if (!got.length) { sound++; continue; }
				for (const f of got) findings.push(Object.assign({}, t, f));
			}
		}
		finally {
			try { pw.close(); } catch (e) { /* already closed */ }
		}

		if (counters.errors && !counters.requests) {
			Services.prompt.alert(window, "AutoAttach",
				"Could not reach any of the metadata services.\n\nNothing has "
				+ "been changed. Try again when you are online.");
			return;
		}

		const actionable = findings.filter(f => !f.readOnly).length;
		const flagged = findings.length - actionable;
		const unticked = findings.filter(f => f.needsLook).length;

		if (!findings.length) {
			Services.prompt.alert(window, "AutoAttach",
				`Checked ${checked} item${checked === 1 ? "" : "s"} against the `
				+ `publishers in ${counters.requests} request`
				+ `${counters.requests === 1 ? "" : "s"}.\n\n`
				+ "Every abstract matches what was deposited.");
			return;
		}

		const rank = {
			"authority-title": 0, "authority-conflict": 1, "authority-divergent": 2,
			"not-on-record": 3, "no-doi": 4, "authority-truncated": 5,
			"authority-missing": 6, "authority-dirty": 7, "authority-none": 8,
		};
		findings.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));

		const notes = [];
		if (unticked) {
			notes.push(`${unticked} differ${unticked === 1 ? "s" : ""} from the `
				+ "publisher's version without being a truncation of it, and "
				+ `${unticked === 1 ? "is" : "are"} left unticked — the deposited `
				+ "copy is not automatically the better one");
		}
		if (flagged) {
			notes.push(`${flagged} ${flagged === 1 ? "is" : "are"} reported only`);
		}
		if (sound) {
			notes.push(`${sound} matched what was deposited and ${sound === 1
				? "is" : "are"} not listed`);
		}

		const accepted = await AA.present(window, {
			spec: {
				title: "AutoAttach — abstracts against the publishers",
				verb: "Apply",
				autoLabel: "Safe fixes only",
				summary: `Checked ${checked} of ${targets.length} item`
					+ `${targets.length === 1 ? "" : "s"} — `
					+ `${findings.length} finding${findings.length === 1 ? "" : "s"}`
					+ (actionable ? ` (${actionable} fixable)` : ""),
				notes,
				columns: { left: "Item", right: "Against the record" },
				legend: "reported, not changed",
			},
			network: {
				sources: [...counters.sources],
				requests: counters.requests,
			},
			rows: findings.map((f, i) => ({
				ref: i,
				readOnly: !!f.readOnly,
				checked: !f.readOnly && !f.needsLook,
				auto: !f.readOnly && !f.needsLook,
				ambiguous: !!f.needsLook,
				score: typeof f.score === "number" ? f.score : null,
				left: { name: f.itemTitle || "(untitled)", note: f.itemAuthor },
				right: { name: f.label, note: f.detail },
				detail: {
					kind: "authority",
					itemID: f.itemID,
					itemKey: f.itemKey,
					itemTitle: f.itemTitle,
					itemAuthor: f.itemAuthor,
					itemDOI: f.doi || "",
					fieldName: f.field || "abstractNote",
					currentValue: f.abstract || "",
					proposedValue: f.value || "",
				},
			})),
		});

		const chosen = (accepted || []).map(i => findings[i]);
		const { ok, failed } = chosen.length
			? await this.apply(chosen)
			: { ok: 0, failed: 0 };

		const path = await AA.Report.safely(() => AA.Report.forAuthority({
			findings, accepted: chosen,
			totals: { checked, sound, requests: counters.requests },
		}));

		AA.finished(chosen.length
			? "Updated " + ok + (failed ? ", " + failed + " failed" : "")
			: "Nothing changed", path);
	},

	async apply(chosen) {
		const Journal = this.AA.Journal;
		const run = Journal.begin("authority", "Abstracts against the publishers");
		let ok = 0, failed = 0;
		for (const f of chosen) {
			if (f.readOnly || !f.field) continue;
			try {
				const item = await Zotero.Items.getAsync(f.itemID);
				if (!item) { failed++; continue; }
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
					why: String(f.label || "").split("\n")[0],
				});
				ok++;
			}
			catch (e) {
				failed++;
				Zotero.logError(e);
			}
		}
		await Journal.commit(run);
		return { ok, failed };
	},
};
