/*
 * AutoAttach - Check for Retractions.
 *
 * The first command here that uses the network.
 *
 * A retracted paper sitting in an included set is a serious problem for a
 * systematic review, and there is no practical way to check a hundred items by
 * hand. OpenAlex carries `is_retracted` as a single boolean on the work record
 * and takes fifty DOIs per request, so a 104-item corpus is three requests.
 *
 * Nothing is repaired, because a retraction is not damage to be fixed - it is a
 * fact about the paper. The only action offered is to tag the item so it is
 * visible and filterable in Zotero, and the decision about what to do with it
 * stays with the reviewer.
 *
 * Only OpenAlex is consulted. Crossref carries the same information through its
 * `relation` / `update-to` fields, and Retraction Watch data flows into
 * Crossref, so a second opinion is available if this ever proves to disagree
 * with itself - but one source that answers in one boolean is the right place
 * to start, and two sources that disagree need a policy for which wins.
 */

Zotero.AutoAttach.Retractions = {

	get AA() { return Zotero.AutoAttach; },

	API: "https://api.openalex.org/works",
	BATCH: 50,          // OpenAlex's documented ceiling for an OR filter
	TAG: "Retracted",

	// ------------------------------------------------------------- network --

	/*
	 * OpenAlex asks for an email so it can contact heavy users, and routes
	 * requests that supply one through a faster pool. It is optional, and the
	 * command works without it.
	 */
	contact() {
		const mail = String(this.AA.getPref("contactEmail") || "").trim();
		return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail) ? mail : "";
	},

	/*
	 * A DOI safe to drop into an OR filter.
	 *
	 * The filter separates alternatives with | and filters with , so a DOI
	 * containing either would not merely fail - it would silently change what
	 * the rest of the batch means. Those are vanishingly rare and are reported
	 * as uncheckable rather than sent.
	 */
	usable(doi) {
		return !!doi && !/[|,\s]/.test(doi);
	},

	async fetchBatch(dois) {
		const params = [
			"filter=doi:" + dois.join("|"),
			"select=doi,title,is_retracted,publication_year",
			"per-page=" + this.BATCH,
		];
		const mail = this.contact();
		if (mail) params.push("mailto=" + encodeURIComponent(mail));

		const req = await Zotero.HTTP.request("GET", this.API + "?" + params.join("&"), {
			responseType: "json",
			timeout: 30000,
			errorDelayMax: 0,
		});
		const body = req.response;
		const out = new Map();
		for (const w of (body && body.results) || []) {
			// Returned as a lowercased https://doi.org/… URL; normDOI reduces
			// both sides to the same bare form.
			const key = this.AA.normDOI(w.doi || "");
			if (key) out.set(key, w);
		}
		return out;
	},

	/*
	 * Looks up every DOI, in batches. Returns what was found and how many
	 * requests it took, so the dialog can say plainly what left the machine.
	 */
	async lookup(dois, onProgress) {
		const found = new Map();
		let requests = 0;
		for (let i = 0; i < dois.length; i += this.BATCH) {
			const chunk = dois.slice(i, i + this.BATCH);
			if (onProgress) onProgress(i + chunk.length, dois.length);
			const got = await this.fetchBatch(chunk);
			requests++;
			for (const [k, v] of got) found.set(k, v);
		}
		return { found, requests };
	},

	// -------------------------------------------------------------- command --

	async run(window) {
		const AA = this.AA;
		const items = AA.resolveTargetItems(window);
		if (!items.length) return;

		// Every item is accounted for, whether or not it can be checked. A
		// screening pass that quietly ignores the items without a DOI is worse
		// than useless - it reads as a clean bill of health.
		const withDOI = [];
		const findings = [];
		for (const item of items) {
			const raw = item.getField("DOI") || item.getExtraField?.("DOI") || "";
			const doi = AA.normDOI(raw);
			const base = {
				itemID: item.id,
				itemKey: item.key,
				libraryID: item.libraryID,
				itemTitle: item.getField("title") || "",
				itemAuthor: (item.getCreators()[0] || {}).lastName || "",
				doi,
			};
			if (!doi) {
				findings.push(Object.assign(base, {
					kind: "no-doi", readOnly: true,
					label: "No DOI in Zotero — skipped",
					detail: "Run 'Find Missing DOIs' first, then re-run this check.",
				}));
			}
			else if (!this.usable(doi)) {
				findings.push(Object.assign(base, {
					kind: "unusable-doi", readOnly: true,
					label: "Malformed DOI — cannot query",
					detail: doi + " — contains characters not allowed in batch queries.",
				}));
			}
			else {
				withDOI.push(Object.assign(base, { item }));
			}
		}

		if (!withDOI.length) {
			Services.prompt.alert(window, "AutoAttach",
				"None of the selected items have a DOI, so there is nothing to "
				+ "look up.\n\nRun the DOI fetcher first, or add them by hand.");
			return;
		}

		const pw = new Zotero.ProgressWindow({ closeOnClick: false });
		pw.changeHeadline("AutoAttach: checking " + withDOI.length + " DOIs");
		const progress = new pw.ItemProgress("", "Contacting OpenAlex…");
		pw.show();

		let found, requests;
		try {
			({ found, requests } = await this.lookup(
				withDOI.map(r => r.doi),
				(done, total) => {
					progress.setText(done + " / " + total);
					progress.setProgress(Math.round((done / total) * 100));
				}));
		}
		catch (e) {
			pw.close();
			Zotero.logError(e);
			Services.prompt.alert(window, "AutoAttach",
				"Could not reach OpenAlex.\n\n" + e
				+ "\n\nNothing has been changed. Try again when you are online.");
			return;
		}
		finally {
			try { pw.close(); } catch (e) { /* already closed */ }
		}

		let clean = 0;
		for (const r of withDOI) {
			const work = found.get(r.doi);
			if (!work) {
				findings.push(Object.assign({}, r, {
					kind: "not-found", readOnly: true, item: undefined,
					label: "DOI not found in OpenAlex",
					detail: `No OpenAlex record for ${r.doi} — verify retraction status manually.`,
				}));
			}
			else if (work.is_retracted) {
				const already = r.item.hasTag(this.TAG);
				findings.push(Object.assign({}, r, {
					kind: "retracted",
					readOnly: already,
					item: undefined,
					label: already
						? "RETRACTED (already tagged)"
						: "RETRACTED — flagged by OpenAlex",
					detail: already
						? "Item already carries the 'Retracted' tag."
						: `Will add the '${this.TAG}' tag in Zotero (item is not deleted).`,
					action: already ? null : "tag",
				}));
			}
			else {
				clean++;
			}
		}

		const retracted = findings.filter(f => f.kind === "retracted").length;
		const unknown = findings.filter(f =>
			f.kind === "not-found" || f.kind === "no-doi"
			|| f.kind === "unusable-doi").length;

		if (!findings.length) {
			Services.prompt.alert(window, "AutoAttach",
				`Checked ${withDOI.length} DOI${withDOI.length === 1 ? "" : "s"} `
				+ `against OpenAlex in ${requests} request`
				+ `${requests === 1 ? "" : "s"}.\n\n`
				+ "None of them are retracted.");
			await this.report(findings, [], { checked: withDOI.length, clean, requests });
			return;
		}

		// Retractions first. Everything else is bookkeeping.
		const rank = { retracted: 0, "not-found": 1, "no-doi": 2, "unusable-doi": 3 };
		findings.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));

		const notes = [];
		if (retracted) {
			notes.push(`⚠ ${retracted} retracted paper${retracted === 1 ? " was" : "s were"} detected in OpenAlex`);
		}
		if (clean) {
			notes.push(`${clean} item${clean === 1 ? " is" : "s are"} clean (not retracted)`);
		}
		if (unknown) {
			notes.push(`${unknown} item${unknown === 1 ? "" : "s"} had no DOI or could not be verified — run Find Missing DOIs first`);
		}
		notes.push("Accepted rows are tagged 'Retracted' in Zotero; items are never deleted");

		const accepted = await AA.present(window, {
			spec: {
				title: "AutoAttach — retractions",
				verb: "Tag",
				autoLabel: "Retractions only",
				summary: `Checked ${withDOI.length} item`
					+ `${withDOI.length === 1 ? "" : "s"} with DOIs — `
					+ (retracted
						? `${retracted} RETRACTED`
						: "0 retracted")
					+ (clean ? `, ${clean} clean` : "")
					+ (unknown ? ` (${unknown} without DOI / unverified)` : ""),
				notes,
				columns: { left: "Item", right: "Status" },
				legend: "could not be checked",
				showScore: false,
			},
			network: { sources: ["OpenAlex"], requests },
			rows: findings.map((f, i) => ({
				ref: i,
				readOnly: !!f.readOnly,
				checked: f.action === "tag",
				auto: f.action === "tag",
				left: { name: f.itemTitle || "(untitled)", note: f.itemAuthor },
				right: { name: f.label, note: f.detail },
				detail: {
					kind: "retractions",
					itemID: f.itemID,
					itemKey: f.itemKey,
					itemTitle: f.itemTitle,
					itemAuthor: f.itemAuthor,
					itemDOI: f.doi || "",
					fieldName: "Tag",
					currentValue: f.action === "tag" ? "(not tagged)" : f.label,
					proposedValue: f.action === "tag" ? this.TAG : "",
				},
			})),
		});

		const chosen = (accepted || []).map(i => findings[i]);
		const { ok, failed } = chosen.length
			? await this.apply(chosen)
			: { ok: 0, failed: 0 };

		const path = await this.report(findings, chosen,
			{ checked: withDOI.length, clean, requests });

		AA.finished(chosen.length
			? "Tagged " + ok + (failed ? ", " + failed + " failed" : "")
			: (retracted ? retracted + " retracted, nothing tagged" : "Nothing changed"),
			path);
	},

	async apply(chosen) {
		const Journal = this.AA.Journal;
		const run = Journal.begin("retractions", "Check for retractions");
		let ok = 0, failed = 0;
		for (const f of chosen) {
			if (f.action !== "tag") continue;
			try {
				const item = await Zotero.Items.getAsync(f.itemID);
				if (!item || item.hasTag(this.TAG)) { failed += item ? 0 : 1; continue; }
				// A manual tag, not an automatic one: automatic tags are swept
				// away wholesale by Zotero's own tag cleanup, and this is not a
				// label anyone should lose by accident.
				item.addTag(this.TAG, 0);
				await item.saveTx();
				Journal.record(run, {
					type: "tag",
					libraryID: item.libraryID,
					itemID: item.id,
					itemKey: item.key,
					itemTitle: f.itemTitle,
					tag: this.TAG,
					why: "OpenAlex reports this DOI as retracted",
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

	report(findings, accepted, totals) {
		return this.AA.Report.safely(() =>
			this.AA.Report.forRetractions({ findings, accepted, totals }));
	},
};
