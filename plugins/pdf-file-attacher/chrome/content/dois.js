/*
 * AutoAttach - Find Missing DOIs.
 *
 * Reverse lookup: given an item's title, author and year, find its DOI.
 *
 * This is the highest-leverage command here, because a DOI is the input to
 * everything else. An item without one can only ever be matched to a PDF by
 * fuzzy title, capped at 0.90 and prone to error; give it a DOI and the matcher
 * hits it at 1.00 on an exact identifier. The same DOI is what Zotero's own
 * Find Available PDF needs before it will look for a file at all, and what the
 * retraction check needs before it can screen the item.
 *
 * It is also the most dangerous command here, which is why the acceptance rule
 * below is so strict. A silently wrong DOI in a systematic review propagates
 * into the deduplication, the retraction screening and the final reference
 * list, and nothing downstream will ever question it. A blank field is a known
 * unknown; a wrong DOI is a false certainty.
 *
 *   Query: Coverage and determinants of modern contraceptive use in
 *          sub-Saharan Africa, author Ahinkorah
 *   Crossref's top hit, score 49.6:
 *          Predictors of modern contraceptive use among adolescent girls and
 *          young women in sub-Saharan Africa
 *
 * Same author, same region, same year, high score, different paper. That is a
 * real result from the live API, and it is why relevance score is never used as
 * evidence here - only as an ordering. Crossref's score is unbounded and it
 * returns a top hit for anything.
 */

