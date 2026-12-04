---
name: wiki-consume
description: Read-only progressive consumption of a LiveX Wiki to locate business domains, scenes, interface chains, and direct dependencies, then verify assertions against live source checkouts before coding.
---

# Skill: `wiki-consume` (Read-Only Progressive Consumption)

Use this skill whenever a coding, debugging, QA, or impact-analysis task needs business context from this wiki.
**Never modify wiki files during a consumption session.**

> **One-Command Repo Linking (`olw link`)**: Working inside a separate business code or QA repository? Run `olw link <projectDir> --wiki <wikiDir> [--repos-dir <dir>]` once to install `.agents/skills/wiki-consume/SKILL.md`, `.codex/config.toml`, `.mcp.json`, and an idempotent bounded `AGENTS.md` block with local source checkout paths.

## Prerequisites & Tool Mapping

Use either the MCP server (`@open-livex-wiki/mcp`) or CLI (`olw ... --json`):

| Step | MCP Tool | CLI Equivalent |
| --- | --- | --- |
| Discover domains | `discover_domains` | `olw discover --json` |
| Discover scenes in a domain | `discover_scenes` | `olw discover --domain <domainId> --query "<q>" --json` |
| Read domain / single scene | `read_domain`, `read_scene` | Read `domains/<domainId>/index.md` or `domains/<domainId>/<sceneId>/index.md` |
| Batch-read 2–10 scenes (single envelope) | `read_scenes` | Read matched scene `index.md` files |
| Look up CSV/TSV rows | `query_table_rows` (`query`, `rowRange`, `column`) or `read_scene` (`rowQuery`, `rowRange`, `rowColumn`) | `olw rows <sceneId> [--query <q>] [--range <start:end>] [--column <nameOrIndex>]` |
| Expand dependencies | `get_relations` | `olw relations <domainId>/<sceneId> --direction both --depth 1 --json` |
| Check repo freshness | `analyze_diff_impact` | `olw diff-impact --repos-dir <dir> --json` (or `OLW_REPOS_DIR`) |

## Query & Token Efficiency Rules

1. **Query Wiki BEFORE Grepping Code**: Always call `discover_domains` / `discover_scenes` FIRST before running broad `rg` / `grep` / file scans across codebases.
2. **Short 1–3 Keyword Queries**: Pass 1–3 core domain, feature, or code-symbol keywords to `query` (e.g. `"check-in"`, `"settings_api"`, `"高超音速"`), **never** full natural-language sentences.
3. Use `olw discover --catalog` or `discover_scenes` with `view: "catalog"` to list up to 500 scenes with source filenames, figure counts and table availability.
4. **Use `read_scenes` for Multi-Scene Reads**: When inspecting 2–10 scenes (e.g. a target scene plus its direct `dependsOn`), call `read_scenes({ sceneIds: [...], detailLevel: "chains" })` to fetch them in a single `<untrusted_wiki_content>` envelope.

CSV and TSV lookups reuse a row-offset index. Filter by column name or 1-based index with `olw rows --column`, `query_table_rows.column` or `read_scene.rowColumn`. Data rows start at 1.

Read `source.md` for verbatim text from unpaginated Markdown, text and DOCX files. Check `provenanceStatus`, `matchedSourceSha256` and `matchedLocation` when citing. A `summaryOnlyMatch` fails quote verification. `verified_verbatim` locates the quote in source text, a physical page, or a table row. `anchor_metadata_only` (`anchorOnlyMatch`) marks a quote found only in anchor metadata. It fails verification and carries no source digest.

When filenames are opaque codes, first select the scene by its catalog `title` from `read_domain` or `discover_scenes`. Match that title to `sceneTitle` in the visual `evidenceHandles` from `evaluate_route_coverage` and verify the asset against its `mediaSha256`.

Use `render_pdf_page` or `olw render-page <sceneId> --page 2 --out page.png` to inspect a physical PDF page. Rendering checks the recorded or supplied source SHA-256 and reports both the source and PNG digests.

## 5-Step Progressive Flow

1. **Discover Domains**
   - Call `discover_domains` (or `olw discover --json`).
   - Match the user request against domain titles, business-jargon `aliases`, and 1-line `summary`. Select only 1–2 candidate domains.
2. **Select Scene**
   - Call `discover_scenes` for candidate domain(s).
   - If answering a catalog/coverage overview question, **stop here** and summarize.
   - For implementation, debugging, or QA, read the parent domain (`read_domain`) when boundary verification is needed, and read **only** the 1–3 relevant scenes via `read_scene` or `read_scenes` (`detailLevel: "chains"` or `chainId` for token efficiency).
3. **Select Core Chain**
   - Inspect Section `3. Chain Details` (`3. 链路详解`).
   - Pick only the `###` interface chain(s) (L1 Interface -> L2 Orchestration -> L3 Core Module -> L4 Downstream/Config/Experiment/DB) relevant to the current task.
4. **Expand Direct Dependencies**
   - Call `get_relations` with `direction: "deps"` (or `"both"` when evaluating blast radius) and `depth: 1`.
   - Maintain a `visited` set of `<domainId>/<sceneId>` IDs. Read only direct dependencies (especially shared `infrastructure-index/v1` docs and sibling detail docs) required to answer the task.
5. **Verify Against Live Sources**
   - Use the `localPath` reported on `Repositories` in `read_scene` / `read_scenes` to inspect exact files and symbols in the local checkout (never blind-crawl parent directories `..` or drive roots).
   - Check whether the live repo `HEAD` diverged from the scene's pinned `commitId`.
   - Emit an explicit verification table before proposing or editing code:

```markdown
| Wiki Assertion | Live Evidence (Repo / File / Symbol) | Verdict |
| --- | --- | --- |
| `mtop.example.checkin.do` calls `CheckinService#doCheckin` | `demo-app-server:src/checkin/CheckinService.ts#doCheckin` | Verified / Stale / Unreachable |
```

## Hard Stop Rules

- **Stop once evidence is sufficient**: Do not traverse the entire dependency graph.
- **Stop on cycle, duplicate, or miss**: Never re-expand a scene already in `visited`. If no scene matches, stop and report a **knowledge coverage gap**.
- **Never trust Section 4 (`Pending Confirmations` / `待确认项`)**: Treat pending items as unverified hypotheses only.
- **Never infer "no impact" when a source is unreachable**: If a checkout is missing or an anchor is broken, report the gap explicitly.
- **Keep wiki read-only**: Report any stale facts or missing chains in your response; do not edit `domains/` unless explicitly switched to a maintenance skill.
