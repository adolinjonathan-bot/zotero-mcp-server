/* AutoAttach - review dialog */

var AutoAttachResults = {
	args: null,
	HTML: "http://www.w3.org/1999/xhtml",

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
		const e = document.createElementNS(this.HTML, tag);
		if (cls) e.setAttribute("class", cls);
		if (text != null) e.textContent = text;
		return e;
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

		const scroll = document.getElementById("aa-scroll");

		// Bound the list to what this screen can actually show, leaving room for
		// the header, the button row and the window chrome.
		const avail = (window.screen && window.screen.availHeight) || 900;
		scroll.style.maxHeight = Math.max(200, Math.min(700, avail - 330)) + "px";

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

		// Belt and braces: if the window still ends up taller than the screen,
		// clamp it and pull it back into view so the buttons cannot be lost.
		window.setTimeout(() => {
			const screenH = (window.screen && window.screen.availHeight) || 900;
			if (window.outerHeight > screenH - 50) {
				window.resizeTo(window.outerWidth, screenH - 80);
			}
			if (window.screenY + window.outerHeight > screenH) {
				window.moveTo(window.screenX,
					Math.max(0, Math.round((screenH - window.outerHeight) / 2)));
			}
		}, 0);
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
