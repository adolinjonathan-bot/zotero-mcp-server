/*
 * AutoAttach - match PDFs to existing Zotero items by file content.
 *
 * Evidence, strongest first:
 *   DOI in the PDF text == item DOI          1.00
 *   arXiv id matches item URL/Extra          0.95
 *   item DOI appears anywhere in the text    0.93
 *   item's full title appears in the body    0.92
 *   title similarity (metadata/text/name)  <=0.90
 *   + year on page 1 (+0.04), first author on page 1 (+0.05)
 */

Zotero.AutoAttach = {
	id: null,
	version: null,
	rootURI: null,
	initialized: false,
	addedElementIDs: [],

	init({ id, version, rootURI }) {
		if (this.initialized) return;
		this.id = id;
		this.version = version;
		this.rootURI = rootURI;
		this.initialized = true;
	},

	// ---------------------------------------------------------------- prefs --

	PREF: "extensions.zotero.autoattach.",

	getPref(key) {
		return Zotero.Prefs.get(this.PREF + key, true);
	},

	setPref(key, value) {
		return Zotero.Prefs.set(this.PREF + key, value, true);
	},

	// ----------------------------------------------------------------- menus --

	MENU_ICON: "chrome://autoattach/content/menu-icon.svg",

	/* XUL menuitems only show an image when they carry the iconic class. */
	decorate(el) {
		el.classList.add("menuitem-iconic");
		el.setAttribute("image", this.MENU_ICON);
		return el;
	},

	addToWindow(window) {
		const doc = window.document;
		const itemMenu = doc.getElementById("zotero-itemmenu");
		if (!itemMenu) return;

		const sep = doc.createXULElement("menuseparator");
		sep.id = "autoattach-separator";
		itemMenu.appendChild(sep);

		const match = doc.createXULElement("menuitem");
		match.id = "autoattach-match-selected";
		match.setAttribute("label", "AutoAttach: Find PDFs for Selected Items…");
		match.addEventListener("command", () => {
			this.runForSelection(window).catch(e => this.reportError(window, e));
		});
		itemMenu.appendChild(this.decorate(match));

		const rename = doc.createXULElement("menuitem");
		rename.id = "autoattach-rename-selected";
		rename.setAttribute("label", "AutoAttach: Rename Attached PDFs");
		rename.addEventListener("command", () => {
			this.renameSelection(window).catch(e => this.reportError(window, e));
		});
		itemMenu.appendChild(this.decorate(rename));

		this.addedElementIDs.push(sep.id, match.id, rename.id);

		// Tools menu
		const tools = doc.getElementById("menu_ToolsPopup");
		if (tools) {
			const t = doc.createXULElement("menuitem");
			t.id = "autoattach-tools";
			t.setAttribute("label", "AutoAttach…");
			t.addEventListener("command", () => {
				this.runForLibrary(window).catch(e => this.reportError(window, e));
			});
			tools.appendChild(this.decorate(t));
			this.addedElementIDs.push(t.id);
		}
	},

	addToAllWindows() {
		for (const win of Zotero.getMainWindows()) {
			if (win.ZoteroPane) this.addToWindow(win);
		}
	},

	removeFromWindow(window) {
		const doc = window.document;
		for (const id of this.addedElementIDs) {
			doc.getElementById(id)?.remove();
		}
	},

	removeFromAllWindows() {
		for (const win of Zotero.getMainWindows()) {
			if (win.ZoteroPane) this.removeFromWindow(win);
		}
	},

	reportError(window, e) {
		Zotero.debug("AutoAttach error: " + e);
		Zotero.logError(e);
		Services.prompt.alert(window, "AutoAttach", "Something went wrong:\n\n" + e);
	},

	// ------------------------------------------------------------ text utils --

	stripAccents(s) {
		return (s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "");
	},

	norm(s) {
		return this.stripAccents(s || "")
			.toLowerCase()
			.replace(/[‐-―]/g, "-")
			.replace(/[^a-z0-9]+/g, " ")
			.trim();
	},

	STOPWORDS: new Set(["a", "an", "and", "are", "as", "at", "be", "by", "for",
		"from", "in", "into", "is", "of", "on", "or", "the", "to", "with",
		"case", "study", "using", "via"]),

	tokens(s) {
		const out = new Set();
		for (const w of this.norm(s).split(" ")) {
			if (w.length > 2 && !this.STOPWORDS.has(w)) out.add(w);
		}
		return out;
	},

	dice(a, b) {
		if (!a.size || !b.size) return 0;
		let inter = 0;
		for (const x of a) if (b.has(x)) inter++;
		return (2 * inter) / (a.size + b.size);
	},

	/* Character-bigram similarity - a cheap stand-in for SequenceMatcher. */
	bigramRatio(a, b) {
		if (!a || !b) return 0;
		if (a === b) return 1;
		const grams = (s) => {
			const m = new Map();
			for (let i = 0; i < s.length - 1; i++) {
				const g = s.slice(i, i + 2);
				m.set(g, (m.get(g) || 0) + 1);
			}
			return m;
		};
		const ga = grams(a), gb = grams(b);
		let inter = 0, total = 0;
		for (const [g, n] of ga) {
			total += n;
			if (gb.has(g)) inter += Math.min(n, gb.get(g));
		}
		for (const n of gb.values()) total += n;
		return total ? (2 * inter) / total : 0;
	},

	titleSimilarity(a, b) {
		const na = this.norm(a), nb = this.norm(b);
		if (!na || !nb) return 0;
		if (na === nb) return 1;
		if ((na.length >= 25 && nb.includes(na)) || (nb.length >= 25 && na.includes(nb))) {
			return 0.97;
		}
		const seq = this.bigramRatio(na, nb);
		const tok = this.dice(this.tokens(a), this.tokens(b));
		return 0.45 * seq + 0.55 * tok;
	},

	normDOI(d) {
		return (d || "").trim().toLowerCase()
			.replace(/^\s*(https?:\/\/)?(dx\.)?doi\.org\//, "")
			.replace(/^doi:\s*/, "")
			.replace(/[).,;:\]}>'"]+$/, "");
	},

	// --------------------------------------------------------- pdf signals ---

	DOI_RE: /\b(10\.\d{4,9}\/[^\s"'<>]+)/i,
	ARXIV_RE: /arxiv[:\s/]*((?:\d{4}\.\d{4,5})(?:v\d+)?)/i,

	filenameTitle(path) {
		let stem = PathUtils.filename(path).replace(/\.pdf$/i, "");
		stem = stem.replace(/\s*\(\d+\)$/, "");
		stem = stem.replace(/^\d{1,4}[-_. ]+(?=[A-Za-z])/, "");
		return stem.replace(/[-_+]+/g, " ").trim();
	},

	headerTitle(text) {
		const lines = (text || "").split("\n").slice(0, 45).map(l => l.trim());
		let best = "", buf = [];
		const flush = () => {
			if (buf.length) {
				const cand = buf.join(" ");
				if (cand.length > best.length && cand.length < 300) best = cand;
				buf = [];
			}
		};
		const noise = ["doi", "http", "issn", "isbn", "copyright", "available online",
			"@", "www.", "journal homepage", "downloaded from", "creative commons"];
		for (const ln of lines) {
			if (!ln) { flush(); continue; }
			const low = ln.toLowerCase();
			if (noise.some(k => low.includes(k))) { flush(); continue; }
			const digits = (ln.match(/\d/g) || []).length;
			if (ln.length < 4 || digits > ln.length / 2) continue;
			buf.push(ln);
		}
		flush();
		return best.length >= 18 ? best : "";
	},

	/*
	 * Zotero's PDF worker addresses documents by item ID, not by path, so each
	 * file is staged as a temporary linked attachment, read, then either
	 * re-parented onto its match or erased.
	 */
	async readPdf(path) {
		const sig = {
			path,
			filename: PathUtils.filename(path),
			text: "",
			metaTitle: "",
			doi: "",
			arxiv: "",
			error: "",
			tempID: null,
		};
		let att = null;
		try {
			att = await Zotero.Attachments.linkFromFile({
				file: path,
				contentType: "application/pdf",
			});
			sig.tempID = att.id;

			const maxPages = parseInt(this.getPref("maxPages"), 10) || 3;
			let res;
			try {
				res = await Zotero.PDFWorker.getFullText(att.id, maxPages, true);
			} catch (e) {
				res = await Zotero.PDFWorker.getFullText(att.id, maxPages);
			}
			sig.text = (typeof res === "string" ? res : (res && res.text) || "") || "";

			// Opportunistic: the recognizer exposes embedded document metadata.
			try {
				const rec = await Zotero.PDFWorker.getRecognizerData(att.id, true);
				if (rec && typeof rec.title === "string") sig.metaTitle = rec.title.trim();
				if (rec && typeof rec.doi === "string" && !sig.doi) {
					sig.doi = this.normDOI(rec.doi);
				}
			} catch (e) { /* optional */ }
		} catch (e) {
			sig.error = String(e);
		}

		const blob = sig.text + "\n" + sig.metaTitle;
		if (!sig.doi) {
			const m = blob.match(this.DOI_RE);
			if (m) sig.doi = this.normDOI(m[1]);
		}
		const a = blob.match(this.ARXIV_RE);
		if (a) sig.arxiv = a[1].toLowerCase();

		if (!sig.text.trim() && !sig.error) {
			sig.error = "no extractable text (scanned image? needs OCR)";
		}
		if (/^microsoft word|^untitled|^print|^layout|^doc1|^adobe/i.test(sig.metaTitle)) {
			sig.metaTitle = "";
		}
		sig._att = att;
		return sig;
	},

	titleCandidates(sig) {
		const out = [];
		if (sig.metaTitle && sig.metaTitle.length >= 18) out.push(sig.metaTitle);
		const h = this.headerTitle(sig.text);
		if (h) out.push(h);
		const f = this.filenameTitle(sig.path);
		if (f.length >= 18) out.push(f);
		return out;
	},

	/*
	 * Normalising a whole document is expensive and the same text is compared
	 * against every candidate, so the derived forms are computed once per file.
	 */
	prepare(sig) {
		if (sig._prepared) return sig;
		sig._normText = this.norm(sig.text);
		sig._flatText = sig._normText.replace(/ /g, "");
		sig._head = sig.text.slice(0, 4000);
		sig._normHead = this.norm(sig._head);
		sig._header = this.headerTitle(sig.text);
		sig._titles = this.titleCandidates(sig);
		// Normalised the same way as the reference fields it is compared against,
		// so "2403.01234" can match a URL flattened to "...240301234".
		sig._arxivFlat = sig.arxiv
			? this.norm(sig.arxiv.split("v")[0]).replace(/ /g, "")
			: "";
		sig._prepared = true;
		return sig;
	},

	prepareCandidate(cand) {
		if (cand._prepared) return cand;
		cand._normTitle = this.norm(cand.title);
		cand._normDOI = this.normDOI(cand.doi);
		cand._flatRef = this.norm(cand.url + " " + cand.extra).replace(/ /g, "");
		cand._normAuthor = this.norm(cand.firstAuthor);
		cand._prepared = true;
		return cand;
	},

	// ------------------------------------------------------------- scoring ---

	scorePair(sig, cand) {
		this.prepare(sig);
		this.prepareCandidate(cand);

		if (sig.doi && cand._normDOI && cand._normDOI === sig.doi) {
			return { score: 1.0, reason: "DOI exact (" + sig.doi + ")" };
		}
		if (sig._arxivFlat && cand._flatRef.includes(sig._arxivFlat)) {
			return { score: 0.95, reason: "arXiv id (" + sig.arxiv + ")" };
		}
		if (cand._normDOI && sig._flatText.includes(cand._normDOI)) {
			return { score: 0.93, reason: "item DOI found in PDF text" };
		}

		const nt = cand._normTitle;
		let base = 0, reason = "";
		if (nt.length >= 30 && sig._normText.includes(nt)) {
			base = 0.92;
			reason = "full title found in PDF text";
		}
		else {
			for (const c of sig._titles) {
				const s = this.titleSimilarity(c, cand.title);
				if (s > base) {
					base = s;
					const src = c === sig.metaTitle ? "embedded metadata"
						: c === sig._header ? "first-page text" : "filename";
					reason = "title ~" + Math.round(s * 100) + "% (" + src + ")";
				}
			}
			base *= 0.90;
		}
		if (base <= 0) return { score: 0, reason: "" };

		const notes = [];
		if (cand.year && sig._head.includes(cand.year)) {
			base += 0.04;
			notes.push("year " + cand.year);
		}
		if (cand._normAuthor && cand._normAuthor.length > 3
			&& sig._normHead.includes(cand._normAuthor)) {
			base += 0.05;
			notes.push("author " + cand.firstAuthor);
		}
		if (notes.length) reason += " + " + notes.join(", ");
		return { score: Math.min(base, 0.99), reason };
	},

	// ---------------------------------------------------------- candidates ---

	/*
	 * A link-mode attachment is a bare URL: contentType says application/pdf
	 * but there is no file behind it. Those items still need a PDF, so only
	 * stored copies and linked files count as "already has one".
	 *
	 * Local file presence is deliberately not checked - with on-demand file
	 * sync a stored PDF may simply not be downloaded yet, and treating that as
	 * missing would attach a duplicate.
	 */
	async hasRealPdf(item) {
		const LINKED_URL = Zotero.Attachments.LINK_MODE_LINKED_URL ?? 3;
		const kids = await Zotero.Items.getAsync(item.getAttachments());
		return kids.some(k => k.attachmentContentType === "application/pdf"
			&& k.attachmentLinkMode !== LINKED_URL);
	},

	async buildCandidates(items) {
		const skipWithPdf = this.getPref("skipItemsWithPdf");
		const out = [];
		for (const item of items) {
			if (!item.isRegularItem()) continue;
			if (skipWithPdf && await this.hasRealPdf(item)) continue;
			const creators = item.getCreators();
			out.push({
				id: item.id,
				key: item.key,
				item,
				title: item.getField("title") || "",
				doi: item.getField("DOI") || "",
				url: item.getField("url") || "",
				extra: item.getField("extra") || "",
				year: (String(item.getField("date") || "").match(/(19|20)\d{2}/) || [""])[0],
				firstAuthor: creators.length ? creators[0].lastName : "",
			});
		}
		return out.filter(c => c.title);
	},

	// ------------------------------------------------------------- scanning --

	async listPdfs(dir) {
		const recurse = this.getPref("recurseSubfolders");
		const out = [];
		const walk = async (d) => {
			let children;
			try {
				children = await IOUtils.getChildren(d);
			} catch (e) {
				return;
			}
			for (const p of children) {
				const stat = await IOUtils.stat(p);
				if (stat.type === "directory") {
					if (recurse) await walk(p);
				}
				else if (/\.pdf$/i.test(p)) {
					out.push(p);
				}
			}
		};
		await walk(dir);
		out.sort();
		return out;
	},

	// ---------------------------------------------------------------- runs ---

	async runForSelection(window) {
		const items = window.ZoteroPane.getSelectedItems();
		if (!items.length) {
			Services.prompt.alert(window, "AutoAttach", "Select some items first.");
			return;
		}
		return this.run(window, items);
	},

	async runForLibrary(window) {
		const pane = window.ZoteroPane;
		const collection = pane.getSelectedCollection();
		let items;
		if (collection) {
			items = collection.getChildItems();
		}
		else {
			items = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, true);
		}
		return this.run(window, items);
	},

	async run(window, items) {
		let dir = this.getPref("sourceFolder");
		const ask = this.getPref("askForFolder");
		if (ask || !dir || !(await IOUtils.exists(dir))) {
			dir = await this.pickFolder(window, dir);
			if (!dir) return;
			this.setPref("sourceFolder", dir);
		}

		const candidates = await this.buildCandidates(items);
		if (!candidates.length) {
			Services.prompt.alert(window, "AutoAttach",
				"Nothing to do - every selected item already has a PDF.\n\n"
				+ "Uncheck \"Skip items that already have a PDF\" in preferences "
				+ "to match against all of them.");
			return;
		}

		const files = await this.listPdfs(dir);
		if (!files.length) {
			Services.prompt.alert(window, "AutoAttach", "No PDFs found in:\n" + dir);
			return;
		}

		const pw = new Zotero.ProgressWindow({ closeOnClick: false });
		pw.changeHeadline("AutoAttach: reading " + files.length + " PDFs");
		const progress = new pw.ItemProgress("", "Starting…");
		progress.setText("Starting…");
		pw.show();

		const sigs = [];
		const temps = [];
		try {
			for (let i = 0; i < files.length; i++) {
				progress.setText((i + 1) + " / " + files.length + "  "
					+ PathUtils.filename(files[i]).slice(0, 50));
				progress.setProgress(Math.round(((i + 1) / files.length) * 100));
				const sig = await this.readPdf(files[i]);
				if (sig._att) temps.push(sig._att);
				sigs.push(sig);
			}

			progress.setText("Matching…");
			const plan = this.buildPlan(sigs, candidates);
			pw.close();

			const regular = items.filter(i => i.isRegularItem()).length;
			const accepted = await this.review(window, plan, sigs, candidates, {
				considered: regular,
				skipped: regular - candidates.length,
			});
			if (!accepted) return;

			await this.applyPlan(window, accepted, sigs);
		}
		finally {
			// Remove every staging attachment that is still parentless.
			for (const att of temps) {
				try {
					const fresh = await Zotero.Items.getAsync(att.id);
					if (fresh && !fresh.parentItemID) {
						await fresh.eraseTx({ skipDeleteLog: true });
					}
				} catch (e) { /* already gone */ }
			}
			try { pw.close(); } catch (e) { /* already closed */ }
		}
	},

	buildPlan(sigs, candidates) {
		const autoT = (parseInt(this.getPref("autoThreshold"), 10) || 82) / 100;
		const reviewT = (parseInt(this.getPref("reviewThreshold"), 10) || 55) / 100;

		const pairs = [];
		for (let i = 0; i < sigs.length; i++) {
			for (let j = 0; j < candidates.length; j++) {
				const { score, reason } = this.scorePair(sigs[i], candidates[j]);
				if (score >= reviewT) pairs.push({ score, i, j, reason });
			}
		}
		pairs.sort((a, b) => b.score - a.score);

		const usedFile = new Set(), usedItem = new Set();
		const matched = [];
		for (const p of pairs) {
			if (usedFile.has(p.i) || usedItem.has(p.j)) continue;
			usedFile.add(p.i);
			usedItem.add(p.j);
			matched.push({
				fileIndex: p.i,
				path: sigs[p.i].path,
				filename: sigs[p.i].filename,
				itemID: candidates[p.j].id,
				itemKey: candidates[p.j].key,
				itemTitle: candidates[p.j].title,
				itemAuthor: candidates[p.j].firstAuthor,
				itemYear: candidates[p.j].year,
				score: Math.round(p.score * 100) / 100,
				reason: p.reason,
				auto: p.score >= autoT,
				checked: p.score >= autoT,
			});
		}
		matched.sort((a, b) => b.score - a.score);
		return matched;
	},

	async review(window, plan, sigs, candidates, counts = {}) {
		if (!plan.length) {
			Services.prompt.alert(window, "AutoAttach",
				"Scanned " + sigs.length + " PDFs against " + candidates.length
				+ " eligible items and found no confident match.");
			return null;
		}
		const args = {
			// The dialog runs in its own scope where Zotero is not a global.
			Zotero,
			plan,
			totals: {
				files: sigs.length,
				items: candidates.length,
				considered: counts.considered ?? candidates.length,
				skipped: counts.skipped ?? 0,
			},
			accepted: null,
		};
		// Sized against the actual screen: a fixed height taller than the
		// available area pushes the button row off the bottom edge.
		const screenH = window.screen?.availHeight || 900;
		const screenW = window.screen?.availWidth || 1280;
		const w = Math.max(720, Math.min(980, screenW - 120));
		const h = Math.max(420, Math.min(680, screenH - 120));

		window.openDialog(
			"chrome://autoattach/content/results.xhtml",
			"autoattach-results",
			`chrome,dialog,modal,centerscreen,resizable,width=${w},height=${h}`,
			args
		);

		// If the document never ran its load handler the window came up empty,
		// and the user has no way to act on the matches. Offer a plain prompt
		// rather than silently discarding a completed scan.
		if (!args.loaded) {
			Zotero.debug("AutoAttach: review dialog failed to render");
			return this.fallbackReview(window, plan);
		}
		return args.accepted;
	},

	fallbackReview(window, plan) {
		const auto = plan.filter(r => r.auto);
		const ps = Services.prompt;
		const flags = ps.BUTTON_POS_0 * ps.BUTTON_TITLE_IS_STRING
			+ ps.BUTTON_POS_1 * ps.BUTTON_TITLE_CANCEL;
		const sample = auto.slice(0, 8)
			.map(r => `  ${r.score.toFixed(2)}  ${r.itemTitle.slice(0, 58)}`)
			.join("\n");
		const rv = ps.confirmEx(window, "AutoAttach",
			"The review window could not be displayed, but the scan finished.\n\n"
			+ `${auto.length} high-confidence match`
			+ `${auto.length === 1 ? "" : "es"} found`
			+ (plan.length > auto.length
				? `, plus ${plan.length - auto.length} lower-confidence `
					+ "which will be skipped" : "")
			+ ".\n\n" + sample
			+ (auto.length > 8 ? `\n  … and ${auto.length - 8} more` : "")
			+ "\n\nAttach the high-confidence matches now?",
			flags, "Attach " + auto.length, null, null, null, {});
		return rv === 0 ? auto : null;
	},

	async applyPlan(window, accepted, sigs) {
		const mode = this.getPref("attachMode") || "stored";
		const doRename = this.getPref("renameAfterAttach");
		const removeSource = this.getPref("deleteOriginal");

		const pw = new Zotero.ProgressWindow({ closeOnClick: false });
		pw.changeHeadline("AutoAttach: attaching " + accepted.length);
		const progress = new pw.ItemProgress("", "Starting…");
		pw.show();

		let ok = 0, failed = 0;
		for (let n = 0; n < accepted.length; n++) {
			const row = accepted[n];
			progress.setText((n + 1) + " / " + accepted.length);
			progress.setProgress(Math.round(((n + 1) / accepted.length) * 100));
			try {
				const parent = await Zotero.Items.getAsync(row.itemID);
				if (!parent) { failed++; continue; }

				let att;
				const staged = sigs[row.fileIndex] && sigs[row.fileIndex]._att;

				if (mode === "linked" && staged) {
					// Re-use the staging attachment; no second copy of the file.
					staged.parentItemID = parent.id;
					staged.setField("title", "Full Text PDF");
					await staged.saveTx();
					att = staged;
				}
				else {
					att = await Zotero.Attachments.importFromFile({
						file: row.path,
						parentItemID: parent.id,
						contentType: "application/pdf",
						title: "Full Text PDF",
					});
				}

				if (doRename && att) {
					try {
						const base = Zotero.Attachments.getFileBaseNameFromItem(parent);
						if (base) await att.renameAttachmentFile(base + ".pdf");
					} catch (e) {
						Zotero.debug("AutoAttach: rename failed - " + e);
					}
				}

				if (removeSource && mode === "stored") {
					try { await IOUtils.remove(row.path); } catch (e) { /* keep going */ }
				}
				ok++;
			}
			catch (e) {
				failed++;
				Zotero.logError(e);
			}
		}
		pw.close();

		const done = new Zotero.ProgressWindow();
		done.changeHeadline("AutoAttach");
		done.addDescription("Attached " + ok + (failed ? ", " + failed + " failed" : ""));
		done.show();
		done.startCloseTimer(5000);
	},

	// ------------------------------------------------------ rename command ---

	async renameSelection(window) {
		const items = window.ZoteroPane.getSelectedItems();
		let ok = 0, skipped = 0;
		for (const item of items) {
			if (!item.isRegularItem()) continue;
			const kids = await Zotero.Items.getAsync(item.getAttachments());
			for (const k of kids) {
				if (k.attachmentContentType !== "application/pdf") continue;
				try {
					const base = Zotero.Attachments.getFileBaseNameFromItem(item);
					if (!base) { skipped++; continue; }
					await k.renameAttachmentFile(base + ".pdf");
					ok++;
				}
				catch (e) {
					skipped++;
					Zotero.debug("AutoAttach rename: " + e);
				}
			}
		}
		const pw = new Zotero.ProgressWindow();
		pw.changeHeadline("AutoAttach");
		pw.addDescription("Renamed " + ok + (skipped ? ", skipped " + skipped : ""));
		pw.show();
		pw.startCloseTimer(4000);
	},

	// ---------------------------------------------------------------- utils --

	async pickFolder(window, startDir) {
		const nsIFilePicker = Components.interfaces.nsIFilePicker;
		const fp = Components.classes["@mozilla.org/filepicker;1"]
			.createInstance(nsIFilePicker);
		const title = "Choose the folder holding your downloaded PDFs";
		try {
			// Firefox 115+ wants a BrowsingContext
			fp.init(window.browsingContext, title, nsIFilePicker.modeGetFolder);
		}
		catch (e) {
			fp.init(window, title, nsIFilePicker.modeGetFolder);
		}
		// Open where they were last time rather than at some default root.
		if (startDir) {
			try { fp.displayDirectory = Zotero.File.pathToFile(startDir); }
			catch (e) { /* folder gone - let the picker choose its own start */ }
		}
		const rv = await new Promise(resolve => fp.open(resolve));
		if (rv !== nsIFilePicker.returnOK || !fp.file) return null;
		return fp.file.path;
	},
};
