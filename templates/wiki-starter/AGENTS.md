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

1. **Discover Domains**: Call `discover_domains` (`olw discover --json`) using concise **1–3 keyword queries** (never full sentences).
2. **Select Scene (or Stop Early on Catalog Questions)**: Call `discover_scenes` (`olw discover --domain <domainId> --json`) for candidate domain(s). If answering a high-level catalog/overview question, summarize directly from `discover_domains` + `discover_scenes` and **DO NOT** bulk-call `read_scene` on every scene. Otherwise read the domain boundary (`read_domain`) and ONLY the 1–3 relevant scenes via `read_scene` or batch `read_scenes`.
3. **Select Core Chain**: From Section `3. Chain Details` (`3. 链路详解`), pick only the `###` interface chain(s) relevant to the current requirement (L1 Interface -> L2 Orchestration -> L3 Core Module -> L4 Downstream/Config/Experiment/DB).
4. **Expand Direct Dependencies**: Query `get_relations` (`olw relations <domainId>/<sceneId> --direction deps --depth 1 --json`) for declared `dependsOn` targets. Track a `visited` set and expand only dependencies needed for the task.
5. **Verify Against Live Sources**: Treat wiki entries as a **navigation map**, not a substitute for current code. Inspect the reported `localPath` source repository checkouts and emit an explicit `Assertion -> Live Evidence -> Verdict` table before writing code.

## 3. Hard Stop Conditions

- **Stop on sufficient evidence**: Once you have verified the target entry point, constraints, and directly impacted dependencies, stop expanding the graph.
- **Stop on cycle, duplicate, or miss**: Never revisit a scene already in `visited`. If no domain or scene matches, stop and report a **knowledge coverage gap** instead of hallucinating.
- **Never trust Pending Confirmations**: Items under Section `4. Pending Confirmations` (`4. 待确认项`) are explicitly unverified. Never treat them as implementation facts; verify them against live code or escalate to scene maintainers.
- **Never infer "no impact" on unreachable sources**: If a referenced repository checkout is missing or a code anchor is broken, report the verification block explicitly.

## 4. Available Agent Skills

| Skill | Purpose | Path |
| --- | --- | --- |
| `wiki-consume` | Progressive read-only discovery, batch scene reading, dependency traversal, and live verification | `.agents/skills/wiki-consume/SKILL.md` |
| `wiki-bootstrap` | Cold-start production of domains/scenes via `olw init --bare`, `olw domain new`, `olw scene new`, and `olw schema` | `.agents/skills/wiki-bootstrap/SKILL.md` |
| `wiki-incremental-update` | Diff-impact-driven incremental update from pinned `commitId` to `HEAD` | `.agents/skills/wiki-incremental-update/SKILL.md` |
| `wiki-full-review` | Periodic full source re-verification and coverage audit | `.agents/skills/wiki-full-review/SKILL.md` |
