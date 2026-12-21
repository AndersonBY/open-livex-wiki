---
schema: scene-index/v1
sceneId: citation-grounding
title: Verbatim Source Framing & Citation Grounding
aliases:
  - pages-md-framing
  - rows-md-contract
  - verify-citations
summary: Lossless pages.md UTF-16 length framing, verbatim rows.md CSV/TSV storage, and deterministic quote/page/media citation verification.
maintainers:
  - AndersonBY
confidence: 0.95
confidenceBreakdown:
  architecture: 0.95
  chain: 0.95
  config: 0.95
  experiment: 0.95
dependsOn:
  - olw-architecture/core-contracts
repositories:
  - repo: AndersonBY/open-livex-wiki
    gitUrl: https://github.com/AndersonBY/open-livex-wiki.git
    branch: main
    commitId: 1b14ffa358a8
    paths:
      - packages/core/src/source-pages.ts
      - packages/core/src/tabular-query.ts
      - packages/core/src/citations.ts
      - packages/core/src/citation-grounding.ts
      - packages/core/src/verbatim-source.ts
anchors:
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/source-pages.ts
    symbol: sourcePagesWithRawMap
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/tabular-query.ts
    symbol: rowsHeader
    kind: config
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/tabular-query.ts
    symbol: sceneTableSource
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/citations.ts
    symbol: verifyEvidenceCitations
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/citation-grounding.ts
    symbol: findVerifiedVisualAnchor
    kind: function
---

## 1. Business Background

Document-grounded and tabular wikis require exact lossless fidelity across Markdown exports, derived SQLite projections, and downstream OKF exporters/importers. Heading-based splitting breaks when source text itself contains `## Page 2 (p.2)`, and preview summaries cannot substitute for verbatim CSV/TSV lines.

## 2. Change History

- **v0.3.1 (`2c72ebf`)**: Added cached media SHA-256 verification and strict unsupported-extension guards.
- **v0.4.0 (`a40af6d`)**: Unified `verifyEvidenceCitations` to accept SQLite `pages.page_id` (`<domainId>/<sceneId>#p<pageNo>`) and `{ sceneId, page }`, and grounded single-page tabular citations directly against `rows.md` via `sceneTableSource`.
- **v0.8.0 (`b5e02f5`)**: Added fail-closed `pages.md` framing & `pageCount` validation (`INVALID_PAGES_FRAMING`, `PAGES_COUNT_MISMATCH`) to `validateWiki`, and added cryptographically pinned visual-anchor grounding (`verified_visual_anchor` via `findVerifiedVisualAnchor` + `mediaSha256`) for `hybrid_page_with_unindexed_raster` and `scanned_page_without_text_layer` PDF pages.

## 3. Chain Details

### Chain 1: Lossless Page & Table Source Framing
- `pages.md` starts with `# Source Pages`, `<!-- olw-page-lengths: [...] -->` measured in **UTF-16 code units** (matching JavaScript `string.length`), and optional `<!-- olw-page-raw-map: [...] -->` carrying exact `rawStart`, `leadTrim`, and `cr` offsets to reconstruct CRLF bytes verbatim.
- `rows.md` starts with `rowsHeader` (`# Verbatim Source Rows` + `<!-- olw-generated-rows: v1 -->`) followed immediately by raw delimited CSV/TSV bytes. `sceneTableSource` resolves `rows.md` before falling back to inline content.
- Both `packages/core/src/sqlite/projection.ts`, `packages/core/src/validator.ts`, and `citation-grounding.ts` MUST consume the same `sourcePagesWithRawMap` and `sceneTableSource` primitives so validation, SQLite `pages.raw_text`, and citation verification never diverge.

### Chain 2: Deterministic Citation Verification
- `verifyEvidenceCitations` accepts `<domainId>:<pageNo>`, `<domainId>/<sceneId>#p<pageNo>`, `{ sceneId, page }`, and anchor handles (`[FIG-1]`, `[SEC-2]`), matching quotes verbatim against physical pages, `rows.md` records, or pinned visual figure anchors.
- When `mediaSha256` is supplied on a `hybrid_page_with_unindexed_raster` or `scanned_page_without_text_layer` page, `findVerifiedVisualAnchor` verifies the 64-hex digest against the page's non-tampered `figure` anchor (`verified_visual_anchor`), prioritizing `verified_verbatim`/`verified_normalized` if the quote is present in the page's text layer and failing closed (`conflicting_reference`) on tampered media, wrong digests, or non-raster text pages.
- Any unverified quote, out-of-range page, or tampered media file produces structured invalid items rather than silent pass-through.

## 4. Pending Confirmations

None
