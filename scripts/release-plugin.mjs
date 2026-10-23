#!/usr/bin/env node
/*
 * Publishes a Zotero plugin release with the GitHub CLI, doing locally exactly
 * what .github/workflows/plugin-*.yml does in CI. It exists so releasing never
 * depends on Actions being available.
 *
 *   node scripts/release-plugin.mjs pdf-file-attacher
 *   node scripts/release-plugin.mjs pdf-file-attacher --dry-run
 *
 * Two releases go out, and the order matters: update.json embeds the download
 * URL of the versioned release, so that release must exist first.
 *
 *   <prefix>v<version>   the .xpi people download
 *   <update tag>         update.json only, overwritten every release, never
 *                        deleted, because Zotero polls it at a fixed URL
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const pluginName = args.find(a => !a.startsWith("--")) || "pdf-file-attacher";
const pluginDir = path.join(root, "plugins", pluginName);

function die(msg, hint) {
	console.error(`\n  ${msg}`);
	if (hint) console.error(`  ${hint}`);
	process.exit(1);
}

function run(cmd, cmdArgs, opts = {}) {
	return execFileSync(cmd, cmdArgs, {
		encoding: "utf8",
		stdio: opts.capture ? ["ignore", "pipe", "pipe"] : "inherit",
		cwd: opts.cwd || root,
	});
}

/* Returns null instead of throwing, for the "does this exist yet" checks. */
function tryRun(cmd, cmdArgs, opts = {}) {
	try {
		return run(cmd, cmdArgs, { ...opts, capture: true });
	}
	catch {
		return null;
	}
}

function step(n, text) {
	console.log(`\n[${n}] ${text}`);
}

// ------------------------------------------------------------ preflight ----

if (!fs.existsSync(pluginDir)) {
	die(`no plugin at plugins/${pluginName}`,
		`available: ${fs.readdirSync(path.join(root, "plugins"))
			.filter(d => fs.statSync(path.join(root, "plugins", d)).isDirectory())
			.join(", ")}`);
}

// A bare Windows path is not a valid module specifier; it must be a file: URL.
const { TAG_PREFIX, UPDATE_TAG } = await import(
	pathToFileURL(path.join(pluginDir, "scripts", "tags.mjs")).href);

const manifest = JSON.parse(
	fs.readFileSync(path.join(pluginDir, "manifest.json"), "utf8"));
const version = manifest.version;
const tag = `${TAG_PREFIX}${version}`;

step(1, "Preflight");

/*
 * A dry run still checks the tree, the build and the three cross-references,
 * none of which need gh. Refusing to run at all without it would make the one
 * mode that is safe to run anywhere the one mode you cannot use.
 */
/*
 * Either transport will do. gh is preferred when present and signed in;
 * otherwise a token in the environment is enough, which is the path that works
 * on a machine where software cannot be installed. The token is read from the
 * environment only - never a file, never an argument, so it stays out of the
 * repository and out of shell history.
 */
/*
 * A token file exists for the case where whoever holds the token cannot run
 * this script, and whoever runs it must not see the token. The file is read,
 * never printed, and git-ignored; the script refuses to run if git is tracking
 * it, so it cannot be committed by accident. Delete it when the release is out.
 *
 * Notepad appends .txt unless you fight it, so both spellings are accepted.
 */
const TOKEN_FILES = [".github-token", ".github-token.txt", "github-token.txt"];

function readToken() {
	const fromEnv = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
	if (fromEnv) return { value: fromEnv.trim(), source: "environment" };

	for (const name of TOKEN_FILES) {
		const p = path.join(root, name);
		if (!fs.existsSync(p)) continue;

		if (tryRun("git", ["ls-files", "--error-unmatch", name], { capture: true })) {
			die(`${name} is tracked by git.`,
				"a credential must never be committed - remove it from the index "
				+ "before using it: git rm --cached " + name);
		}
		const value = fs.readFileSync(p, "utf8").trim();
		if (!value) die(`${name} is empty.`);
		return { value, source: name };
	}
	return { value: "", source: null };
}

const { value: token, source: tokenSource } = readToken();

const hasGh = !!tryRun("gh", ["--version"], { capture: true })
	&& !!tryRun("gh", ["auth", "status"], { capture: true });

// Only ever the source is printed, never the value.
if (hasGh) console.log("    auth     gh");
else if (token) console.log(`    auth     token from ${tokenSource}`);
else if (dryRun) console.log("    auth     none (dry run needs none)");
else {
	die("no way to authenticate to GitHub.",
		"sign in with `gh auth login`, set GITHUB_TOKEN, or put a token with "
		+ "Contents: read and write into " + TOKEN_FILES[0]);
}

