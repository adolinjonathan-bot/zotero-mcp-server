/* AutoAttach - review dialog */

var AutoAttachResults = {
	args: null,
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
		const { plan, totals } = this.args;
		const auto = plan.filter(r => r.auto).length;

		document.getElementById("aa-summary").textContent =
			`Scanned ${totals.files} PDFs against ${totals.items} eligible `
			+ `item${totals.items === 1 ? "" : "s"} — ${plan.length} match`
			+ `${plan.length === 1 ? "" : "es"} (${auto} high confidence)`;

		const bits = [];
		if (totals.skipped) {
			bits.push(`${totals.skipped} of ${totals.considered} selected `
				+ `item${totals.considered === 1 ? "" : "s"} already had a PDF and `
				+ `${totals.skipped === 1 ? "was" : "were"} skipped`);
		}
		bits.push("Ticked rows will be attached. Nothing is written until you "
			+ "press Attach");
		document.getElementById("aa-sub").textContent = bits.join(". ") + ".";

		// Nothing below the high-confidence bar means the legend is noise.
		if (auto === plan.length) {
			document.getElementById("aa-legend").hidden = true;
		}

		const scroll = document.getElementById("aa-scroll");
		plan.forEach((row, i) => {
			scroll.appendChild(this.buildRow(row, i));
		});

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
		this.log(`rendered ${plan.length} rows`);
	},

	buildRow(row, i) {
		const div = this.el("div", "aa-row" + (row.auto ? "" : " review"));

		const cb = document.createElement("input");
		cb.type = "checkbox";
		cb.className = "aa-check";
		cb.checked = !!row.checked;
		cb.dataset.index = String(i);
		cb.addEventListener("change", () => {
			this.args.plan[Number(cb.dataset.index)].checked = cb.checked;
			this.updateButton();
		});
		// Without this the row handler below fires as well and cancels the click.
		cb.addEventListener("click", e => e.stopPropagation());
		div.appendChild(cb);

		div.appendChild(this.el("div", "aa-score", row.score.toFixed(2)));

		const file = this.el("div", "aa-main");
		file.appendChild(this.el("div", "aa-name", row.filename));
		file.appendChild(this.el("div", "aa-note", row.reason));
		div.appendChild(file);

		const item = this.el("div", "aa-main");
		item.appendChild(this.el("div", "aa-name", row.itemTitle));
		item.appendChild(this.el("div", "aa-note",
			[row.itemAuthor, row.itemYear].filter(Boolean).join(" ")));
		div.appendChild(item);

		// Clicking anywhere on the row toggles it.
		div.addEventListener("click", () => {
			cb.checked = !cb.checked;
			cb.dispatchEvent(new Event("change"));
		});

		return div;
	},

	setAll(state) {
		this.args.plan.forEach(r => { r.checked = state; });
		this.syncBoxes();
	},

	selectAuto() {
		this.args.plan.forEach(r => { r.checked = !!r.auto; });
		this.syncBoxes();
	},

	syncBoxes() {
		for (const cb of document.querySelectorAll(".aa-check")) {
			cb.checked = !!this.args.plan[Number(cb.dataset.index)].checked;
		}
		this.updateButton();
	},

	updateButton() {
		const n = this.args.plan.filter(r => r.checked).length;
		const btn = document.getElementById("aa-ok");
		// An HTML button takes its caption from its text, not a label attribute.
		btn.textContent = n ? "Attach " + n : "Attach";
		btn.disabled = !n;
		document.getElementById("aa-count").textContent =
			n + " of " + this.args.plan.length + " selected";
	},

	accept() {
		if (this.done) return;
		this.args.accepted = this.args.plan.filter(r => r.checked);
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
