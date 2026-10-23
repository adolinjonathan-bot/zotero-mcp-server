/* AutoAttach - preferences pane */

var AutoAttachPrefs = {
	/*
	 * Scripts loaded into a window that is not the main Zotero window may not
	 * have Zotero as a global. Resolve it through the service rather than
	 * assuming, as the review dialog once did.
	 */
	zotero() {
		if (typeof Zotero !== "undefined") return Zotero;
		return Components.classes["@zotero.org/Zotero;1"]
			.getService(Components.interfaces.nsISupports).wrappedJSObject;
	},

	async chooseFolder() {
		const Z = this.zotero();
		const win = Services.wm.getMostRecentWindow("navigator:browser") || window;
		const current = Z.Prefs.get("extensions.zotero.autoattach.sourceFolder", true);
		const dir = await Z.AutoAttach.pickFolder(win, current);
		if (!dir) return;
		Z.Prefs.set("extensions.zotero.autoattach.sourceFolder", dir, true);
		const input = document.getElementById("autoattach-source-folder");
		if (input) input.value = dir;
	},

	async openReports() {
		const Z = this.zotero();
		const win = Services.wm.getMostRecentWindow("navigator:browser") || window;
		if (Z.AutoAttach && Z.AutoAttach.Report) {
			await Z.AutoAttach.Report.openFolder(win);
		}
	},

	resetDefaults() {
		const Z = this.zotero();
		const defaults = {
			sourceFolder: "",
			askForFolder: true,
			attachMode: "stored",
			renameAfterAttach: true,
			skipItemsWithPdf: true,
			recurseSubfolders: false,
			deleteOriginal: false,
			autoThreshold: 82,
			reviewThreshold: 55,
			minMargin: 5,
			writeProvenanceNote: false,
			writeRunReport: true,
			maxPages: 3,
		};
		for (const [k, v] of Object.entries(defaults)) {
			Z.Prefs.set("extensions.zotero.autoattach." + k, v, true);
		}
		const input = document.getElementById("autoattach-source-folder");
		if (input) input.value = "";
	},
};
