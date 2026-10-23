# AutoAttach

A Zotero plugin that attaches downloaded PDFs to the items you already have —
by matching **what is inside the file**, not what it happens to be named.

Requires Zotero 7 or later; developed and tested against Zotero 9 and 10.

Existing tools compare your filename to the item title. That fails on
`1-s2.0-S0140673623.pdf`, on `download (3).pdf`, and on any title you had to
edit because Windows rejects `:` `?` `/` `*` `"` `<` `>` `|` in filenames.
AutoAttach opens each PDF and reads the DOI, arXiv ID, embedded document
metadata, and first-page text.

On a 104-item systematic-review corpus with 169 downloaded PDFs, filename
matching would have found 7. AutoAttach found 64 of the 65 items missing full
text — 17 by DOI, 40 by locating the item's title in the document body, 7 by
filename.

![The review dialog: filter tabs, live search, score badges, confidence bars,
and close-call warnings](docs/screenshots/review-matches-v15.png)

Every proposed match carries the evidence it was made on, and nothing is written
until you press **Attach**. Filter tabs (**All**, **High confidence**, **Needs
review**, **Reported only**), live `Ctrl+F` search, and a side-by-side **Further
Review Inspector** (`Inspect ▸`) let you examine any row in detail — including
extracted PDF text, current vs. proposed fields, and alternative candidate
items — before committing a single change:

![The Further Review Inspector: side-by-side comparison of current Zotero
metadata, extracted PDF text preview, and proposed changes](docs/screenshots/deep-inspector.png)

## Install

