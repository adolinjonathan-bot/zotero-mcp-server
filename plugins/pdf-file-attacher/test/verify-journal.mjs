#!/usr/bin/env node
/*
 * Exercises the undo planner outside Zotero, against a stub library.
 *
 *   node test/verify-journal.mjs [--verbose]
 *
 * The rule worth pinning is the one that decides NOT to act: an undo that
 * restores a field somebody has edited since would discard that edit, which is
 * the same class of mistake undo exists to prevent. Everything else here is
 * bookkeeping; that one is a safety property.
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verbose = process.argv.includes("--verbose");

// --- a stub library --------------------------------------------------------

function makeItem(id, key, fields = {}, extra = {}) {
	return Object.assign({
		id, key, libraryID: 1, deleted: false,
		_fields: Object.assign({}, fields),
		getField(f) { return this._fields[f] || ""; },
		setField(f, v) { this._fields[f] = v; },
		saveTx: async function () { this.saved = (this.saved || 0) + 1; },
		isRegularItem: () => true,
	}, extra);
}

const library = new Map();
const sandbox = {
	Zotero: {
		Prefs: { get: () => undefined, set: () => {} },
		debug: () => {}, logError: () => {},
		DataDirectory: { dir: "/tmp" },
		Items: {
			getByLibraryAndKey: (lib, key) =>
				[...library.values()].find(i => i.libraryID === lib && i.key === key) || false,
			getAsync: async id => library.get(id) || null,
		},
		Item: function () {},
	},
	PathUtils: { filename: p => p.split(/[\\/]/).pop(), join: (...a) => a.join("/") },
	IOUtils: { readUTF8: async () => { throw new Error("none"); }, writeUTF8: async () => {} },
	Services: { prompt: {} },
	console,
};
vm.createContext(sandbox);
for (const f of ["chrome/content/autoattach.js", "chrome/content/journal.js"]) {
	vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
}
const J = sandbox.Zotero.AutoAttach.Journal;

// --- fixture ---------------------------------------------------------------

library.set(1, makeItem(1, "ITEMAAAA", { abstractNote: "the new abstract" }));
library.set(2, makeItem(2, "ITEMBBBB", { abstractNote: "edited by hand since" }));
library.set(3, makeItem(3, "ITEMCCCC", { title: "A title" }));
library.set(10, makeItem(10, "ATTAAAAA", {}, { deleted: false }));
library.set(11, makeItem(11, "ATTBBBBB", {}, { deleted: true }));

const run = {
	id: "test", command: "mixed", started: new Date().toISOString(),
	actions: [
		{
			_case: "field restored when untouched since",
			type: "field", libraryID: 1, itemID: 1, itemKey: "ITEMAAAA",
			field: "abstractNote", from: "the old abstract", to: "the new abstract",
		},
		{
			_case: "field left alone when edited since",
			type: "field", libraryID: 1, itemID: 2, itemKey: "ITEMBBBB",
			field: "abstractNote", from: "the old abstract", to: "what we wrote",
		},
		{
			_case: "field on a deleted item",
			type: "field", libraryID: 1, itemID: 99, itemKey: "GONEGONE",
			field: "abstractNote", from: "x", to: "y",
		},
		{
			_case: "attachment still present",
			type: "attach", libraryID: 1, itemID: 3, itemKey: "ITEMCCCC",
			attachmentID: 10, attachmentKey: "ATTAAAAA", filename: "a.pdf", mode: "stored",
		},
		{
			_case: "attachment already trashed",
			type: "attach", libraryID: 1, itemID: 3, itemKey: "ITEMCCCC",
			attachmentID: 11, attachmentKey: "ATTBBBBB", filename: "b.pdf", mode: "stored",
		},
		{
			_case: "deleted original is never undoable",
			type: "delete-original", libraryID: 1, itemKey: "ITEMCCCC", path: "/downloads/c.pdf",
		},
	],
};

const EXPECT = [true, false, false, true, false, false];

// --- run -------------------------------------------------------------------

const rows = await J.plan(run);
let failures = 0;

rows.forEach((r, i) => {
	const want = EXPECT[i];
	const name = run.actions[i]._case;
	if (r.can !== want) {
		failures++;
		console.error(`FAIL  ${name}`);
		console.error(`      wanted can=${want}, got ${r.can} — ${r.label}`);
	}
	else {
		console.log(`ok    ${name}`);
		if (verbose) console.log(`        ${r.label}${r.detail ? " — " + r.detail : ""}`);
	}
});

// The edited-since row must say why it is being left alone, not just refuse.
const edited = rows[1];
if (edited.can === false && !/changed since/i.test(edited.label)) {
	failures++;
	console.error("FAIL  the edited-since row does not explain itself");
}

// Applying must touch only what the plan approved.
const { ok, failed } = await J.apply(rows.filter(r => r.can));
if (ok !== 2 || failed !== 0) {
	failures++;
	console.error(`FAIL  apply: wanted 2 reversed and 0 failed, got ${ok}/${failed}`);
}
if (library.get(1).getField("abstractNote") !== "the old abstract") {
	failures++;
	console.error("FAIL  the untouched field was not restored");
}
if (library.get(2).getField("abstractNote") !== "edited by hand since") {
	failures++;
	console.error("FAIL  a field edited since the run was overwritten by undo");
}
if (!library.get(10).deleted) {
	failures++;
	console.error("FAIL  the attachment was not trashed");
}

/*
 * Undo is per action, so a run partly undone must keep the rest available and
 * must never reverse the same action twice. Re-planning after the first pass
 * is what proves both.
 */
const again = await J.plan(run);
if (again.some(r => r.can)) {
	failures++;
	console.error("FAIL  a second pass still offers to undo something already undone");
}
if (!again.slice(0, 1).every(r => /already undone/i.test(r.label))) {
	failures++;
	console.error("FAIL  an already-undone action does not say so");
}
const second = await J.apply(again);
if (second.ok !== 0) {
	failures++;
	console.error(`FAIL  a second apply reversed ${second.ok} action(s) it should not have`);
}
if (library.get(1).getField("abstractNote") !== "the old abstract") {
	failures++;
	console.error("FAIL  a second undo pass changed the field again");
}

/*
 * The picker's live-run filter. A run is worth offering only while something
 * in it could still be reversed - a run whose sole remaining trace is a deleted
 * source file must not haunt the list for ever.
 */
const isLive = r => (r.actions || [])
	.some(a => !a.undoneAt && a.undoable !== false);

const cases = [
	["partly undone, something left", true,
		[{ undoneAt: "2026-01-01" }, {}]],
	["fully undone", false,
		[{ undoneAt: "2026-01-01" }, { undoneAt: "2026-01-01" }]],
	["only an irreversible deletion left", false,
		[{ undoneAt: "2026-01-01" }, { type: "delete-original", undoable: false }]],
	["nothing recorded", false, []],
];
for (const [name, want, actions] of cases) {
	if (isLive({ actions }) !== want) {
		failures++;
		console.error(`FAIL  live-run filter — ${name}: wanted ${want}`);
	}
	else if (verbose) {
		console.log(`ok    live-run filter — ${name}`);
	}
}

console.log(`\n${failures ? "FAILED" : "passed"}: undo planner`);
process.exit(failures ? 1 : 0);