// Releasing code that is not on the remote produces a release whose tag points
// at a commit nobody else can fetch.
const dirty = run("git", ["status", "--porcelain"], { capture: true }).trim();
if (dirty) {
	die("the working tree has uncommitted changes.",
		"commit or stash them first - a release must be reproducible from the tag.");
}

run("git", ["fetch", "origin", "--quiet"], { capture: true });
const ahead = run("git",
	["rev-list", "--count", "origin/main..HEAD"], { capture: true }).trim();
if (ahead !== "0") {
	die(`HEAD is ${ahead} commit(s) ahead of origin/main.`,
		"git push origin main");
}

// gh is authoritative, but the origin URL gives the same answer without it,
// which keeps --dry-run useful on a machine that has never seen gh.
const repo = (hasGh
	&& tryRun("gh", ["repo", "view", "--json", "nameWithOwner",
		"-q", ".nameWithOwner"], { capture: true })?.trim())
	|| run("git", ["remote", "get-url", "origin"], { capture: true })
		.trim()
		.replace(/^.*github\.com[:/]/, "")
		.replace(/\.git$/, "");

if (!repo.includes("/")) {
	die(`could not work out the GitHub repo from origin (${repo})`);
}

console.log(`    repo     ${repo}`);
console.log(`    plugin   ${pluginName} ${version}`);
console.log(`    tag      ${tag}`);
console.log(`    manifest ${UPDATE_TAG}`);

// ---------------------------------------------------------------- build ----

step(2, "Build");
run("node", [path.join(pluginDir, "scripts", "build.mjs"), "--owner", repo],
	{ cwd: pluginDir });

const buildDir = path.join(pluginDir, "build");
const xpiName = fs.readdirSync(buildDir).find(f => f.endsWith(".xpi"));
if (!xpiName) die("build produced no .xpi");
const xpiPath = path.join(buildDir, xpiName);
const updatePath = path.join(buildDir, "update.json");

// ----------------------------------------------------------- self-check ----

/*
 * Zotero rejects an update whose hash disagrees with the file, and does it
 * quietly - the update simply never appears. Nothing downstream catches that,
 * so it is checked here before anything is published.
 */
step(3, "Verify the three references agree");

const update = JSON.parse(fs.readFileSync(updatePath, "utf8"));
const entry = update.addons[manifest.applications.zotero.id]?.updates?.[0];
if (!entry) die(`update.json has no entry for ${manifest.applications.zotero.id}`);

const actualHash = createHash("sha256")
	.update(fs.readFileSync(xpiPath)).digest("hex");
if (entry.update_hash !== `sha256:${actualHash}`) {
	die("update.json's hash does not match the built .xpi.");
}
if (!entry.update_link.includes(`/download/${tag}/${xpiName}`)) {
	die(`update_link does not point at ${tag}/${xpiName}`,
		`got: ${entry.update_link}`);
}
const updateUrl = manifest.applications.zotero.update_url;
if (!updateUrl.includes(`/download/${UPDATE_TAG}/update.json`)) {
	die(`manifest.json update_url does not point at ${UPDATE_TAG}`,
		`got: ${updateUrl}`);
}
if (entry.version !== version) {
	die(`update.json says ${entry.version}, manifest says ${version}`);
}

console.log(`    xpi      ${xpiName} (${(fs.statSync(xpiPath).size / 1024).toFixed(1)} KB)`);
console.log(`    sha256   ${actualHash}`);
console.log(`    link     ${entry.update_link}`);
console.log("    all three references agree");

if (dryRun) {
	console.log("\n  --dry-run: nothing published. Would have:");
	console.log(`    git tag -a ${tag} && git push origin ${tag}`);
	console.log(`    publish ${tag} with ${xpiName}`);
	console.log(`    publish ${UPDATE_TAG} with update.json`);
	process.exit(0);
}

// ------------------------------------------------------------------ tag ----

step(4, `Tag ${tag}`);

