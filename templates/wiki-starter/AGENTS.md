# AGENTS.md — Agent Knowledge Base Contract

This repository is a **Git-native, OKF-compatible LiveX Wiki** built with `open-livex-wiki` (`olw`).
Read this contract before searching, reading, or proposing any change.

## 1. Operating Boundary (Read-Only Consumption Default)

- **Consumption tasks (feature coding, bug investigation, QA, impact analysis) are STRICTLY READ-ONLY** against this wiki repository.
- Never write unverified task assumptions back into `domains/` during a coding task.
- Knowledge creation or revision is allowed **only** in an explicit maintenance session following [MAINTENANCE.md](./MAINTENANCE.md) and its dedicated skills (`.agents/skills/wiki-bootstrap`, `wiki-incremental-update`, `wiki-full-review`).
- To connect a separate business code or QA repository to this wiki, run `olw link <projectDir> --wiki <thisWikiDir>`.

## 2. Progressive Consumption Protocol (5 Steps)

Do NOT bulk-load `domains/**` or start with broad codebase `rg` scans. Query this wiki FIRST via `@open-livex-wiki/mcp` or `olw` CLI (`--json`):

1. **Discover Domains & Check Coverage**: Call `discover_domains` (`olw discover --json`) using concise **1–3 keyword queries** (never full sentences). For multi-claim, multi-report, or visual/figure-dependent audits, decompose into **one focused sub-query per required claim/entity** in `queries: [...]` (e.g. `["FFG-62 Program Performance", "FFG-62 design commonality", "SSBN-826 Program Performance"]`) and run `evaluate_route_coverage` (`olw coverage --json`) to verify target-×-section modality sufficiency; **escalate immediately** whenever `decision === "escalate_to_agent"`.
2. **Select Scene & Sub-Scene Slice (or Stop Early on Catalog Questions)**: Call `discover_scenes` (`olw discover --domain <domainId> --json`) for candidate domain(s) and inspect `matchedChains`, `matchedDetails`, and `matchedAnchors`. If answering a high-level catalog/overview question, summarize directly from `discover_domains` + `discover_scenes` and **DO NOT** bulk-call `read_scene` on every scene. Otherwise read the domain boundary (`read_domain`) and ONLY the 1–3 relevant scenes or sibling detail docs via `read_scene` (`chainId` / `detailName`) or batch `read_scenes`.
3. **Select Core Chain**: From Section `3. Chain Details` (`3. 链路详解`), pick only the `###` interface chain(s) relevant to the current requirement (L1 Interface -> L2 Orchestration -> L3 Core Module -> L4 Downstream/Config/Experiment/DB).
4. **Expand Direct Dependencies**: Query `get_relations` (`olw relations <domainId>/<sceneId> --direction deps --depth 1 --json`) for declared `dependsOn` targets. Track a `visited` set and expand only dependencies needed for the task.
5. **Verify Against Live Sources**: Treat wiki entries as a **navigation map**, not a substitute for current code or source documents. Inspect the reported `localPath` for pinned Git `repositories` (`commitId`) or content-addressed corpus `sources` (`sha256`), preserve citation handles (`[FIG-1]`, `[SEC-1]`), canonical `assetId`s, `scopeNote` qualifiers, and **verbatim source numbers + units** alongside any unit conversion (e.g. `$126,495 million (1,264.95 亿美元)`; `1,000 million = 1 billion = 10 亿`), and emit an explicit `Assertion -> Live Evidence -> Verdict` table before writing code or final answers.

## 3. Hard Stop & Hybrid Authoring Rules

- **Stop & escalate on `decision === "escalate_to_agent"`**: Never answer from a partial fast-path when a target entity/report or required `figure`/`table` anchor modality is uncovered.
- **Stop on sufficient evidence**: Once you have verified the target entry point, constraints, and directly impacted dependencies, stop expanding the graph.
- **Stop on cycle, duplicate, or miss**: Never revisit a scene already in `visited`. If no domain or scene matches, stop and report a **knowledge coverage gap** instead of hallucinating.
- **Never trust Pending Confirmations**: Items under Section `4. Pending Confirmations` (`4. 待确认项`) are explicitly unverified. Never treat them as implementation facts; verify them against live sources or escalate to scene maintainers.
- **Never infer "no impact" on unreachable sources**: If a referenced repository checkout or corpus source is missing or an anchor is broken, report the verification block explicitly.
- **Hybrid Source Pinning & Anchor Hygiene (Maintenance Sessions)**: Pin Git code checkouts with `repositories[].commitId` and non-Git document/dataset corpora with `sources[].sha256` + `wiki.config.yaml` `sources[].localPath` (scaffold via `olw ingest-docs`). Align document `anchors` (`kind: "document" | "section" | "figure" | "dataset"`) to native TOC/bookmark `pageRange`s (avoid 1-page-per-scene folders), include `sectionTitle`, `assetId`, `handle`, and `scopeNote`, and record designator punctuation variants (e.g. `FFG-62` / `FFG 62`) in `aliases`.

## 4. Available Agent Skills

| Skill | Purpose | Path |
| --- | --- | --- |
| `wiki-consume` | Progressive read-only discovery, Tier-0 coverage escalation, sub-scene reads, dependency traversal, and live verification | `.agents/skills/wiki-consume/SKILL.md` |
| `wiki-bootstrap` | Cold-start production of code or corpus domains/scenes via `olw init --bare`, `olw domain new`, `olw scene new`, `olw ingest-docs`, and `olw schema` | `.agents/skills/wiki-bootstrap/SKILL.md` |
| `wiki-incremental-update` | Diff-impact-driven incremental update from pinned `commitId` to `HEAD` | `.agents/skills/wiki-incremental-update/SKILL.md` |
| `wiki-full-review` | Periodic full source re-verification and coverage audit | `.agents/skills/wiki-full-review/SKILL.md` |
