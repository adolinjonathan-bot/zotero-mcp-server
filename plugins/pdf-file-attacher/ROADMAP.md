# AutoAttach — improvement research

Findings and proposed direction, 2026-07-31. Everything marked **verified** was
checked against the Zotero 9 source in `C:\Program Files\Zotero\app\omni.ja`,
not against the Zotero 7 docs.

---

## 0. Two live bugs found while reading the code

### 0.1 The "embedded metadata" evidence branch has never fired

`autoattach.js` does this:

```js
const rec = await Zotero.PDFWorker.getRecognizerData(att.id, true);
if (rec && typeof rec.title === "string") sig.metaTitle = rec.title.trim();
if (rec && typeof rec.doi === "string" && !sig.doi) sig.doi = this.normDOI(rec.doi);
```

**Verified:** `getRecognizerData` returns no `title` and no `doi` at the top
level. Its actual shape (from `pdfWorker/worker.js`) is:

```js
{
  metadata:   { Title, Author, Subject, Keywords, Creator, Producer, ...Custom },
  totalPages: <int>,
  pages:      [ [pageWidth, pageHeight, [[[[0,0,0,0, lines]]]]], ... ]  // 5 pages
}
```

So `rec.title` and `rec.doi` are always `undefined`. `sig.metaTitle` is always
`""`. Every match attributed to "embedded metadata" in the README's scoring
table is actually coming from first-page text or the filename. The call sits
inside a `try {} catch (e) { /* optional */ }`, which is why it has been silent.

The fix is one line each — `rec.metadata.Title`, and a scan of
`rec.metadata` for DOI-ish custom keys (publishers commonly embed
`doi`, `WPS-ARTICLEDOI`, `CrossmarkDomainExclusive`). Expect a
meaningful jump in matches on publisher PDFs, which almost all carry a
correct `Title` in `documentInfo`.

### 0.2 Every word of layout data on 5 pages is fetched and thrown away

**Verified:** inside the worker, `getRecognizerData` hardcodes `maxPages = 5`
and returns, for every word on those pages:

```
[xMin, yMin, xMax, yMax, fontSize, spaceAfter, baseline,
 rotation, underlined, bold, italic, colorIndex, fontIndex, text]
```

The plugin already pays for this on every file and discards all of it. That
data is the raw material for most of section 2 below — title detection by font
size, author-block detection, DOI prominence scoring. It also means the
separate `getFullText` call is a second worker round-trip for text the plugin
already has; dropping it roughly halves per-file worker time.

Note also that the `maxPages` preference does **not** apply to
`getRecognizerData` — it is always 5, regardless of the setting.

---

## 1. The metadata question — yes, and it is three separate capabilities

Conflating them is what makes this feature sound risky. Kept apart, only the
third one can write a wrong value.

### A. Extract identifiers from the file — offline, no network, no risk

Replace the hand-rolled `DOI_RE` / `ARXIV_RE` with Zotero's own:

```js
Zotero.Utilities.extractIdentifiers(text)
// → [{DOI}, {ISBN}, {arXiv}, {PMID}, {ADSBibcode}] in that priority order
```

**Verified** in `translate/modules/utilities/utilities.js:321`. It carries
`cleanDOI`, and `cleanISBN` with a real ISBN-10/13 check-digit validation, plus
the arXiv regex that handles both the old `math.GT/0309136` and new
`2403.01234` forms. That is five identifier types instead of two, for less code
than exists now.

Two problems with the current extraction it does *not* fix, worth handling
directly:

- **Only the first DOI is kept.** `DOI_RE` matches once. On a short paper with
  `maxPages: 3`, page 3 is often the reference list, so the first DOI found can
  belong to a *cited* work. Collect all DOIs; for *matching*, test whether any
  of them equals the candidate's DOI (strictly better than today, where one
  wrong first hit kills the 1.00 branch). For *writing* a DOI to an item, rank
  them: a `doi:`/`https://doi.org/` prefix, a position in the top third of page
  1, and a large font all raise confidence; appearing after the string
  "References" kills it.
- **Greedy tail.** `[10.\d{4,9}\/[^\s"'<>]+]` runs to the next whitespace.
  PDF text extraction frequently glues the next word on. `normDOI` strips
  trailing punctuation but not glued letters. Zotero's `cleanDOI` is better
  tested here.

### B. Resolve an identifier to full metadata — network, but authoritative

