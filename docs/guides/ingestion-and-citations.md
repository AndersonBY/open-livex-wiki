# Document Ingestion, Tracing & Citation Grounding

[← Back to README](../../README.md) · [简体中文首页](../../README_ZH.md)

Beyond source-code repositories, `open-livex-wiki` ingests heterogeneous document corpora (Markdown, plain text, DOCX, PDF, CSV/TSV) into content-addressed (`sha256`) OKF scenes with deterministic coverage routing, reference tracing, analytical SQLite queries, and verbatim/visual citation verification.

---

## 1. Multi-Format Document Ingestion (`olw ingest-docs`)

Re-running the same `olw ingest-docs` command after editing a source or manifest refreshes managed scenes whose inputs changed while preserving timestamps on unchanged files. For opaque filenames, generated summaries include the document title and `evidenceHandles` carry `sceneTitle` so readers can select scenes by title.

### Markdown, Plain Text & DOCX

- Extracted verbatim text from unpaginated Markdown, plain text, and DOCX files is stored in `source.md`.
- Text files larger than **16 MiB** emit a `Pending Confirmations` item directing readers to verify the raw source file.
- Embedded DOCX images carry a scene-relative `mediaPath` and content hash `mediaSha256`.
- Default figure handles follow a deterministic per-scene sequence (`FIG-<SCENE>-<N>`). When multiple scenes share a local handle, each is disambiguated as `<domain>/<scene>#<handle>` regardless of result ordering.

### Form-Feed (`\f`) Paginated Text

- For sources paginated with form feeds (`\f`), `olw ingest-docs` records each physical page's exact text length in `pages.md` (`olw-page-lengths`).
- Page boundaries are governed by those recorded lengths rather than text headings, so inline `(p.N)` references and reproduced/spoofed headings remain strictly isolated to their physical page.
- Citing a multi-page asset alongside a specific page verifies both that the quote belongs to the asset and that it appears on that physical page.

### PDF Physical Page Rendering

- Requires **Node.js `>= 22.13`**.
- `pdfjs-dist` and `@napi-rs/canvas` render complete physical pages, preserving text over images, strokes, clipping paths, and page rotation.
- Scanned pages, pure vector pages, and text pages containing substantial two-dimensional vector graphics automatically receive rendered PNG page images.
- On hybrid pages, `olw coverage` requests pixel inspection when a substantive query term is absent from the text layer.
- Inspect any physical PDF page on demand with `olw render-page <sceneId> --page 2 --out page.png` or MCP `render_pdf_page`. Rendering verifies the recorded or supplied source SHA-256 and returns both the source and PNG digests alongside any pinned visual anchor metadata (`visualAnchorHandle`, `visualAnchorMediaSha256`, `visualAnchorScopeNote`).

### CSV & TSV Tabular Sources

- CSV and TSV files up to **16 MiB** retain all records verbatim in `rows.md`.
- The scene `index.md` summarizes column dimensions across the full table and previews up to **40 data rows** (keeping the first 30 and last 10 rows on larger tables). Files exceeding 16 MiB emit a warning and a `Pending Confirmations` item pointing to the raw source.
- Quoted multiline fields are preserved as a single logical record; data rows are 1-indexed.
- Lookups reuse a row-offset index. Filter by text, row range, or column (header name or 1-based column index) via `olw rows <sceneId> --column <col>` or MCP `query_table_rows`.

---

## 2. Discovery & Deterministic Coverage Routing

### High-Recall Discovery & Catalog View

- `olw discover` / MCP `discover_scenes` runs a sub-25ms in-memory inverted index over CJK bigrams and normalized alphanumeric designators (`FFG-62` ↔ `FFG 62` ↔ `FFG62`, `QRA-2025` ↔ `QRA 2025`), applying domain-local IDF weighting and preserving numbered figure/table phrases (`Figure 3`, `Table 2`, `图 4`).
- Pass `--catalog` (CLI) or `view: "catalog"` (MCP) to list up to **500 scenes** with source filenames, aliases, figure counts, and table availability.
- When discovery `limit` or coverage `topK` truncates a multi-page continuation, `missingContinuationSceneIds` explicitly lists the omitted continuation segments.

### Structured Coverage Requests (`olw coverage --requests`)

Agents and file pickers can pass one structured evidence request per file, catalog scene, or report edition—each with its own physical `pages`, required `modalities`, and optional `visualHint`:

```bash
olw coverage \
  --requests '[{"source":"archive/Survey.pdf","pages":[[2,4]],"everyPage":true,"modalities":["figure"]}]' \
  --json
```

Key rules:
- **Closed page ranges** (e.g. `[[2, 4]]`) check for evidence anywhere within the range. Set `"everyPage": true` to require evidence on each page in the range, or omit `pages` with `"everyPage": true` to verify the entire document.
- **Precedence**: A non-empty `requests` array takes precedence over `targets` and does not require a free-text `query`.
- **Source resolution**: The output reports `resolutionMode`. An exact relative corpus path takes priority; if a shorter filename matches multiple paths, `ambiguousSources` lists the candidates so you can resubmit the relative path.
- **Target-×-Section modality gating**: `olw coverage` / `evaluate_route_coverage` checks required `figure`/`table`/`section`/`code` evidence per matched target and section scope, preventing unrelated cover or overview images from satisfying a section chart requirement, and returns `fast_path` (with deterministic `evidenceHandles`) or `escalate_to_agent` with explicit gap reasons.

