/* AutoAttach - Zotero 7–10 bootstrapped plugin entry point */

var chromeHandle;

function log(msg) {
	Zotero.debug("AutoAttach: " + msg);
}

function flushCaches() {
	try {
		Services.obs.notifyObservers(null, "startupcache-invalidate");
		Services.obs.notifyObservers(null, "chrome-flush-caches");
	}
	catch (e) { /* ignore */ }
}

function install() {
	flushCaches();
}

async function startup({ id, version, rootURI }, reason) {
	await Zotero.initializationPromise;

	flushCaches();

	const aomStartup = Components
		.classes["@mozilla.org/addons/addon-manager-startup;1"]
		.getService(Components.interfaces.amIAddonManagerStartup);
	const manifestURI = Services.io.newURI(rootURI + "manifest.json");
	chromeHandle = aomStartup.registerChrome(manifestURI, [
		["content", "autoattach", rootURI + "chrome/content/"],
	]);

	Services.scriptloader.loadSubScript(rootURI + "chrome/content/autoattach.js");
	// Commands live in their own files and hang off Zotero.AutoAttach, so each
	// stays readable on its own and the core does not grow a section per
	// command. Loaded after the core, which they reach through Zotero.AutoAttach.
	Services.scriptloader.loadSubScript(rootURI + "chrome/content/journal.js");
	Services.scriptloader.loadSubScript(rootURI + "chrome/content/report.js");
	Services.scriptloader.loadSubScript(rootURI + "chrome/content/language.js");
	Services.scriptloader.loadSubScript(rootURI + "chrome/content/verify.js");
	Services.scriptloader.loadSubScript(rootURI + "chrome/content/authority.js");
	Services.scriptloader.loadSubScript(rootURI + "chrome/content/dois.js");
	Services.scriptloader.loadSubScript(rootURI + "chrome/content/retractions.js");

	Zotero.AutoAttach.init({ id, version, rootURI });
	Zotero.AutoAttach.addToAllWindows();

	try {
		Zotero.PreferencePanes.register({
			pluginID: "autoattach@adolinjonathan-bot.github.io",
			src: rootURI + "chrome/content/preferences.xhtml",
			scripts: [rootURI + "chrome/content/preferences.js"],
			label: "AutoAttach",
			image: rootURI + "chrome/content/icon.svg",
		});
	}
	catch (e) {
		log("preference pane registration skipped on reload: " + e);
	}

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
	flushCaches();
	log("shut down");
}

function uninstall() {
	flushCaches();
}