Zotero already ships the whole pipeline. **Verified** in
`recognizeDocument.js:455`:

```js
let translate = new Zotero.Translate.Search();
translate.setIdentifier({ DOI: doi });          // or { arXiv }, { PMID }, { ISBN }
translate.setTranslator(await translate.getTranslators());
let item = await translate.translate({ libraryID, saveAttachments: false });
```

This is exactly what **Add Item by Identifier** does. It returns a complete
Zotero item — journal, volume, issue, pages, ISSN, abstract, full creator list,
publisher, language — in Zotero's own schema, respecting his installed
translators and proxy settings. No API key, no HTTP code to maintain, no
schema-mapping bugs. For an identifier we already hold, **this should be the
only path used.**

For ISBN the shape differs slightly (`setSearch({itemType:'book', ISBN})`,
`libraryID: false`, then `fromJSON`) — also in `recognizeDocument.js:484`.

### C. Find the identifier when the PDF states none — SHIPPED in 0.9.0

This is where external APIs earn their place. Verified live against both:

| Source | Best for | Notes |
| --- | --- | --- |
| **Crossref** `query.bibliographic` | DOIs of journal articles | Returns a `score` — confirmed in the 42–46 range for good hits on a real query, **but it is a Lucene relevance score, not a probability.** It is unbounded and the top hit is returned even for nonsense input. Never trust it alone. |
| **OpenAlex** | Everything else, and bulk | One record gives DOI + PMID + MAG ids + OA status + `best_oa_location.pdf_url` + `content_urls.pdf` + citation counts. **Verified:** `filter=doi:a\|b\|c` batches up to 50 per request, so 84 items is 2 calls. 100k/day, 10/s, polite pool via `mailto=`. Best coverage of grey literature and preprints. |
| **PubMed E-utilities** | His domain specifically | `esearch` on a title is very reliable for health research, and PMC gives free full text where the publisher does not. |
| **DataCite** | Reports, theses, datasets | Carries DOIs Crossref does not — relevant for the national-strategy documents in his corpus. |
| **Semantic Scholar** | Abstracts, TLDRs, `paper/search/match` | Rate-limited without a key; treat as optional. |

**The acceptance rule matters more than the source.** A reverse lookup should
be accepted only when *all* of:

- normalised title similarity ≥ 0.95 against the item's title, **and**
- first-author surname present in the returned author list, **and**
- year within ±1 of the item's year (publication vs. online-first drift)

Anything short of that goes to review, unticked, with both titles shown
side by side. A silently wrong DOI in a systematic review is materially worse
than a blank field — it propagates into the PRISMA flow, the dedup, and the
final reference list.

**As built, the rule is asymmetric, which this section did not say and should
have.** Requiring all three signals conflates two different situations: a
signal that disagrees, and a signal that is not there. An item with no recorded
year cannot corroborate on year, but that is not evidence against the
candidate — whereas a year four out is. So a contradiction rejects outright,
even on an identical title, while a missing signal only downgrades to
offered-unticked. Treating them the same would have discarded every match on
the items with the thinnest metadata, which are precisely the ones that most
need a DOI.

The worked example is real, and worth keeping because it is the whole argument
for not trusting `score`. Crossref, queried for *Coverage and determinants of
modern contraceptive use in sub-Saharan Africa* with author Ahinkorah, returns
at score 49.6:

> Predictors of modern contraceptive use among adolescent girls and young women
> in sub-Saharan Africa

Same author, same year, same region, top hit — different paper. A live test
pins that the whole top-five is declined rather than the least-bad one taken.

### D. Downloading missing PDFs — **not building this.** Zotero already wins.

An earlier draft of this document proposed a bulk "fetch missing PDFs" feature.
Reading `attachments.js` properly kills that idea, and it should stay killed.

- **Bulk already works.** `addAvailableFiles(items, options)` takes an array
  (`attachments.js:1797`). Selecting 60 items and hitting *Find Available PDF*
  is already the bulk operation, with its own queue and progress UI.
