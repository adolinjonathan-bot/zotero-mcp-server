/* AutoAttach - review dialog */

var AutoAttachResults = {
	args: null,

	load() {
		this.args = window.arguments[0];
		const { plan, totals } = this.args;

		const auto = plan.filter(r => r.auto).length;
		document.getElementById("aa-summary").textContent =
			"Scanned " + totals.files + " PDFs against " + totals.items
			+ " items — " + plan.length + " match"
			+ (plan.length === 1 ? "" : "es") + " (" + auto + " high confidence)";

		const body = document.getElementById("aa-body");
		const HTML = "http://www.w3.org/1999/xhtml";

		plan.forEach((row, i) => {
			const tr = document.createElementNS(HTML, "tr");
			tr.style.borderTop = "1px solid rgba(128,128,128,.25)";

			const tdCheck = document.createElementNS(HTML, "td");
			tdCheck.style.textAlign = "center";
			const cb = document.createElementNS(HTML, "input");
			cb.type = "checkbox";
			cb.checked = !!row.checked;
			cb.dataset.index = String(i);
			cb.addEventListener("change", () => {
				plan[Number(cb.dataset.index)].checked = cb.checked;
				this.updateButton();
			});
			tdCheck.appendChild(cb);
			tr.appendChild(tdCheck);

			const tdScore = document.createElementNS(HTML, "td");
			tdScore.style.cssText = "padding:6px; font-variant-numeric:tabular-nums;"
				+ "font-weight:600;" + (row.auto ? "" : "opacity:.7;");
			tdScore.textContent = row.score.toFixed(2);
			tr.appendChild(tdScore);

			const tdFile = document.createElementNS(HTML, "td");
			tdFile.style.padding = "6px";
			const fname = document.createElementNS(HTML, "div");
			fname.textContent = row.filename;
			const why = document.createElementNS(HTML, "div");
			why.style.cssText = "opacity:.65; font-size:11px;";
			why.textContent = row.reason;
			tdFile.appendChild(fname);
			tdFile.appendChild(why);
			tr.appendChild(tdFile);

			const tdItem = document.createElementNS(HTML, "td");
			tdItem.style.padding = "6px";
			const t = document.createElementNS(HTML, "div");
			t.textContent = row.itemTitle;
			const sub = document.createElementNS(HTML, "div");
			sub.style.cssText = "opacity:.65; font-size:11px;";
			sub.textContent = [row.itemAuthor, row.itemYear].filter(Boolean).join(" ");
			tdItem.appendChild(t);
			tdItem.appendChild(sub);
			tr.appendChild(tdItem);

			body.appendChild(tr);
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
		const boxes = document.getElementById("aa-body")
			.querySelectorAll("input[type=checkbox]");
		for (const cb of boxes) {
			cb.checked = !!this.args.plan[Number(cb.dataset.index)].checked;
		}
		this.updateButton();
	},

	countChecked() {
		return this.args.plan.filter(r => r.checked).length;
	},

	updateButton() {
		const n = this.countChecked();
		const btn = document.getElementById("aa-ok");
		btn.setAttribute("label", n ? "Attach " + n : "Attach");
		if (n) btn.removeAttribute("disabled");
		else btn.setAttribute("disabled", "true");
	},

	accept() {
		this.args.accepted = this.args.plan.filter(r => r.checked);
		window.close();
	},

	cancel() {
		this.args.accepted = null;
		window.close();
	},
};
