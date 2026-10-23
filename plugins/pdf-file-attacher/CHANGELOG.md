# Changelog

## 1.5.0

Refinements and fixes for the three **Online** commands (`Check Titles & Abstracts Online…`, `Find Missing DOIs…`, `Check for Retractions…`) and the shared review dialog, following live testing on Zotero 10:

- **Fixed: upside-down row sorting in `Check Titles & Abstracts Online…`.** Previously, `no-doi` (`No DOI in Zotero — skipped`) was ranked ahead of `authority-truncated` and `authority-missing`, burying fixable abstracts below rows of uncheckable items. Actionable fixes (`authority-missing`, `authority-truncated`, `authority-dirty`, `authority-divergent`) and real content conflicts (`authority-title`, `authority-conflict`) now sort to the top of the table, with `"No DOI"` rows placed at the bottom.
- **Fixed: misleading confidence score on `authority-truncated`.** When an item's stored abstract was verified as an exact prefix of the publisher's deposited abstract, `authority.js` previously passed the raw length ratio (`114 chars / 1869 chars = 0.12`) as the row's confidence score, painting a 100%-confirmed prefix completion as a red `0.12` badge. Confirmed prefix completions now carry `score: 1.00`, with the character expansion (`114 chars → 1869 chars`) stated in the row description alongside the full replacement text.
- **Fixed: summary header math in `Check Titles & Abstracts Online…` and `Check for Retractions…`.** The dialog summary now explicitly distinguishes items checked by DOI from items skipped for having no DOI (`Checked 11 items with DOIs — 5 fixable, 5 already match (9 had no DOI)`).
- **Fixed: missing matched title, venue, and verification details in the `Find Missing DOIs…` Inspector.** Opening the Further Review Inspector on a proposed DOI now displays **Matched Title**, **Journal / Venue**, and **Verification** alongside the proposed DOI, and displays the full publisher abstract on the right even for read-only conflict rows in `Check Titles & Abstracts Online…`.
- **Fixed: shifted column header in `Check for Retractions…`.** When `spec.showScore === false`, `#aa-col-score` is now hidden so the 4 header labels align with the 4-column `.no-score` grid instead of wrapping `INSPECT` onto a second line.
- **Improved: `Further Review` button target.** Clicking `Further Review` from the header now jumps directly to the first row requiring a human decision (`Needs review`) or carrying substantive comparison data, rather than landing on `"No DOI"` bookkeeping rows.

## 1.4.0

- **New dedicated command: `AutoAttach: Check PDF Languages…`.** Separated PDF language detection (`EN`, `FR`, `PT`, `ES`, plus bilingual document detection) from `Check Titles & Abstracts…` into its own right-click command so abstract verification and PRISMA language screening never clutter each other's review tables.
- **Normalized language confidence scores to `[0, 1]`.** Replaced raw stopword density (`0.06`–`0.38`) with a normalized confidence score (`0.75`–`1.00`) based on stopword hit count and lead margin over the runner-up language, and raised the minimum classification threshold to avoid false positives on sparse text.
- **Fixed: Further Review Inspector card scrolling and field labels.** Enforced `display: block` on `.aa-insp-card` so vertical scrolling never clips the top title when comparing long abstracts, and mapped internal Zotero field names (`abstractNote` → `Abstract`) to human-readable headings.
- **Clearer finding descriptions across offline verification.** Rewrote ambiguous descriptions in `verify.js` to state exact character lengths, overlap percentages, and proposed actions without filler.

## 1.3.0

- **New: Side-by-Side Further Review Inspector (`Inspect ▸`).** Every row in the review dialog now carries an `Inspect ▸` button (plus a header `Further Review` toggle) that opens a dedicated two-column comparison panel:
  - **Left card:** Source evidence — confidence score and runner-up margin, file path, extracted DOIs/arXiv IDs, embedded PDF `/Title`, Page-1 header title, current Zotero field value, and a scrollable preview of the first pages of extracted PDF text.
  - **Right card:** Target Zotero item metadata, proposed field value, and—for PDF matching—an interactive **Candidate Zotero Items** switcher showing the top-scoring items for that PDF with one-click reassignment (`Use This Item`).
  - **Quick actions:** `Open PDF`, `Show in Folder`, `Highlight in Zotero`, keyboard navigation (`←` / `→`, `Next Flagged ⚠`), and one-click row approval toggle.
