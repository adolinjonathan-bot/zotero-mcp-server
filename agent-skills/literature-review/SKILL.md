---
name: literature-review
description: Systematic and scoping review workflow over a Zotero library — deduplication, title/abstract screening against inclusion/exclusion criteria, audit-trail logging, and PRISMA 2020 record accounting.
---

# Literature Review Skill

Use this skill when conducting a systematic review, scoping review, or structured literature screening over a Zotero library using `zotero-mcp-server` (and optionally the AutoAttach Zotero plugin).

## Core Principles

1. **Never screen or delete silently.** Always present proposed deduplications or screening decisions in a structured table and wait for the reviewer to confirm before writing tags, notes, or moving items to Trash.
2. **Exclude standalone attachments from reference counts.** Always pass `item_type="-attachment"` when counting or screening references so standalone PDFs do not inflate PRISMA totals.
3. **Merge tags, never overwrite them.** Use `zotero_add_tags` and `zotero_remove_tags` rather than `zotero_update_item`, which replaces the entire `tags` array.
4. **Keep the audit trail inside the library.** Every excluded study at full-text or abstract screening should receive both a structured tag (e.g. `SCREENING:Excluded`) and a child note (`zotero_create_note`) stating the primary exclusion reason.

---

## Workflow Stages

### Stage 1: Library Preparation & Deduplication

1. **Identify scope:** Ask whether the review covers a specific collection (`zotero_list_collections`) or the entire library.
2. **Find duplicates:** Call `zotero_find_duplicates` (with `collection_key` if scoped).
3. **Inspect candidate clusters:** For each duplicate cluster, call `zotero_get_item_children` on its members so you never trash the copy that holds the attached PDF or reading notes.
4. **Propose deduplication table:** Show:
   - Cluster # and matching evidence (exact DOI, ISBN, or title+author+year)
   - Key to **Keep** (richest metadata + attachments)
   - Key(s) to **Trash**
   - Tags/collections to merge onto the kept record
5. **Apply after confirmation:**
   - Merge tags via `zotero_add_tags` and collections via `zotero_add_items_to_collection`.
   - Trash redundant records via `zotero_delete_items` (`permanent: false`).
   - Record the count of duplicates removed for the PRISMA flow diagram.

### Stage 2: Title & Abstract Screening

1. **Establish eligibility criteria:** Confirm the PICO / PCC inclusion and exclusion criteria and the tag prefix (default `SCREENING`).
2. **Fetch unscreened items:** Search with `zotero_search_items`:
   - `item_type: "-attachment"`
   - `tag: "-SCREENING:Included"` (and exclude `SCREENING:Excluded`, `SCREENING:Maybe` as needed)
3. **Evaluate each record:**
   - Judge against the stated criteria using title, abstract, publication year, and language.
   - If the abstract is missing or appears truncated, either inspect full text (`zotero_get_item_fulltext`) or recommend running AutoAttach's **Check Titles & Abstracts Online** in Zotero.
   - Assign one of: `Included`, `Excluded`, or `Maybe`, plus a concise one-line rationale.
4. **Review before writing:** Present a markdown table of the batch (`Key | Author (Year) | Title | Decision | Reason`) and wait for confirmation.
5. **Record decisions:**
   - Batch-tag confirmed items with `zotero_add_tags` (`SCREENING:Included`, `SCREENING:Excluded`, `SCREENING:Maybe`, and optional reason tags such as `EXCLUDE:Wrong-Population`).
   - Create a child note (`zotero_create_note`) on each excluded or borderline item documenting the screening rationale and date.

### Stage 3: Full-Text Retrieval & Screening

1. **Check PDF availability:** For items tagged `SCREENING:Included` (or `SCREENING:Maybe`), check `zotero_get_item_children` for attachments with `contentType: "application/pdf"`.
2. **Flag missing full texts:** List items without a PDF so the reviewer can attach them (e.g. via AutoAttach **Find Missing DOIs** → **Find PDFs for Selected Items** in Zotero).
3. **Screen full text:** Read indexed full text in chunks using `zotero_get_item_fulltext` (`start_at` for pagination) and record final full-text inclusion/exclusion decisions and exclusion reasons.

### Stage 4: PRISMA 2020 Accounting

When asked for PRISMA counts or flow numbers:
1. Count total non-attachment records in scope (`item_type="-attachment"`).
2. Check exact tag spellings via `zotero_list_tags`.
3. Report:
   - **Identification:** Total records in scope and duplicate records removed (`zotero_list_trash` / deduplication log).
   - **Screening:** Records screened, records excluded at title/abstract, and records remaining unscreened.
   - **Retrieval:** Reports sought for retrieval vs. reports without an attached PDF (noting explicitly that "has a PDF attached" in Zotero is a proxy for retrieval).
   - **Included:** Studies included in review, broken down by exclusion reason for full-text exclusions.
