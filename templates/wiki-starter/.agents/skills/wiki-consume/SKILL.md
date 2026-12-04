---
name: wiki-consume
description: Read-only progressive consumption of a LiveX Wiki to locate business domains, scenes, interface chains, and direct dependencies, then verify assertions against live source checkouts before coding.
---

# Skill: `wiki-consume` (Read-Only Progressive Consumption)

Use this skill whenever a coding, debugging, QA, or impact-analysis task needs business context from this wiki.
**Never modify wiki files during a consumption session.**

> **One-Command Repo Linking (`olw link`)**: Working inside a separate business code or QA repository? Run `olw link <projectDir> --wiki <wikiDir> [--repos-dir <dir>]` once to install `.agents/skills/wiki-consume/SKILL.md`, `.codex/config.toml`, `.mcp.json`, and an idempotent bounded `AGENTS.md` block with local source checkout paths.

Use `olw refs audit` to inspect legacy `dependsOn` provenance. Preview `olw refs migrate` here. A maintainer can add `--apply` in a maintenance session to record `autoDependsOn`. Migration preserves unattributed edges unless you select `--prune-unattributed`.

Use `olw refs trace --code QA-123` or MCP `trace_references` to follow reference codes across documents, including large groups omitted from the dependency graph. For multi-report visuals, supply each target’s title and qualifiers together. Cite a delivered `<domain>/<scene>`, `<domain>:<page>`, or `[handle]` with a contiguous verbatim quote. Bare source filenames such as `Foo.md` are insufficient. Check the result with `olw verify-citations --citations evidence.json` or MCP `verify_citations`.

## Prerequisites & Tool Mapping

Use either the MCP server (`@open-livex-wiki/mcp`) or CLI (`olw ... --json`):

| Step | MCP Tool | CLI Equivalent |
| --- | --- | --- |
| Discover domains | `discover_domains` | `olw discover --json` |
| Discover scenes (single or multi-query) | `discover_scenes` (`query` or `queries: [...]`) | `olw discover --domain <domainId> --query "<q>" --json` |
| Check Tier-0 route coverage & escalation | `evaluate_route_coverage` | `olw coverage [query] --requests <json> --json` |
| Read domain / scene / sibling detail | `read_domain`, `read_scene` (`detailName`) | Read `domains/<domainId>/index.md`, `<sceneId>/index.md`, or `<detailName>.md` |
| Batch-read 2–10 scenes (single envelope) | `read_scenes` | Read matched scene `index.md` files |
| Look up CSV/TSV rows | `query_table_rows` (`query`, `rowRange`, `column`) or `read_scene` (`rowQuery`, `rowRange`, `rowColumn`) | `olw rows <sceneId> [--query <q>] [--range <start:end>] [--column <nameOrIndex>]` |
| Expand dependencies | `get_relations` | `olw relations <domainId>/<sceneId> --direction both --depth 1 --json` |
| Check repo freshness | `analyze_diff_impact` | `olw diff-impact --repos-dir <dir> --json` (or `OLW_REPOS_DIR`) |

## Query & Token Efficiency Rules

1. **Query Wiki BEFORE Grepping Code**: Always call `discover_domains` / `discover_scenes` FIRST before running broad `rg` / `grep` / file scans across codebases or document corpora.
2. **Decompose Multi-Claim Audits into Per-Claim `queries`**: Pass 1–3 core domain, feature, designator, or code-symbol keywords to `query` (e.g. `"check-in"`, `"settings_api"`, `"AX-12"`), **never** full natural-language sentences. For multi-claim or multi-report audits, pass **one focused sub-query per required claim/entity** in `queries: [...]` (e.g. `["AX-12 throughput", "AX-12 power draw", "BX-24 throughput"]`) rather than concatenating unrelated claims into a single phrase string, which dilutes specialist claim recall.
3. Use `olw discover --catalog` or `discover_scenes` with `view: "catalog"` to list up to 500 scenes with source filenames, figure counts and table availability.
4. **Use Sub-Scene Precision Before Full Reads**: Inspect `matchedChains`, `matchedDetails`, and `matchedAnchors` returned by `discover_scenes`, then fetch only the needed slice via `read_scene({ sceneId, chainId })`, `read_scene({ sceneId, detailName })`, or batch `read_scenes({ sceneIds: [...], detailLevel: "chains" })`.