- **Automatic XUL/CSS cache invalidation on startup.** Added `startupcache-invalidate` and `chrome-flush-caches` in `bootstrap.js` so Zotero never serves stale dialog styles across plugin upgrades.

## 1.2.0

- **Redesigned shared Review Dialog (`results.xhtml`, `results.css`, `results.js`) and Preferences pane:**
  - Interactive filter tabs (**All**, **High confidence**, **Needs review**, **Reported only**) with live badge counts.
  - Instant `Ctrl+F` search filtering across titles, authors, DOIs, filenames, and notes.
  - Color-coded confidence pills (green high-confidence, amber review, red conflict/reported) with visual progress bars and runner-up margins.
  - Expandable `Show full text ▾` toggles for long abstracts.
- **Single-item selection prompt (`resolveTargetItems`).** Right-clicking a single item in a multi-item collection now asks whether to run on all items in the current view or only the single highlighted item.

## 1.1.0

- **Zotero 10 compatibility (`strict_max_version: 10.*`).** Widened the manifest compatibility range to support Zotero 7 through Zotero 10.
- **Optimal swap refinement & DOI conflict surfacing in `Find PDFs`.** Added a 2-opt swap pass over greedy assignment so a 0.90/0.89 pair yields to a 0.88/0.00 pair when total library coverage improves, and surfaced PDF-vs-item DOI conflicts as unticked review warnings rather than silently dropping them.

## 1.0.1

Three fixes, from the first real run of **Find Missing DOIs** over a 268-item
library. It reported *92 looked up, 9 confirmed, 82 not found* in 90 requests —
and 90 requests for 92 items is arithmetically impossible if both sources were
being consulted. They were not.

- **Fixed: the OpenAlex fallback was silently finding nothing.** Its
  `filter=key:value` query is parsed on the colon, so any title with a subtitle
  produced zero results rather than an error. Worse, removing the colon does not
  help either, because OpenAlex commonly stores only the main title. Verified
  against the live API:

  | query | results |
  | --- | --- |
  | `…future of work: The case of Rwanda` | 0 |
  | `…future of work The case of Rwanda` | 0 |
  | `…future of work` | **1 — the paper** |

  The search now uses the main title only, with commas and pipes stripped.
  Narrowing the query costs nothing in safety: candidates are still judged
  against the item's *full* title, and containment scores 0.97, so a stored main
  title clears the acceptance bar without the subtitle having to be invented.

- **Fixed: a failing source was reported as a negative result.** When a lookup
  threw, the item was listed as "No DOI found" — a claim the run was in no
  position to make. This is exactly the mistake the retraction command was built
  to avoid, and it had crept back in here. Items nothing answered for are now
  reported separately as **could not be looked up**, and a source failing on
  most requests is called out once at the top of the dialog with its error,
  rather than as ninety individual disappointments.

- **Fixed: HTML entities leaked into the dialog.** Crossref returns
  entity-encoded text inside plain JSON, so a venue read
  `2024 ASEE Annual Conference &amp; Exposition Proceedings` on screen. Decoded
  on the way in, since everything in the dialog is set through `textContent`.

## 1.0.0

New command: **AutoAttach: Check Titles & Abstracts Online…** 🌐 — the last
item on the roadmap.

Where the offline check compares an item against its own PDF, this compares it
against what the publisher deposited. The two answer different questions: the
PDF says whether the abstract belongs to this paper at all, the publisher's copy
says whether it is complete and whether it is the version actually issued.

**It also audits the DOI fetcher.** If an item's title bears no relation to the
title registered against its DOI, the DOI is the thing that is wrong — and
0.9.0's lookup cannot detect that about its own output. That finding is reported
and suppresses the abstract comparison, which would be meaningless under a wrong
DOI.

