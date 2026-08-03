/*
 * AutoAttach - shared review dialog.
 *
 * Renders a generic plan: rows with a score, a margin, a left side (usually the
 * evidence) and a right side (usually the target), plus whatever the caller
 * wants said in the header. It knows nothing about PDFs, DOIs or abstracts, so
 * every command can end here without the dialog growing a branch per command.
 *
 * Contract - window.arguments[0]:
 *   Zotero    the opener's Zotero, because a dialog scope has no global one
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
	done: false,

	/*
	 * A dialog opened with openDialog gets its own scope; Zotero is not a
	 * global there. The opener passes its own reference in through arguments.
	 * Logging must never be able to throw - a logger that fails inside a catch
	 * block destroys the error report it was meant to deliver.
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
		document.getElementById(id).addEventListener("click", fn);
	},

	load() {
		try {
			// Lets the caller tell "user cancelled" apart from "never rendered".
			if (window.arguments && window.arguments[0]) {
				window.arguments[0].loaded = true;
			}
			this.log("results dialog document loaded");
			this.build();
		}
		catch (e) {
			// A dialog that renders empty tells the user nothing; surface it.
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
		const auto = rows.filter(r => r.auto).length;

		document.title = spec.title || "AutoAttach";
		document.getElementById("aa-summary").textContent = spec.summary || "";

		const notes = (spec.notes || []).slice();
		notes.push("Nothing is written until you press "
			+ (spec.verb || "OK"));
		document.getElementById("aa-sub").textContent = notes.join(". ") + ".";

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
		if (auto === rows.length) legend.hidden = true;
		else legend.lastChild.textContent = spec.legend || "needs a look";

		// With nothing pre-ticked there is no "high confidence" subset to
		// restore, so the button would be a no-op that looks like a bug.
		if (!auto) document.getElementById("aa-auto").hidden = true;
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

		this.on("aa-all", () => this.setAll(true));
		this.on("aa-none", () => this.setAll(false));
		this.on("aa-auto", () => this.selectAuto());
		this.on("aa-cancel", () => this.cancel());
		this.on("aa-ok", () => this.accept());

		window.addEventListener("keydown", (e) => {
			if (e.key === "Escape") {
				this.cancel();
			}
			// Enter alone would fire while tabbing through the row checkboxes.
			else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
				this.accept();
			}
		});

		this.updateButton();
		this.log(`rendered ${rows.length} rows`);
	},

	/*
	 * The header pill is the after-the-fact half of the network disclosure -
	 * the menu icon warns before a run, this reports what actually happened
	 * during it. An offline command never sets args.network, so the pill stays
	 * hidden and its absence carries as much meaning as its presence.
	 */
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

		if (row.readOnly) {
			// A dot where the checkbox would be, so the columns still line up
			// and the row reads as deliberately not actionable rather than as
			// a checkbox that failed to draw.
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
			// Without this the row handler fires as well and cancels the click.
			cb.addEventListener("click", e => e.stopPropagation());
			div.appendChild(cb);
			// Clicking anywhere on the row toggles it.
			div.addEventListener("click", () => {
				cb.checked = !cb.checked;
				cb.dispatchEvent(new Event("change"));
			});
		}

		if (this.spec.showScore !== false) {
			const score = this.el("div", "aa-score",
				typeof row.score === "number" ? row.score.toFixed(2) : "");
			// How far clear of the runner-up, which is the number that says
			// whether the score can be trusted at all.
			if (typeof row.margin === "number") {
				const m = this.el("div", "aa-margin", "+" + row.margin.toFixed(2));
				m.title = "How far ahead of the next best candidate";
				score.appendChild(m);
			}
			div.appendChild(score);
		}

		div.appendChild(this.side(row.left));
		div.appendChild(this.side(row.right));
		return div;
	},

	side(s) {
		const box = this.el("div", "aa-main");
		if (!s) return box;
		box.appendChild(this.el("div", "aa-name", s.name || ""));
		if (s.note) box.appendChild(this.el("div", "aa-note", s.note));
		if (s.warn) box.appendChild(this.el("div", "aa-warn", s.warn));
		return box;
	},

	setAll(state) {
		this.rows.forEach(r => { if (!r.readOnly) r.checked = state; });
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
		// An HTML button takes its caption from its text, not a label attribute.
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
		// Only the caller's own references cross back, never the display rows.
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

// The script is parsed from <head>, so the body it wires up does not exist yet.
window.addEventListener("DOMContentLoaded", () => AutoAttachResults.load());