- **The custom-resolver pref is a full mini-DSL, not a URL template.**
  `extensions.zotero.findPDFs.resolvers` accepts `{name, method, url, mode,
  selector, attribute, index, mappings}` and — verified at `attachments.js:1411`
  — supports `mode: "json"` with a **jspath** selector and `mappings` for
  `url`/`pageURL`. So even the OpenAlex angle is a *config string*, not code:

  ```json
  {
    "name": "OpenAlex",
    "method": "GET",
    "url": "https://api.openalex.org/works/doi:{doi}?mailto=YOUR_EMAIL",
    "mode": "json",
    "selector": ".best_oa_location.pdf_url"
  }
  ```

  Though the honest note is that this buys almost nothing: OpenAlex sources its
  OA locations from Unpaywall, and Zotero's `oa` method already queries
  Unpaywall via `Zotero.Utilities.Internal.getOpenAccessPDFURLs(doi)`. Verified
  on a live record — `best_oa_location.pdf_url` and `open_access.oa_url` were
  the same BioMed Central URL. Adding it is duplicate coverage.

**The one real gap is not a download gap.** Verified in `getFileResolvers`
(`attachments.js:1266`): the `doi`, `oa`, and `custom` methods all require
`item.getField('DOI')`, and custom resolvers are *rejected at parse time*
unless their URL contains `{doi}` (line 1365). Only the `url` method works
without one. So for an item with no DOI and no URL, **Find Available PDF builds
an empty resolver list and does nothing at all** — silently.

That reframes §1B and §1C entirely. The value of enrichment is not that it
feeds a downloader we build; it is that **filling in the DOI makes Zotero's own
downloader start working on items where it currently no-ops.** Enrichment is
the missing input to a feature that already exists and is already better than
anything worth writing here.

Naming trap if any of this is touched later: it is `getFileResolvers` in
Zotero 9; `getPDFResolvers` still resolves but logs a deprecation warning
(`attachments.js:1468`). The manifest claims `strict_min_version: 7.0`, so
feature-detect rather than assume.

### E. Verify: are the titles and abstracts right and complete? — SHIPPED

Offline half in 0.4.0, authority half in 1.0.0. Two corrections the plan needed,
both found by building it:

- **Source order.** This section put Europe PMC first on coverage grounds. That
  was written before batching was considered — OpenAlex takes fifty DOIs per
  request, which is three requests for a hundred items rather than a hundred,
  and all three sources carry the same deposited text. OpenAlex batched first,
  the others per item for the gaps.
- **The prefix test cannot require position zero.** The publisher's copy usually
  opens with a section label — `Background:` — that the database export the item
  came from stripped, so the item's first words begin a little way into the
  deposited text. Strict `startsWith` rejected exactly the ordinary truncation
  the test exists to catch and reported it as a rewrite instead. The item's
  opening must appear within the first ~80 characters, not at the start.

The claim that all three renderings collapse to the same text after cleaning is
now pinned by a live test: OpenAlex/Crossref, OpenAlex/Europe PMC and
Crossref/Europe PMC all agree at similarity 1.000.



Requested 2026-07-31. This is a genuinely good fit, because **it is not a new
network call** — the lookup in §1B/§1C already returns title, abstract and
retraction status for a DOI. Verification is extra fields off a request already
being made. Enrich and Verify are one pass, not two.

#### The check has two halves, and the offline one matters most

**Local check — no network, and it catches the dangerous failure.** The plugin
already extracts page-1 text from every PDF. An item's stored abstract should
overlap heavily with its own attached PDF's first page. If it does not, either
the abstract belongs to a different paper or the wrong PDF is attached. That is
the error that actually damages a systematic review — PRISMA screening happens
on title and abstract, so a wrong abstract is a wrong include/exclude decision,
and nothing downstream will ever catch it. This check costs one Dice comparison
against text already in memory.

**Authority check — online.** Compare against Crossref / Europe PMC / OpenAlex
by DOI. Catches truncation, boilerplate, and missing abstracts.

#### Normalisation is the whole problem. Verified.

The same paper, three sources, three completely different renderings of
identical content — all fetched live:

| Source | Raw `abstract` value begins |
| --- | --- |
| Crossref | `<jats:title>Abstract</jats:title><jats:sec><jats:title>Background</jats:title><jats:p>The use of modern contraceptives (MC)…` |
| Europe PMC | `<h4>Background</h4>The use of modern contraceptives (MC)…` |
| OpenAlex | `BACKGROUND: The use of modern contraceptives (MC)…` |

A naive string comparison flags **every item in the library** as divergent.
Comparison has to run on normalised content-word token sets — which
`norm()` + `tokens()` + `dice()` already do. Before comparing, strip:

