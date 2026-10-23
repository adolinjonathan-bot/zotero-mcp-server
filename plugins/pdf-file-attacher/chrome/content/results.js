/*
 * AutoAttach - shared review dialog.
 *
 * Renders a generic plan: rows with a score, a margin, a left side (usually the
 * evidence) and a right side (usually the target), plus whatever the caller
 * wants said in the header. It knows nothing about PDFs, DOIs or abstracts, so
 * every command can end here without the dialog growing a branch per command.
 *
 * Contract - window.arguments[0]:
 *   Zotero    the opener's instance, because a dialog scope has no global one
 *   spec      { title, verb, summary, notes[], columns:{left,right},
 *               legend, showScore }
 *   rows      [ { ref, checked, auto, ambiguous, readOnly, score, margin,
 *                 left:{name,note,warn}, right:{name,note} } ]
 *
 * A readOnly row is a finding rather than a proposal - something worth knowing
 * that the plugin will not act on, like an abstract that disagrees with its own
 * PDF. It renders without a checkbox and can never be selected, so "reported"
 * and "about to be changed" are never the same gesture.
 *   network   { sources:[...], requests:N } on runs that went online
 *   accepted  written back: the `ref` of every ticked row, or null on cancel
 *   loaded    written back: proof the document ran, so the caller can tell
 *             "user cancelled" from "never rendered"
 */

var AutoAttachResults = {
	args: null,
	spec: null,
	rows: null,
	activeFilter: "all",
	searchQuery: "",
	done: false,

	/*
	 * A dialog opened with openDialog gets its own scope; the host application
	 * is not a global there. The opener passes its own reference in through
	 * arguments. Logging must never be able to throw.
	 */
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

		// Render notes as clean visual chips under the summary.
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
		}

		// Nothing below the high-confidence bar means the legend is noise.
		const legend = document.getElementById("aa-legend");
		if (autoCount === rows.length) legend.hidden = true;
		else legend.lastChild.textContent = spec.legend || "needs a look";

		// With nothing pre-ticked there is no "high confidence" subset to
		// restore, so the button would be a no-op that looks like a bug.
		if (!autoCount) document.getElementById("aa-auto").hidden = true;
		else document.getElementById("aa-auto").textContent =
			spec.autoLabel || "High confidence only";

		// Nothing to tick at all: this is a report, not a proposal.
		if (!rows.some(r => !r.readOnly)) {
			for (const id of ["aa-all", "aa-none", "aa-auto", "aa-ok"]) {
				document.getElementById(id).hidden = true;
			}
			document.getElementById("aa-cancel").textContent = "Close";
		}

		this.showNetworkUse();

		const scroll = document.getElementById("aa-scroll");
		rows.forEach((row, i) => scroll.appendChild(this.buildRow(row, i)));

		const emptyMsg = this.el("div", "aa-empty", "No rows match the current filter.");
		emptyMsg.id = "aa-empty-msg";
		emptyMsg.hidden = true;
		scroll.appendChild(emptyMsg);

		this.on("aa-all", () => this.setAll(true));
		this.on("aa-none", () => this.setAll(false));
		this.on("aa-auto", () => this.selectAuto());
		this.on("aa-cancel", () => this.cancel());
		this.on("aa-ok", () => this.accept());

		window.addEventListener("keydown", (e) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
				if (searchInput) {
					e.preventDefault();
					searchInput.focus();
					searchInput.select();
				}
			}
			else if (e.key === "Escape") {
				if (searchInput && searchInput.value) {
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
