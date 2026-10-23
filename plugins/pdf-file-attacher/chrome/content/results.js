/*
 * AutoAttach - shared review dialog & Further Review Inspector.
 *
 * Contract - window.arguments[0]:
 *   Zotero    the opener's instance, because a dialog scope has no global one
 *   spec      { title, verb, summary, notes[], columns:{left,right},
 *               legend, showScore }
 *   rows      [ { ref, checked, auto, ambiguous, readOnly, score, margin,
 *                 left:{name,note,warn}, right:{name,note}, detail:{} } ]
 *   network   { sources:[...], requests:N } on runs that went online
 *   actions   { openFile(p), revealFile(p), selectItem(id) }
 *   accepted  written back: the `ref` of every ticked row, or null on cancel
 *   loaded    written back: proof the document ran
 */

var AutoAttachResults = {
	args: null,
	spec: null,
	rows: null,
	activeFilter: "all",
	searchQuery: "",
	inspectorOpen: false,
	inspectedIndex: 0,
	done: false,

	log(msg) {
		try {
			const Z = window.arguments && window.arguments[0]
				&& window.arguments[0].Zotero;
			if (Z && Z.debug) Z.debug("AutoAttach: " + msg);
		}
		catch (e) { /* logging must not break the dialog */ }
	},

	el(tag, cls, text) {
		const e = document.createElement(tag);
		if (cls) e.className = cls;
		if (text != null) e.textContent = text;
		return e;
	},

	on(id, fn) {
		const node = document.getElementById(id);
		if (node) node.addEventListener("click", fn);
	},

	load() {
		try {
			if (window.arguments && window.arguments[0]) {
				window.arguments[0].loaded = true;
			}
			this.log("results dialog document loaded");
			this.build();
		}
		catch (e) {
			try {
				const box = document.getElementById("aa-sub");
				if (box) {
					box.textContent = "AutoAttach failed to draw this list: " + e;
				}
			}
			catch (ignored) { /* nothing else we can do from here */ }
			this.log("draw failed: " + e);
		}
	},

	build() {
		this.args = window.arguments[0];
		this.spec = this.args.spec || {};
		this.rows = this.args.rows || [];
		const spec = this.spec, rows = this.rows;
		const autoCount = rows.filter(r => r.auto && !r.readOnly).length;
		const reviewCount = rows.filter(r => !r.auto && !r.readOnly).length;
		const readOnlyCount = rows.filter(r => r.readOnly).length;

		document.title = spec.title || "AutoAttach";
		document.getElementById("aa-summary").textContent = spec.summary || "";
		document.getElementById("aa-sub").textContent =
			"Nothing is written until you press " + (spec.verb || "OK") + ".";

		const notesBox = document.getElementById("aa-notes");
		if (notesBox) {
			notesBox.textContent = "";
			for (const note of (spec.notes || [])) {
				const isWarn = /⚠|conflict|unticked|failed|disagrees|cannot/i.test(note);
				notesBox.appendChild(
					this.el("span", "aa-note-chip" + (isWarn ? " warn" : ""), note)
				);
			}
		}

		// Filter tab counts.
		document.getElementById("aa-badge-all").textContent = String(rows.length);
		document.getElementById("aa-badge-auto").textContent = String(autoCount);
		document.getElementById("aa-badge-review").textContent = String(reviewCount);
		const roTab = document.getElementById("aa-tab-readonly");
		if (readOnlyCount > 0) {
			roTab.hidden = false;
			document.getElementById("aa-badge-readonly").textContent = String(readOnlyCount);
		}
		else {
			roTab.hidden = true;
		}

		const openInspBtn = document.getElementById("aa-open-inspector");
		if (openInspBtn) {
			openInspBtn.textContent = this.inspectorButtonLabel();
			openInspBtn.addEventListener("click", () => {
				if (this.inspectorOpen) {
					this.closeInspector();
				}
				else {
					const firstReview = rows.findIndex(r => !r.auto && !r.readOnly);
					const firstSubstantive = rows.findIndex(r =>
						(!r.auto || r.ambiguous || r.readOnly)
						&& r.detail && (r.detail.proposedValue || r.score !== null));
					const firstFlagged = rows.findIndex(r => !r.auto || r.ambiguous || r.readOnly);
					const target = firstReview >= 0 ? firstReview
						: firstSubstantive >= 0 ? firstSubstantive
						: firstFlagged >= 0 ? firstFlagged : 0;
					this.openInspector(target);
				}
			});
		}

		for (const tab of document.querySelectorAll(".aa-tab")) {
			tab.addEventListener("click", () => {
				this.activeFilter = tab.dataset.filter || "all";
				for (const t of document.querySelectorAll(".aa-tab")) {
					t.classList.toggle("active", t === tab);
				}
				this.applyFilter();
			});
		}

		const searchInput = document.getElementById("aa-search");
		if (searchInput) {
			searchInput.addEventListener("input", () => {
				this.searchQuery = (searchInput.value || "").trim().toLowerCase();
				this.applyFilter();
			});
		}

		document.getElementById("aa-col-left").textContent =
			(spec.columns && spec.columns.left) || "";
		document.getElementById("aa-col-right").textContent =
			(spec.columns && spec.columns.right) || "";
		if (spec.showScore === false) {
			document.getElementById("aa-cols").classList.add("no-score");
			document.getElementById("aa-scroll").classList.add("no-score");
			const scoreCol = document.getElementById("aa-col-score");
			if (scoreCol) scoreCol.hidden = true;
		}

		const legend = document.getElementById("aa-legend");
		if (autoCount === rows.length) legend.hidden = true;
		else legend.lastChild.textContent = spec.legend || "needs a look";

		if (!autoCount) document.getElementById("aa-auto").hidden = true;
		else document.getElementById("aa-auto").textContent =
			spec.autoLabel || "High confidence only";

		if (!rows.some(r => !r.readOnly)) {
			for (const id of ["aa-all", "aa-none", "aa-auto", "aa-ok"]) {
				document.getElementById(id).hidden = true;
			}
			document.getElementById("aa-cancel").textContent = "Close";
		}

		this.showNetworkUse();
		this.renderAllRows();

		this.on("aa-all", () => this.setAll(true));
		this.on("aa-none", () => this.setAll(false));
		this.on("aa-auto", () => this.selectAuto());
		this.on("aa-cancel", () => this.cancel());
		this.on("aa-ok", () => this.accept());

		// Inspector controls
		this.on("aa-insp-back", () => this.closeInspector());
		this.on("aa-insp-prev", () => this.stepInspector(-1));
		this.on("aa-insp-next", () => this.stepInspector(1));
		this.on("aa-insp-next-review", () => this.stepInspectorFlagged());
		this.on("aa-insp-toggle", () => {
			const r = this.rows[this.inspectedIndex];
			if (r && !r.readOnly) {
				r.checked = !r.checked;
				this.syncBoxes();
				this.renderInspector();
			}
		});
		this.on("aa-insp-open-pdf", () => {
			const r = this.rows[this.inspectedIndex];
			const p = r && r.detail && r.detail.filePath;
			if (p && this.args.actions && this.args.actions.openFile) {
				this.args.actions.openFile(p);
			}
		});
		this.on("aa-insp-reveal", () => {
			const r = this.rows[this.inspectedIndex];
			const p = r && r.detail && r.detail.filePath;
			if (p && this.args.actions && this.args.actions.revealFile) {
				this.args.actions.revealFile(p);
			}
		});
		this.on("aa-insp-select-item", () => {
			const r = this.rows[this.inspectedIndex];
			const id = r && r.detail && r.detail.itemID;
			if (id && this.args.actions && this.args.actions.selectItem) {
				this.args.actions.selectItem(id);
			}
		});

		window.addEventListener("keydown", (e) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
				if (this.inspectorOpen) this.closeInspector();
				if (searchInput) {
					e.preventDefault();
					searchInput.focus();
					searchInput.select();
				}
			}
			else if (this.inspectorOpen && e.key === "ArrowLeft" && !e.altKey) {
				e.preventDefault();
				this.stepInspector(-1);
			}
			else if (this.inspectorOpen && e.key === "ArrowRight" && !e.altKey) {
				e.preventDefault();
				this.stepInspector(1);
			}
			else if (e.key === "Escape") {
				if (this.inspectorOpen) {
					this.closeInspector();
				}
				else if (searchInput && searchInput.value) {
					searchInput.value = "";
					this.searchQuery = "";
					this.applyFilter();
				}
				else {
					this.cancel();
				}
			}
			else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
				this.accept();
			}
		});

		this.updateButton();
		this.log(`rendered ${rows.length} rows`);
	},

	renderAllRows() {
		const scroll = document.getElementById("aa-scroll");
		scroll.textContent = "";
		this.rows.forEach((row, i) => scroll.appendChild(this.buildRow(row, i)));

		const emptyMsg = this.el("div", "aa-empty", "No rows match the current filter.");
		emptyMsg.id = "aa-empty-msg";
		emptyMsg.hidden = true;
		scroll.appendChild(emptyMsg);
		this.applyFilter();
	},

	showNetworkUse() {
		const net = this.args.network;
		if (!net || !net.sources || !net.sources.length) return;

		const pill = document.getElementById("aa-online");
		const n = net.requests || 0;
		pill.querySelector(".aa-sources").textContent =
			"— queried " + net.sources.join(", ")
			+ (n ? " (" + n + " request" + (n === 1 ? "" : "s") + ")" : "");
		pill.title = "This run sent titles and identifiers to: "
			+ net.sources.join(", ");
		pill.classList.add("on");
	},

	buildRow(row, i) {
		const div = this.el("div", "aa-row" + (row.auto ? "" : " review")
			+ (row.ambiguous ? " ambiguous" : "")
			+ (row.readOnly ? " readonly" : "")
			+ (this.spec.showScore === false ? " no-score" : ""));
		div.dataset.index = String(i);

		const searchable = [
			row.left && row.left.name,
			row.left && row.left.note,
			row.left && row.left.warn,
			row.right && row.right.name,
			row.right && row.right.note,
			row.right && row.right.warn,
		].filter(Boolean).join(" ").toLowerCase();
		div.dataset.search = searchable;

		if (row.readOnly) {
			const mark = this.el("div", "aa-flag", "!");
			mark.title = "Reported for your attention — this run will not change it";
			div.appendChild(mark);
		}
		else {
			const cb = document.createElement("input");
			cb.type = "checkbox";
			cb.className = "aa-check";
			cb.checked = !!row.checked;
			cb.dataset.index = String(i);
			cb.addEventListener("change", () => {
				this.rows[Number(cb.dataset.index)].checked = cb.checked;
				this.updateButton();
			});
			cb.addEventListener("click", e => e.stopPropagation());
			div.appendChild(cb);
			div.addEventListener("click", () => {
				cb.checked = !cb.checked;
				cb.dispatchEvent(new Event("change"));
			});
		}

		if (this.spec.showScore !== false) {
			const scoreBox = this.el("div", "aa-score");
			if (typeof row.score === "number") {
				const pill = this.el("span", "aa-score-pill", row.score.toFixed(2));
				scoreBox.appendChild(pill);

				const bar = this.el("div", "aa-bar");
				const fill = this.el("div", "aa-bar-fill");
				const pct = Math.max(8, Math.min(100, Math.round(row.score * 100)));
				fill.style.width = pct + "%";
				bar.appendChild(fill);
				scoreBox.appendChild(bar);
			}
			if (typeof row.margin === "number") {
				const m = this.el("div", "aa-margin", "+" + row.margin.toFixed(2));
				m.title = "How far ahead of the next best candidate";
				scoreBox.appendChild(m);
			}
			div.appendChild(scoreBox);
		}

		div.appendChild(this.side(row.left));
		div.appendChild(this.side(row.right));

		const inspBtn = this.el("button", "aa-row-inspect", "Inspect ▸");
		inspBtn.type = "button";
		inspBtn.title = "Open side-by-side Further Review for this row";
		inspBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			this.openInspector(i);
		});
		div.appendChild(inspBtn);

		return div;
	},

	side(s) {
		const box = this.el("div", "aa-main");
		if (!s) return box;
		box.appendChild(this.el("div", "aa-name", s.name || ""));
		if (s.note) {
			const noteStr = String(s.note);
			const isLong = noteStr.length > 220 || noteStr.split("\n").length > 3;
			const noteEl = this.el("div", "aa-note" + (isLong ? " clamped" : ""), noteStr);
			box.appendChild(noteEl);
			if (isLong) {
				const toggle = this.el("button", "aa-more", "Show full text ▾");
				toggle.type = "button";
				toggle.addEventListener("click", (e) => {
					e.stopPropagation();
					const clamped = noteEl.classList.toggle("clamped");
					toggle.textContent = clamped ? "Show full text ▾" : "Collapse ▴";
				});
				box.appendChild(toggle);
			}
		}
		if (s.warn) {
			const warnText = String(s.warn).startsWith("⚠") ? s.warn : "⚠ " + s.warn;
			box.appendChild(this.el("div", "aa-warn", warnText));
		}
		return box;
	},

	// ------------------------------------------ Further Review Inspector ---

	inspectorButtonLabel() {
		const reviewCount = this.rows.filter(r => !r.auto && !r.readOnly).length;
		const substantiveFlagged = this.rows.filter(r =>
			(!r.auto || r.ambiguous || r.readOnly)
			&& r.detail && (r.detail.proposedValue || r.score !== null)).length;
		if (reviewCount > 0) return `Further Review (${reviewCount} to review) ▸`;
		if (substantiveFlagged > 0) return `Further Review (${substantiveFlagged} flagged) ▸`;
		return "Further Review ▸";
	},

	openInspector(index) {
		if (!this.rows.length) return;
		this.inspectedIndex = Math.max(0, Math.min(this.rows.length - 1, index));
		this.inspectorOpen = true;
		document.getElementById("aa-list-view").hidden = true;
		document.getElementById("aa-inspector").hidden = false;
		const btn = document.getElementById("aa-open-inspector");
		if (btn) btn.textContent = "← Table View";
		this.renderInspector();
	},

	closeInspector() {
		this.inspectorOpen = false;
		document.getElementById("aa-inspector").hidden = true;
		document.getElementById("aa-list-view").hidden = false;
		const btn = document.getElementById("aa-open-inspector");
		if (btn) btn.textContent = this.inspectorButtonLabel();
	},

	stepInspector(delta) {
		const n = this.rows.length;
		if (!n) return;
		this.inspectedIndex = (this.inspectedIndex + delta + n) % n;
		this.renderInspector();
	},

	stepInspectorFlagged() {
		const n = this.rows.length;
		for (let offset = 1; offset <= n; offset++) {
			const idx = (this.inspectedIndex + offset) % n;
			const r = this.rows[idx];
			if (!r.auto || r.ambiguous || r.readOnly) {
				this.inspectedIndex = idx;
				this.renderInspector();
				return;
			}
		}
	},

	addKV(grid, key, val) {
		if (!val) return;
		grid.appendChild(this.el("div", "aa-insp-k", key));
		grid.appendChild(this.el("div", "aa-insp-v", String(val)));
	},

	prettyFieldName(raw) {
		const map = {
			abstractNote: "Abstract",
			title: "Title",
			language: "Language",
			Language: "Language",
			DOI: "DOI",
		};
		return map[raw] || raw || "Value";
	},

	renderInspector() {
		const row = this.rows[this.inspectedIndex];
		if (!row) return;
		const d = row.detail || {};
		const fieldLabel = this.prettyFieldName(d.fieldName);

		document.getElementById("aa-insp-pos").textContent =
			`Row ${this.inspectedIndex + 1} of ${this.rows.length}`;

		const hasFlagged = this.rows.some(r => !r.auto || r.ambiguous || r.readOnly);
		document.getElementById("aa-insp-next-review").hidden = !hasFlagged;

		const openPdfBtn = document.getElementById("aa-insp-open-pdf");
		const revealBtn = document.getElementById("aa-insp-reveal");
		const selectBtn = document.getElementById("aa-insp-select-item");
		openPdfBtn.hidden = !d.filePath;
		revealBtn.hidden = !d.filePath;
		selectBtn.hidden = !d.itemID;

		const toggleBtn = document.getElementById("aa-insp-toggle");
		if (row.readOnly) {
			toggleBtn.hidden = false;
			toggleBtn.disabled = true;
			toggleBtn.className = "";
			toggleBtn.textContent = "Reported Only (Manual Review)";
		}
		else {
			toggleBtn.hidden = false;
			toggleBtn.disabled = false;
			toggleBtn.className = row.checked ? "approved" : "skipped";
			toggleBtn.textContent = row.checked
				? "✓ Approved (Will Apply) — Click to Untick"
				: "⚠ Unticked (Skipped) — Click to Approve";
		}

		// Left Card: Source / PDF Evidence
		const left = document.getElementById("aa-insp-left");
		left.textContent = "";
		left.scrollTop = 0;
		left.appendChild(this.el("div", "aa-insp-heading",
			(this.spec.columns && this.spec.columns.left) || "Source / Evidence"));
		left.appendChild(this.el("div", "aa-insp-title",
			(row.left && row.left.name) || ""));

		if (row.left && row.left.warn) {
			const warnText = String(row.left.warn).startsWith("⚠")
				? row.left.warn : "⚠ " + row.left.warn;
			left.appendChild(this.el("div", "aa-warn", warnText));
		}

		const leftKV = this.el("div", "aa-insp-kv");
		if (typeof row.score === "number") {
			this.addKV(leftKV, "Confidence",
				`${Math.round(row.score * 100)}% (${row.score.toFixed(2)})`
				+ (typeof row.margin === "number" ? ` · Margin +${row.margin.toFixed(2)}` : ""));
		}
		if (d.kind === "match" && row.left && row.left.note) {
			this.addKV(leftKV, "Match Evidence", row.left.note);
		}
		if (d.filePath) {
			this.addKV(leftKV, "File Path", d.filePath);
		}
		if (d.pdfDOIs && d.pdfDOIs.length) {
			this.addKV(leftKV, "DOIs in PDF", d.pdfDOIs.join("\n"));
		}
		if (d.pdfArxiv) {
			this.addKV(leftKV, "arXiv in PDF", d.pdfArxiv);
		}
		if (d.pdfMetaTitle) {
			this.addKV(leftKV, "PDF /Title", d.pdfMetaTitle);
		}
		if (d.pdfHeaderTitle && d.pdfHeaderTitle !== d.pdfMetaTitle) {
			this.addKV(leftKV, "Page 1 Header", d.pdfHeaderTitle);
		}
		left.appendChild(leftKV);

		if (d.currentValue) {
			left.appendChild(this.el("div", "aa-insp-heading",
				`Current ${fieldLabel} in Zotero`));
			const isShort = String(d.currentValue).length < 120 && !String(d.currentValue).includes("\n");
			left.appendChild(this.el("div", "aa-insp-text" + (isShort ? " compact" : ""), d.currentValue));
		}

		if (d.pdfText) {
			left.appendChild(this.el("div", "aa-insp-heading",
				"Extracted PDF Text Preview (First Pages)"));
			left.appendChild(this.el("div", "aa-insp-text", d.pdfText));
		}

		// Right Card: Target Zotero Item & Candidate Switcher / Proposed Fix
		const right = document.getElementById("aa-insp-right");
		right.textContent = "";
		right.scrollTop = 0;
		right.appendChild(this.el("div", "aa-insp-heading",
			(this.spec.columns && this.spec.columns.right) || "Target Item / Proposed Action"));
		right.appendChild(this.el("div", "aa-insp-title",
			(row.right && row.right.name) || ""));

		const rightKV = this.el("div", "aa-insp-kv");
		if (d.itemAuthor || d.itemYear) {
			this.addKV(rightKV, "Author / Year",
				[d.itemAuthor, d.itemYear].filter(Boolean).join(" · "));
		}
		if (d.itemDOI) {
			this.addKV(rightKV, "Item DOI", d.itemDOI);
		}
		if (d.itemKey) {
			this.addKV(rightKV, "Zotero Key", d.itemKey);
		}
		if (d.candidateTitle) {
			this.addKV(rightKV, "Matched Title", d.candidateTitle);
		}
		if (d.candidateContainer) {
			this.addKV(rightKV, "Journal / Venue", d.candidateContainer);
		}
		if (d.authorityTitle && d.authorityTitle !== d.itemTitle) {
			this.addKV(rightKV, "Publisher Title", d.authorityTitle);
		}
		if (row.right && row.right.note) {
			const firstLine = String(row.right.note).split("\n")[0];
			this.addKV(rightKV, d.proposedValue ? "Verification" : "Summary",
				d.proposedValue ? firstLine : row.right.note);
		}
		right.appendChild(rightKV);

		if (d.proposedValue) {
			right.appendChild(this.el("div", "aa-insp-heading",
				row.readOnly ? `Publisher ${fieldLabel} on Record` : `Proposed ${fieldLabel}`));
			const isShort = String(d.proposedValue).length < 120 && !String(d.proposedValue).includes("\n");
			right.appendChild(this.el("div", "aa-insp-text" + (isShort ? " compact" : ""), d.proposedValue));
		}

		if (d.alternatives && d.alternatives.length > 0) {
			right.appendChild(this.el("div", "aa-insp-heading",
				`Candidate Zotero Items Scored Against This PDF (${d.alternatives.length})`));
			const altList = this.el("div", "aa-alt-list");
			for (const alt of d.alternatives) {
				const isCurrent = alt.itemKey === d.itemKey;
				const card = this.el("div", "aa-alt-item" + (isCurrent ? " current" : ""));
				const info = this.el("div", "aa-alt-info");
				info.appendChild(this.el("div", "aa-alt-name",
					`${alt.score.toFixed(2)} — ${alt.itemTitle}`));
				const metaBits = [
					[alt.itemAuthor, alt.itemYear].filter(Boolean).join(" "),
					alt.itemDOI ? `DOI: ${alt.itemDOI}` : "",
					alt.reason,
					alt.doiConflict ? `⚠ DOI conflict (${alt.doiConflict})` : "",
				].filter(Boolean).join(" · ");
				info.appendChild(this.el("div", "aa-alt-meta", metaBits));
				card.appendChild(info);

				if (isCurrent) {
					const badge = this.el("span", "aa-score-pill", "Selected");
					card.appendChild(badge);
				}
				else if (typeof d.reassign === "function") {
					const useBtn = this.el("button", "", "Use This Item");
					useBtn.type = "button";
					useBtn.addEventListener("click", () => {
						d.reassign(alt);
						d.itemID = alt.itemID;
						d.itemKey = alt.itemKey;
						d.itemTitle = alt.itemTitle;
						d.itemAuthor = alt.itemAuthor;
						d.itemYear = alt.itemYear;
						d.itemDOI = alt.itemDOI;
						row.score = alt.score;
						row.left.note = alt.reason;
						row.left.warn = alt.doiConflict
							? `DOI conflict — PDF states ${alt.doiConflict}, item has ${alt.itemDOI || "another DOI"}`
							: "";
						row.right.name = alt.itemTitle;
						row.right.note = [alt.itemAuthor, alt.itemYear].filter(Boolean).join(" ");
						this.renderAllRows();
						this.renderInspector();
					});
					card.appendChild(useBtn);
				}
				altList.appendChild(card);
			}
			right.appendChild(altList);
		}
	},

	// -------------------------------------------------- Filtering & Bulk ---

	rowMatchesFilter(row, domRow) {
		if (this.activeFilter === "auto" && (!row.auto || row.readOnly)) return false;
		if (this.activeFilter === "review" && (row.auto || row.readOnly)) return false;
		if (this.activeFilter === "readonly" && !row.readOnly) return false;
		if (this.searchQuery) {
			const hay = (domRow && domRow.dataset.search) || "";
			if (!hay.includes(this.searchQuery)) return false;
		}
		return true;
	},

	applyFilter() {
		let visible = 0;
		for (const domRow of document.querySelectorAll(".aa-row")) {
			const idx = Number(domRow.dataset.index);
			const row = this.rows[idx];
			const show = this.rowMatchesFilter(row, domRow);
			domRow.hidden = !show;
			if (show) visible++;
		}
		const emptyMsg = document.getElementById("aa-empty-msg");
		if (emptyMsg) emptyMsg.hidden = visible > 0;
	},

	setAll(state) {
		for (const domRow of document.querySelectorAll(".aa-row")) {
			if (domRow.hidden) continue;
			const idx = Number(domRow.dataset.index);
			const r = this.rows[idx];
			if (r && !r.readOnly) r.checked = state;
		}
		this.syncBoxes();
	},

	selectAuto() {
		this.rows.forEach(r => { if (!r.readOnly) r.checked = !!r.auto; });
		this.syncBoxes();
	},

	syncBoxes() {
		for (const cb of document.querySelectorAll(".aa-check")) {
			cb.checked = !!this.rows[Number(cb.dataset.index)].checked;
		}
		this.updateButton();
	},

	updateButton() {
		const n = this.rows.filter(r => r.checked && !r.readOnly).length;
		const actionable = this.rows.filter(r => !r.readOnly).length;
		const btn = document.getElementById("aa-ok");
		const verb = this.spec.verb || "OK";
		btn.textContent = n ? verb + " " + n : verb;
		btn.disabled = !n;
		const flagged = this.rows.length - actionable;
		document.getElementById("aa-count").textContent =
			n + " of " + actionable + " selected"
			+ (flagged ? `, ${flagged} reported only` : "");
	},

	accept() {
		if (this.done) return;
		this.args.accepted = this.rows.filter(r => r.checked).map(r => r.ref);
		this.done = true;
		window.close();
	},

	cancel() {
		if (this.done) return;
		this.args.accepted = null;
		this.done = true;
		window.close();
	},
};

window.addEventListener("DOMContentLoaded", () => AutoAttachResults.load());