- JATS (`<jats:p>`, `<jats:sec>`, `<jats:title>`) and HTML (`<h4>`, `<p>`)
- structured-abstract labels, normalised to a common form
  (`BACKGROUND:` / `<h4>Background</h4>` / `<jats:title>Background</jats:title>`)
- a leading bare `Abstract` heading
- trailing boilerplate — `© 2023 Elsevier Ltd. All rights reserved.`,
  `This article is protected by copyright…`, `Publisher's Note:`,
  `Competing interests:`, `Crown Copyright ©…`
- PDF-extraction damage — soft hyphens and line-break hyphenation
  (`preg-nancy` → `pregnancy`), ligatures (`ﬁ` → `fi`), non-breaking spaces,
  mojibake

Note OpenAlex returns `abstract_inverted_index` (word → array of positions),
not plain text — **verified**, e.g. `"The" → [1, 145, 171, 324]`. It
reconstructs by sorting words into position order; trivial, but it is a step
that has to exist.

#### Verdict model — reuses the existing plan/review architecture unchanged

*(Against an authority, the similarity below is Dice — two abstracts of
comparable length. Against the item's **own PDF** it must be containment
instead; see the v0.4.5 note in §6 for why Dice fails badly there.)*

| Verdict | Test | Default |
| --- | --- | --- |
| **OK** | Dice ≥ 0.95 vs authority, ends on terminal punctuation | — |
| **MISSING** | no abstract on the item | fill, ticked |
| **TRUNCATED** | normalised item text is a **prefix** of the authority's, or ends mid-sentence and authority is longer | replace, ticked |
| **DIRTY** | boilerplate/markup/mojibake present, content otherwise matches | clean, ticked |
| **DIVERGENT** | Dice 0.30–0.95 — different rendering or edition | review, **unticked**, show diff |
| **CONFLICT** | Dice < 0.30 vs authority **or** vs its own PDF | flag only, never auto, red |
| **UNVERIFIABLE** | no DOI, no PDF, no source | flag |

**The safe-fix rule is the prefix test.** If the item's normalised abstract is
a strict prefix of the authority's, it is unambiguously a truncation and
replacing it cannot lose information — tick it. If it overlaps heavily but is
*not* a prefix, it is a rendering or edition difference and a human has to
look. That single distinction is what separates a safe bulk fix from a
destructive one.

Truncation is also detectable without any authority at all: ends with `…`,
`...`, `[...]`, `(truncated)`; ends mid-word; ends without terminal
punctuation; or has a suspiciously round length (exactly 250 / 500 / 1000 /
2000 characters is a hard cut from a database export, not a real abstract).

#### Titles, same pass

Cheaper and higher-value, since a wrong title poisons everything downstream.
Same verdict model, plus the specific damage titles take: a trailing period,
ALL CAPS from certain exports, a subtitle silently dropped after the colon,
unescaped HTML entities (`&amp;`, `&lt;`), and truncation. A title that
disagrees with *both* the authority and its own PDF is the same CONFLICT
signal and should be surfaced identically.

#### The thing worth more than the abstracts: retraction screening — SHIPPED in 0.7.0

Built as its own command rather than as part of Verify, per §2. The design point
that mattered most did not come from this section at all: **an item that could
not be checked must never be counted as sound.** Items with no DOI, and DOIs
OpenAlex has no record of, are reported alongside the retractions — a screening
pass that drops them reads as a clean bill of health, which is the one failure
mode here that would actively mislead a reviewer. That property is what the
test suite pins.

Two smaller decisions: nothing is cached, because a stale "not retracted" is
worse than three more requests; and the `Retracted` tag is a manual one, since
Zotero's tag cleanup sweeps automatic tags away wholesale.



`is_retracted` is a single boolean on the OpenAlex record — the same record
already being fetched, and batchable 50 DOIs at a time. **Verified** against a
known case:

```
GET api.openalex.org/works/doi:10.1016/S0140-6736(97)11096-0
→ title: "Ileal-lymphoid-nodular hyperplasia, non-specific colitis, and
          pervasive developmental disorder in children"
  is_retracted: true
```

A retracted paper sitting in an included set is a serious problem for a
systematic review, and there is currently no practical way to check 104 items
by hand. This costs one extra field on a call already being made, and it is
plausibly the highest-value thing in this entire document. Crossref's
`relation` / `update-to` is the corroborating signal — Retraction Watch data
flows through the Crossref API — but OpenAlex's boolean is the simplest path
and should be the default.