1. Download `autoattach-x.y.z.xpi` from
   [Releases](https://github.com/adolinjonathan-bot/zotero-toolkit/releases/latest)
   (right-click → *Save link as*; don't let the browser open it).
2. Zotero → **Tools → Plugins** → gear icon → **Install Plugin From File…**
3. Pick the `.xpi`. No restart needed.

![The Zotero plugin manager with AutoAttach installed and
enabled](docs/screenshots/plugins-manager.png)

Updates arrive automatically through Zotero's plugin updater.

## Use

Set your downloads folder once in **Edit → Settings → AutoAttach**, then:

| Where | Command | Does |
| --- | --- | --- |
| Right-click items | **AutoAttach: Find PDFs for Selected Items…** | matches the selection by DOI, arXiv ID, embedded metadata, and first-page text |
| Right-click items | **AutoAttach: Rename Attached PDFs** | renames existing attachments to your template |
| Right-click items | **AutoAttach: Check Titles & Abstracts…** | repairs damaged/truncated abstracts and flags anything that doesn't match its own attached PDF |
| Right-click items | **AutoAttach: Check PDF Languages…** | detects the language of attached PDFs (EN/FR/PT/ES), fills empty `language` fields, and flags mismatches or bilingual documents |
| Right-click items | **AutoAttach: Check Titles & Abstracts Online…** 🌐 | compares titles and abstracts against what the publisher deposited in OpenAlex, Europe PMC, and Crossref |
| Right-click items | **AutoAttach: Find Missing DOIs…** 🌐 | looks up DOIs by title, author, and year against Crossref and OpenAlex |
| Right-click items | **AutoAttach: Check for Retractions…** 🌐 | screens every DOI against OpenAlex and tags retracted works |
| Tools menu | **AutoAttach…** | matches the whole selected collection, or the library |
| Tools menu | **AutoAttach: Undo a Run…** | reverses what an earlier run changed |
| Tools menu | **AutoAttach: Export Change History…** | every change ever made, as one CSV |
| Tools menu | **AutoAttach: Open Reports Folder** | the per-run CSV reports |

### Recommended workflow order

Because **Find Missing DOIs** unlocks both **1.00 exact-DOI PDF matching** and
**online abstract/retraction checks**, the best sequence on a newly imported
collection is:

1. **AutoAttach: Find Missing DOIs…** 🌐 — fills missing DOIs for journal articles first
2. **AutoAttach: Find PDFs for Selected Items…** — attaches PDFs using the newly added DOIs, arXiv IDs, and first-page titles
3. **AutoAttach: Check Titles & Abstracts Online…** 🌐 — fetches complete publisher abstracts from OpenAlex, Europe PMC, and Crossref
4. **AutoAttach: Check Titles & Abstracts…** — offline check for preprints/reports without DOIs, plus catches wrong-PDF attachments
5. **AutoAttach: Check PDF Languages…** — verifies attached PDFs match your PRISMA language criteria
6. **AutoAttach: Check for Retractions…** 🌐 — screens all DOIs against OpenAlex

![Checking titles and abstracts with per-row Inspect buttons and filter
tabs](docs/screenshots/verify-abstracts.png)

![Finding missing DOIs online against Crossref and OpenAlex](docs/screenshots/missing-dois.png)

Per-item commands live on the right-click menu — the three that use the network
carry a globe icon and an **Online** label:

![The item context menu, with the three online commands carrying a globe icon
and an Online label](docs/screenshots/item-menu.png)

Whole-library commands, undo and the reports live under **Tools**:

![The Tools menu, showing AutoAttach, Undo a Run, Export Change History and Open
Reports Folder](docs/screenshots/tools-menu.png)

Each command runs on its own and ends in the same review dialog. Commands that
use the internet carry a globe icon and an **Online** label in the menu, and
name what they queried in the results header. Everything else is entirely
local.

You get a review dialog listing every proposed match with its score and the
evidence behind it. High-confidence rows are pre-ticked; nothing is written
until you press **Attach**.

## How matching works

Every file/item pair is scored, then assignment runs best-first so no file and
no item is ever used twice.

| Evidence | Score |
| --- | --- |
| The document's own DOI equals the item's DOI | 1.00 |
| Another DOI in the document equals the item's DOI | 0.96 |
| arXiv ID matches the item's URL or Extra field | 0.95 |
| The item's DOI appears anywhere in the PDF text | 0.93 |
| The item's full title appears in the document body | 0.92 |
| The item's DOI appears only in the reference list | 0.90 |
| Title similarity — embedded metadata, then page text, then filename | ≤ 0.90 |
| *plus* publication year found on page 1 | +0.04 |
| *plus* first author's surname found on page 1 | +0.05 |

Every DOI in the file is collected and ranked, not just the first — an explicit
`doi:` label and an early position raise a DOI's standing, and appearing after
the reference-list heading sinks it. That distinction matters: on a short paper
read to three pages, the reference list is already in range, and its DOIs
belong to other people's work.

Titles are reduced to lowercase alphanumerics before comparison, so stripped
punctuation costs nothing. Words the PDF broke across a line are rejoined first
— `contra-⏎ception` becomes `contraception` — so a hyphenated title is still
found in the body. DOIs are compared the same way, which means one split across
a line still matches.

### The margin

A score on its own cannot tell you whether it can be trusted. An 86% whose
next-best candidate scored 85% is a coin flip; an 86% whose next-best scored
30% is not. Every row shows **how far clear it is of the nearest rival**, the
review band is ordered by that margin so the genuinely contested pairs are read
first, and a close contest holds back the automatic tick however high the score
— which is exactly the shape a systematic review produces, where the same
authors publish a baseline and an endline a year apart.

Identifier matches are exempt. A DOI either matches or it does not, so being
numerically close to some title-based rival says nothing about it.

Defaults: **≥ 82%** is pre-ticked, **55–82%** is shown unticked for you to judge,
below that is not offered. A margin under **5%** is never pre-ticked. All three
are configurable.

The review band is deliberately generous. Borderline pairs — a national strategy
document whose cover title differs from its catalogue title, say — are cheap to
glance at and expensive to miss, and nothing in that band is ever attached
without you ticking it.

## Checking titles, abstracts and language

Two different questions, and only one of them is about tidiness.

**Is the abstract damaged?** Markup, HTML entities, ligatures, mojibake, words
split by a line break in the source PDF, a leading "Abstract" heading, trailing
publisher boilerplate — all repairable in place. So is an abstract that stops
before it finished: a trailing ellipsis, no closing punctuation, a stop
mid-word, or a length of exactly 500 or 1000 or 2000 characters, which is a hard
cut from a database export rather than a real ending. Where your PDF holds the
rest, it's offered as a replacement.

**Does the abstract belong to this paper?** This is the one worth running.
Screening happens on title and abstract, so an abstract that belongs to a
different paper is a wrong include/exclude decision, and nothing downstream will
catch it. The check compares the abstract — and the title — against the item's
*own attached PDF*.

A mismatch is **reported, never repaired.** Either the abstract is wrong or the
PDF is, and the plugin cannot tell which, so it says so instead of guessing.
Those rows have no checkbox at all.

Replacing an abstract needs more than a longer version to be available: what you
have must be the *opening* of what the document prints. If it is, the fix cannot
lose anything. If it merely overlaps, that's a difference rather than a cut, and
you get told about it instead.

**What language is it in?** Zotero's `language` field is empty or wrong on most
imported items, and language is a standard PRISMA eligibility criterion — you
have to report how many studies you excluded for it. The check reads the
document and fills the field, flags a field that disagrees with its own PDF,
and reports documents that are genuinely bilingual.

That last one matters here. A francophone national report with an English
abstract on the front is routine across West Africa, so the document is
classified in chunks rather than as one blob: the body outvotes the abstract,
and the minority language is reported instead of being averaged away. A passing
quotation isn't enough — a second language has to hold a quarter of the text.

Existing values are understood before being compared, so `English`, `eng`,
`en-GB` and `français` don't read as disagreements. New values are written as
ISO 639-1 codes, which is what CSL consumes.

A disagreement between the field and the document is offered as a fix but never
pre-ticked. The correction is obvious; whether the field or the attachment is
the wrong one isn't.

Everything in *this* command is local. To compare against what the publisher
actually deposited, see below.

## Checking abstracts against the publishers 🌐

The offline check asks whether the abstract belongs to this paper. This one asks
whether it's **complete**, and whether it's the version the publisher issued.

- **Truncated** — what you have is the opening of what was deposited. Replacing
  it can't lose anything, so it's pre-ticked.
- **Missing** — filled from the record.
- **Dirty** — right wording, but your copy is storing raw markup.
- **Divergent** — overlapping, but not simply a truncation. Offered, never
  pre-ticked: the deposited copy isn't automatically the better one, and an
  abstract you corrected by hand mustn't be silently reverted.
- **Conflict** and **wrong-DOI title** — reported only.

That last one **audits the DOI fetcher**. If an item's title bears no relation
to the title registered against its DOI, the DOI is what's wrong — and the DOI
lookup can't detect that about its own output.

Sources: OpenAlex batched fifty DOIs at a time, then Europe PMC and Crossref per
item for whatever it had no abstract for. Three requests for a hundred items
rather than a hundred.

All three serve the same deposited text in different markup — JATS, `<h4>`
headings, a bare `BACKGROUND:` prefix — so everything is normalised before
comparison. Without that, every item in your library would report as divergent.
A live test checks all three still agree once cleaned.

Items that match what was deposited are counted, not listed.

## Finding missing DOIs 🌐

Worth running first, because a DOI is the input to everything else. Without one
an item can only be matched to a PDF by fuzzy title, capped at 0.90; Zotero's
own **Find Available PDF** won't even look for a file; and the retraction check
can't screen it. Fill the DOI and all three start working.

It searches Crossref by title and author, then OpenAlex where Crossref has
nothing — Crossref registers most journal DOIs, OpenAlex covers the grey
literature and preprints it doesn't.

**The rule is built around refusing.** A wrong DOI is worse than no DOI: it
propagates into your deduplication, your retraction screening and your final
reference list, and nothing downstream will ever question it. So three
signals — title, first author, year — are weighed asymmetrically:

- One that **actively disagrees rejects the candidate**, even on an identical
  title. A preprint and its published version share a title; the authors and
  year are what tell them apart.
- One that **can't be checked only downgrades** it. Not knowing the year isn't
  evidence of anything.
- Only a near-identical title with author *and* year corroborated is pre-ticked.
  Everything else is offered unticked with the matched title shown, so you can
  read it before accepting.

Relevance score is never treated as evidence. Searching Crossref for *Coverage
and determinants of modern contraceptive use in sub-Saharan Africa* returns, at
score 49.6, a paper called *Predictors of modern contraceptive use among
adolescent girls and young women in sub-Saharan Africa* — same author, same
year, same region, different paper. Scores rank candidates; they don't accept
them.

Existing DOIs are never overwritten.

## Retraction screening 🌐

A retracted paper in your included set is a serious problem, and there is no
practical way to check a hundred items by hand. This looks up every DOI against
OpenAlex — fifty per request, so 104 items is three requests.

**An item that couldn't be checked is never counted as sound.** Items with no
DOI, and DOIs OpenAlex has no record of, are listed alongside the retractions
rather than quietly dropped; a screening pass that omits them reads as a clean
bill of health. The only items not listed are the ones that came back sound,
and you're told how many there were.

![The retraction check: 176 DOIs checked, none retracted, 96 unverifiable — each
one listed with the reason it could not be
checked](docs/screenshots/retraction-check.png)

Nothing is repaired — a retraction isn't damage to be fixed. The one action
offered is tagging the item **Retracted** so it's visible and filterable in your
library; what to do about it is your call. It's a manual tag, not an automatic
one, so Zotero's "remove automatic tags" won't sweep it away. Tagging is
journalled and undoable.

Nothing is cached: retraction status changes over time, and a stale "not
retracted" is worse than three more requests.

Optionally set your **email address** in settings. OpenAlex asks for one so it
can contact heavy users, and routes requests that supply one through a faster
pool. It's sent as a query parameter; leave it blank and the check still works.

## Reports

Every run that changes something writes a CSV to `autoattach-reports/` in your
Zotero data directory, listing **every decision** — not just the ones acted on.

| `decision` | means |
| --- | --- |
| `attached` | matched and attached |
| `review` | offered below the confidence bar, and you didn't tick it |
| `declined` | high confidence, and you unticked it |
| `unmatched` | the file scored against nothing |
| `unreadable` | no text layer — scanned, needs OCR |
| `still-no-pdf` | an item that ended the run with no full text |

That last group is the one worth having. "64 of 104 items were matched" isn't a
methods section on its own; the other forty, with the reason for each, is.
Scores, margins, the evidence behind each match, and the rival title on a close
call all come across, so the file sorts and pivots without further work.

**Tools → Export Change History…** writes the whole journal to a single CSV —
every change, its previous value, and whether it's since been reversed.

Reports are UTF-8 with a byte order mark, because Excel on Windows otherwise
reads them as the system code page and mangles every accented name.

## Undo, and knowing what happened

Every run that changes something records it — attachments created, fields
written, files renamed, originals deleted — along with the **previous value** of
anything overwritten. The last 50 runs are kept in `autoattach-runs.json` in
your Zotero data directory. **Tools → AutoAttach: Undo a Run…** reverses one.

Three things make it safe to lean on:

- **Nothing is reversed where the current state isn't what the run left
  behind.** Edited an abstract yourself since? Undo leaves it alone and tells
  you why. Restoring the old value would throw away your edit, which is the
  same mistake undo exists to prevent.
- **Attachments go to the trash, not erased**, so the undo is itself
  reversible.
- **Undo is per change, not per run.** Reverse three rows now and the other
  fifty-six stay available.

A change that genuinely can't be reversed — an original file you had it delete
after storing a copy — is still listed, so you're told what can't be given back
rather than left to find out.

Turn on **provenance notes** in settings and each item touched also gets a child
note saying what was done to it and when. Off by default; a note per item is
real clutter across a hundred items, and the run journal already answers the
question. It's a child note rather than a line in `Extra` because Zotero passes
unrecognised `Extra` lines to the citation processor, where an audit trail can
end up in a formatted bibliography.

## Settings

- **Source folder**, optionally including sub-folders
- **Stored copy** (syncs, survives moving the original) or **linked file**
  (no storage quota)
- **Rename the attached PDF** using Zotero's own filename template
- **Delete the original** after storing a copy — off by default, irreversible
- **Skip items that already have a PDF** — on by default
- **Your email address** — optional, sent to OpenAlex as `mailto` by the
  retraction check
- **CSV report of every run** — on by default
- **Provenance notes** — a child note on each item saying what was changed; off
  by default
- Confidence thresholds, the minimum margin, and how many pages of each PDF to
  read

## Notes and limits

- Scanned PDFs with no text layer can't be matched on content; they fall back to
  filename similarity. Run OCR first for better results. The review dialog says
  how many files this affected.
- Zotero's PDF worker addresses documents by item ID, so a file cannot be read
  without an attachment to hang it on. One staging attachment is created per run
  and pointed at each file in turn, then erased — not one per file. Nothing
  parentless is left behind, even if the run is cancelled.
- Extracted text is cached between runs, keyed on path, modification time and
  size, so re-running is near-instant and a second command doesn't re-read the
  same files. The cache lives in your Zotero data directory as
  `autoattach-cache.json` and can be deleted at any time.
- Reading is capped at the first 3 pages by default. Raise it if your sources
  push the DOI onto page 2 or 3.
- Three commands contact the network — the abstract check against publishers,
  the DOI lookup, and the retraction check. Each carries a globe icon and an
  **Online** label in the menu, and names what it queried in the results header.
  Everything else is entirely local.

## Build from source

```bash
git clone https://github.com/adolinjonathan-bot/zotero-toolkit
cd zotero-toolkit/plugins/pdf-file-attacher
node scripts/build.mjs
```

Produces `build/autoattach-<version>.xpi` and `build/update.json`. No
dependencies.

To install a local build: Zotero → **Tools → Plugins** → gear → **Install Plugin
From File…** → pick `build/autoattach-1.5.0.xpi`. To see what it is doing, turn
on **Help → Debug Output Logging → Enable**, then **View Output**; every message
is prefixed `AutoAttach:`. Errors also land in **Tools → Developer → Error
Console**.

### Verifying the matcher

`test/verify-scoring.mjs` loads the matcher outside Zotero, with the platform
globals stubbed, and runs it over a fixture of real PDF text plus real library
metadata — optionally diffing the result against a reference plan.

```bash
node test/verify-scoring.mjs test/fixtures.sample.json test/expected.sample.json
```

`fixtures.sample.json` is synthetic — invented items and document text — and
exercises one scoring branch per entry: DOI, arXiv ID, title-in-body, filename,
and one document that should match nothing. CI runs it on every push. It is what
caught the arXiv comparison bug in 0.1.0.

You can also point the script at a fixture built from your own library, in the
same `{ candidates: [...], sigs: [...] }` shape. Those contain real document
text, so `test/fixtures.local.json` is gitignored — keep it that way.

To release: bump `version` in `manifest.json`, commit and push to `main`, then
either push a matching tag (`pdf-file-attacher-v1.5.0`) so GitHub Actions
publishes the release and refreshes `update.json`, or run
`npm run release:plugin` from the repository root to publish locally.

If you forked this, stamp your repo into the update URLs first:

```bash
node scripts/set-owner.mjs your-username/zotero-toolkit
```

## Zotero version compatibility

`manifest.json` declares `strict_min_version` 7.0 and `strict_max_version` 10.*.
Zotero enforces that range on release builds — install fails outright with
"may be incompatible with this version of Zotero" if your Zotero is outside it,
regardless of whether the code would actually work.

Zotero ships major versions quickly. When the next one lands, the range needs
widening. Because `build/update.json` carries the range too, you can usually do
that by regenerating and re-uploading `update.json` alone, without cutting a new
release — assuming the plugin is genuinely still compatible. Test on the beta
first: **betas ignore `strict_max_version`**, which is what the beta period is
for.

## Licence

MIT — see [LICENSE](../../LICENSE).
