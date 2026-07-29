/* AutoAttach - Zotero 7 bootstrapped plugin entry point */

var chromeHandle;

function log(msg) {
	Zotero.debug("AutoAttach: " + msg);
}

function install() {}

async function startup({ id, version, rootURI }, reason) {
	await Zotero.initializationPromise;

	const aomStartup = Components
		.classes["@mozilla.org/addons/addon-manager-startup;1"]
		.getService(Components.interfaces.amIAddonManagerStartup);
	const manifestURI = Services.io.newURI(rootURI + "manifest.json");
	chromeHandle = aomStartup.registerChrome(manifestURI, [
		["content", "autoattach", rootURI + "chrome/content/"],
	]);

	Services.scriptloader.loadSubScript(rootURI + "chrome/content/autoattach.js");

	Zotero.AutoAttach.init({ id, version, rootURI });
	Zotero.AutoAttach.addToAllWindows();

	Zotero.PreferencePanes.register({
		pluginID: "autoattach@adolinjonathan-bot.github.io",
		src: rootURI + "chrome/content/preferences.xhtml",
		scripts: [rootURI + "chrome/content/preferences.js"],
		label: "AutoAttach",
		image: rootURI + "chrome/content/icon.svg",
	});

	log("started " + version);
}

function onMainWindowLoad({ window }) {
	Zotero.AutoAttach?.addToWindow(window);
}

function onMainWindowUnload({ window }) {
	Zotero.AutoAttach?.removeFromWindow(window);
}

function shutdown() {
	Zotero.AutoAttach?.removeFromAllWindows();
	delete Zotero.AutoAttach;
	chromeHandle?.destruct();
	chromeHandle = null;
	log("shut down");
}

function uninstall() {}
