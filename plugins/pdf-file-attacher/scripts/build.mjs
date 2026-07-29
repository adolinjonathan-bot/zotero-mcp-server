#!/usr/bin/env node
/*
 * Builds AutoAttach into build/autoattach-<version>.xpi and writes update.json.
 *
 * Zero dependencies. The archive is written here rather than shelled out to a
 * platform zipper, because Windows PowerShell's Compress-Archive stores entry
 * names with backslashes, which produces an XPI whose chrome/ files Zotero
 * cannot resolve.
 *
 *   node scripts/build.mjs [--owner USER/REPO]
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const build = path.join(root, "build");

const INCLUDE = ["manifest.json", "bootstrap.js", "prefs.js", "chrome"];

// ------------------------------------------------------------------ zip ----

const CRC_TABLE = (() => {
	const t = new Int32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c;
	}
	return t;
})();

function crc32(buf) {
	if (typeof zlib.crc32 === "function") return zlib.crc32(buf) >>> 0;
	let c = -1;
	for (let i = 0; i < buf.length; i++) {
		c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
	}
	return (c ^ -1) >>> 0;
}

/* Fixed DOS timestamp keeps builds byte-reproducible. */
const DOS_TIME = 0x6000;          // 12:00:00
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

function zip(entries) {
	const locals = [];
	const central = [];
	let offset = 0;

	for (const { name, data } of entries) {
		const nameBuf = Buffer.from(name, "utf8");
		const deflated = zlib.deflateRawSync(data, { level: 9 });
		const useStore = deflated.length >= data.length;
		const body = useStore ? data : deflated;
		const method = useStore ? 0 : 8;
		const crc = crc32(data);

		const lh = Buffer.alloc(30);
		lh.writeUInt32LE(0x04034B50, 0);
		lh.writeUInt16LE(20, 4);
		lh.writeUInt16LE(0, 6);
		lh.writeUInt16LE(method, 8);
		lh.writeUInt16LE(DOS_TIME, 10);
		lh.writeUInt16LE(DOS_DATE, 12);
		lh.writeUInt32LE(crc, 14);
		lh.writeUInt32LE(body.length, 18);
		lh.writeUInt32LE(data.length, 22);
		lh.writeUInt16LE(nameBuf.length, 26);
		lh.writeUInt16LE(0, 28);
		locals.push(lh, nameBuf, body);

		const ch = Buffer.alloc(46);
		ch.writeUInt32LE(0x02014B50, 0);
		ch.writeUInt16LE(20, 4);
		ch.writeUInt16LE(20, 6);
		ch.writeUInt16LE(0, 8);
		ch.writeUInt16LE(method, 10);
		ch.writeUInt16LE(DOS_TIME, 12);
		ch.writeUInt16LE(DOS_DATE, 14);
		ch.writeUInt32LE(crc, 16);
		ch.writeUInt32LE(body.length, 20);
		ch.writeUInt32LE(data.length, 24);
		ch.writeUInt16LE(nameBuf.length, 28);
		ch.writeUInt16LE(0, 30);
		ch.writeUInt16LE(0, 32);
		ch.writeUInt16LE(0, 34);
		ch.writeUInt16LE(0, 36);
		ch.writeUInt32LE(0, 38);
		ch.writeUInt32LE(offset, 42);
		central.push(ch, nameBuf);

		offset += lh.length + nameBuf.length + body.length;
	}

	const centralBuf = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054B50, 0);
	end.writeUInt16LE(0, 4);
	end.writeUInt16LE(0, 6);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(centralBuf.length, 12);
	end.writeUInt32LE(offset, 16);
	end.writeUInt16LE(0, 20);

	return Buffer.concat([...locals, centralBuf, end]);
}

function collect(rel, out = []) {
	const abs = path.join(root, rel);
	const stat = fs.statSync(abs);
	if (stat.isDirectory()) {
		for (const child of fs.readdirSync(abs).sort()) {
			collect(path.posix.join(rel, child), out);
		}
	}
	else {
		out.push({ name: rel, data: fs.readFileSync(abs) });
	}
	return out;
}

// ---------------------------------------------------------------- build ----

const manifest = JSON.parse(
	fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const version = manifest.version;
const addonID = manifest.applications.zotero.id;

/*
 * This plugin shares one repository - and therefore one tag namespace and one
 * releases list - with the MCP server and anything else added later. A bare
 * "v0.2.2" tag is indistinguishable from a release of any of them, and reads on
 * the releases page as though the whole toolkit went backwards from 1.0.0.
 *
 * Every tag this plugin owns is therefore prefixed. UPDATE_TAG is a permanent
 * tag carrying only update.json, overwritten on each version, because Zotero
 * needs one URL that never moves; it must match manifest.json's update_url.
 */
const TAG_PREFIX = "pdf-file-attacher-v";
const UPDATE_TAG = "pdf-file-attacher-update";

const ownerArg = process.argv.indexOf("--owner");
const repo = ownerArg > -1
	? process.argv[ownerArg + 1]
	: (manifest.homepage_url || "").replace(/^https:\/\/github\.com\//, "");

if (!repo || repo.includes("OWNER")) {
	console.warn("!  homepage_url still says OWNER - run scripts/set-owner.mjs "
		+ "before publishing, or auto-update will not work.");
}

fs.rmSync(build, { recursive: true, force: true });
fs.mkdirSync(build, { recursive: true });

const entries = [];
for (const item of INCLUDE) {
	if (!fs.existsSync(path.join(root, item))) throw new Error("missing " + item);
	collect(item, entries);
}
for (const e of entries) {
	e.name = e.name.split(path.sep).join("/");
	if (e.name.includes("\\")) throw new Error("backslash in entry: " + e.name);
}

const xpiName = `autoattach-${version}.xpi`;
const xpi = path.join(build, xpiName);
const bytes = zip(entries);
fs.writeFileSync(xpi, bytes);

const sha = createHash("sha256").update(bytes).digest("hex");

fs.writeFileSync(path.join(build, "update.json"), JSON.stringify({
	addons: {
		[addonID]: {
			updates: [{
				version,
				update_link:
					`https://github.com/${repo}/releases/download/${TAG_PREFIX}${version}/${xpiName}`,
				update_hash: `sha256:${sha}`,
				// Carrying the range here means compatibility with a newly
				// released Zotero can be widened by regenerating update.json
				// alone, without shipping a new build.
				applications: {
					zotero: {
						strict_min_version:
							manifest.applications.zotero.strict_min_version,
						strict_max_version:
							manifest.applications.zotero.strict_max_version,
					},
				},
			}],
		},
	},
}, null, 2) + "\n");

console.log(`built  build/${xpiName}  (${(bytes.length / 1024).toFixed(1)} KB, `
	+ `${entries.length} files)`);
console.log(`sha256 ${sha}`);
console.log("wrote  build/update.json");
console.log(`tag    ${TAG_PREFIX}${version}   (update.json goes on ${UPDATE_TAG})`);
