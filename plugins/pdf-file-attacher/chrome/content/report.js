/*
 * AutoAttach - CSV reports.
 *
 * The journal (journal.js) records what changed. A report records what was
 * *decided* - including the rows left unticked, the findings that could only be
 * reported, and the files that matched nothing at all. For a systematic review
 * that difference is the whole point: "sixty-four of 104 items were matched to
 * a full text" is only defensible alongside "and here is what happened to the
 * other forty".
 *
 * Reports are written to autoattach-reports/ in the Zotero data directory, one
 * file per run, and never read back. They are an export, not a store.
 */

Zotero.AutoAttach.Report = {

	get AA() { return Zotero.AutoAttach; },

	async dir() {
		const dir = PathUtils.join(Zotero.DataDirectory.dir, "autoattach-reports");
		await IOUtils.makeDirectory(dir, { ignoreExisting: true });
		return dir;
	},

	stamp(d = new Date()) {
		const p = n => String(n).padStart(2, "0");
		return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate())
			+ "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
	},

	// ---------------------------------------------------------------- csv ---

	/*
	 * One CSV field, RFC 4180 quoted.
	 *
	 * The leading apostrophe on anything starting =, +, - or @ is not
	 * cosmetic. Spreadsheets treat those as the start of a formula, so a title
	 * beginning "=" - or the far more common "-" of a subtitle - would be
	 * evaluated rather than displayed, and a crafted one would be a live
	 * injection into whatever the report is opened with. A report of somebody
	 * else's bibliography is exactly the sort of file that gets opened without
	 * thinking.
	 */
	field(v) {
		let s = v == null ? "" : String(v);
		if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
		if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
		return s;
	},

	rowText(values) {
		return values.map(v => this.field(v)).join(",");
	},

	/*
	 * Written with a UTF-8 byte order mark.
	 *
	 * Excel on Windows reads a BOM-less UTF-8 CSV as the system code page,
	 * which turns every accented author name into mojibake. The BOM costs
	 * three bytes and is ignored by everything else that matters.
	 */
	async write(name, columns, rows) {
		const dir = await this.dir();
		const path = PathUtils.join(dir, name);
		const lines = [this.rowText(columns)];
		for (const r of rows) lines.push(this.rowText(columns.map(c => r[c])));
		await IOUtils.writeUTF8(path, "﻿" + lines.join("\r\n") + "\r\n");
		return path;
	},

	// ------------------------------------------------------------ reports ---

	/*
	 * The matcher's plan. Every file that was read gets a line, whether it was
	 * matched, offered and declined, or never matched at all - the last of
	 * those being the ones worth chasing by hand.
	 */
	async forMatch({ plan, accepted, sigs, candidates, folder }) {
		const applied = new Set((accepted || []).map(r => r.fileIndex));
		const seen = new Set();
		const rows = [];

		for (const r of plan) {
			seen.add(r.fileIndex);
			rows.push({
				// Single words, deliberately. This column exists to be sorted,
				// filtered and pivoted on; a value containing a comma would be
				// quoted on every row and is awkward to match against.
				decision: applied.has(r.fileIndex) ? "attached"
					: r.auto ? "declined" : "review",
				file: r.filename,
				score: r.score,
				margin: r.margin,
				evidence: r.reason,
				close_call: r.ambiguous ? "yes" : "",
				rival: r.rivalTitle || "",
				item_key: r.itemKey,
				item_title: r.itemTitle,
				item_author: r.itemAuthor,
				item_year: r.itemYear,
				path: r.path,
			});
		}

		// Files that scored below the review threshold against everything.
		for (let i = 0; i < sigs.length; i++) {
			if (seen.has(i)) continue;
			rows.push({
				decision: sigs[i].error ? "unreadable" : "unmatched",
				file: sigs[i].filename,
				score: "", margin: "",
				evidence: sigs[i].error || "nothing scored above the review threshold",
				close_call: "", rival: "",
				item_key: "", item_title: "", item_author: "", item_year: "",
				path: sigs[i].path,
			});
		}

		// Items that ended the run still without a file.
		const took = new Set(plan.filter(r => applied.has(r.fileIndex)).map(r => r.itemKey));
		for (const c of candidates) {
			if (took.has(c.key)) continue;
			rows.push({
				decision: "still-no-pdf",
				file: "", score: "", margin: "",
				evidence: c.doi ? "" : "no DOI on the item, so only the title could be used",
				close_call: "", rival: "",
				item_key: c.key,
				item_title: c.title,
				item_author: c.firstAuthor,
				item_year: c.year,
				path: "",
			});
		}

		return this.write(
			this.stamp() + "-find-pdfs.csv",
			["decision", "file", "score", "margin", "evidence", "close_call",
				"rival", "item_key", "item_title", "item_author", "item_year", "path"],
			rows);
	},

	/* The verifier's findings, repaired and reported alike. */
	async forVerify({ findings, accepted }) {
		const applied = new Set(accepted || []);
		const rows = findings.map(f => ({
			decision: f.readOnly ? "reported"
				: applied.has(f) ? "fixed" : "declined",
			finding: f.kind,
			item_key: f.itemKey || "",
			item_title: f.itemTitle,
			item_author: f.itemAuthor,
			field: f.field || "",
			what: f.label,
			detail: f.detail,
			coverage: typeof f.score === "number" ? Math.round(f.score * 100) + "%" : "",
			new_value: f.value || "",
		}));

		return this.write(
			this.stamp() + "-titles-abstracts.csv",
			["decision", "finding", "item_key", "item_title", "item_author",
				"field", "what", "detail", "coverage", "new_value"],
			rows);
	},

	/*
	 * Retraction screening. Clean items are written out too, unlike in the
	 * dialog: the value of this record is that it says how many were checked
	 * and found sound, not only which were not.
	 */
	async forRetractions({ findings, accepted, totals }) {
		const applied = new Set(accepted || []);
		const rows = findings.map(f => ({
			status: f.kind === "retracted" ? "RETRACTED" : f.kind,
			action: applied.has(f) ? "tagged"
				: f.kind === "retracted" ? (f.readOnly ? "already tagged" : "not tagged")
					: "",
			item_key: f.itemKey || "",
			item_title: f.itemTitle,
			item_author: f.itemAuthor,
			doi: f.doi || "",
			detail: f.detail,
		}));
		// One line standing for every item that came back sound, so the totals
		// in the file add up to the selection without listing all of them.
		if (totals && totals.clean) {
			rows.push({
				status: "not retracted",
				action: "",
				item_key: "", item_title: "", item_author: "", doi: "",
				detail: `${totals.clean} item${totals.clean === 1 ? "" : "s"} checked `
					+ `against OpenAlex and not retracted, in ${totals.requests} request`
					+ `${totals.requests === 1 ? "" : "s"}`,
			});
		}
		return this.write(
			this.stamp() + "-retractions.csv",
			["status", "action", "item_key", "item_title", "item_author", "doi", "detail"],
			rows);
	},

	/*
	 * DOI lookups. The candidate title is a column of its own rather than
	 * buried in a note: it is the one field a reviewer needs to eyeball to
	 * judge whether a DOI was accepted correctly, and it should not require
	 * opening anything else to see it.
	 */
	async forDOIs({ findings, accepted, totals }) {
		const applied = new Set(accepted || []);
		const rows = findings.map(f => ({
			outcome: applied.has(f) ? "written"
				: f.readOnly ? f.kind
					: "offered",
			confidence: f.kind,
			item_key: f.itemKey || "",
			item_title: f.itemTitle,
			item_author: f.firstAuthor || "",
			item_year: f.year || "",
			doi: f.value || "",
			matched_title: f.candidateTitle || "",
			title_similarity: typeof f.score === "number"
				? Math.round(f.score * 100) + "%" : "",
			evidence: String(f.detail || "").split("\n")[0],
		}));
		if (totals && totals.hadDOI) {
			rows.push({
				outcome: "skipped", confidence: "already had a DOI",
				item_key: "", item_title: "", item_author: "", item_year: "",
				doi: "", matched_title: "", title_similarity: "",
				evidence: `${totals.hadDOI} item${totals.hadDOI === 1 ? "" : "s"} `
					+ "already had one and were not looked up",
			});
		}
		return this.write(
			this.stamp() + "-dois.csv",
			["outcome", "confidence", "item_key", "item_title", "item_author",
				"item_year", "doi", "matched_title", "title_similarity", "evidence"],
			rows);
	},

	/*
	 * Abstracts against the publishers. Both texts go in full: the point of
	 * this record is that a reviewer can see what was replaced with what
	 * without opening Zotero, and a truncated column would defeat that.
	 */
	async forAuthority({ findings, accepted, totals }) {
		const applied = new Set(accepted || []);
		const rows = findings.map(f => ({
			outcome: applied.has(f) ? "applied"
				: f.readOnly ? "reported" : "declined",
			finding: f.kind,
			item_key: f.itemKey || "",
			item_title: f.itemTitle,
			item_author: f.itemAuthor,
			doi: f.doi || "",
			similarity: typeof f.score === "number"
				? Math.round(f.score * 100) + "%" : "",
			what: String(f.label || "").split("\n")[0],
			publisher_title: f.authorityTitle || "",
			publisher_abstract: f.authorityAbstract || "",
		}));
		if (totals && totals.sound) {
			rows.push({
				outcome: "matched", finding: "", item_key: "", item_title: "",
				item_author: "", doi: "", similarity: "",
				what: `${totals.sound} item${totals.sound === 1 ? "" : "s"} matched `
					+ `what the publisher deposited, in ${totals.requests} request`
					+ `${totals.requests === 1 ? "" : "s"}`,
				publisher_title: "", publisher_abstract: "",
			});
		}
		return this.write(
			this.stamp() + "-abstracts-authority.csv",
			["outcome", "finding", "item_key", "item_title", "item_author", "doi",
				"similarity", "what", "publisher_title", "publisher_abstract"],
			rows);
	},

	/* The whole journal: every change this plugin has made that is still on record. */
	async forHistory(runs) {
		const rows = [];
		for (const run of runs) {
			for (const a of run.actions || []) {
				rows.push({
					run: run.id,
					when: run.started,
					command: run.label || run.command,
					change: a.type,
					item_key: a.itemKey || "",
					item_title: a.itemTitle || "",
					file: a.filename || a.path || "",
					field: a.field || "",
					previous_value: a.from == null ? "" : a.from,
					new_value: a.to == null ? "" : a.to,
					why: a.why || a.reason || "",
					score: a.score == null ? "" : a.score,
					reversed: a.undoneAt || (a.undoable === false ? "cannot be" : ""),
				});
			}
		}
		return this.write(
			this.stamp() + "-history.csv",
			["run", "when", "command", "change", "item_key", "item_title", "file",
				"field", "previous_value", "new_value", "why", "score", "reversed"],
			rows);
	},

	// ------------------------------------------------------------ command ---

	/*
	 * Reports are written quietly - a run that produced one says so in its
	 * completion notice rather than interrupting with a file picker. This is
	 * how the folder gets opened.
	 */
	async openFolder(window) {
		try {
			const dir = await this.dir();
			const files = await IOUtils.getChildren(dir);
			if (!files.length) {
				Services.prompt.alert(window, "AutoAttach",
					"No reports yet.\n\nOne is written each time a run changes "
					+ "something, to:\n\n" + dir);
				return;
			}
			Zotero.File.reveal(dir);
		}
		catch (e) {
			this.AA.reportError(window, e);
		}
	},

	async exportHistory(window) {
		const runs = await this.AA.Journal.load();
		if (!runs.length) {
			Services.prompt.alert(window, "AutoAttach",
				"No AutoAttach run has changed anything yet, so there is no "
				+ "history to export.");
			return;
		}
		const path = await this.forHistory(runs);
		const changes = runs.reduce((n, r) => n + (r.actions || []).length, 0);
		const pw = new Zotero.ProgressWindow();
		pw.changeHeadline("AutoAttach");
		pw.addDescription(`Exported ${changes} change`
			+ `${changes === 1 ? "" : "s"} from ${runs.length} run`
			+ `${runs.length === 1 ? "" : "s"}`);
		pw.show();
		pw.startCloseTimer(6000);
		try { Zotero.File.reveal(path); } catch (e) { /* folder is enough */ }
	},

	/*
	 * Never lets a reporting failure take down the run that produced it. The
	 * work is already done and saved by this point; a full disk should cost the
	 * report, not the result.
	 */
	async safely(fn) {
		if (!this.AA.getPref("writeRunReport")) return "";
		try {
			return await fn();
		}
		catch (e) {
			Zotero.logError(e);
			Zotero.debug("AutoAttach: report not written - " + e);
			return "";
		}
	},
};