Zotero.AutoAttach.DOIs = {

	get AA() { return Zotero.AutoAttach; },

	CROSSREF: "https://api.crossref.org/works",
	OPENALEX: "https://api.openalex.org/works",

	/* Between requests. Neither API publishes a hard limit for the polite pool;
	   this is roughly six a second, which no one will object to. */
	PAUSE_MS: 150,

	// ---------------------------------------------------------- thresholds --

	/* Below this a title is not the same paper, whatever else agrees. */
	MIN_TITLE: 0.85,
	/* At or above this the titles are effectively identical. */
	SURE_TITLE: 0.95,
	/* Online-first and issue dates disagree by a year routinely. */
	YEAR_SLACK: 1,

	async pause(ms) {
		try { await new Promise(r => setTimeout(r, ms)); }
		catch (e) { /* no timer in this scope; carry on */ }
	},

	contact() {
		const mail = String(this.AA.getPref("contactEmail") || "").trim();
		return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail) ? mail : "";
	},

	// ------------------------------------------------------------ sources ---

	surname(full) {
		const parts = String(full || "").trim().split(/\s+/);
		return parts.length ? parts[parts.length - 1] : "";
	},

	async searchCrossref(item) {
		const params = [
			"query.bibliographic=" + encodeURIComponent(item.title),
			"rows=5",
			"select=DOI,title,author,issued,container-title,type",
		];
		if (item.firstAuthor) {
			params.push("query.author=" + encodeURIComponent(item.firstAuthor));
		}
		const mail = this.contact();
		if (mail) params.push("mailto=" + encodeURIComponent(mail));

		const req = await Zotero.HTTP.request("GET",
			this.CROSSREF + "?" + params.join("&"),
			{ responseType: "json", timeout: 30000 });

		const items = ((req.response || {}).message || {}).items || [];
		const AA = this.AA;
		return items.map(w => ({
			doi: AA.normDOI(w.DOI || ""),
			// Crossref returns entity-encoded titles and container names.
			title: AA.decodeEntities((w.title || [])[0] || ""),
			authors: (w.author || [])
				.map(a => AA.decodeEntities(a.family || this.surname(a.name))),
			year: (((w.issued || {})["date-parts"] || [])[0] || [])[0] || null,
			container: AA.decodeEntities((w["container-title"] || [])[0] || ""),
			type: w.type || "",
			source: "Crossref",
		})).filter(c => c.doi && c.title);
	},

	/*
	 * A title reduced to something OpenAlex's `title.search` filter will
	 * actually match.
	 *
	 * Two separate problems, both verified against the live API:
	 *
	 *   - A colon in the value breaks the filter. `filter=key:value` is parsed
	 *     on that character, so a subtitle silently yields zero results rather
	 *     than an error. Academic titles carry subtitles as a matter of course,
	 *     so this quietly disabled the fallback source for much of a corpus.
	 *   - Even with the colon removed, the subtitle words themselves usually
	 *     prevent a match, because OpenAlex commonly stores only the main
	 *     title. Searching "Preparing African youths for the future of work:
	 *     The case of Rwanda" finds nothing; searching "Preparing African youths
	 *     for the future of work" finds the paper.
	 *
	 * So the search uses the main title only. Narrowing the *query* costs
	 * nothing in safety: the candidate is still judged against the item's full
	 * title, and titleSimilarity() scores containment at 0.97, so a stored main
	 * title still clears the bar without the subtitle having to be invented.
	 */
	/* A main title shorter than this is too generic to search on alone —
	   "AI: a review of machine learning in health" must not become "AI". */
	MIN_MAIN_TITLE: 20,

	searchableTitle(title) {
		let t = String(title || "");
		const brk = t.search(/[:;–—]/);
		if (brk >= this.MIN_MAIN_TITLE) t = t.slice(0, brk);
		// Commas and pipes separate filters and alternatives in the query.
		return t.replace(/[,|:;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 220);
	},

	async searchOpenAlex(item) {
		const q = this.searchableTitle(item.title);
		if (q.length < 12) return [];
		const params = [
			"filter=title.search:" + encodeURIComponent(q),
			"per-page=5",
			"select=doi,title,authorships,publication_year,type",
		];
		const mail = this.contact();
		if (mail) params.push("mailto=" + encodeURIComponent(mail));

		const req = await Zotero.HTTP.request("GET",
			this.OPENALEX + "?" + params.join("&"),
			{ responseType: "json", timeout: 30000 });

		const results = (req.response || {}).results || [];
		return results.map(w => ({
			doi: this.AA.normDOI(w.doi || ""),
			title: w.title || "",
			authors: (w.authorships || [])
				.map(a => this.surname((a.author || {}).display_name)),
			year: w.publication_year || null,
			container: "",
			type: w.type || "",
			source: "OpenAlex",
		})).filter(c => c.doi && c.title);
	},

	// ----------------------------------------------------------- judgement --

	/*
	 * Whether a candidate is the same work as the item.
	 *
	 * Three independent signals, and the rule is deliberately asymmetric: a
	 * signal that actively disagrees rejects the candidate outright, while a
	 * signal that cannot be checked only downgrades it. Not knowing the year is
	 * not evidence of anything; knowing it and finding it four years out is.
	 */
	judge(item, cand) {
		const AA = this.AA;
		const titleSim = AA.titleSimilarity(item.title, cand.title);
		if (titleSim < this.MIN_TITLE) {
			return { tier: "reject", titleSim, why: "different title" };
		}

		const notes = [];
		let contradiction = "";

		// -- author
		let author = "unknown";
		if (item.firstAuthor && cand.authors.length) {
			const want = AA.norm(item.firstAuthor);
			const got = cand.authors.map(a => AA.norm(a)).filter(Boolean);
			if (want.length > 2 && got.some(g => g === want || g.includes(want)
				|| want.includes(g))) {
				author = "match";
				notes.push("author " + item.firstAuthor);
			}
			else {
				author = "clash";
				contradiction = `first author ${item.firstAuthor} is not among the `
					+ `authors returned (${cand.authors.slice(0, 3).join(", ")})`;
			}
		}

		// -- year
		let year = "unknown";
		if (item.year && cand.year) {
			const gap = Math.abs(Number(item.year) - Number(cand.year));
			if (gap <= this.YEAR_SLACK) {
				year = "match";
				notes.push("year " + cand.year);
			}
			else {
				year = "clash";
				contradiction = contradiction
					|| `year ${cand.year} against ${item.year}`;
			}
		}

		/*
		 * A contradiction rejects even a perfect title. Two papers can share a
		 * title - a preprint and its published version, a report and its
		 * revision - and the author and year are what tell them apart.
		 */
		if (contradiction) {
			return { tier: "reject", titleSim, why: contradiction };
		}

		const evidence = notes.length ? " + " + notes.join(", ") : "";
		if (titleSim >= this.SURE_TITLE && author === "match" && year === "match") {
			return {
				tier: "confirmed", titleSim,
				why: `title ${Math.round(titleSim * 100)}%${evidence}`,
			};
		}
		if (titleSim >= this.SURE_TITLE) {
			return {
				tier: "probable", titleSim,
				why: `title ${Math.round(titleSim * 100)}%${evidence}`
					+ ` — ${author === "unknown" && year === "unknown"
						? "no author or year on this item to corroborate with"
						: author === "unknown" ? "no author to corroborate with"
							: "no year to corroborate with"}`,
			};
		}
		return {
			tier: "possible", titleSim,
			why: `title only ${Math.round(titleSim * 100)}%${evidence}`,
		};
	},

	/* The best candidate across a set of results, if any survives. */
	best(item, candidates) {
		const rank = { confirmed: 3, probable: 2, possible: 1 };
		let winner = null;
		for (const c of candidates) {
			const v = this.judge(item, c);
			if (v.tier === "reject") continue;
			if (!winner || rank[v.tier] > rank[winner.verdict.tier]
				|| (rank[v.tier] === rank[winner.verdict.tier]
					&& v.titleSim > winner.verdict.titleSim)) {
				winner = { cand: c, verdict: v };
			}
		}
		return winner;
	},

	/*
	 * Crossref first: it is the registration agency for most journal DOIs, so
	 * where it has an answer that answer is authoritative. OpenAlex second, and
	 * only when Crossref produced nothing worth taking - its coverage of grey
	 * literature, preprints and reports is much better, which is exactly the
	 * material Crossref does not hold.
	 */
	/*
	 * Returns { found, asked, failed } — not just the hit.
	 *
	 * `asked` is how many sources actually answered. Without it, a source that
	 * is failing on every request is indistinguishable from a source that
	 * looked and found nothing, and the run reports "no DOI found" for items it
	 * never really checked. That is the same mistake the retraction command was
	 * explicitly built to avoid — an item that could not be checked is not an
	 * item that came back clean — and it had crept back in here.
	 */
	async find(item, counters) {
		let found = null;
		let asked = 0;
		const failed = [];

		try {
			const cands = await this.searchCrossref(item);
			counters.requests++;
			counters.sources.add("Crossref");
			asked++;
			found = this.best(item, cands);
		}
		catch (e) {
			counters.errors++;
			failed.push("Crossref");
			counters.failures.Crossref = (counters.failures.Crossref || 0) + 1;
			if (!counters.lastError) counters.lastError = String(e);
			Zotero.debug("AutoAttach/DOIs: Crossref failed - " + e);
		}

		if (found && found.verdict.tier === "confirmed") {
			return { found, asked, failed };
		}

		await this.pause(this.PAUSE_MS);
		try {
			const cands = await this.searchOpenAlex(item);
			counters.requests++;
			counters.sources.add("OpenAlex");
			asked++;
			const alt = this.best(item, cands);
			const rank = { confirmed: 3, probable: 2, possible: 1 };
			if (alt && (!found || rank[alt.verdict.tier] > rank[found.verdict.tier])) {
				found = alt;
			}
		}
		catch (e) {
			counters.errors++;
			failed.push("OpenAlex");
			counters.failures.OpenAlex = (counters.failures.OpenAlex || 0) + 1;
			if (!counters.lastError) counters.lastError = String(e);
			Zotero.debug("AutoAttach/DOIs: OpenAlex failed - " + e);
		}
		return { found, asked, failed };
	},

	// ------------------------------------------------------------ command ---

	async run(window) {
		const AA = this.AA;
		const items = AA.resolveTargetItems(window);
		if (!items.length) return;

		const targets = [];
		const findings = [];
		let hadDOI = 0;
		for (const item of items) {
			const existing = AA.normDOI(item.getField("DOI") || "");
			const title = item.getField("title") || "";
			const creators = item.getCreators();
			const base = {
				itemID: item.id,
				itemKey: item.key,
				libraryID: item.libraryID,
				itemTitle: title,
				firstAuthor: creators.length ? creators[0].lastName : "",
				year: (String(item.getField("date") || "")
					.match(/(19|20)\d{2}/) || [""])[0],
			};
			if (existing) { hadDOI++; continue; }
			if (!title || title.length < 12) {
				findings.push(Object.assign(base, {
					kind: "no-title", readOnly: true,
					label: "Too little to search on",
					detail: "a DOI is looked up by title, and this item has "
						+ (title ? "a very short one" : "none"),
				}));
				continue;
			}
			targets.push(Object.assign(base, { title }));
		}

		if (!targets.length) {
			Services.prompt.alert(window, "AutoAttach",
				hadDOI
					? `All ${hadDOI} selected item${hadDOI === 1 ? "" : "s"} already `
						+ "have a DOI.\n\nNothing to look up."
					: "None of the selected items have enough of a title to search on.");
			return;
		}

		const pw = new Zotero.ProgressWindow({ closeOnClick: false });
		pw.changeHeadline("AutoAttach: looking up " + targets.length + " DOIs");
		const progress = new pw.ItemProgress("", "Starting…");
		pw.show();

		const counters = {
			requests: 0, errors: 0, sources: new Set(),
			failures: {}, lastError: "",
		};
		let notFound = 0, unchecked = 0;
		try {
			for (let n = 0; n < targets.length; n++) {
				const t = targets[n];
				progress.setText((n + 1) + " / " + targets.length + "  "
					+ t.title.slice(0, 44));
				progress.setProgress(Math.round(((n + 1) / targets.length) * 100));

				const { found: hit, asked, failed } = await this.find(t, counters);
				if (!hit && !asked) {
					// Nothing answered. Reporting this as "no DOI found" would
					// be a claim the run is in no position to make.
					unchecked++;
					findings.push(Object.assign({}, t, {
						kind: "lookup-failed", readOnly: true,
						label: "Could not be looked up",
						detail: failed.join(" and ") + " did not answer — this item "
							+ "has not been checked, and is not known to be without "
							+ "a DOI",
					}));
				}
				else if (!hit) {
					notFound++;
					findings.push(Object.assign({}, t, {
						kind: "not-found", readOnly: true,
						label: "No DOI found",
						detail: (failed.length
							? failed.join(" and ") + " did not answer; "
								+ (asked === 1 ? "the other source" : "the others")
								+ " found nothing close enough"
							: "nothing in Crossref or OpenAlex matched this title "
								+ "closely enough to be worth offering"),
					}));
				}
				else {
					findings.push(Object.assign({}, t, {
						kind: hit.verdict.tier,
						needsLook: hit.verdict.tier !== "confirmed",
						score: hit.verdict.titleSim,
						label: hit.cand.doi,
						detail: hit.verdict.why + " — " + hit.cand.source
							+ (hit.cand.container ? ", " + hit.cand.container : "")
							+ "\n" + hit.cand.title,
						value: hit.cand.doi,
						field: "DOI",
						candidateTitle: hit.cand.title,
					}));
				}
				if (n < targets.length - 1) await this.pause(this.PAUSE_MS);
			}
		}
		finally {
			try { pw.close(); } catch (e) { /* already closed */ }
		}

		if (counters.errors && !findings.some(f => f.value)) {
			Services.prompt.alert(window, "AutoAttach",
				"Could not reach Crossref or OpenAlex.\n\nNothing has been "
				+ "changed. Try again when you are online.");
			return;
		}

		const confirmed = findings.filter(f => f.kind === "confirmed").length;
		const uncertain = findings.filter(f => f.needsLook).length;

		const rank = { confirmed: 0, probable: 1, possible: 2,
			"lookup-failed": 3, "not-found": 4, "no-title": 5 };
		findings.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9)
			|| (b.score || 0) - (a.score || 0));

		const notes = [];
		/*
		 * A source failing on nearly every request is one problem, not ninety.
		 * Said plainly and first, because it changes what every other number in
		 * this dialog means.
		 */
		for (const [name, n] of Object.entries(counters.failures)) {
			if (n >= Math.max(3, targets.length / 2)) {
				notes.push(`⚠ ${name} failed on ${n} of ${targets.length} lookups — `
					+ "results below are effectively from the other source alone"
					+ (counters.lastError
						? ` (${counters.lastError.slice(0, 120)})` : ""));
			}
		}
		if (unchecked) {
			notes.push(`${unchecked} could not be looked up at all and ${unchecked === 1
				? "is" : "are"} listed separately — not checked is not the same as `
				+ "having no DOI");
		}
		if (hadDOI) {
			notes.push(`${hadDOI} selected item${hadDOI === 1 ? "" : "s"} already `
				+ `had a DOI and ${hadDOI === 1 ? "was" : "were"} skipped`);
		}
		if (uncertain) {
			notes.push(`${uncertain} ${uncertain === 1 ? "is" : "are"} offered but `
				+ "unticked — the title matched, but not everything could be "
				+ "corroborated. Read the returned title before accepting");
		}
		notes.push("A wrong DOI is worse than none, so anything a returned author "
			+ "or year contradicted was discarded rather than shown");

		const accepted = await AA.present(window, {
			spec: {
				title: "AutoAttach — missing DOIs",
				verb: "Write",
				autoLabel: "Confirmed only",
				summary: `Looked up ${targets.length} item`
					+ `${targets.length === 1 ? "" : "s"} — ${confirmed} confirmed`
					+ (uncertain ? `, ${uncertain} to check` : "")
					+ (notFound ? `, ${notFound} not found` : "")
					+ (unchecked ? `, ${unchecked} not checked` : ""),
				notes,
				columns: { left: "Item", right: "DOI found" },
				legend: "could not be looked up",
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
				left: {
					name: f.itemTitle || "(untitled)",
					note: [f.firstAuthor, f.year].filter(Boolean).join(" "),
				},
				right: { name: f.label, note: f.detail },
				detail: {
					kind: "dois",
					itemID: f.itemID,
					itemKey: f.itemKey,
					itemTitle: f.itemTitle,
					itemAuthor: f.firstAuthor,
					itemYear: f.year,
					fieldName: "DOI",
					currentValue: "(none)",
					proposedValue: f.value || "",
					candidateTitle: f.candidateTitle || "",
				},
			})),
		});

		const chosen = (accepted || []).map(i => findings[i]);
		const { ok, failed } = chosen.length
			? await this.apply(chosen)
			: { ok: 0, failed: 0 };

		const path = await AA.Report.safely(() => AA.Report.forDOIs({
			findings, accepted: chosen,
			totals: { looked: targets.length, hadDOI, requests: counters.requests },
		}));

		if (ok) {
			// The whole point of this command is what it unblocks.
			AA.finished(`Wrote ${ok} DOI${ok === 1 ? "" : "s"}`
				+ (failed ? ", " + failed + " failed" : "")
				+ " — now re-run Find PDFs, or Zotero's Find Available PDF",
				path);
		}
		else {
			AA.finished("Nothing changed", path);
		}
	},

	async apply(chosen) {
		const Journal = this.AA.Journal;
		const run = Journal.begin("dois", "Find missing DOIs");
		let ok = 0, failed = 0;
		for (const f of chosen) {
			if (f.readOnly || !f.value) continue;
			try {
				const item = await Zotero.Items.getAsync(f.itemID);
				if (!item) { failed++; continue; }
				const from = item.getField("DOI") || "";
				// Never overwrites. An item that gained a DOI between the lookup
				// and the write is left alone rather than argued with.
				if (from) { failed++; continue; }

				item.setField("DOI", f.value);
				await item.saveTx();
				Journal.record(run, {
					type: "field",
					libraryID: item.libraryID,
					itemID: item.id,
					itemKey: item.key,
					itemTitle: f.itemTitle,
					field: "DOI",
					from,
					to: f.value,
					why: f.detail ? String(f.detail).split("\n")[0] : "looked up",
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
