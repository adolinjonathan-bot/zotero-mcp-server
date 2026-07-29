# Changelog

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
