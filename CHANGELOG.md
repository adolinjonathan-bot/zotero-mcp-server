# Changelog

## Unreleased

- Fixed: `strict_max_version` was 8.*, so installing on Zotero 9 failed with
  "may be incompatible with this version of Zotero". Now 9.*, and the range is
  carried in `update.json` so future widening needs no rebuild.

- Fixed: arXiv ID matching never fired. The ID kept its dot (`2403.01234`) while
  the item URL it was compared against was flattened to `…240301234`, so the
  check could not succeed. Both sides are now normalised the same way.
- Added a synthetic test fixture and CI, covering one scoring branch per entry.

## 0.1.0

First release.

- Content-based matching: DOI, arXiv ID, embedded PDF metadata, first-page text,
  filename similarity — scored and assigned best-first so no file or item is
  used twice.
- Review dialog showing the score and the evidence behind every proposed match;
  nothing is written until you confirm.
- Stored-copy or linked-file attach modes.
- Renames attached PDFs using Zotero's own filename template, plus a standalone
  **Rename Attached PDFs** command for attachments you already have.
- Configurable confidence thresholds and page-read depth. The review band starts
  at 55% so borderline pairs surface for a human decision instead of vanishing;
  nothing in that band is attached unless you tick it.