Sources, in order: **OpenAlex** batched fifty DOIs at a time, then **Europe
PMC** and **Crossref** per item for whatever it had no abstract for. The
roadmap put Europe PMC first on coverage grounds; that was written before
batching was on the table, and three requests for a hundred items rather than a
hundred is worth more than an ordering preference between sources that carry
the same deposited text.

**Normalisation is the whole problem, and it is verified against the live APIs.**
The three sources serve identical text in three different markups — JATS from
Crossref, `<h4>` from Europe PMC, a bare `BACKGROUND:` prefix from OpenAlex. A
comparison that did not normalise first would report every item in the library
as divergent, and a user who sees a hundred false alarms stops reading the list.
A live test asserts all three still agree at similarity 1.000 once cleaned.

Verdicts:

- **Truncated** — what you have is the opening of what was deposited. Replacing
  it cannot lose anything, so it is pre-ticked.
- **Missing** — filled from the record.
- **Dirty** — right wording, but the item is storing raw markup.
- **Divergent** — overlapping but not a truncation. Offered, never pre-ticked:
  the deposited copy is not automatically the better one, and an abstract
  corrected by hand must not be silently reverted.
- **Conflict**, **wrong-DOI title**, **not on record**, **no DOI** — reported
  only.

Items matching what was deposited are counted, not listed.

The prefix test does not require position zero. The publisher's copy usually
opens with a section label — `Background:` — that the database export the item
came from stripped, so the item's first words begin a little way in. Requiring
an exact prefix rejected precisely the ordinary truncation this exists to catch
and misreported it as a rewrite.

## 0.9.0

New command: **AutoAttach: Find Missing DOIs…** 🌐

Reverse lookup against Crossref, then OpenAlex where Crossref has nothing —
Crossref registers most journal DOIs, OpenAlex covers the grey literature and
preprints it does not.

This is the highest-leverage command here, because a DOI is the input to
everything else: an item without one can only be matched to a PDF by fuzzy
title, capped at 0.90, and Zotero's own Find Available PDF will not look for a
file at all without one. It is also the most dangerous, because a wrong DOI
propagates into deduplication, retraction screening and the final reference
list, and nothing downstream ever questions it.

**So the rule is built around refusing.** Three signals — title similarity,
first-author surname, publication year — and they are treated asymmetrically:

- A signal that **actively disagrees rejects the candidate outright**, even on
  an identical title. A preprint and its published version share a title; the
  authors and year are what tell them apart.
- A signal that **cannot be checked only downgrades** it. Not knowing the year
  is not evidence of anything.
- Only a near-identical title with both author and year corroborated is
  pre-ticked. Everything else is offered unticked with the matched title shown,
  so it can be read before being accepted.

**Relevance score is never used as evidence**, only as an ordering. Querying
Crossref for *Coverage and determinants of modern contraceptive use in
sub-Saharan Africa* returns, at score 49.6:

> Predictors of modern contraceptive use among adolescent girls and young women
> in sub-Saharan Africa

Same author, same year, same region, high score — different paper. That is a
real result and it is in the test suite, along with a live check that the whole
top-five is declined rather than the least-bad one taken.

- Existing DOIs are never overwritten; items that have one are skipped.
- Writes are journalled and undoable like anything else.
- The report carries the matched title as its own column, since that is the one
  field a reviewer needs to eyeball to audit a decision.

## 0.8.0

**Language identification**, folded into **Check Titles & Abstracts…**. Offline,
no dependencies: function words are the signal, because they are the most
frequent tokens in any prose and barely overlap between languages. English,
French, Portuguese, Spanish, German, Italian, Dutch and Swahili, plus Arabic,
Russian and Chinese by script.

Language is a standard PRISMA eligibility criterion, and the flow diagram needs
the count excluded for it — a number that cannot be got out of a library where
`language` is empty or wrong on most imported items. Three findings:

- **No language recorded** — filled from the document.
- **Recorded language disagrees with the document** — offered as a fix, but
  never pre-ticked. Either the field is wrong or the wrong PDF is attached, and
  this cannot tell which; the correction is obvious, the diagnosis is not.
