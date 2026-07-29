# AutoAttach

A Zotero plugin that attaches downloaded PDFs to the items you already have —
by matching **what is inside the file**, not what it happens to be named.

Requires Zotero 7 or later; developed and tested against Zotero 9.

Existing tools compare your filename to the item title. That fails on
`1-s2.0-S0140673623.pdf`, on `download (3).pdf`, and on any title you had to
edit because Windows rejects `:` `?` `/` `*` `"` `<` `>` `|` in filenames.
AutoAttach opens each PDF and reads the DOI, arXiv ID, embedded document
metadata, and first-page text.

On a 104-item systematic-review corpus with 169 downloaded PDFs, filename
matching would have found 7. AutoAttach found 64 of the 65 items missing full
text — 17 by DOI, 40 by locating the item's title in the document body, 7 by
filename.

## Install

1. Download `autoattach-x.y.z.xpi` from
   [Releases](https://github.com/OWNER/zotero-autoattach/releases/latest)
   (right-click → *Save link as*; don't let the browser open it).
2. Zotero → **Tools → Plugins** → gear icon → **Install Plugin From File…**
3. Pick the `.xpi`. No restart needed.

Updates arrive automatically through Zotero's plugin updater.

## Use

Set your downloads folder once in **Edit → Settings → AutoAttach**, then:

| Where | Command | Does |
| --- | --- | --- |
| Right-click items | **AutoAttach: Find PDFs for Selected Items…** | matches the selection |
| Right-click items | **AutoAttach: Rename Attached PDFs** | renames existing attachments to your template |
| Tools menu | **AutoAttach…** | matches the whole selected collection, or the library |

You get a review dialog listing every proposed match with its score and the
evidence behind it. High-confidence rows are pre-ticked; nothing is written
until you press **Attach**.

## How matching works

Every file/item pair is scored, then assignment runs best-first so no file and
no item is ever used twice.

| Evidence | Score |
| --- | --- |
| DOI in the PDF text equals the item's DOI | 1.00 |
| arXiv ID matches the item's URL or Extra field | 0.95 |
| The item's DOI appears anywhere in the PDF text | 0.93 |
| The item's full title appears in the document body | 0.92 |
| Title similarity — embedded metadata, then page text, then filename | ≤ 0.90 |
| *plus* publication year found on page 1 | +0.04 |
| *plus* first author's surname found on page 1 | +0.05 |

Titles are reduced to lowercase alphanumerics before comparison, so stripped
punctuation costs nothing.

Defaults: **≥ 82%** is pre-ticked, **55–82%** is shown unticked for you to judge,
below that is not offered. Both thresholds are configurable.

The review band is deliberately generous. Borderline pairs — a national strategy
document whose cover title differs from its catalogue title, say — are cheap to
glance at and expensive to miss, and nothing in that band is ever attached
without you ticking it.

## Settings

- **Source folder**, optionally including sub-folders
- **Stored copy** (syncs, survives moving the original) or **linked file**
  (no storage quota)
- **Rename the attached PDF** using Zotero's own filename template
- **Delete the original** after storing a copy — off by default, irreversible
- **Skip items that already have a PDF** — on by default
- Confidence thresholds, and how many pages of each PDF to read

## Notes and limits

- Scanned PDFs with no text layer can't be matched on content; they fall back to
  filename similarity. Run OCR first for better results.
- Zotero's PDF worker addresses documents by item ID, so each file is briefly
  staged as a linked attachment while its text is read, then either re-parented
  onto its match or erased. Nothing parentless is left behind, even if the run
  is cancelled.
- Reading is capped at the first 3 pages by default. Raise it if your sources
  push the DOI onto page 2 or 3.

## Build from source

```bash
git clone https://github.com/OWNER/zotero-autoattach
cd zotero-autoattach
node scripts/build.mjs
```

Produces `build/autoattach-<version>.xpi` and `build/update.json`. No
dependencies.

To install a local build: Zotero → **Tools → Plugins** → gear → **Install Plugin
From File…** → pick `build/autoattach-0.1.0.xpi`. To see what it is doing, turn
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

To release: bump `version` in `manifest.json`, then push a matching tag
(`v0.1.0`). CI builds the XPI, publishes the release, and refreshes the
auto-update manifest.

If you forked this, stamp your repo into the update URLs first:

```bash
node scripts/set-owner.mjs your-username/zotero-autoattach
```

## Zotero version compatibility

`manifest.json` declares `strict_min_version` 7.0 and `strict_max_version` 9.*.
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

MIT — see [LICENSE](LICENSE).