#### Source priority for this corpus

1. **Europe PMC** — best for reproductive and public health specifically.
   `…/webservices/rest/search?query=DOI:{doi}&resultType=core&format=json`
   → `abstractText`. **Verified.** Free, no key, structured abstracts intact,
   and it covers material PubMed alone does not.
2. **Crossref** — publisher-deposited, so authoritative where present; JATS.
3. **OpenAlex** — widest coverage including grey literature, plus
   `is_retracted`, plus batching.

Disagreement between sources is information, not noise: if Crossref and Europe
PMC agree and the item differs from both, confidence is high. If the two
sources disagree with each other, do not auto-fix.

#### Two constraints

- **Never silently replace a non-empty abstract.** Same rule as §4.1, and it
  matters more here: an abstract he has hand-corrected must not be overwritten
  by a publisher's boilerplate-laden version. Show both, require the tick.
- **Copyright.** Crossref and Europe PMC abstracts are publisher-deposited for
  redistribution, and storing them in a personal reference manager is exactly
  what Zotero's own translators already do. Not a blocker — worth one line in
  the README rather than silence.

---

## 2. Architecture: separate commands, one shared review dialog

**Decided 2026-07-31. This supersedes the "one reconciliation pass" proposal
that an earlier draft of this document argued for.** Each capability is its own
menu command, run individually, and each ends in the same review dialog with
nothing written until the user confirms.

| Command | Network | Icon |
| --- | --- | --- |
| Find PDFs for Selected Items… | no | `icon-offline.svg` |
| Rename Attached PDFs | no | `icon-offline.svg` |
| Fetch DOIs & Metadata… | **yes** | `icon-online.svg` |
| Check Titles & Abstracts… | **yes** (offline mode available) | `icon-online.svg` |
| Check for Retractions… | **yes** | `icon-online.svg` |

### Why this is the right call

- Every command is independently testable, and a failure in one cannot poison
  another. The current `verify-scoring.mjs` pattern extends to each in turn.
- No surprise network traffic. A user who never runs an online command never
  makes a request, and that is visible in the menu rather than buried in prefs.
- It matches how the plugin already works, so there is no migration.
- The review-then-confirm contract is identical everywhere, so the dialog is
  learned once.

### What it costs, and the fix

The one real loss is the enrich → match ordering benefit from §2's earlier
draft: filling DOIs first makes the matcher's 1.00 branch fire far more often.
That is recoverable without merging anything — **each dialog ends by naming the
next useful command.** After a DOI fetch: *"41 items gained a DOI. Re-run Find
PDFs to match them by identifier."* Sequencing becomes a suggestion the user
accepts rather than a pipeline they cannot see into.

The other cost is repeated PDF reading — the attacher and the abstract checker
both want page-1 text. Fix it with a **signature cache** keyed on
`path + mtime + size`, persisted between runs, holding the extracted text,
identifiers and recognizer metadata. Separate commands then become genuinely
cheap: the first one that touches a file pays, the rest read from cache. This
also makes re-running any command after a small change nearly instant, which
matters more than the saving itself — it is what makes the tools feel safe to
run repeatedly.

### The shared dialog

`results.xhtml` generalises rather than being copied. It already carries
everything needed: a summary line, a scrollable list of scored rows with
evidence, select-all/none/high-confidence, a live count, and a primary button
whose caption reflects the selection. What changes per command:

- the **primary button caption** — Attach / Rename / Write / Fix
- the **column headers** — file→item, or item→proposed value
- the **verdict vocabulary** — the §1E table for the checkers, scores for the
  matcher

`fallbackReview()` stays as-is for every command; the blank-dialog failure it
guards against is not specific to matching.

### Network disclosure — implemented

Three assets, all committed:

- `icon-online.svg` — grey document body with a blue **globe** badge, sized and
  placed exactly like the green check in the old `menu-icon.svg` so the family
  reads as one tool. Deliberately, the badge encodes *network use* rather than
  *which command* — at 16px there is room for one badge, and which command it is comes
  from the label. Fixed hex colours, not `currentColor` and not system colours:
  XUL loads these through the `image` attribute, where nothing is inherited and
  an unresolved system colour renders black.
