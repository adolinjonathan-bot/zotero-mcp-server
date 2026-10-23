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

	ICON_OFFLINE: "chrome://autoattach/content/icon-offline.svg",
	ICON_ONLINE: "chrome://autoattach/content/icon-online.svg",

	/*
	 * Every command the plugin exposes, in menu order.
	 *
	 * Declared rather than hand-built so that adding one is a single entry
	 * rather than a block of DOM plumbing, and so that "does this touch the
	 * network" is a property of the command instead of something each call site
	 * has to remember to disclose. The menus, the icons and the teardown list
	 * are all derived from this.
	 */
	commands() {
		return [
			{
				id: "match",
				menu: "item",
				label: "AutoAttach: Find PDFs for Selected Items…",
				online: false,
				run: w => this.runForSelection(w),
			},
			{
				id: "rename",
				menu: "item",
				label: "AutoAttach: Rename Attached PDFs",
				online: false,
				run: w => this.renameSelection(w),
			},
			{
				id: "verify",
				menu: "item",
				label: "AutoAttach: Check Titles & Abstracts…",
				// Reads the item's own fields and its own attached PDF, so this
				// check stays local; the online publisher check is `authority`.
				online: false,
				run: w => this.Verify.run(w),
			},
			{
				id: "language",
				menu: "item",
				label: "AutoAttach: Check PDF Languages…",
				online: false,
				run: w => this.Language.run(w),
			},
			{
				id: "authority",
				menu: "item",
				label: "AutoAttach: Check Titles & Abstracts Online…",
				online: true,
				run: w => this.Authority.run(w),
			},
			{
				id: "dois",
				menu: "item",
				label: "AutoAttach: Find Missing DOIs…",
				online: true,
				run: w => this.DOIs.run(w),
			},
			{
				id: "retractions",
				menu: "item",
				label: "AutoAttach: Check for Retractions…",
				online: true,
				run: w => this.Retractions.run(w),
			},
			{
				id: "library",
				menu: "tools",
				label: "AutoAttach…",
				online: false,
				run: w => this.runForLibrary(w),
			},
			{
				id: "undo",
				menu: "tools",
				label: "AutoAttach: Undo a Run…",
				online: false,
				run: w => this.Journal.run(w),
			},
			{
				id: "history",
				menu: "tools",
				label: "AutoAttach: Export Change History…",
				online: false,
				run: w => this.Report.exportHistory(w),
			},
			{
				id: "reports",
				menu: "tools",
				label: "AutoAttach: Open Reports Folder",
				online: false,
				run: w => this.Report.openFolder(w),
			},
		];
	},

	/*
	 * XUL menuitems only show an image when they carry the iconic class.
	 *
	 * acceltext normally holds a keyboard shortcut; it renders as native
	 * right-aligned grey text and is read out by screen readers, neither of
	 * which is true of an image attribute. A 6px globe is a hint, this is the
	 * statement.
	 */
	decorate(el, cmd) {
		el.classList.add("menuitem-iconic");
		el.setAttribute("image", cmd.online ? this.ICON_ONLINE : this.ICON_OFFLINE);
		if (cmd.online) {
			el.setAttribute("acceltext", "Online");
			el.setAttribute("tooltiptext",
				"This command sends titles and identifiers to external services.");
		}
		return el;
	},

	addToWindow(window) {
		const doc = window.document;
		const menus = {
			item: doc.getElementById("zotero-itemmenu"),
			tools: doc.getElementById("menu_ToolsPopup"),
		};
		if (!menus.item) return;

		const sep = doc.createXULElement("menuseparator");
		sep.id = "autoattach-separator";
		menus.item.appendChild(sep);
		this.addedElementIDs.push(sep.id);

		if (menus.tools) {
			const toolsSep = doc.createXULElement("menuseparator");
			toolsSep.id = "autoattach-tools-separator";
			menus.tools.appendChild(toolsSep);
			this.addedElementIDs.push(toolsSep.id);
		}

		for (const cmd of this.commands()) {
			const parent = menus[cmd.menu];
			if (!parent) continue;
			const el = doc.createXULElement("menuitem");
			el.id = "autoattach-" + cmd.id;
			el.setAttribute("label", cmd.label);
			el.addEventListener("command", () => {
				Promise.resolve()
					.then(() => cmd.run(window))
					.catch(e => this.reportError(window, e));
			});
			parent.appendChild(this.decorate(el, cmd));
			this.addedElementIDs.push(el.id);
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
			.replace(/­/g, "")
			/*
			 * A word the source PDF broke across a line is rejoined before the
			 * punctuation strip, not after. Otherwise "contra-\nception" becomes
			 * "contra ception", which no longer contains "contraception" - and
			 * the strongest title branch in the scorer looks for exactly that
			 * substring, so a hyphenated title silently missed it. Only fires
			 * across a newline; "cost-effective" on one line keeps its hyphen.
			 */
			.replace(/([a-z])-\s*\n\s*([a-z])/g, "$1$2")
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

	/*
	 * The handful of HTML entities that bibliographic APIs hand back inside
	 * otherwise-plain JSON strings.
	 *
	 * Crossref in particular returns container titles like "2024 ASEE Annual
	 * Conference &amp; Exposition Proceedings". Set through textContent, as
	 * everything in the dialog is, that renders as the literal "&amp;" — so it
	 * has to be decoded on the way in rather than relying on the browser to do
	 * it on the way out.
	 */
	ENTITY: {
		"&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'",
		"&nbsp;": " ", "&#38;": "&", "&#39;": "'", "&#x27;": "'",
		"&ndash;": "–", "&mdash;": "—", "&hellip;": "…",
	},

	decodeEntities(s) {
		const str = String(s == null ? "" : s);
		if (!/&[a-z#0-9]{2,8};/i.test(str)) return str;
		return str.replace(/&[a-z#0-9]{2,8};/gi, m =>
			Object.prototype.hasOwnProperty.call(this.ENTITY, m.toLowerCase())
				? this.ENTITY[m.toLowerCase()] : m);
	},

	normDOI(d) {
		return (d || "").trim().toLowerCase()
			.replace(/^\s*(https?:\/\/)?(dx\.)?doi\.org\//, "")
			.replace(/^doi:\s*/, "")
			.replace(/[).,;:\]}>'"]+$/, "");
	},

	/*
	 * A DOI reduced to lowercase alphanumerics, the same shape norm() leaves
	 * text in. PDF extraction routinely breaks a DOI across a line or inserts a
	 * space after the prefix, so comparing flattened forms finds occurrences
	 * that an exact-string search cannot.
	 */
	flatDOI(d) {
		return this.norm(this.normDOI(d)).replace(/ /g, "");
	},

	// --------------------------------------------------------- pdf signals ---

	DOI_RE_G: /\b10\.\d{4,9}\/[^\s"'<>]+/gi,
	ARXIV_RE: /arxiv[:\s/]*((?:\d{4}\.\d{4,5})(?:v\d+)?)/i,

	/* Everything from here down is a reference list, not the document's own
	   front matter. A DOI found past this point probably belongs to a work the
	   paper cites. */
	REFS_RE: /\n\s*(references|bibliography|works cited|literature cited|référence)/i,

	cleanDOI(d) {
		// Zotero's own cleaner strips info:doi prefixes and known trailing junk,
		// and is better tested than anything worth writing here.
		if (typeof Zotero !== "undefined" && Zotero.Utilities
			&& Zotero.Utilities.cleanDOI) {
			try {
				const c = Zotero.Utilities.cleanDOI(d);
				if (c) return this.normDOI(c);
			}
			catch (e) { /* fall through to the local cleaner */ }
		}
		return this.normDOI(d);
	},

	/*
	 * Every DOI in the document, best candidate first.
	 *
	 * Taking the first match - which is what this used to do - is wrong often
	 * enough to matter: publishers print the journal's own DOI in the running
	 * head, "Cite this article as" blocks carry a DOI that is not always the
	 * article's, and on a short paper read to three pages the reference list is
	 * already in range. Rank them instead, and let the caller decide how much
	 * weight a non-primary hit earns.
	 */
	collectDOIs(text, metaValues) {
		const seen = new Map();
		const add = (raw, score, where) => {
			const doi = this.cleanDOI(raw);
			// A bare "10.1234/" with nothing after it is a truncated match.
			if (!doi || !/^10\.\d{4,9}\/.+/.test(doi)) return;
			const prev = seen.get(doi);
			if (!prev || score > prev.score) seen.set(doi, { doi, score, where });
		};

		// Embedded document metadata beats anything scraped out of the page:
		// the publisher put it there deliberately and it is never a citation.
		for (const v of metaValues || []) {
			for (const m of String(v).matchAll(this.DOI_RE_G)) add(m[0], 100, "metadata");
		}

		const body = text || "";
		const refsAt = body.search(this.REFS_RE);
		for (const m of body.matchAll(this.DOI_RE_G)) {
			const at = m.index;
			const inRefs = refsAt >= 0 && at > refsAt;
			// The 240 characters before the hit carry the signals worth having:
			// an explicit label, and whether we are inside a citation.
			const before = body.slice(Math.max(0, at - 240), at).toLowerCase();
			let score = 50;
			if (/(^|[\s(])(doi|https?:\/\/(dx\.)?doi\.org\/)\s*:?\s*$/.test(before)) score += 25;
			if (at < 1200) score += 15;              // front matter
			if (inRefs) score -= 60;                 // almost certainly cited work
			if (/\bcited by\b|\breferences\b|\bet al\.,?\s*\(?\d{4}/.test(before)) score -= 15;
			add(m[0], score, inRefs ? "reference list" : "document text");
		}

		return [...seen.values()].sort((a, b) => b.score - a.score);
	},

	/*
	 * arXiv / PMID / ISBN via Zotero's extractor where it is available.
	 *
	 * Note it gates each type behind "nothing found yet" - a document with a
	 * DOI never reaches its arXiv branch - so DOIs are collected separately
	 * above and this is asked only for the rest.
	 */
	extractOtherIds(text) {
		const out = { arxiv: "", pmid: "", isbn: "" };
		if (typeof Zotero !== "undefined" && Zotero.Utilities
			&& Zotero.Utilities.extractIdentifiers) {
			try {
				for (const id of Zotero.Utilities.extractIdentifiers(text || "")) {
					if (id.arXiv && !out.arxiv) out.arxiv = String(id.arXiv).toLowerCase();
					if (id.PMID && !out.pmid) out.pmid = String(id.PMID);
					if (id.ISBN && !out.isbn) out.isbn = String(id.ISBN);
				}
			}
			catch (e) { /* fall through to the local arXiv scan */ }
		}
		if (!out.arxiv) {
			const a = (text || "").match(this.ARXIV_RE);
			if (a) out.arxiv = a[1].toLowerCase();
		}
		return out;
	},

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
	 * Zotero's PDF worker addresses documents by item ID, not by path, so a
	 * file cannot be read without an attachment to hang it on. One staging
	 * attachment is created per run and repointed at each file in turn, rather
	 * than one per file: the worker re-resolves the path and re-reads the bytes
	 * on every call (see getFullText/getRecognizerData in pdfWorker/manager.js),
	 * so nothing is cached against the item ID and repointing is safe.
	 *
	 * The old one-per-file approach also had a sync hazard. eraseTx keeps the
	 * deletions out of the sync log, but if a sync ran mid-scan the creations
	 * had already gone up, leaving orphans on the server that the skipped
	 * delete log would never clean up. One item cannot orphan 170.
	 */
	async stage(path) {
		if (this._staging) {
			this._staging.attachmentPath = path;
			await this._staging.saveTx();
			return this._staging;
		}
		this._staging = await Zotero.Attachments.linkFromFile({
			file: path,
			contentType: "application/pdf",
			title: "AutoAttach (temporary)",
		});
		return this._staging;
	},

	async unstage() {
		const att = this._staging;
		this._staging = null;
		if (!att) return;
		try {
			const fresh = await Zotero.Items.getAsync(att.id);
			if (fresh && !fresh.parentItemID) {
				await fresh.eraseTx({ skipDeleteLog: true });
			}
		}
		catch (e) { /* already gone */ }
	},

	// ----------------------------------------------------------- sig cache ---

	/*
	 * Extracted PDF signatures, keyed on path + mtime + size, kept between
	 * runs.
	 *
	 * Each command is separate and several of them want the same first pages of
	 * the same files - the matcher and the abstract checker most obviously - so
	 * without this, running two commands reads every PDF twice. The larger
	 * benefit is not the saving but what it makes possible: re-running a
	 * command becomes near-instant, which is what makes these safe to run
	 * repeatedly rather than something to get right in one shot.
	 *
	 * Only the extracted facts are stored, never anything derived. The derived
	 * forms are cheap to rebuild and they change whenever the scorer changes,
	 * which would silently stale the cache.
	 */
	CACHE_VERSION: 4,
	CACHE_MAX: 5000,

	cachePath() {
		return PathUtils.join(Zotero.DataDirectory.dir, "autoattach-cache.json");
	},

	async loadCache() {
		if (this._cache) return this._cache;
		this._cache = new Map();
		try {
			const raw = await IOUtils.readUTF8(this.cachePath());
			const data = JSON.parse(raw);
			// A version bump discards rather than migrates: the cache is a
			// convenience, and re-reading the PDFs is always correct.
			if (data && data.version === this.CACHE_VERSION && data.entries) {
				for (const [k, v] of Object.entries(data.entries)) this._cache.set(k, v);
			}
		}
		catch (e) { /* absent or unreadable - start empty */ }
		return this._cache;
	},

	async saveCache() {
		if (!this._cache || !this._cacheDirty) return;
		try {
			let entries = [...this._cache.entries()];
			// Oldest-first eviction. `used` is stamped on every hit, so what
			// survives is what the user actually keeps working with.
			if (entries.length > this.CACHE_MAX) {
				entries.sort((a, b) => (b[1].used || 0) - (a[1].used || 0));
				entries = entries.slice(0, this.CACHE_MAX);
			}
			await IOUtils.writeUTF8(this.cachePath(), JSON.stringify({
				version: this.CACHE_VERSION,
				entries: Object.fromEntries(entries),
			}));
			this._cacheDirty = false;
		}
		catch (e) {
			Zotero.debug("AutoAttach: could not write sig cache - " + e);
		}
	},

	async cacheKey(path) {
		try {
			const st = await IOUtils.stat(path);
			// mtime and size together: a file edited in place keeps its path,
			// and one restored from backup keeps its size.
			return path + "|" + (st.lastModified || 0) + "|" + (st.size || 0);
		}
		catch (e) {
			return null;
		}
	},

	/*
	 * readPdf, but served from the cache when the file has not changed.
	 */
	async readPdfCached(path) {
		const cache = await this.loadCache();
		const key = await this.cacheKey(path);
		if (key) {
			const hit = cache.get(key);
			if (hit && hit.sig) {
				hit.used = Date.now();
				this._cacheDirty = true;
				// Cloned: the caller decorates the sig with derived fields, and
				// those must not leak back into the stored copy.
				return Object.assign({}, hit.sig);
			}
		}
		const sig = await this.readPdf(path);
		if (key && !sig.error) {
			// A snapshot taken before the caller runs prepare() on it. Storing
			// the live object instead would let the derived fields - a second
			// copy of the normalised full text among them - be serialised into
			// the cache file on the next save.
			cache.set(key, { used: Date.now(), sig: Object.assign({}, sig) });
			this._cacheDirty = true;
		}
		return sig;
	},

	async readPdf(path) {
		const sig = {
			path,
			filename: PathUtils.filename(path),
			text: "",
			metaTitle: "",
			doi: "",
			dois: [],
			arxiv: "",
			pmid: "",
			isbn: "",
			// The PDF catalog's /Lang. Free, since the recognizer payload is
			// already being fetched - but only a hint: Word writes the authoring
			// machine's locale, so a French report typed on an English install
			// claims en-US. Corroboration for a text classification, never a
			// substitute for one.
			pdfLang: "",
			error: "",
		};
		let metaValues = [];
		try {
			const att = await this.stage(path);

			const maxPages = parseInt(this.getPref("maxPages"), 10) || 3;
			let res;
			try {
				res = await Zotero.PDFWorker.getFullText(att.id, maxPages, true);
			} catch (e) {
				res = await Zotero.PDFWorker.getFullText(att.id, maxPages);
			}
			sig.text = (typeof res === "string" ? res : (res && res.text) || "") || "";

			/*
			 * Embedded document metadata.
			 *
			 * getRecognizerData returns { metadata, totalPages, pages } - there
			 * is no top-level `title` and no top-level `doi`. Reading rec.title
			 * and rec.doi, as this did until 0.3, produced undefined every
			 * time, so the "embedded metadata" evidence branch had never once
			 * fired in a release. The failure was silent because the whole
			 * block sits inside a catch.
			 */
			try {
				const rec = await Zotero.PDFWorker.getRecognizerData(att.id, true);
				const meta = (rec && rec.metadata) || {};
				metaValues = Object.values(meta).filter(v => typeof v === "string");
				if (typeof meta.Title === "string") sig.metaTitle = meta.Title.trim();
				if (typeof meta.Language === "string") sig.pdfLang = meta.Language.trim();
			}
			catch (e) {
				Zotero.debug("AutoAttach: recognizer data unavailable - " + e);
			}
		}
		catch (e) {
			sig.error = String(e);
		}

		// Producer strings and template names are not titles. Checked before the
		// metadata title is allowed to influence anything downstream.
		if (/^(microsoft word|untitled|print|layout|doc\d*|adobe|\d+\s*$)/i
			.test(sig.metaTitle)) {
			sig.metaTitle = "";
		}

		const blob = sig.text + "\n" + sig.metaTitle;
		sig.dois = this.collectDOIs(sig.text, metaValues);
		sig.doi = sig.dois.length ? sig.dois[0].doi : "";

		const other = this.extractOtherIds(blob);
		sig.arxiv = other.arxiv;
		sig.pmid = other.pmid;
		sig.isbn = other.isbn;

		if (!sig.text.trim() && !sig.error) {
			sig.error = "no extractable text (scanned image? needs OCR)";
		}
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
		/*
		 * Fixtures and older callers carry only a single `doi`. Derive the
		 * ranked list from what is there so both shapes score identically.
		 */
		if (!sig.dois || !sig.dois.length) {
			sig.dois = sig.doi
				? [{ doi: this.normDOI(sig.doi), score: 100, where: "given" }]
				: this.collectDOIs(sig.text, []);
			if (!sig.doi && sig.dois.length) sig.doi = sig.dois[0].doi;
		}
		sig._flatDOIs = sig.dois.map(d => this.flatDOI(d.doi));
		sig._prepared = true;
		return sig;
	},

	prepareCandidate(cand) {
		if (cand._prepared) return cand;
		cand._normTitle = this.norm(cand.title);
		cand._normDOI = this.normDOI(cand.doi);
		// norm() reduces text to lowercase alphanumerics, so a DOI still
		// carrying its dot and slash can never be found inside _flatText. That
		// is why the "item DOI found in PDF text" branch never fired before
		// 0.3. Both sides are flattened now, which also survives a DOI that PDF
		// extraction broke across a line.
		cand._flatDOI = this.flatDOI(cand.doi);
		cand._flatRef = this.norm(cand.url + " " + cand.extra).replace(/ /g, "");
		cand._normAuthor = this.norm(cand.firstAuthor);
		cand._prepared = true;
		return cand;
	},

	// ------------------------------------------------------------- scoring ---

	scorePair(sig, cand) {
		this.prepare(sig);
		this.prepareCandidate(cand);

		/*
		 * DOI evidence, strongest first. The ladder exists because "the item's
		 * DOI is somewhere in this file" is a much weaker claim than "this file
		 * announces itself as that DOI" - a reference list is full of the
		 * former.
		 */
		if (cand._flatDOI) {
			const at = sig._flatDOIs.indexOf(cand._flatDOI);
			if (at === 0) {
				return { score: 1.0, kind: "id",
					reason: "DOI exact (" + cand._normDOI + ")" };
			}
			if (at > 0) {
				const src = sig.dois[at];
				return {
					score: src && src.where === "reference list" ? 0.90 : 0.96,
					kind: "id",
					reason: "DOI match, but not the document's primary DOI"
						+ (src ? " (found in " + src.where + ")" : ""),
				};
			}
		}
		if (sig._arxivFlat && cand._flatRef.includes(sig._arxivFlat)) {
			return { score: 0.95, kind: "id", reason: "arXiv id (" + sig.arxiv + ")" };
		}
		if (cand._flatDOI && sig._flatText.includes(cand._flatDOI)) {
			// Reached when the DOI was too damaged to extract on its own - split
			// across a line break, most often - but is still findable once both
			// sides are flattened.
			return { score: 0.93, kind: "id", reason: "item DOI found in PDF text" };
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
		if (base <= 0) return { score: 0, kind: "", reason: "" };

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

		/*
		 * If both the PDF and the item carry a primary DOI and they disagree,
		 * a title match must never be silently auto-ticked: either the file is
		 * a different paper (e.g. a commentary, erratum or sibling study) or
		 * the item's recorded DOI is wrong.
		 */
		const primaryPdfDOI = sig.dois && sig.dois.length
			&& sig.dois[0].where !== "reference list"
			? sig.dois[0].doi : "";
		const doiConflict = cand._flatDOI && primaryPdfDOI
			&& this.flatDOI(primaryPdfDOI) !== cand._flatDOI
			? primaryPdfDOI : "";

		return {
			score: Math.min(base, 0.99),
			kind: "title",
			reason,
			...(doiConflict ? { doiConflict } : {}),
		};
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

	resolveTargetItems(window) {
		const pane = window.ZoteroPane;
		const selected = pane.getSelectedItems().filter(i => i.isRegularItem());
		if (!selected.length) {
			Services.prompt.alert(window, "AutoAttach", "Select some items first.");
			return [];
		}
		if (selected.length === 1) {
			let viewItems = [];
			try {
				const collection = pane.getSelectedCollection();
				if (collection) {
					viewItems = collection.getChildItems().filter(i => i.isRegularItem());
				}
				else if (typeof pane.getSortedItems === "function") {
					viewItems = pane.getSortedItems().filter(i => i.isRegularItem());
				}
			}
			catch (e) { /* fallback to selected */ }

			if (viewItems.length > 1) {
				const ps = Services.prompt;
				const flags = ps.BUTTON_POS_0 * ps.BUTTON_TITLE_IS_STRING
					+ ps.BUTTON_POS_1 * ps.BUTTON_TITLE_CANCEL
					+ ps.BUTTON_POS_2 * ps.BUTTON_TITLE_IS_STRING;
				const rv = ps.confirmEx(
					window,
					"AutoAttach",
					`Only 1 item is highlighted, but there are ${viewItems.length} items in this view.\n\nRun on all ${viewItems.length} items, or only the 1 highlighted item?`,
					flags,
					`All ${viewItems.length} items`,
					null,
					"Only 1 item",
					null,
					{}
				);
				if (rv === 1) return [];
				if (rv === 0) return viewItems;
			}
		}
		return selected;
	},

	async runForSelection(window) {
		const items = this.resolveTargetItems(window);
		if (!items.length) return;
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
		try {
			for (let i = 0; i < files.length; i++) {
				progress.setText((i + 1) + " / " + files.length + "  "
					+ PathUtils.filename(files[i]).slice(0, 50));
				progress.setProgress(Math.round(((i + 1) / files.length) * 100));
				sigs.push(await this.readPdfCached(files[i]));
			}

			progress.setText("Matching…");
			const plan = this.buildPlan(sigs, candidates);
			pw.close();

			const regular = items.filter(i => i.isRegularItem()).length;
			const accepted = await this.review(window, plan, sigs, candidates, {
				considered: regular,
				skipped: regular - candidates.length,
				unreadable: sigs.filter(s => s.error).length,
			});
			if (!accepted) return;

			const { ok, failed } = await this.applyPlan(window, accepted, sigs);

			// Written after applying, so it can record which rows were actually
			// taken rather than only which were proposed.
			const report = await this.Report.safely(() => this.Report.forMatch({
				plan, accepted, sigs, candidates, folder: dir,
			}));

			this.finished("Attached " + ok + (failed ? ", " + failed + " failed" : ""),
				report);
		}
		finally {
			// The single staging attachment, whether the run finished or threw.
			await this.unstage();
			// Written here rather than after the read loop so a run the user
			// cancels still keeps everything it read. Cancelling is a normal
			// part of using this - it should not cost the next run.
			await this.saveCache();
			try { pw.close(); } catch (e) { /* already closed */ }
		}
	},

	/*
	 * Best-two scores seen for one file (or one item), so a chosen pair can be
	 * compared against its nearest rival.
	 */
	noteRival(top, key, score, other) {
		let t = top.get(key);
		if (!t) { t = { s1: 0, k1: -1, s2: 0 }; top.set(key, t); }
		if (score > t.s1) { t.s2 = t.s1; t.s1 = score; t.k1 = other; }
		else if (score > t.s2) { t.s2 = score; }
	},

	runnerUp(top, key, chosen) {
		const t = top.get(key);
		if (!t) return 0;
		// If the chosen pair is the top one, its rival is second place;
		// otherwise the top one is itself the rival.
		return t.k1 === chosen ? t.s2 : t.s1;
	},

	buildPlan(sigs, candidates) {
		const autoT = (parseInt(this.getPref("autoThreshold"), 10) || 82) / 100;
		const reviewT = (parseInt(this.getPref("reviewThreshold"), 10) || 55) / 100;
		const minMargin = (parseInt(this.getPref("minMargin"), 10) || 0) / 100;

		const pairs = [];
		const byFile = new Map(), byItem = new Map();
		for (let i = 0; i < sigs.length; i++) {
			for (let j = 0; j < candidates.length; j++) {
				const { score, kind, reason, doiConflict } = this.scorePair(sigs[i], candidates[j]);
				if (score <= 0) continue;
				// Rivals are tracked below the review threshold too. A winner at
				// 0.57 with a 0.56 runner-up is the most dangerous shape there
				// is, and dropping the rival early would hide exactly that.
				this.noteRival(byFile, i, score, j);
				this.noteRival(byItem, j, score, i);
				if (score >= reviewT) {
					pairs.push({ score, kind, i, j, reason, doiConflict: doiConflict || "" });
				}
			}
		}
		pairs.sort((a, b) => b.score - a.score);

		const pairMap = new Map();
		for (const p of pairs) pairMap.set(p.i + ":" + p.j, p);

		const usedFile = new Set(), usedItem = new Set();
		const chosen = [];
		for (const p of pairs) {
			if (usedFile.has(p.i) || usedItem.has(p.j)) continue;
			usedFile.add(p.i);
			usedItem.add(p.j);
			chosen.push(p);
		}

		/*
		 * Greedy assignment is a 1/2-approximation: if File A scores 0.90->X
		 * and 0.89->Y while File B scores 0.88->X and nothing else, greedy
		 * takes A->X and strands B. A pass of augmenting and 2-opt swaps
		 * recovers the optimal A->Y + B->X assignment.
		 */
		let improved = true;
		while (improved) {
			improved = false;
			// 1. Unmatched file u takes j from matched file i, while i moves to unmatched item k.
			for (let u = 0; u < sigs.length; u++) {
				if (usedFile.has(u)) continue;
				let bestGain = 1e-9, bestIdx = -1, bestUJ = null, bestIK = null;
				for (let idx = 0; idx < chosen.length; idx++) {
					const cur = chosen[idx];
					const pUJ = pairMap.get(u + ":" + cur.j);
					if (!pUJ) continue;
					for (let k = 0; k < candidates.length; k++) {
						if (usedItem.has(k)) continue;
						const pIK = pairMap.get(cur.i + ":" + k);
						if (!pIK) continue;
						const gain = pUJ.score + pIK.score - cur.score;
						if (gain > bestGain) {
							bestGain = gain;
							bestIdx = idx;
							bestUJ = pUJ;
							bestIK = pIK;
						}
					}
				}
				if (bestIdx >= 0) {
					usedFile.add(u);
					usedItem.add(bestIK.j);
					chosen[bestIdx] = bestIK;
					chosen.push(bestUJ);
					improved = true;
				}
			}
			// 2. Two matched files swap items if the crossed pairs score higher.
			for (let a = 0; a < chosen.length; a++) {
				for (let b = a + 1; b < chosen.length; b++) {
					const pA = chosen[a], pB = chosen[b];
					const cross1 = pairMap.get(pA.i + ":" + pB.j);
					const cross2 = pairMap.get(pB.i + ":" + pA.j);
					if (cross1 && cross2
						&& cross1.score + cross2.score > pA.score + pB.score + 1e-9) {
						chosen[a] = cross1;
						chosen[b] = cross2;
						improved = true;
					}
				}
			}
		}

		const matched = [];
		for (const p of chosen) {
			/*
			 * How much better this pairing is than the next best thing either
			 * side could have had. A 0.86 whose runner-up is 0.85 is a coin
			 * flip; a 0.86 whose runner-up is 0.30 is not, and the score alone
			 * cannot tell them apart.
			 */
			const rival = Math.max(
				this.runnerUp(byFile, p.i, p.j),
				this.runnerUp(byItem, p.j, p.i));
			const margin = Math.max(0, p.score - rival);

			/*
			 * The margin rule only governs title evidence.
			 *
			 * A margin compares two numbers, but it cannot see that they were
			 * earned differently. A 0.93 backed by the item's own DOI and a 0.90
			 * backed by a filename resemblance are not a coin flip, however
			 * close the numbers sit - an identifier either matches or it does
			 * not. Applying the rule there produced false alarms on exactly the
			 * matches that deserve the most confidence. Two similar *titles*,
			 * though, are the real hazard, and those stay flagged.
			 *
			 * A primary-DOI disagreement between the PDF and the item also
			 * forces review, however strong the title match.
			 */
			const doiConflict = p.doiConflict || "";
			const tightMargin = p.kind !== "id" && margin < minMargin;
			const ambiguous = tightMargin || !!doiConflict;

			matched.push({
				fileIndex: p.i,
				path: sigs[p.i].path,
				filename: sigs[p.i].filename,
				itemID: candidates[p.j].id,
				itemKey: candidates[p.j].key,
				itemTitle: candidates[p.j].title,
				itemAuthor: candidates[p.j].firstAuthor,
				itemYear: candidates[p.j].year,
				itemDOI: candidates[p.j].doi || "",
				score: Math.round(p.score * 100) / 100,
				margin: Math.round(margin * 100) / 100,
				rivalTitle: tightMargin && byFile.get(p.i) && byFile.get(p.i).k1 !== p.j
					&& candidates[byFile.get(p.i).k1]
					? candidates[byFile.get(p.i).k1].title : "",
				doiConflict,
				ambiguous,
				reason: p.reason,
				// A tight margin or conflicting DOI withholds the tick even
				// from a high score.
				auto: p.score >= autoT && !ambiguous,
				checked: p.score >= autoT && !ambiguous,
			});
		}
		// Confident rows first, by score. Everything else by margin ascending,
		// so the genuinely contested pairs are the ones read first rather than
		// the ones buried at the bottom.
		matched.sort((a, b) => {
			if (a.auto !== b.auto) return a.auto ? -1 : 1;
			if (a.auto) return b.score - a.score;
			return (a.margin - b.margin) || (b.score - a.score);
		});
		return matched;
	},

	/*
	 * The notice a run ends on. Mentions the report only when one was written,
	 * so its absence is not silent noise on runs that produced none.
	 */
	finished(summary, reportPath) {
		const pw = new Zotero.ProgressWindow();
		pw.changeHeadline("AutoAttach");
		pw.addDescription(summary);
		if (reportPath) {
			pw.addDescription("Report: " + PathUtils.filename(reportPath));
		}
		pw.show();
		pw.startCloseTimer(reportPath ? 8000 : 5000);
	},

	// ---------------------------------------------------------- review UI ---

	/*
	 * Show a plan and return what the user accepted.
	 *
	 * Generic on purpose: every command ends here, so the dialog is learned
	 * once and a new command needs no new markup. The caller supplies display
	 * rows each carrying a `ref` - an index, a key, whatever it needs - and
	 * gets back the refs of the ticked rows, so nothing about the caller's own
	 * data shape has to cross into the dialog scope.
	 *
	 * Returns null for cancel, and an array (possibly empty) otherwise.
	 */
	async present(window, { spec, rows, network }) {
		const args = {
			// The dialog runs in its own scope where Zotero is not a global.
			Zotero,
			spec,
			rows,
			network: network || null,
			accepted: null,
			actions: {
				openFile: (path) => {
					try { if (path) Zotero.launchFile(path); }
					catch (e) { Zotero.debug("AutoAttach: openFile failed - " + e); }
				},
				revealFile: (path) => {
					try { if (path) Zotero.File.reveal(path); }
					catch (e) { Zotero.debug("AutoAttach: revealFile failed - " + e); }
				},
				selectItem: (itemID) => {
					try {
						if (itemID && window && window.ZoteroPane) {
							window.ZoteroPane.selectItem(itemID);
						}
					}
					catch (e) { Zotero.debug("AutoAttach: selectItem failed - " + e); }
				},
			},
		};
		// Sized against the actual screen: a fixed height taller than the
		// available area pushes the button row off the bottom edge.
		const screenH = window.screen?.availHeight || 900;
		const screenW = window.screen?.availWidth || 1280;
		const w = Math.max(820, Math.min(1120, screenW - 80));
		const h = Math.max(520, Math.min(760, screenH - 80));

		window.openDialog(
			"chrome://autoattach/content/results.xhtml",
			"autoattach-results",
			`chrome,dialog,modal,centerscreen,resizable,width=${w},height=${h}`,
			args
		);

		// If the document never ran its load handler the window came up empty,
		// and the user has no way to act on the results. Offer a plain prompt
		// rather than silently discarding completed work.
		if (!args.loaded) {
			Zotero.debug("AutoAttach: review dialog failed to render");
			return this.fallbackReview(window, spec, rows);
		}
		return args.accepted;
	},

	fallbackReview(window, spec, rows) {
		const auto = rows.filter(r => r.auto);
		const verb = (spec && spec.verb) || "Apply";
		const ps = Services.prompt;
		if (!auto.length) {
			ps.alert(window, "AutoAttach",
				"The review window could not be displayed, and nothing here is "
				+ "confident enough to apply without you looking at it.");
			return null;
		}
		const flags = ps.BUTTON_POS_0 * ps.BUTTON_TITLE_IS_STRING
			+ ps.BUTTON_POS_1 * ps.BUTTON_TITLE_CANCEL;
		const sample = auto.slice(0, 8)
			.map(r => "  " + (typeof r.score === "number"
				? r.score.toFixed(2) + "  " : "")
				+ String((r.right && r.right.name) || "").slice(0, 58))
			.join("\n");
		const rv = ps.confirmEx(window, "AutoAttach",
			"The review window could not be displayed, but the run finished.\n\n"
			+ `${auto.length} high-confidence result`
			+ `${auto.length === 1 ? "" : "s"}`
			+ (rows.length > auto.length
				? `, plus ${rows.length - auto.length} lower-confidence `
					+ "which will be skipped" : "")
			+ ".\n\n" + sample
			+ (auto.length > 8 ? `\n  … and ${auto.length - 8} more` : "")
			+ `\n\n${verb} the high-confidence results now?`,
			flags, verb + " " + auto.length, null, null, null, {});
		return rv === 0 ? auto.map(r => r.ref) : null;
	},

	/* The matcher's plan, adapted into the shared dialog's row shape. */
	async review(window, plan, sigs, candidates, counts = {}) {
		if (!plan.length) {
			Services.prompt.alert(window, "AutoAttach",
				"Scanned " + sigs.length + " PDFs against " + candidates.length
				+ " eligible items and found no confident match.");
			return null;
		}

		const auto = plan.filter(r => r.auto).length;
		const notes = [];
		if (counts.considered === 1 && sigs.length > 1) {
			notes.push("Only 1 item was selected — press Ctrl+A before right-clicking (or use Tools → AutoAttach…) to match all items in your collection");
		}
		if (counts.skipped) {
			notes.push(`${counts.skipped} of ${counts.considered} selected `
				+ `item${counts.considered === 1 ? "" : "s"} already had a PDF and `
				+ `${counts.skipped === 1 ? "was" : "were"} skipped`);
		}
		if (counts.unreadable) {
			notes.push(`${counts.unreadable} PDF`
				+ `${counts.unreadable === 1 ? "" : "s"} had no readable text `
				+ "and could only be matched on filename (scanned? needs OCR)");
		}
		const tight = plan.filter(r => r.ambiguous && !r.doiConflict).length;
		if (tight) {
			notes.push(`${tight} row${tight === 1 ? " was" : "s were"} left `
				+ "unticked because a second item scored almost as well");
		}
		const conflicts = plan.filter(r => r.doiConflict).length;
		if (conflicts) {
			notes.push(`${conflicts} row${conflicts === 1 ? " was" : "s were"} left `
				+ "unticked because the PDF's DOI disagrees with the item's DOI");
		}

		const accepted = await this.present(window, {
			spec: {
				title: "AutoAttach — review matches",
				verb: "Attach",
				summary: `Scanned ${sigs.length} PDFs against ${candidates.length} `
					+ `eligible item${candidates.length === 1 ? "" : "s"} — `
					+ `${plan.length} match${plan.length === 1 ? "" : "es"} `
					+ `(${auto} high confidence)`,
				notes,
				columns: { left: "File", right: "Item" },
				legend: "needs a look",
			},
			rows: plan.map((r, i) => {
				const sig = sigs[r.fileIndex] || {};
				// Gather top candidate items for this file so the user can inspect
				// runner-ups or reassign the target item in Further Review.
				const alts = [];
				for (let j = 0; j < candidates.length; j++) {
					const c = candidates[j];
					const sc = this.scorePair(sig, c);
					if (sc.score > 0) {
						alts.push({
							itemID: c.id,
							itemKey: c.key,
							itemTitle: c.title,
							itemAuthor: c.firstAuthor,
							itemYear: c.year,
							itemDOI: c.doi || "",
							score: Math.round(sc.score * 100) / 100,
							reason: sc.reason,
							doiConflict: sc.doiConflict || "",
						});
					}
				}
				alts.sort((a, b) => b.score - a.score);

				return {
					ref: i,
					checked: r.checked,
					auto: r.auto,
					ambiguous: r.ambiguous,
					score: r.score,
					margin: r.margin,
					left: {
						name: r.filename,
						note: r.reason,
						warn: r.doiConflict
							? `DOI conflict — PDF states ${r.doiConflict}, item has ${r.itemDOI || "another DOI"}`
							: r.ambiguous
								? (r.rivalTitle
									? "Close call — also matches: " + r.rivalTitle
									: "Close call — another candidate scored almost the same")
								: "",
					},
					right: {
						name: r.itemTitle,
						note: [r.itemAuthor, r.itemYear].filter(Boolean).join(" "),
					},
					detail: {
						kind: "match",
						filePath: r.path,
						filename: r.filename,
						pdfMetaTitle: sig.metaTitle || "",
						pdfHeaderTitle: sig._header || "",
						pdfDOIs: (sig.dois || []).slice(0, 6).map(d => `${d.doi} (${d.where})`),
						pdfArxiv: sig.arxiv || "",
						pdfText: (sig.text || "").trim().slice(0, 3500),
						itemID: r.itemID,
						itemKey: r.itemKey,
						itemTitle: r.itemTitle,
						itemAuthor: r.itemAuthor,
						itemYear: r.itemYear,
						itemDOI: r.itemDOI || "",
						alternatives: alts.slice(0, 5),
						reassign(alt) {
							r.itemID = alt.itemID;
							r.itemKey = alt.itemKey;
							r.itemTitle = alt.itemTitle;
							r.itemAuthor = alt.itemAuthor;
							r.itemYear = alt.itemYear;
							r.itemDOI = alt.itemDOI;
							r.score = alt.score;
							r.reason = alt.reason;
							r.doiConflict = alt.doiConflict || "";
						},
					},
				};
			}),
		});

		return accepted ? accepted.map(i => plan[i]) : null;
	},

	async applyPlan(window, accepted, sigs) {
		const mode = this.getPref("attachMode") || "stored";
		const doRename = this.getPref("renameAfterAttach");
		const removeSource = this.getPref("deleteOriginal");

		const pw = new Zotero.ProgressWindow({ closeOnClick: false });
		pw.changeHeadline("AutoAttach: attaching " + accepted.length);
		const progress = new pw.ItemProgress("", "Starting…");
		pw.show();

		const run = this.Journal.begin("match", "Find PDFs");

		let ok = 0, failed = 0;
		for (let n = 0; n < accepted.length; n++) {
			const row = accepted[n];
			progress.setText((n + 1) + " / " + accepted.length);
			progress.setProgress(Math.round(((n + 1) / accepted.length) * 100));
			try {
				const parent = await Zotero.Items.getAsync(row.itemID);
				if (!parent) { failed++; continue; }

				// The staging attachment is one reusable item pointed at each
				// file in turn, so it cannot be re-parented onto a match the way
				// a per-file one could. Linked mode creates its own, which is
				// what it should have been doing anyway.
				const att = mode === "linked"
					? await Zotero.Attachments.linkFromFile({
						file: row.path,
						parentItemID: parent.id,
						contentType: "application/pdf",
						title: "Full Text PDF",
					})
					: await Zotero.Attachments.importFromFile({
						file: row.path,
						parentItemID: parent.id,
						contentType: "application/pdf",
						title: "Full Text PDF",
					});

				// Recorded before the rename and the delete, so an undo can find
				// the attachment even if either of those then fails.
				this.Journal.record(run, {
					type: "attach",
					libraryID: parent.libraryID,
					itemID: parent.id,
					itemKey: parent.key,
					itemTitle: row.itemTitle,
					attachmentID: att.id,
					attachmentKey: att.key,
					filename: row.filename,
					path: row.path,
					mode,
					score: row.score,
					reason: row.reason,
				});

				if (doRename && att) {
					try {
						const base = Zotero.Attachments.getFileBaseNameFromItem(parent);
						if (base) {
							const cleanBase = base.replace(/\.+$/, "");
							await att.renameAttachmentFile(cleanBase + ".pdf");
						}
					} catch (e) {
						Zotero.debug("AutoAttach: rename failed - " + e);
					}
				}

				if (removeSource && mode === "stored") {
					try {
						await IOUtils.remove(row.path);
						// Recorded although it can never be reversed. Undo has to
						// be able to say what it cannot give back.
						this.Journal.record(run, {
							type: "delete-original",
							libraryID: parent.libraryID,
							itemKey: parent.key,
							itemTitle: row.itemTitle,
							path: row.path,
							// Permanently irreversible, as opposed to merely not
							// yet undone. Without this the run would sit in the
							// undo picker for ever, offering nothing.
							undoable: false,
						});
					}
					catch (e) { /* keep going */ }
				}
				ok++;
			}
			catch (e) {
				failed++;
				Zotero.logError(e);
			}
		}
		await this.Journal.commit(run);
		pw.close();

		// The completion notice belongs to run(), which knows whether a report
		// was written and can say so in the same message.
		return { ok, failed };
	},

	// ------------------------------------------------------ rename command ---

	async renameSelection(window) {
		const items = this.resolveTargetItems(window);
		if (!items.length) return;
		const run = this.Journal.begin("rename", "Rename attached PDFs");
		let ok = 0, already = 0, skipped = 0;
		for (const item of items) {
			if (!item.isRegularItem()) continue;
			const kids = await Zotero.Items.getAsync(item.getAttachments());
			for (const k of kids) {
				if (k.attachmentContentType !== "application/pdf") continue;
				try {
					const base = Zotero.Attachments.getFileBaseNameFromItem(item);
					if (!base) { skipped++; continue; }
					const cleanBase = base.replace(/\.+$/, "");
					// Captured before the rename, since afterwards there is no
					// way to know what the file used to be called.
					let was = "";
					try { was = PathUtils.filename(await k.getFilePathAsync()); }
					catch (e) { /* recorded as unknown below */ }
					const now = cleanBase + ".pdf";
					if (was === now) { already++; continue; }

					await k.renameAttachmentFile(now);
					if (was) {
						this.Journal.record(run, {
							type: "rename",
							libraryID: item.libraryID,
							itemID: item.id,
							itemKey: item.key,
							itemTitle: item.getField("title") || "",
							attachmentID: k.id,
							attachmentKey: k.key,
							from: was,
							to: now,
						});
					}
					ok++;
				}
				catch (e) {
					skipped++;
					Zotero.debug("AutoAttach rename: " + e);
				}
			}
		}
		await this.Journal.commit(run);
		const pw = new Zotero.ProgressWindow();
		pw.changeHeadline("AutoAttach");
		if (ok === 0 && already > 0 && skipped === 0) {
			pw.addDescription(`All ${already} attached PDF${already === 1 ? "" : "s"} already match Zotero's filename template`);
		}
		else {
			const parts = [`Renamed ${ok} PDF${ok === 1 ? "" : "s"}`];
			if (already) parts.push(`${already} already named`);
			if (skipped) parts.push(`${skipped} skipped`);
			pw.addDescription(parts.join(", "));
		}
		pw.show();
		pw.startCloseTimer(4500);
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