if (tryRun("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`], { capture: true })) {
	console.log("    local tag already exists, reusing");
}
else {
	run("git", ["-c", "user.name=Jonathan Adolin",
		"-c", "user.email=adolinjonathan@gmail.com",
		"tag", "-a", tag, "-m", `${manifest.name} ${version}`]);
	console.log("    created");
}

const remoteTag = run("git", ["ls-remote", "--tags", "origin", tag],
	{ capture: true }).trim();
if (remoteTag) {
	console.log("    already on origin");
}
else {
	run("git", ["push", "origin", tag]);
}

// -------------------------------------------------------------- release ----

/*
 * Two transports for the same two operations. gh is nicer when it is there, but
 * it needs an install, and a managed machine may not allow one. The REST path
 * needs nothing that Node 18 does not already ship - fetch is built in - so a
 * token in the environment is enough.
 */

const API = "https://api.github.com";
const UPLOADS = "https://uploads.github.com";

async function api(method, url, { body, raw, contentType } = {}) {
	const res = await fetch(url.startsWith("http") ? url : API + url, {
		method,
		headers: {
			authorization: `Bearer ${token}`,
			accept: "application/vnd.github+json",
			"x-github-api-version": "2022-11-28",
			"user-agent": "zotero-toolkit-release-script",
			...(contentType ? { "content-type": contentType } : {}),
		},
		body: raw || (body ? JSON.stringify(body) : undefined),
	});
	if (res.status === 404) return null;
	if (!res.ok) {
		// The token is never echoed; GitHub's message is enough to act on.
		die(`GitHub API ${res.status} on ${method} ${url}`,
			(await res.text()).slice(0, 300));
	}
	return res.status === 204 ? {} : res.json();
}

/*
 * `latest: false` matters. Both gh and the REST API mark a newly created
 * release as Latest by default, and the update manifest is published second, so
 * without this it takes the badge - putting a machine-readable JSON file at the
 * top of the repository instead of the thing people actually install.
 */
function extractChangelogNotes(dir, ver) {
	const p = path.join(dir, "CHANGELOG.md");
	if (!fs.existsSync(p)) return "";
	const lines = fs.readFileSync(p, "utf8").split(/\r?\n/);
	const start = lines.findIndex(l => l.trim() === `## ${ver}` || l.trim().startsWith(`## ${ver} `));
	if (start < 0) return "";
	let end = lines.findIndex((l, i) => i > start && /^##\s+/.test(l));
	if (end < 0) end = lines.length;
	return lines.slice(start + 1, end).join("\n").trim();
}

async function publish({ tag: relTag, title, notes, file, target, latest = true }) {
	const name = path.basename(file);

	if (hasGh) {
		if (tryRun("gh", ["release", "view", relTag], { capture: true })) {
			console.log("    release exists, replacing the asset");
			if (notes) {
				run("gh", ["release", "edit", relTag, "--title", title, "--notes", notes]);
			}
			run("gh", ["release", "upload", relTag, file, "--clobber"]);
		}
		else {
			const create = ["release", "create", relTag, file, "--title", title];
			if (target) create.push("--target", target);
			if (notes) create.push("--notes", notes);
			else create.push("--generate-notes");
			create.push(`--latest=${latest}`);
			run("gh", create);
		}
		return;
	}

	let release = await api("GET", `/repos/${repo}/releases/tags/${relTag}`);

	if (!release) {
		release = await api("POST", `/repos/${repo}/releases`, {
			body: {
				tag_name: relTag,
				name: title,
				// The API takes this as a string, not a boolean.
				make_latest: latest ? "true" : "false",
				...(target ? { target_commitish: target } : {}),
				...(notes ? { body: notes, generate_release_notes: true } : { generate_release_notes: true }),
			},
		});
		console.log("    created release");
	}
	else {
		console.log("    release exists, replacing the asset");
		if (notes) {
			await api("PATCH", `/repos/${repo}/releases/${release.id}`, {
				body: {
					name: title,
					body: notes,
					make_latest: latest ? "true" : "false",
				},
			});
		}
		// Uploading a duplicate name 422s, so the old asset goes first. This is
		// what gh's --clobber does.
		for (const a of release.assets.filter(a => a.name === name)) {
			await api("DELETE", `/repos/${repo}/releases/assets/${a.id}`);
		}
	}

	await api("POST",
		`${UPLOADS}/repos/${repo}/releases/${release.id}/assets`
			+ `?name=${encodeURIComponent(name)}`,
		{ raw: fs.readFileSync(file), contentType: "application/octet-stream" });
	console.log(`    uploaded ${name}`);
}

step(5, "Publish the download release");
const changelogNotes = extractChangelogNotes(pluginDir, version);
await publish({
	tag,
	title: `${manifest.name} (Zotero plugin) ${version}`,
	notes: changelogNotes,
	file: xpiPath,
});

step(6, "Publish the update manifest");
await publish({
	tag: UPDATE_TAG,
	title: `${manifest.name} update manifest`,
	target: "main",
	notes: `Auto-update manifest for the ${manifest.name} Zotero plugin. `
		+ "Overwritten on every release. Do not delete.",
	file: updatePath,
	// Machine-facing: it must never be the release a visitor lands on.
	latest: false,
});

// ----------------------------------------------------------------- done ----

console.log(`\n  Released ${manifest.name} ${version}\n`);
console.log(`  Download  https://github.com/${repo}/releases/tag/${tag}`);
console.log(`  Manifest  ${updateUrl}`);
console.log("\n  Check Zotero can see it:");
console.log(`    curl -sL ${updateUrl}`);