- **Mixed languages** — reported only.

**The document is classified in chunks, not as one blob.** A francophone
national report with an English abstract on the front is routine across West
Africa, and a single verdict over the whole text answers the wrong question.
Chunks are weighted by length, so the body outvotes the abstract without either
having to be located, and the minority language surfaces as the mixed flag
rather than being averaged away. A passing quotation is not enough to trip it —
a second language has to hold a quarter of the text.

Existing values are understood before being compared, so `English`, `eng`,
`en-GB`, `en` and `français` all resolve rather than reading as disagreements.
New values are written as ISO 639-1 codes, which is what CSL consumes.

The PDF catalog's `/Lang` is read as corroboration where present, but never
trusted on its own: Word writes the authoring machine's locale, so a French
report typed on an English install claims `en-US`.

### Words split across a line are rejoined

`norm()` turned `contra-\nception` into `contra ception`, which no longer
contains `contraception` — so the strongest title branch in the matcher missed
a title the document plainly did contain, and the run fell through to guessing
from the filename. Both are now rejoined, and soft hyphens removed.

This replaces the font-size title detection the roadmap had planned. That was
written before 0.3.0 found that embedded PDF titles were never being read at
all; once they were, the remaining gap was mostly this, and two lines close it
without a layout parser.

## 0.7.0

New command: **AutoAttach: Check for Retractions…** — and the first one that
uses the network.

A retracted paper sitting in an included set is a serious problem for a
systematic review, and there is no practical way to check a hundred items by
hand. OpenAlex carries `is_retracted` as a single boolean and takes fifty DOIs
per request, so a 104-item corpus is three requests.

**An item that could not be checked is never counted as sound.** Items with no
DOI, and DOIs OpenAlex has no record of, are listed alongside the retractions
rather than quietly dropped — a screening pass that omits them reads as a clean
bill of health. Items that came back sound are the only ones not listed, and
the summary says how many there were.

Nothing is repaired, because a retraction is not damage to be fixed. The one
action offered is to tag the item `Retracted` so it is visible and filterable
in your library; what to do about it stays with you. The tag is a manual one,
not automatic — Zotero's tag cleanup sweeps automatic tags away wholesale, and
this is not a label to lose by accident. Tagging is recorded in the journal and
can be undone like anything else.

- The network disclosure built in 0.3.0 is finally in use: this command carries
  the globe icon and an **Online** label in the menu, and the results header
  names OpenAlex and the request count.
- An optional **email address** in settings is passed to OpenAlex as `mailto`,
  which routes requests through their faster pool. Blank by default, and the
  command works without it. A malformed address is not sent at all rather than
  sent broken.
- A DOI containing `|`, `,` or whitespace is reported as uncheckable rather
  than sent — those characters separate alternatives and filters in the query,
  so one would silently change what the rest of the batch means.
- No result is cached. Retraction status changes over time, and a stale "not
  retracted" is worse than another three requests.
- A network failure changes nothing and says so.

## 0.6.0

CSV reports. A run that changes something now also writes a full account of
what it decided, to `autoattach-reports/` in your Zotero data directory.

The journal records what *changed*. A report records what was **decided** —
including the rows left unticked, the findings that could only be reported, the
files that matched nothing, and the items that ended the run still without a
PDF. For a systematic review that difference is the point: "64 of 104 items
were matched to a full text" is only defensible next to an account of the other
forty.

- Every file read and every candidate item appears on exactly one line, under a
  single-word `decision` column — `attached`, `review`, `declined`, `unmatched`,
  `unreadable`, `still-no-pdf` — so the file sorts and pivots without work.
- Scores, margins, the evidence behind each match, and the rival title on a
  close call all come across.
- **Tools → AutoAttach: Export Change History…** writes the whole journal to one
  CSV: every change, its previous value, and whether it has since been reversed.
- **Tools → AutoAttach: Open Reports Folder**.
- Reports can be turned off in settings. A failure to write one never takes down
  the run that produced it — by that point the work is already saved.

Two details that matter more than they look:

- Files are written with a UTF-8 **byte order mark**. Without it Excel on
  Windows reads a UTF-8 CSV as the system code page and turns every accented
  author name into mojibake.
- Any field starting `=`, `+`, `-` or `@` is prefixed with an apostrophe.
  Spreadsheets treat those as the start of a formula, so a subtitle beginning
  with a dash — routine in bibliographic data — would be evaluated rather than
  displayed, and a crafted one would be a live injection into whatever opens
  the report.

## 0.5.0

Every command that changes something now records what it changed, and the
change can be reversed.

New command: **Tools → AutoAttach: Undo a Run…**

- **A journal.** Attachments created, fields written, files renamed and
  originals deleted are all recorded, along with the **previous value** of
  anything overwritten — without which undo has nothing to restore. The last 50
  runs are kept in `autoattach-runs.json` in your Zotero data directory.
- **Undo is per action, not per run.** A run partly reversed keeps the rest
  available, and nothing is ever reversed twice.
- **Nothing is reversed where the current state is not what the run left
  behind.** If an abstract has been edited since, undo leaves it alone and says
  why — restoring the old value would discard that edit, which is the same
  class of mistake undo exists to prevent.
- **Attachments go to the trash, never erased**, so the undo is itself
  reversible. Once a stored copy is the only copy, erasing it is not a thing to
  do on a single click.
- Changes that can never be reversed — an original file deleted after a stored
  copy was made — are recorded anyway, so undo can say what it cannot give back
  rather than quietly skipping it.

**Provenance notes**, off by default. When switched on, each item touched gets a
child note listing what was done to it, when, and under which run. A child note
rather than a line in `Extra`: Zotero hands unrecognised `Extra` lines to the
citation processor as the CSL `note` variable, where an audit trail can surface
in a formatted bibliography.

## 0.4.0

New command: **AutoAttach: Check Titles & Abstracts…**

It answers two questions about metadata already in the library, without
contacting anything.

**Is this abstract damaged?** JATS and HTML markup, HTML entities, ligatures and
mojibake from a UTF-8 round trip, words split by a line break in the source PDF,
a leading "Abstract" heading, and trailing publisher boilerplate are all visible
in the text itself and repaired in place. Structured-abstract headings are
flattened to a common `Label: ` form.

It also spots an abstract that stops before it finished, with no outside source
needed: a trailing ellipsis, an ending with no punctuation, a stop mid-word, or
a length that is exactly 500 or 1000 or 2000 characters — a round number is a
hard cut from a database export, not a real ending. Where the attached PDF turns
out to hold the rest, it is offered as a replacement.

**Does this abstract belong to this paper?** Answered by comparing it against
the item's own attached PDF — the check nothing else performs. PRISMA screening
happens on title and abstract, so an abstract belonging to a different paper is
a wrong include/exclude decision that nothing downstream will ever catch. The
title is checked the same way, which catches the wrong PDF attached to the right
item.

A conflict is **never repaired, only reported.** If an abstract disagrees with
its own PDF, either the abstract is wrong or the PDF is, and nothing here can
tell which — so guessing would be worse than saying so. Those rows appear
without a checkbox and cannot be selected, so "reported" and "about to be
changed" are never the same gesture.

- The review dialog gained read-only rows for findings that are not proposals.
- Abstracts read from a PDF go through the shared signature cache, so an item
  whose PDF the matcher already read costs nothing to check.
- A scanned PDF with no text layer is treated as absent rather than as evidence
  of a conflict.

The roadmap listed font-size title detection and identifier lookup as 0.4; both
need more work and are deferred. This shipped first because it needs neither.

## 0.3.0

Three pieces of evidence the scoring table has always advertised had never once
fired in a shipped release. All three failed silently.

- Fixed: **embedded PDF metadata was never read.** The code asked
  `getRecognizerData()` for `rec.title` and `rec.doi`, but that call returns
  `{ metadata, totalPages, pages }` — there is no top-level `title` and no
  top-level `doi`, so both were `undefined` every time and the whole branch sat
  inside a `catch` that swallowed the result. Titles now come from
  `rec.metadata.Title`, and embedded DOIs from the publisher's custom metadata
  keys, which outrank anything scraped off the page.
