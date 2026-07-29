/*
 * Paste into Zotero: Tools -> Developer -> Run JavaScript, tick "async", Run.
 *
 * Opens the review dialog non-modally with one fake row, waits for it to settle
 * and reports what actually exists in the document. Non-modal matters: the modal
 * form blocks the caller, so nothing can inspect the window while it is up -
 * which is why this failure has been silent so far.
 *
 * Reading the four fields in order localises the fault:
 *
 *   root/childCount  - did the XML parse at all
 *   scriptLoaded     - did <script src="chrome://autoattach/..."> resolve
 *   onloadFired      - did the inline onload= handler run
 *   rowCount         - did build() reach the end
 */

var win = Zotero.getMainWindow();

var args = {
	Zotero,
	plan: [{
		filename: "probe-fixture.pdf",
		reason: "probe row - not a real match",
		score: 1,
		auto: true,
		checked: true,
		itemTitle: "Probe fixture item",
		itemAuthor: "Probe",
		itemYear: "2026",
	}],
	totals: { files: 1, items: 1, considered: 1, skipped: 0 },
	accepted: null,
};

var dlg = win.openDialog(
	"chrome://autoattach/content/results.xhtml",
	"autoattach-probe",
	"chrome,dialog,centerscreen,resizable,width=900,height=600",
	args
);

await new Promise(r => win.setTimeout(r, 2000));

var doc = dlg.document;
var de = doc.documentElement;

var out = {
	// Document identity
	url: String(doc.location && doc.location.href),
	contentType: doc.contentType,
	readyState: doc.readyState,

	// Parse
	root: de && de.nodeName,
	rootNS: de && de.namespaceURI,
	childCount: de ? de.childElementCount : -1,
	title: doc.title,

	// Wiring
	scriptLoaded: typeof dlg.AutoAttachResults,
	onloadFired: args.loaded === true,

	// Render
	summary: doc.getElementById("aa-summary")
		? JSON.stringify(doc.getElementById("aa-summary").textContent)
		: "ELEMENT MISSING",
	okButton: !!doc.getElementById("aa-ok"),
	rowCount: doc.querySelectorAll(".aa-row").length,

	// Geometry - a correct DOM that lays out to zero height looks identical to
	// a document that never parsed.
	rootBox: de ? JSON.stringify(de.getBoundingClientRect()) : "",
	scrollBox: doc.getElementById("aa-scroll")
		? JSON.stringify(doc.getElementById("aa-scroll").getBoundingClientRect())
		: "ELEMENT MISSING",

	// Did the stylesheets resolve
	sheets: Array.from(doc.styleSheets).map(s => s.href).join("\n           "),
};

var report = Object.keys(out).map(k => k.padEnd(13) + out[k]).join("\n");

// First 1200 chars of serialised markup: shows an error page if one was
// substituted for the document.
report += "\n\n--- markup ---\n"
	+ (de ? de.outerHTML.slice(0, 1200) : "(no documentElement)");

dlg.close();
return report;