CSV and TSV lookups reuse a row-offset index. Filter by column name or 1-based index with `olw rows --column`, `query_table_rows.column` or `read_scene.rowColumn`. Data rows start at 1.

Read `source.md` for verbatim text from unpaginated Markdown, text and DOCX files. Check `provenanceStatus`, `matchedSourceSha256` and `matchedLocation` when citing. A `summaryOnlyMatch` fails quote verification. `verified_verbatim` (`exactMatch: true`) means the quote equals the source, page or row slice. `verified_normalized` (`exactMatch: false`) records a match after normalization or across a page break. `matchedLocation.carrier` identifies the text used for offsets. For mapped pages, `rawPageCharOffset` and `rawSourceCharOffset` locate the quote in the original page and file (UTF-16 units). `anchor_metadata_only` (`anchorOnlyMatch`) marks a quote found only in anchor metadata. It fails verification and carries no source digest.

When filenames are opaque codes, first select the scene by its catalog `title` from `read_domain` or `discover_scenes`. Match that title to `sceneTitle` in the visual `evidenceHandles` from `evaluate_route_coverage` and verify the asset against its `mediaSha256`.

Use `render_pdf_page` or `olw render-page <sceneId> --page 2 --out page.png` to inspect a physical PDF page. Rendering checks the recorded or supplied source SHA-256 and reports both the source and PNG digests.

## Tier-0 Fast-Path vs. Agent Escalation Protocol

When the user names files, reports, pages or evidence modalities, parse those references into one `requests` item per target. Use the exact relative `source`, catalog `sceneId`, or entity/edition `target`. Attach `pages`, `everyPage`, `modalities` and `visualHint` to the item they qualify. On `ambiguousSources`, resolve the relative path before citing evidence.

```js
evaluate_route_coverage({ requests: [{"source":"archive/Survey.pdf","pages":[[2,4]],"everyPage":true,"modalities":["figure"]}] })
```

```sh
olw coverage --requests '[{"source":"archive/Survey.pdf","pages":[[2,4]],"everyPage":true,"modalities":["figure"]}]' --json
```

Before answering a multi-entity, multi-report, or visual/figure-dependent question from wiki summaries alone, run `evaluate_route_coverage` (MCP) / `olw coverage` (CLI) with claim-decomposed `queries: [...]` (and required modalities such as `figure` / `table` when applicable) to verify **target-×-section modality sufficiency** before fast-path answering:

- **`decision === "fast_path"`**: Every requested entity/report and required target-×-section evidence modality is covered by matched scenes/anchors (unrelated cover/overview images do not satisfy a section chart requirement) — proceed directly with targeted `read_scene` / `read_scenes` and live source verification.
- **`decision === "escalate_to_agent"`**: **Stop and escalate immediately** to direct source inspection (raw repo files, PDFs, charts, or tables). Never produce a partial fast-path answer when a target report/entity is uncovered or a required `figure`/`table` anchor modality is missing.

## Citation Handle, Scope Qualifier & Numeric/Unit Integrity

When citing document sections, tables, figures, metrics, or sidecar assets from `matchedAnchors` or scene docs:

- **Preserve Handles & Canonical IDs Verbatim**: Keep deterministic short handles (`[FIG-1]`, `[SEC-1]`) and canonical `assetId`s exactly as recorded — **never** invent prefix macros, rewrite handles, or truncate `assetId`s.
- **Strictly Honor `scopeNote` Qualifiers**: Always carry forward any `scopeNote` qualifier attached to a figure or table anchor (for example, never generalize a chart bar subset scoped as `"R&D + procurement only"` into `"total program cost"`).
- **Verbatim Source Unit + Scale Check**: Whenever citing financial, engineering, or statistical numbers across unit systems (e.g. `million` / `billion` → `亿` / `万`), always output the exact verbatim source numeral and unit (`$250 million`, `18 months`) next to any translated/converted unit (e.g. `$250 million (2.5 亿美元)`; explicitly verify `1,000 million = 1 billion = 10 亿`) so `10x` conversion slips never occur silently.

## 5-Step Progressive Flow

1. **Discover Domains & Check Coverage**
   - Call `discover_domains` (or `olw discover --json`) and match against domain titles, business-jargon `aliases`, and 1-line `summary`.
   - For multi-entity/multi-report or visual/table audits, call `evaluate_route_coverage` (`olw coverage --json`) with structured `requests` and optional discovery `queries`; if `decision === "escalate_to_agent"`, escalate immediately rather than answering with incomplete coverage.
2. **Select Scene & Sub-Scene Slice**
   - Call `discover_scenes` (`query` or `queries: [...]`) for candidate domain(s) and inspect `matchedChains`, `matchedDetails`, and `matchedAnchors`.
   - If answering a catalog/coverage overview question, **stop here** and summarize.
   - For implementation, debugging, QA, or document audits, read the parent domain (`read_domain`) when boundary verification is needed, and read **only** the relevant scenes/details via `read_scene` (`chainId` or `detailName`) or batch `read_scenes` (`detailLevel: "chains"`).
3. **Select Core Chain**
   - Inspect Section `3. Chain Details` (`3. 链路详解`).
   - Pick only the `###` interface chain(s) (L1 Interface -> L2 Orchestration -> L3 Core Module -> L4 Downstream/Config/Experiment/DB) relevant to the current task.
4. **Expand Direct Dependencies**
   - Call `get_relations` with `direction: "deps"` (or `"both"` when evaluating blast radius) and `depth: 1`.
   - Maintain a `visited` set of `<domainId>/<sceneId>` IDs. Read only direct dependencies (especially shared `infrastructure-index/v1` docs and sibling detail docs via `detailName`) required to answer the task.
5. **Verify Against Live Sources & Check Baseline Drift**
   - Call MCP `analyze_diff_impact` first to check in **one deterministic step** whether any repository `HEAD` diverged from pinned `commitId`s, which files changed, and which scenes are `direct` or 1-hop `dependent` impacted (do NOT manually loop `git rev-parse` / `git log` across repositories).
   - Use the exact absolute `localPath` reported on `Repositories` or corpus `Sources` in `read_scene` / `read_scenes` / `analyze_diff_impact` to inspect only the specific changed or referenced files/pages (never blind-crawl parent directories `..` or drive roots).
   - Emit an explicit verification table before proposing or editing code:

```markdown
| Wiki Assertion | Live Evidence (Repo / Source / File / Symbol / Handle) | Verdict |
| --- | --- | --- |
| `mtop.example.checkin.do` calls `CheckinService#doCheckin` | `demo-app-server:src/checkin/CheckinService.ts#doCheckin` | Verified / Stale / Unreachable |
```

## Hard Stop Rules

- **Stop & escalate on `decision === "escalate_to_agent"`**: Never answer a multi-target or figure/table audit via fast-path when coverage reports a missing entity/report or missing modality.
- **Stop once evidence is sufficient**: Do not traverse the entire dependency graph.
- **Stop on cycle, duplicate, or miss**: Never re-expand a scene already in `visited`. If no scene matches, stop and report a **knowledge coverage gap**.
- **Never trust Section 4 (`Pending Confirmations` / `待确认项`)**: Treat pending items as unverified hypotheses only.
- **Never infer "no impact" when a source is unreachable**: If a checkout/source is missing or an anchor is broken, report the gap explicitly.
- **Keep wiki read-only**: Report any stale facts or missing chains in your response; do not edit `domains/` unless explicitly switched to a maintenance skill.