- `icon-offline.svg` — same body, neutral slate dot. Not a crossed-out globe:
  staying local is the unremarkable default and should look calm, so the online
  icons stand out by contrast rather than by shouting.
- `globe.svg` + `#aa-online` in `results.css` — the "Online" pill in the dialog
  header, shown only on runs that actually made requests, naming the sources
  and the request count. The pill is CSS so it follows light/dark; the SVG is
  just the glyph.

Two halves of one disclosure: the **icon warns before** a run, the **pill
reports after** it. The pill's absence is meaningful — an offline command never
sets `args.network`, so it never appears.

Worth adding alongside, since it costs nothing: set `acceltext="Online"` on the
network menuitems. That renders as native right-aligned grey text in the menu,
which is unambiguous for anyone who does not parse a 6px glyph and is picked up
by screen readers, where an `image` attribute is not.

---

### The order the commands want to be run in

Separate commands do not mean order stops mattering — it means the order is
*advice* rather than a hidden pipeline. Each dialog's closing line should point
at the next step:

```
1. Fetch DOIs & Metadata…      → fills identifiers            [online]
       ↓  "41 items gained a DOI. Re-run Find PDFs to match them by identifier."
2. Find PDFs for Selected…     → now matches at 1.00, not 0.90 fuzzy
       ↓  "57 attached. Check their titles and abstracts?"
3. Check Titles & Abstracts…   → offline half free, authority half [online]
4. Check for Retractions…      → one boolean per DOI          [online]
       ↓  "12 items still have no PDF but now have a DOI —
           select them and use Zotero's Find Available PDF."
```

The reason step 1 comes first is worth stating plainly, because it is the
strongest argument for building the DOI fetcher at all: **an item with no DOI
can only ever be matched by fuzzy title, capped at 0.90 and prone to error.**
Give it a DOI and the matcher hits it at 1.00 on an exact identifier. The same
DOI then unblocks Zotero's own Find Available PDF, which does nothing at all on
a DOI-less item (§1D). One command improves the two either side of it.

---

## 3. Accuracy improvements to the existing matcher

Ordered by benefit-to-effort.

**3.1 Font-size title detection — DROPPED. Replaced by two lines in `norm()`,
shipped in 0.8.0.**

This was written before §0.1 was found. At the time `sig.metaTitle` was always
empty, so the only title candidates were `headerTitle()`'s line heuristic and
the filename, which made replacing that heuristic look important. Fixing §0.1
ate most of its value: publisher PDFs almost all carry a correct `Title` in
`documentInfo`, and that now populates. What remained was a narrow slice — no
DOI, no embedded title, and the item's title not appearing verbatim in the
extracted text.

Most of that slice had a cheaper cause than a bad heuristic. The 0.92
"full title found in PDF text" branch needs an exact normalised substring, and
`norm()` turned a hyphenated line break — `contra-\nception` — into
`contra ception`, which no longer contains `contraception`. So a title the
document plainly *did* contain was missed, and the run fell through to fuzzy
matching on the filename. Rejoining split words inside `norm()` recovers those
documents for two lines and no layout parser.

`headerTitle()` stays as it is. It is the third-choice candidate behind
embedded metadata and the full-title branch, and improving a third choice is
not where the remaining accuracy is.

**3.2 Show the runner-up margin.** A 0.86 whose next-best is 0.85 is a
completely different proposition from a 0.86 whose next-best is 0.30, and the
dialog currently cannot tell them apart. Carry `margin = best - secondBest` per
file, show it, and sort the review band by *ascending* margin so the genuinely
ambiguous rows come first. Cheapest possible accuracy win, and precisely the
failure mode a systematic review hits — same authors, same cohort, adjacent
papers.

**3.3 Replace greedy assignment with optimal.** `buildPlan` sorts pairs by
score and takes greedily, which is a ½-approximation to maximum-weight
bipartite matching. Concretely: file A scores 0.90→X and 0.89→Y; file B scores
0.88→X and nothing else. Greedy takes A→X and strands B. Optimal takes A→Y +
B→X. At this corpus size the Hungarian algorithm is instant; even a
swap-improvement pass over the greedy result recovers most of the gap.

**3.4 Show the evidence.** Store the ±120 characters around the matched DOI or
title occurrence and show it in the row. Trust in the review dialog is what
determines whether he actually reads the 55–82 band or just clicks
"High confidence only".

