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
    commitId: 97b2a75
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
---

## 1. Business Background

Document-grounded and tabular wikis require exact lossless fidelity across Markdown exports, derived SQLite projections, and downstream OKF exporters/importers. Heading-based splitting breaks when source text itself contains `## Page 2 (p.2)`, and preview summaries cannot substitute for verbatim CSV/TSV lines.

## 2. Change History

- **v0.3.1 (`2c72ebf`)**: Added cached media SHA-256 verification and strict unsupported-extension guards.
- **v0.4.0 (`a40af6d`)**: Unified `verifyEvidenceCitations` to accept SQLite `pages.page_id` (`<domainId>/<sceneId>#p<pageNo>`) and `{ sceneId, page }`, and grounded single-page tabular citations directly against `rows.md` via `sceneTableSource`.

## 3. Chain Details

### Chain 1: Lossless Page & Table Source Framing
- `pages.md` starts with `# Source Pages`, `<!-- olw-page-lengths: [...] -->` measured in **UTF-16 code units** (matching JavaScript `string.length`), and optional `<!-- olw-page-raw-map: [...] -->` carrying exact `rawStart`, `leadTrim`, and `cr` offsets to reconstruct CRLF bytes verbatim.
- `rows.md` starts with `rowsHeader` (`# Verbatim Source Rows` + `<!-- olw-generated-rows: v1 -->`) followed immediately by raw delimited CSV/TSV bytes. `sceneTableSource` resolves `rows.md` before falling back to inline content.
- Both `packages/core/src/sqlite/projection.ts` and `citation-grounding.ts` MUST consume the same `sourcePagesWithRawMap` and `sceneTableSource` primitives so SQLite `pages.raw_text` and citation verification never diverge.

### Chain 2: Deterministic Citation Verification
- `verifyEvidenceCitations` accepts `<domainId>:<pageNo>`, `<domainId>/<sceneId>#p<pageNo>`, `{ sceneId, page }`, and anchor handles (`[FIG-1]`, `[SEC-2]`), matching quotes verbatim against physical pages, `rows.md` records, or cached asset SHA-256 digests.
- Any unverified quote, out-of-range page, or tampered media file produces structured invalid items rather than silent pass-through.

## 4. Pending Confirmations

None
