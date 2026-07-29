/*
 * AutoAttach diagnostic.
 *
 * Zotero > Tools > Developer > Run JavaScript, tick "Run as async function",
 * paste this whole file, press Run. It creates nothing permanent - everything
 * it makes is erased before it returns.
 *
 * Paste the output back verbatim.
 */

const out = [];
const log = s => out.push(s);
const now = () => Date.now();

log("zotero  : " + Zotero.version);
log("plugin  : " + (Zotero.AutoAttach ? "v" + Zotero.AutoAttach.version : "NOT LOADED"));

// --- 1. source folder ------------------------------------------------------
const dir = Zotero.Prefs.get("extensions.zotero.autoattach.sourceFolder", true);
log("folder  : " + dir);

let files = [];
try {
	files = (await IOUtils.getChildren(dir)).filter(p => /\.pdf$/i.test(p));
	log("pdfs    : " + files.length);
}
catch (e) {
	log("FOLDER SCAN FAILED :: " + e);
}
if (!files.length) return out.join("\n") + "\n\nno files - stopping";

const testFile = files[0];
log("testing : " + testFile.split(/[\\/]/).pop());
log("");

// --- 2. which linkFromFile shape does this Zotero accept? ------------------
let att = null;
const made = [];
let tempColl = null;

async function attempt(label, opts) {
	if (att) return;
	try {
		const t0 = now();
		const a = await Zotero.Attachments.linkFromFile(opts);
		log(`OK    ${label}  (${now() - t0}ms)  id=${a.id}`);
		att = a;
		made.push(a);
	}
	catch (e) {
		log(`FAIL  ${label}  ::  ${e}`);
	}
}

await attempt("linkFromFile {file}",
	{ file: testFile, contentType: "application/pdf" });

await attempt("linkFromFile {file, collections:[]}",
	{ file: testFile, contentType: "application/pdf", collections: [] });

await attempt("linkFromFile {file, libraryID}",
	{ file: testFile, contentType: "application/pdf",
		libraryID: Zotero.Libraries.userLibraryID });

if (!att) {
	try {
		tempColl = new Zotero.Collection();
		tempColl.libraryID = Zotero.Libraries.userLibraryID;
		tempColl.name = "[AutoAttach diagnostic]";
		await tempColl.saveTx();
		log("temp collection created id=" + tempColl.id);
		await attempt("linkFromFile {file, collections:[temp]}",
			{ file: testFile, contentType: "application/pdf",
				collections: [tempColl.id] });
	}
	catch (e) {
		log("temp collection FAILED :: " + e);
	}
}
log("");

// --- 3. text extraction ---------------------------------------------------
if (att) {
	for (const [label, args] of [
		["getFullText(id, 3, true)", [att.id, 3, true]],
		["getFullText(id, 3)", [att.id, 3]],
	]) {
		try {
			const t0 = now();
			const res = await Zotero.PDFWorker.getFullText(...args);
			const text = typeof res === "string" ? res : (res && res.text) || "";
			log(`OK    ${label}  (${now() - t0}ms)  chars=${text.length}`);
			log("      shape: " + (typeof res === "string"
				? "string" : "object keys=" + Object.keys(res || {}).join(",")));
			log("      head : " + JSON.stringify(text.slice(0, 140)));
			break;
		}
		catch (e) {
			log(`FAIL  ${label}  ::  ${e}`);
		}
	}
}
else {
	log("no attachment could be created - text extraction not attempted");
}
log("");

// --- 4. clean up ----------------------------------------------------------
for (const a of made) {
	try { await a.eraseTx({ skipDeleteLog: true }); }
	catch (e) { log("cleanup attachment FAILED :: " + e); }
}
if (tempColl) {
	try { await tempColl.eraseTx({ skipDeleteLog: true }); }
	catch (e) { log("cleanup collection FAILED :: " + e); }
}
log("cleanup done - nothing left behind");

return out.join("\n");
