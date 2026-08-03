/*
 * AutoAttach - run journal, provenance and undo.
 *
 * Every command records what it changed before it changes it. That single
 * record serves three purposes:
 *
 *   - an audit trail. A systematic review has to be able to say what was done
 *     to its own bibliography and when. "The plugin filled in some abstracts"
 *     is not a methods section.
 *   - undo. Without it, a generous auto-threshold is a gamble, because finding
 *     the three wrong rows among fifty-nine is manual work.
 *   - provenance in the library itself, optionally, as a child note on each
 *     item that was touched.
 *
 * The journal is the source of truth for undo, so it records the *previous*
 * value of everything it overwrites, not just the new one.
 *
 * Two things are deliberately not undoable, and are recorded so that undo can
 * say so rather than quietly skipping them: an original file deleted after a
 * stored copy was made, and a rename whose file has since moved again.
 */

Zotero.AutoAttach.Journal = {

	get AA() { return Zotero.AutoAttach; },

	/* Runs kept. Old ones fall off the end; this is a working history, not an
	   archive, and the CSV export is what leaves the machine. */
	MAX_RUNS: 50,

	path() {
		return PathUtils.join(Zotero.DataDirectory.dir, "autoattach-runs.json");
	},

	// ------------------------------------------------------------ storage ---

	async load() {
		try {
			const data = JSON.parse(await IOUtils.readUTF8(this.path()));
			return Array.isArray(data && data.runs) ? data.runs : [];
		}
		catch (e) {
			return [];
		}
	},

	async save(runs) {
		try {
			await IOUtils.writeUTF8(this.path(), JSON.stringify({
				version: 1,
				runs: runs.slice(-this.MAX_RUNS),
			}, null, 1));
			return true;
		}
		catch (e) {
			Zotero.logError(e);
			return false;
		}
	},

	// -------------------------------------------------------------- record --

	begin(command, label) {
		return {
			id: String(Date.now()) + "-" + Math.random().toString(36).slice(2, 7),
			command,
			label,
			started: new Date().toISOString(),
			actions: [],
		};
	},

	record(run, action) {
		if (run) run.actions.push(action);
		return action;
	},

	async commit(run) {
		if (!run || !run.actions.length) return;
		run.finished = new Date().toISOString();
		const runs = await this.load();
		runs.push(run);
		await this.save(runs);

		if (this.AA.getPref("writeProvenanceNote")) {
			await this.writeNotes(run).catch(e => Zotero.logError(e));
		}
	},

	// ---------------------------------------------------------- provenance --

	esc(s) {
		return String(s == null ? "" : s)
			.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
	},

	describe(a) {
		switch (a.type) {
			case "attach":
				return `Attached <code>${this.esc(a.filename)}</code>`
					+ (a.score != null ? ` — match ${a.score}` : "")
					+ (a.reason ? `, ${this.esc(a.reason)}` : "");
			case "field":
				return `Set <b>${this.esc(a.field)}</b> — ${this.esc(a.why || "changed")}`;
			case "rename":
				return `Renamed to <code>${this.esc(a.to)}</code>`;
			case "tag":
				return `Tagged <b>${this.esc(a.tag)}</b>`
					+ (a.why ? ` — ${this.esc(a.why)}` : "");
			case "delete-original":
				return `Deleted the source file <code>${this.esc(a.path)}</code>`;
			default:
				return this.esc(a.type);
		}
	},

	/*
	 * One note per item touched, listing what this run did to it.
	 *
	 * A child note rather than the Extra field. Extra is parsed by Zotero and
	 * anything it does not recognise is handed to the citation processor as the
	 * CSL `note` variable, where it can surface in a formatted bibliography -
	 * an audit trail has no business appearing in someone's reference list.
	 */
	async writeNotes(run) {
		const byItem = new Map();
		for (const a of run.actions) {
			if (!a.itemKey) continue;
			if (!byItem.has(a.itemKey)) byItem.set(a.itemKey, []);
			byItem.get(a.itemKey).push(a);
		}

		for (const [key, actions] of byItem) {
			const item = await this.resolve(actions[0].libraryID, key, actions[0].itemID);
			if (!item || !item.isRegularItem()) continue;
			const when = new Date(run.started).toLocaleString();
			const lines = actions.map(a => "<li>" + this.describe(a) + "</li>").join("");
			const note = new Zotero.Item("note");
			note.libraryID = item.libraryID;
			note.parentItemID = item.id;
			note.setNote(
				`<p><b>AutoAttach</b> — ${this.esc(run.label || run.command)}<br/>`
				+ `${this.esc(when)}</p><ul>${lines}</ul>`
				+ `<p><small>Run ${this.esc(run.id)}. `
				+ `Reversible from Tools &rarr; AutoAttach: Undo a Run.</small></p>`);
			try { await note.saveTx(); }
			catch (e) { Zotero.logError(e); }
		}
	},

	// -------------------------------------------------------------- lookup --

	/*
	 * Keys are stable across sync; IDs are local to this database. Prefer the
	 * key, fall back to the ID for anything recorded before a re-sync.
	 */
	async resolve(libraryID, key, id) {
		try {
			if (key && libraryID != null) {
				const byKey = Zotero.Items.getByLibraryAndKey(libraryID, key);
				if (byKey) return byKey;
			}
		}
		catch (e) { /* fall through */ }
		try {
			if (id) return await Zotero.Items.getAsync(id);
		}
		catch (e) { /* gone */ }
		return null;
	},

	// ---------------------------------------------------------------- undo --

	/*
	 * What undoing one action would do, and whether it still can.
	 *
	 * Nothing is reversed where the current state is not what this run left
	 * behind. If an abstract has been edited since, restoring the old value
	 * would discard that edit - which is the same class of mistake undo exists
	 * to prevent.
	 */
	async plan(run) {
		const rows = [];
		for (const a of run.actions) {
			const row = { action: a, can: false, label: "", detail: "" };

			// Undo is per action, not per run: a partly-undone run must be able
			// to give up the rest later, and an action already reversed must
			// never be reversed twice.
			if (a.undoneAt) {
				row.label = "Already undone";
				row.detail = new Date(a.undoneAt).toLocaleString();
				rows.push(row);
				continue;
			}

			if (a.type === "attach") {
				const att = await this.resolve(a.libraryID, a.attachmentKey, a.attachmentID);
				if (!att) {
					row.label = "Attachment already gone";
					row.detail = a.filename;
				}
				else if (att.deleted) {
					row.label = "Attachment already in the trash";
					row.detail = a.filename;
				}
				else {
					row.can = true;
					row.label = "Move the attachment to the trash";
					row.detail = a.filename + (a.mode === "stored"
						? " — the stored copy, not your original file" : "");
				}
			}
			else if (a.type === "field") {
				const item = await this.resolve(a.libraryID, a.itemKey, a.itemID);
				if (!item) {
					row.label = "Item no longer exists";
				}
				else if ((item.getField(a.field) || "") !== (a.to || "")) {
					row.label = `${a.field} has been changed since this run`;
					row.detail = "left alone, so an edit made afterwards is not lost";
				}
				else {
					row.can = true;
					row.label = `Restore the previous ${a.field}`;
					row.detail = a.from
						? `back to ${String(a.from).slice(0, 90)}`
						: "back to empty";
				}
			}
			else if (a.type === "rename") {
				const att = await this.resolve(a.libraryID, a.attachmentKey, a.attachmentID);
				row.can = !!att && !att.deleted;
				row.label = row.can ? "Rename the file back" : "Attachment gone";
				row.detail = a.from;
			}
			else if (a.type === "tag") {
				const item = await this.resolve(a.libraryID, a.itemKey, a.itemID);
				if (!item) {
					row.label = "Item no longer exists";
				}
				else if (!item.hasTag(a.tag)) {
					row.label = `The “${a.tag}” tag has already been removed`;
				}
				else {
					row.can = true;
					row.label = `Remove the “${a.tag}” tag`;
					row.detail = a.why || "";
				}
			}
			else if (a.type === "delete-original") {
				row.label = "Cannot be undone — the source file was deleted";
				row.detail = a.path;
			}

			rows.push(row);
		}
		return rows;
	},

	async apply(rows) {
		let ok = 0, failed = 0;
		const stamp = new Date().toISOString();
		for (const row of rows) {
			const a = row.action;
			// plan() decides what may be reversed; apply() does not second-guess
			// it, but it does refuse anything the plan did not approve. The
			// dialog cannot tick a read-only row, so this only ever fires if a
			// caller passes rows it did not filter - which is worth catching
			// here rather than discovering as a double-trashed attachment.
			if (!row.can || a.undoneAt) continue;
			try {
				if (a.type === "attach") {
					const att = await this.resolve(a.libraryID, a.attachmentKey, a.attachmentID);
					if (!att) { failed++; continue; }
					// Trashed, never erased. Undo should be reversible too, and
					// a stored copy is the only copy once the original is gone.
					att.deleted = true;
					await att.saveTx();
					a.undoneAt = stamp;
					ok++;
				}
				else if (a.type === "field") {
					const item = await this.resolve(a.libraryID, a.itemKey, a.itemID);
					if (!item) { failed++; continue; }
					item.setField(a.field, a.from || "");
					await item.saveTx();
					a.undoneAt = stamp;
					ok++;
				}
				else if (a.type === "rename") {
					const att = await this.resolve(a.libraryID, a.attachmentKey, a.attachmentID);
					if (!att) { failed++; continue; }
					await att.renameAttachmentFile(a.from);
					a.undoneAt = stamp;
					ok++;
				}
				else if (a.type === "tag") {
					const item = await this.resolve(a.libraryID, a.itemKey, a.itemID);
					if (!item) { failed++; continue; }
					item.removeTag(a.tag);
					await item.saveTx();
					a.undoneAt = stamp;
					ok++;
				}
			}
			catch (e) {
				failed++;
				Zotero.logError(e);
			}
		}
		return { ok, failed };
	},

	// ------------------------------------------------------------ command ---

	summarise(run) {
		const counts = {};
		for (const a of run.actions) counts[a.type] = (counts[a.type] || 0) + 1;
		const bits = [];
		if (counts.attach) bits.push(`${counts.attach} attached`);
		if (counts.field) bits.push(`${counts.field} field${counts.field === 1 ? "" : "s"} written`);
		if (counts.rename) bits.push(`${counts.rename} renamed`);
		if (counts.tag) bits.push(`${counts.tag} tagged`);
		if (counts["delete-original"]) {
			bits.push(`${counts["delete-original"]} original${counts["delete-original"] === 1 ? "" : "s"} deleted`);
		}
		return bits.join(", ") || "no changes";
	},

	async run(window) {
		const runs = await this.load();
		if (!runs.length) {
			Services.prompt.alert(window, "AutoAttach",
				"No AutoAttach run has changed anything yet.");
			return;
		}

		const run = await this.chooseRun(window, runs);
		if (!run) return;

		const rows = await this.plan(run);
		const undoable = rows.filter(r => r.can).length;
		if (!undoable) {
			// Opening a dialog where every row is greyed out looks like a bug.
			// Say what happened instead.
			Services.prompt.alert(window, "AutoAttach",
				"Nothing from that run can be reversed.\n\n"
				+ rows.slice(0, 6).map(r => "• " + r.label).join("\n")
				+ (rows.length > 6 ? `\n• …and ${rows.length - 6} more` : ""));
			return;
		}
		const notes = [];
		if (undoable < rows.length) {
			notes.push(`${rows.length - undoable} of ${rows.length} changes cannot `
				+ "be reversed and are listed for the record only");
		}
		notes.push("Attachments go to the trash rather than being erased, so this "
			+ "is itself reversible");

		const accepted = await this.AA.present(window, {
			spec: {
				title: "AutoAttach — undo a run",
				verb: "Undo",
				summary: `${new Date(run.started).toLocaleString()} — `
					+ `${run.label || run.command} (${this.summarise(run)})`,
				notes,
				columns: { left: "Item", right: "Would be undone" },
				legend: "cannot be reversed",
				showScore: false,
			},
			rows: rows.map((r, i) => ({
				ref: i,
				readOnly: !r.can,
				checked: r.can,
				auto: r.can,
				left: {
					name: r.action.itemTitle || r.action.filename || "(item)",
					note: r.action.type,
				},
				right: { name: r.label, note: r.detail },
			})),
		});
		if (!accepted || !accepted.length) return;

		const { ok, failed } = await this.apply(accepted.map(i => rows[i]));

		// apply() stamps each action it reversed. `run` is the same object that
		// sits inside `runs`, so writing the list back persists those stamps -
		// and a run only partly undone keeps the rest available.
		await this.save(runs);

		const pw = new Zotero.ProgressWindow();
		pw.changeHeadline("AutoAttach");
		pw.addDescription("Reversed " + ok + (failed ? ", " + failed + " failed" : ""));
		pw.show();
		pw.startCloseTimer(5000);
	},

	async chooseRun(window, runs) {
		// Live means "has something left that could still be reversed". An
		// action stamped undoable:false never counts, or a run whose only
		// remaining trace is a deleted source file would haunt this list.
		const live = runs
			.filter(r => (r.actions || []).some(a => !a.undoneAt && a.undoable !== false))
			.reverse();
		if (!live.length) {
			Services.prompt.alert(window, "AutoAttach",
				"Every recorded run has already been undone.");
			return null;
		}
		if (live.length === 1) return live[0];

		const labels = live.slice(0, 12).map(r =>
			new Date(r.started).toLocaleString() + " — "
			+ (r.label || r.command) + " (" + this.summarise(r) + ")");
		try {
			const choice = {};
			const ok = Services.prompt.select(window, "AutoAttach",
				"Which run would you like to look at?", labels, choice);
			return ok ? live[choice.value] : null;
		}
		catch (e) {
			// nsIPromptService::select has changed shape across Gecko versions.
			// Falling back to the most recent run keeps undo reachable rather
			// than making the whole command fail over the picker.
			Zotero.debug("AutoAttach: run picker unavailable - " + e);
			return live[0];
		}
	},
};