**3.5 Handle the no-text-layer case properly.** `sig.error = "no extractable
text (scanned image? needs OCR)"` is currently a dead end, and scanned
ministry/strategy documents are exactly the part of his corpus that hits it.
Collect them into a "needs OCR" section of the dialog with a button to copy the
file list, or to run `ocrmypdf` if it is on PATH.

**3.6 Detect conflicts, never resolve them silently.** If the PDF's DOI and the
item's DOI are both present and differ, that is either the wrong file or wrong
item metadata. It must surface as a flag, not be quietly outscored by a title
match.

**3.7 Blocking, before the corpus grows.** Scoring is O(files × items) with
bigram similarity over normalised full text. 170 × 84 is fine; 1000 × 1000 is
a million comparisons and will not be. Build an inverted index on rare title
tokens and only run the expensive comparison for candidates sharing at least
one. Not urgent — but cheap to do now and awkward to retrofit.

---

## 4. Safety and workflow

**4.1 Fill blanks only, by default.** Never overwrite a non-empty field without
showing the old and new value side by side and requiring a tick.

**4.2 Record provenance. SHIPPED in 0.5.0.** A run journal is always written;
per-item child notes are optional and off by default.

Not `Extra`, which this document originally offered as the alternative — Zotero
parses `Extra` and hands every line it does not recognise to the citation
processor as the CSL `note` variable, where an audit trail can surface in a
formatted bibliography. A child note has no such path into the output.

**4.3 Undo. SHIPPED in 0.5.0**, together with §4.2. Two things the plan did not
anticipate, both found by testing:

- **Undo has to be per action, not per run.** A run partly reversed must keep
  the rest available, and an action already reversed must never be reversed
  twice. Marking a whole run "undone" strands everything in it that the user
  chose not to reverse.
- **"Cannot be undone" and "not yet undone" are different states.** An original
  file deleted after a stored copy was made can never be given back. Without a
  flag saying so, that run sits in the undo picker for ever offering nothing.

**4.4 Export the run. SHIPPED in 0.6.0.** One CSV per run of every decision,
plus a whole-journal export.

The plan understated the scope by treating this as a dump of the journal. The
journal only knows what *changed*; the PRISMA-relevant rows are the ones where
nothing did — offered and declined, matched nothing, unreadable, still no PDF.
Those exist only in the plan, so each command reports its own rather than a
generic exporter reading the journal.

Two things the plan did not mention and which are not optional:

- a **UTF-8 BOM**, or Excel on Windows reads the file as the system code page
  and mangles every accented author name;
- an apostrophe before any field starting `=`, `+`, `-` or `@`. Spreadsheets
  evaluate those as formulas, and a subtitle beginning with a dash is routine.
  Without it the report is a formula-injection vector into whatever opens it.

**4.5 Cache network lookups.** A local JSON of DOI → metadata means re-running
the pass costs nothing and keeps him comfortably inside every rate limit.

**4.6 Say what the network commands send.** Largely settled by §2: running an
online command *is* the opt-in, the globe icon states it before the run and the
header pill states it after. What remains is naming the payload honestly — the
reverse lookup transmits **titles**, not just identifiers, and the pill's
tooltip should say so rather than only listing hostnames.

---

## 5. One structural risk worth fixing

`readPdf` calls `Zotero.Attachments.linkFromFile` for **every** file, then
erases it. 170 files is 340 database transactions and 170 item creations.
`eraseTx({skipDeleteLog: true})` correctly keeps the *deletion* out of sync —
but if sync happens to run mid-scan, the *creations* have already gone up, and
the server keeps orphans that the skipped delete log will never clean up.

**Verified:** `PDFWorker` has no path-based entry point — every method
(`getFullText`, `getRecognizerData`, …) takes an `itemID`, so staging is
genuinely necessary. But it should be possible to create **one** staging
attachment and repoint its `attachmentPath` between reads, since the worker
resolves the path at call time. That takes 170 item creations down to 1. Worth
prototyping early; it is a small change that gets harder once more code depends
on `sig._att`.

---

## 6. Suggested sequencing

Every version below ends its run in the shared review dialog (§2). No command
writes anything without a confirmed selection, including the ones that only
change metadata.

**v0.3 — correctness, no new surface area.** Fix `rec.metadata.Title` and the
recognizer DOI (§0.1). Swap in `extractIdentifiers` (§1A). Collect all DOIs
rather than the first. Add the runner-up margin to the dialog (§3.2). Single
staging attachment (§5). Nothing here needs the network, and every item is
either a bug fix or strictly more evidence.