---

## 3. Reference Auditing, Migration & Cross-Document Tracing (`olw refs`)

### Auditing & Migrating Derived Edges

Legacy wikis may mix manual `dependsOn` links with auto-generated reference links:

```bash
# 1. Inspect provenance of stored dependsOn edges
olw refs audit --wiki ./my-team-wiki --json

# 2. Preview migration to autoDependsOn (dry run by default)
olw refs migrate --wiki ./my-team-wiki --json

# 3. Apply migration while keeping specific edges manual
olw refs migrate --wiki ./my-team-wiki --keep-edge "domain/a->domain/b" --apply
```

- `unattributedDerivedEdges` lists unmarked legacy edges whose direction matches the automatic linker; migration adopts them as `autoDependsOn` by default.
- Use `--keep-edge "from->to"` (repeatable on both `olw ingest-docs` and `olw refs migrate`) to keep specific directed edges manual, or `--preserve-unmarked-derived` to keep all matching legacy edges manual.
- Use `--prune-unattributed` during migration to remove unmarked edges before rebuilding automatic links.

### Tracing Reference Codes Across Documents

Use `olw refs trace --code QA-123` or MCP `trace_references` to follow reference codes across documents—including groups omitted from the dependency graph:

- **Duplicate circulation suppression**: When a circulation notice has at least **three verbatim copies**, tracing suppresses redundant terminal copies while keeping vouchers with distinct amounts or details, quantified originals, explicitly cited folios, and scenes omitted only due to result limits.
- **Record label disambiguation**: A title prefix containing a code before `|` is treated as a record label rather than an organization series.
- **Suppression telemetry**: CLI `--json` output and SDK `traceReferences` report `suppressedTerminalCount` and `suppressedSceneIds` per step and across the full trace. Pass `--include-all-terminals` (CLI) or `includeAllTerminals: true` (SDK) to include all copies.

---

## 4. Verbatim & Visual Citation Verification (`olw verify-citations`)

When delivering grounded answers (especially multi-report visuals), pair each target's title and qualifiers together and cite a delivered `<domain>/<scene>`, `<domain>:<page>`, or `[handle]` alongside a contiguous verbatim quote. Bare source filenames such as `Foo.md` are insufficient.

```bash
olw verify-citations --wiki ./my-team-wiki --citations evidence.json --json
```

A citation JSON payload can provide `evidence`, `allowedSceneIds`, and `requiredSceneGroups`. Delivery scopes and `--required-group` constraints preserve page and handle granularity (repeat `--required-group` per group, with comma-separated alternatives inside each group).

### Provenance Statuses & Diagnostic Codes

| Status / Flag | Meaning |
| --- | --- |
| `verified_verbatim` (`exactMatch: true`) | Quote matches the verbatim source, physical page, or table row slice exactly. |
| `verified_normalized` (`exactMatch: false`) | Quote matches after whitespace/punctuation normalization or across a physical page break. |
| `verified_visual_anchor` | Visual citation matches a pinned `mediaSha256` anchor verified against on-disk bytes. |
| `anchor_metadata_only` (`anchorOnlyMatch`) | Quote appeared only in anchor metadata, not in verbatim source text — **fails verification** and carries no source digest. |
| `summaryOnlyMatch` | Quote matched only the generated summary rather than verbatim `source.md` — **fails verification**. |
| `ambiguous_reference` | Citation reference matches multiple candidate scenes, pages, or handles. |
| `conflicting_reference` | Citation fields disagree (e.g., scene ID and handle point to different locations). |
| `page_unverified` | Verbatim quote exists in the scene, but lacks evidence tying it to the cited physical page. |

Verified matches include `matchedSourceSha256` and `matchedLocation` (`carrier` identifies the text carrier used for offsets; mapped pages also report UTF-16 `rawPageCharOffset` and `rawSourceCharOffset`).

---

## 5. Analytical SQLite Queries (`olw sql` / `query_wiki_sql`)

Requires **Node.js `>= 24.10`** (`node:sqlite` with FTS5 and `setAuthorizer`).

- Builds and queries a rebuildable `.olw/query.sqlite` cache (or `--in-memory` on read-only filesystems), enforcing a strict 4-action read-only authorizer sandbox.
- Ideal for joining CSV/TSV tables across scenes, computing aggregations, running FTS5 trigram or CJK `LIKE` searches across full physical `pages`, and tracing reference chains via `WITH RECURSIVE`.
- Run `olw sql --schema --wiki ./my-team-wiki` to inspect available tables, columns, and example queries. Always verify final quoted claims with `olw verify-citations` / `verify_citations`.
