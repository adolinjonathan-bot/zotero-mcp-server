/* AutoAttach - review dialog */

var AutoAttachResults = {
	args: null,
	HTML: "http://www.w3.org/1999/xhtml",

	el(tag, cls, text) {
		const e = document.createElementNS(this.HTML, tag);
		if (cls) e.setAttribute("class", cls);
		if (text != null) e.textContent = text;
		return e;
	},

	load() {
		try {
			this.build();
		}
		catch (e) {
			// A dialog that renders empty tells the user nothing; surface it.
			const box = document.getElementById("aa-sub");
			if (box) box.textContent = "AutoAttach failed to draw this list: " + e;
			Zotero.logError(e);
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
			+ "press Attach.");
		document.getElementById("aa-sub").textContent = bits.join(". ") + ".";

		const scroll = document.getElementById("aa-scroll");
		plan.forEach((row, i) => {
			const div = this.el("div", "aa-row" + (row.auto ? "" : " review"));

			const cbWrap = this.el("div");
			const cb = document.createElementNS(this.HTML, "input");
			cb.setAttribute("type", "checkbox");
			cb.checked = !!row.checked;
			cb.dataset.index = String(i);
			cb.addEventListener("change", () => {
				this.args.plan[Number(cb.dataset.index)].checked = cb.checked;
				this.updateButton();
			});
			cbWrap.appendChild(cb);
			div.appendChild(cbWrap);

			div.appendChild(this.el("div", "aa-score", row.score.toFixed(2)));

			const file = this.el("div", "aa-main");
			file.appendChild(this.el("div", null, row.filename));
			file.appendChild(this.el("div", "aa-sub", row.reason));
			div.appendChild(file);

			const item = this.el("div", "aa-main");
			item.appendChild(this.el("div", null, row.itemTitle));
			item.appendChild(this.el("div", "aa-sub",
				[row.itemAuthor, row.itemYear].filter(Boolean).join(" ")));
			div.appendChild(item);

			// Clicking anywhere on the row toggles it.
			div.addEventListener("click", (e) => {
				if (e.target === cb) return;
				cb.checked = !cb.checked;
				cb.dispatchEvent(new Event("change"));
			});

			scroll.appendChild(div);
		});

		window.addEventListener("keydown", (e) => {
			if (e.key === "Escape") this.cancel();
		});

		this.updateButton();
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
		for (const cb of document.querySelectorAll("#aa-scroll input[type=checkbox]")) {
			cb.checked = !!this.args.plan[Number(cb.dataset.index)].checked;
		}
		this.updateButton();
	},

	updateButton() {
		const n = this.args.plan.filter(r => r.checked).length;
		const btn = document.getElementById("aa-ok");
		// XUL buttons take their caption from the label attribute, not textContent.
		btn.setAttribute("label", n ? "Attach " + n : "Attach");
		if (n) btn.removeAttribute("disabled");
		else btn.setAttribute("disabled", "true");
		document.getElementById("aa-count").setAttribute("value",
			n + " of " + this.args.plan.length + " selected");
	},

	accept() {
		this.args.accepted = this.args.plan.filter(r => r.checked);
		this.done = true;
		window.close();
	},

	cancel() {
		if (this.done) return;
		this.args.accepted = null;
		window.close();
	},
};