**v0.3.5 — split the commands.** Generalise `results.xhtml` into the shared
dialog, add the signature cache, ship the online/offline icons and the header
pill (§2). No new capability — this is the scaffolding every version below
hangs off, and doing it before there are four commands to migrate is much
cheaper than after.

**v0.4 — metadata, read-only first.** Font-size title detection (§3.1).
Identifier → metadata via `Zotero.Translate.Search` (§1B). "Enrich" rows in the
dialog, fill-blanks-only, with provenance (§4.1, §4.2). Undo and CSV export
(§4.3, §4.4).

**v0.4.5 — Verify, offline half only. SHIPPED as 0.4.0.** Abstract and title
checked against the item's own attached PDF, plus the no-authority truncation
tests (§1E). Shipped ahead of the rest of v0.4 because it needs neither the
network nor the layout work.

One correction the implementation forced, worth recording because §1E had it
wrong: the comparison is **containment, not Dice.** Dice divides by the combined
size of both sides, so an eight-word title measured against several hundred
words of page text scores about 0.04 even when every word is present — the
document's own length drowns the signal, and used as a conflict test it condemns
nearly every correctly filed item. The question is one-directional — *is this
field's content in that document* — so the denominator is the field alone.
§1E's "Dice ≥ 0.95 / 0.30–0.95 / < 0.30" bands are only meaningful for
comparing two abstracts against each other, which is what the authority half
does; the against-its-own-PDF check needs coverage.

**v0.5 — the network reach.** Reverse lookup via Crossref/OpenAlex/PubMed under
the three-way acceptance rule (§1C), strictly opt-in. Verify's authority half
and the retraction flag come along on the same call (§1E). No downloader — see §1D.
At most, the end-of-run summary says *"N items now have a DOI that didn't
before; select them and run Find Available PDF"*, or offers a button that calls
Zotero's own `addAvailableFiles()` on exactly that set. That is a shortcut, not
a feature, and it should be written as one.

**v0.6 — scale and edges.** Optimal assignment (§3.3), blocking (§3.7), OCR
handling (§3.5), conflict flags (§3.6).

---

## 7. Language identification — SHIPPED in 0.8.0

Not in the original document at all; raised as a better use of the effort §3.1
was going to absorb, and it was the right call.

The case for it is specific rather than general. **Language is a standard PRISMA
eligibility criterion**, and the flow diagram needs the count excluded for it —
a number that cannot currently be got out of the library, because Zotero's
`language` field is empty or wrong on most imported items. This corpus is
anglophone and francophone at once, and the francophone material is
disproportionately the DOI-less grey literature where every other check here is
weakest. It also catches a wrong PDF from a second direction: an item recorded
as English whose document reads as French is either bad metadata or the wrong
file attached.

Three design points worth keeping:

- **Chunk, then take the dominant language — do not classify the whole text at
  once.** A francophone national report with an English abstract on the front is
  routine across West Africa. Classifying chunks and weighting by length means
  the body outvotes the abstract without either having to be located, and the
  minority surfaces as a `mixed` flag instead of being averaged away.
- **Accents are signal, so `norm()` is the wrong tool here.** Everywhere else in
  the plugin accents are stripped; ç, ã and ñ are among the strongest features
  available and this module keeps them.
- **The PDF catalog's `/Lang` is a hint, not an answer.** It arrives free with
  the recognizer payload, but Word writes the authoring machine's locale, so a
  French report typed on an English install claims `en-US`. It corroborates a
  text classification and never replaces one.

A disagreement between the field and the document is offered as a fix but never
pre-ticked — the correction is obvious, which side is wrong is not.

---

## Sources

- Zotero 9 source, `C:\Program Files\Zotero\app\omni.ja` — `recognizeDocument.js`,
  `attachments.js`, `pdfWorker/worker.js`, `translate/modules/utilities/utilities.js`
- [Crossref REST API](https://api.crossref.org/works) — `query.bibliographic`, `score`
- [OpenAlex API](https://api.openalex.org/works) — batched `filter=doi:`, `best_oa_location`, `content_urls`
- [OpenAlex rate limits and authentication](https://docsold.openalex.org/how-to-use-the-api/rate-limits-and-authentication)
- [Crossref access and authentication](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication)
