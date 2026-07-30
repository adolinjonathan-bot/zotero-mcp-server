/*
 * Tag names this plugin owns.
 *
 * This repository publishes several products into one releases list and one tag
 * namespace, because GitHub has no per-directory release stream. A bare
 * "v0.2.2" is indistinguishable from an MCP server release, so every releasable
 * thing carries a prefix.
 *
 * These live in their own module because three things must agree exactly and
 * nothing fails loudly when they don't: the git tag, the update_link that
 * build.mjs writes into update.json, and update_url in manifest.json. A
 * mismatch does not error - Zotero simply stops offering updates, silently.
 * build.mjs and release-plugin.mjs both read from here so two of the three can
 * never drift; releasing checks the third against manifest.json.
 */

/** Prefix for the tag carrying each version's .xpi. Version is appended. */
export const TAG_PREFIX = "pdf-file-attacher-v";

/**
 * Permanent tag carrying only update.json, overwritten on every release.
 * Zotero polls one URL that must never move, so this tag is never deleted and
 * must match update_url in manifest.json.
 */
export const UPDATE_TAG = "pdf-file-attacher-update";
