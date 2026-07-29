/* AutoAttach - preferences pane */

var AutoAttachPrefs = {
	async chooseFolder() {
		const win = Services.wm.getMostRecentWindow("navigator:browser") || window;
		const dir = await Zotero.AutoAttach.pickFolder(win);
		if (!dir) return;
		Zotero.Prefs.set("extensions.zotero.autoattach.sourceFolder", dir, true);
		const input = document.getElementById("autoattach-source-folder");
		if (input) input.value = dir;
	},
};
