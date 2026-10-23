---
name: document-analysis
description: Structured data extraction and synthesis from papers in a Zotero library — reading full text in chunks, building PICO/methodology extraction tables with verbatim source quotes, and flagging un-indexed scans.
---

# Document Analysis Skill

Use this skill when extracting structured study characteristics, PICO elements, empirical findings, or methodological quality indicators from papers stored in a Zotero library via `zotero-mcp-server`.

## Core Principles

1. **Read the full text, not just the abstract.** Abstracts routinely omit sample sizes, subgroup results, and methodological limitations. Always use `zotero_get_item_fulltext` when extracting study data.
2. **Paginate through the entire paper.** `zotero_get_item_fulltext` returns chunks (default 25,000 characters) and reports `returnedTo` / `totalCharacters`. Continue calling with `start_at` until you have covered the Methods, Results, and Discussion sections.
3. **Never infer or fabricate missing values.** If a paper does not state a field (e.g. attrition rate, confidence interval, funding source), record `"not reported"` explicitly.
4. **Quote verbatim for every extracted number.** Alongside any quantitative figure (sample size, effect size, p-value, prevalence), include the exact sentence from the paper so the reviewer can verify it immediately.
5. **Surface un-indexed or scanned PDFs plainly.** If `zotero_get_item_fulltext` reports no attachment or an empty index (an un-OCR'd scan), list the item separately as requiring OCR or manual extraction rather than silently falling back to the abstract.

---

## Extraction Workflow

### 1. Define the Extraction Schema

Before reading papers, confirm the target columns with the user. Common templates:
- **Intervention / Clinical (PICO):** `Author (Year) | Country/Setting | Study Design | Population & Sample Size (N) | Intervention | Comparator | Primary Outcomes & Effect Sizes | Limitations`
- **Scoping / Policy Review (PCC):** `Author (Year) | Document Type | Jurisdiction/Region | Target Population | Core Concept/Policy Mechanism | Key Findings | Recommendations`
- **Methodological / ML Review:** `Author (Year) | Task/Domain | Dataset(s) | Model/Architecture | Evaluation Metrics | Baseline Comparison | Code/Data Availability`

### 2. Resolve the Study Set

1. Locate the target items using `zotero_get_collection_items` or `zotero_search_items` (e.g. `tag="SCREENING:Included"`, `item_type="-attachment"`).
2. Fetch complete bibliographic metadata in one call with `zotero_get_items` (up to 50 keys per request).

### 3. Extract Study-by-Study

For each item:
1. Call `zotero_get_item_fulltext(item_key=..., max_characters=25000, start_at=0)`.
2. If `returnedTo < totalCharacters` and target fields are not yet found (or reside in Results/Tables later in the text), call `zotero_get_item_fulltext` with `start_at=returnedTo`.
3. Extract each requested field:
   - Keep cell values concise for the summary table.
   - Record the supporting verbatim quote and section/page context in an audit list below the table.
4. Optionally, if the user wants the extraction persisted inside Zotero, save a structured HTML child note on the item via `zotero_create_note` and tag the item `EXTRACTED`.

### 4. Output Format

Always deliver:
1. **Summary Extraction Table** (Markdown table with one row per study and a column for `Zotero Key`).
2. **Verification Quotes** (Bullet list per `Zotero Key` quoting the exact source sentence for each number or primary claim).
3. **Coverage Report** (Count of studies extracted from full text vs. studies missing an indexed PDF that need OCR or manual review).