- Fixed: **"item DOI found in PDF text" could never match.** It compared a DOI
  still carrying its dots and slash against text that `norm()` had already
  reduced to lowercase alphanumerics. Both sides are flattened now — which also
  recovers DOIs that PDF extraction split across a line break, a case that had
  no chance before.
- Fixed: **only the first DOI in the file was considered.** On a short paper
  read to three pages the reference list is already in range, so the first DOI
  found could belong to a work the paper merely cites. Every DOI is collected
  and ranked instead, by whether it carries a `doi:` label, how early it
  appears, and whether it falls after the reference-list heading. A match on a
  non-primary DOI still counts, but scores below a match on the document's own.

- Added: **runner-up margin.** A 0.86 whose next-best is 0.85 is a coin flip; a
  0.86 whose next-best is 0.30 is not, and the score alone could not tell them
  apart. Every row now shows how far clear it is of the nearest rival, the
  review band is ordered by margin so the genuinely contested pairs come first,
  and a close contest withholds the automatic tick however high the score.
  Identifier matches are exempt: a DOI either matches or it does not, so
  closeness to a title-based rival says nothing about it.
- Added: ISBN, PMID and ADS bibcode extraction, via Zotero's own
  `extractIdentifiers`.

- Changed: **one staging attachment per run instead of one per file.** Reading a
  PDF needs an attachment to hang it on, so a 170-file scan used to create and
  erase 170 items. `eraseTx` kept the deletions out of the sync log, but if a
  sync ran mid-scan the creations had already gone up, leaving orphans on the
  server that the skipped delete log would never clean up. One item cannot
  orphan 170.
- Changed: linked-file mode now creates its own attachment at attach time
  rather than re-parenting the staging one.

### Scaffolding for the commands to come

No new capability, but the shape the next few versions need. Doing this before
there are four commands to migrate is much cheaper than after.

- Commands are declared in one list rather than hand-built, so adding one is an
  entry rather than a block of DOM plumbing, and "does this touch the network"
  is a property of the command instead of something each call site has to
  remember to disclose.
- The review dialog is now generic. It takes a spec — title, button verb,
  column headings — and rows carrying a caller-supplied reference, and hands
  back the references of whatever was ticked. It knows nothing about PDFs or
  DOIs, so every future command can end in the same reviewed, nothing-written-
  until-you-confirm dialog without the dialog growing a branch per command.
- Extracted PDF signatures are cached between runs, keyed on path, mtime and
  size. Separate commands that want the same first pages no longer re-read
  them, and re-running any command is near-instant — which is what makes these
  safe to run repeatedly rather than something to get right in one shot.
- Network use is disclosed twice over: a globe-badged menu icon and an
  `Online` label before a run, and a header pill naming the services queried
  and the request count after it. Offline commands carry a plain slate dot and
  never show the pill, so its absence means something too. Nothing in this
  release goes online — the plumbing lands first.

## 0.2.2

- Fixed: the review dialog opened blank. It was built on XUL — `<window>`,
  `<vbox flex="1">`, `<description>`, `<button label="">` — whose widgets render
  as nothing whatsoever when their bindings do not resolve: no text, no borders,
  no boxes, and no error raised anywhere, so the window came up uniformly white
  and the scan results were unreachable. Rebuilt as plain HTML following
  Zotero's own `citationDialog.xhtml`, which has no such dependency.
  The empty titlebar had the same root cause: a XUL `title` attribute is ignored
  on an HTML root, so the title now lives in `<title>`.
- Fixed: the Attach button never changed caption. It was written through the XUL
  `label` attribute, which an HTML button ignores.
- Changed: the list now takes the leftover height instead of the window sizing
  itself to its content, so a long match list scrolls rather than pushing the
  buttons off the bottom of the screen. The resize-and-recentre workaround that
  compensated for this is gone.
- Added: Ctrl/Cmd+Enter accepts, a legend for the review band, and per-row hit
  areas that no longer swallow clicks on the checkbox itself.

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
