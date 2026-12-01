# MAINTENANCE.md — Knowledge Lifecycle, Production Rubric & Git Governance

This document is the authoritative engineering manual for **producing**, **updating**, **reviewing**, and **releasing** knowledge in this LiveX Wiki.
**Division of labor**: Coding Agents investigate sources and draft revisions; deterministic tools (`olw validate`, `olw diff-impact`, `olw gate`) enforce structure and release rules; Git & CODEOWNERS govern version history and human approval.

---

## 1. OKF Directory & Schema Contracts

All knowledge lives under `domains/` using POSIX forward-slash canonical IDs (`<domainId>/<sceneId>`):

| File Path | Schema | Contract Highlights |
| --- | --- | --- |
| `domains/<domainId>/index.md` | `domain-index/v1` | Declares `domainId` (= folder name), `title`, business jargon `aliases`, `summary`, `maintainers`, and required section `Domain Identity & Boundaries` (`域身份与边界`). |
| `domains/<domainId>/<sceneId>/index.md` | `scene-index/v1` | Core business unit. Declares `confidence` in `[0, 1]`, optional `confidenceBreakdown`, `dependsOn`, commit-pinned `repositories[]` (`commitId`: 7–40 hex SHA), optional `anchors[]`, and 4 required sections: `1. Business Background` (`1. 业务背景`), `2. Change History` (`2. 变更历史`), `3. Chain Details` (`3. 链路详解` with `### <Chain Name>` subheadings), `4. Pending Confirmations` (`4. 待确认项`). |
| `domains/business-infrastructure/<sceneId>/index.md` | `infrastructure-index/v1` | Cross-domain SDKs, configuration centers, and shared capabilities referenced via `dependsOn`. Every scene inside `infrastructureDomains` MUST use `infrastructure-index/v1`. Optional sibling detail docs (`*.md`) hold deep API guides. **Never auto-merged.** |

> **CLI Authoring Shortcuts**: Use `olw init <dir> --bare --repo <path>` for clean repositories, `olw domain new <domainId> --title "..." [--infra]`, `olw scene new <domainId>/<sceneId> --title "..." --repo <path>`, `olw schema` for canonical templates/JSON Schemas, and `olw link <projectDir> --wiki <wikiDir>` to connect app repositories.

---

## 2. Cold-Start 4-Step Production Protocol (`wiki-bootstrap`)

Before starting investigation, a human maintainer MUST confirm the target `<domainId>`, `<sceneId>`, `maintainers`, authoritative repositories, and scope boundaries. Then execute four deterministic actions:

### Step 1 — Pin Source Commit SHAs & Runtime Environment
- Record the exact immutable 40-char Git SHA (`git rev-parse HEAD`) and branch for every investigated repository before reading code.
- Record the target runtime environment, tenant/unit, and configuration namespace so findings never mix incompatible branches or environments.

### Step 2 — Two-Pass Cross-Terminology Search
Business PRDs and codebases rarely share identical naming. Always run **two passes**:
1. **Pass 1 (Business Terms)**: Search using business behaviors, UI copy, page routes, PRD field names, and domain jargon (`aliases`) to locate candidate entry points.
2. **Pass 2 (Code Symbols)**: Pivot from Pass-1 confirmed API/RPC/MTOP names, class/method names, event topics, config keys, and DB table names to search across all related repositories for callers, clients, listeners, and strategy implementations missed in Pass 1.

### Step 3 — Forward Entry-to-DB Trace + Reverse Caller/Compensation Trace
> Finding one implementation only proves it exists; **forward + reverse tracing** proves the scene map is complete.

- **Forward (Top-Down)**: Enumerate all entry points (HTTP/RPC/MTOP APIs, MQ consumers, cron jobs, extension hooks) and trace `L1 Entry -> L2 Orchestration -> L3 Core Business Module -> L4 Downstream Services / Config / Experiments / DB Tables`.
- **Reverse (Bottom-Up)**: Inspect callers, strategy registries, SPI/plugin implementations, fallback handlers, and asynchronous compensation paths to verify no hidden branches or secondary entry points were missed.

### Step 4 — Compile Verified L1–L4 Chains & Isolate Unverified Items
- Write only source-verified facts into Sections 1–3, attach code `anchors[]` (`repo`, `file`, `symbol`, `kind`) for automated staleness checks, declare only verified direct `dependsOn` targets, and move every unclosed gap into Section 4 (`4. Pending Confirmations`).

---

## 3. 4D Confidence Scoring Rubric (`confidenceBreakdown`)

Every `scene-index/v1` entry scores four dimensions on `[0.0, 1.0]`. The validator enforces **`confidence === min(architecture, chain, config, experiment)`**, and any scene with `confidence < 0.9` is automatically routed to `maintainer_review`:

| Dimension | `0.90 – 1.00` (Auto-Merge Eligible) | `0.70 – 0.89` (Maintainer Review) | `< 0.70` (Draft / Escalate) |
| --- | --- | --- | --- |
| **`architecture`** | Domain boundary, ownership, and direct `dependsOn` verified against code & maintainer scope. | Boundary mostly clear; minor cross-domain responsibility still needs owner sign-off. | Unclear ownership or unverified cross-domain boundary. |
| **`chain`** | All L1–L4 hops traced in pinned commits; entry points, error/compensation branches, and `anchors[]` verified. | Happy path verified, but secondary entry points, strategies, or async consumers not fully traced. | Entry points inferred from docs/PRDs without full code tracing. |
| **`config`** | All runtime config keys, namespaces, defaults, kill-switches, and fallbacks verified in code & live config source. | Config keys identified in code, but live default values or region overrides not yet confirmed. | Config behavior assumed or unreachable. |
| **`experiment`** | All A/B experiment keys, bucket predicates, rollout switches, and default treatments verified (or `1.0` if no experiments apply). | Experiment hooks found in code, but active rollout rules or bucket interactions unconfirmed. | Suspected experiment gating not verified against platform or code. |

---

## 4. Pending Confirmations (`4. 待确认项`) Isolation Contract

Section `4. Pending Confirmations` (`4. 待确认项`) is a strict quarantine boundary for uncertainty:

1. **What belongs here**: Unverified live config values, unreachable downstream repositories, ambiguous business intent requiring maintainer judgment, broken/missing anchors, or unconfirmed experiment buckets.
2. **Never contaminate Sections 1–3**: Unverified hypotheses MUST NOT be written as established facts in Business Background or Chain Details.
3. **Read-only consumer rule**: Coding Agents consuming the wiki MUST NEVER treat items in Section 4 as verified facts.
4. **Clean marker**: When zero unresolved items remain, write `None` (or `无`). Any active item in Section 4 automatically prevents `auto_merge` and forces `maintainer_review`.

---

## 5. Incremental Self-Update & Periodic Full Self-Review Checklists

### A. Incremental Self-Update (`wiki-incremental-update`)
Triggered daily by CI (`wiki-daily-sync.yml`) or after code releases:
- [ ] Run `olw diff-impact --repos-dir <path> --json` to detect repos advanced past pinned `commitId`, broken anchors, and 1-hop reverse dependents.
- [ ] Inspect every `unverified_source` entry first — **never assume "no impact" when a repo checkout is unreachable**.
- [ ] Review `git diff <pinnedCommitId>..<headCommitId> -- <paths>` for each `direct` impacted scene and verify contract compatibility for every 1-hop `dependent` scene.
- [ ] Apply minimal semantic edits: update changed chains/anchors/config notes, append a dated bullet to `2. Change History`, advance `repositories[].commitId`, and recalculate `confidenceBreakdown` + `confidence = min(...)`.
- [ ] Work on an isolated candidate branch (one scene or tightly coupled batch per PR).

### B. Periodic Full Self-Review (`wiki-full-review`)
Triggered weekly (`wiki-weekly-review.yml`) or before major milestones — catches coverage gaps that commit diffs alone miss:
- [ ] Run `olw validate --strict --check-anchors --repos-dir <path> --json`.
- [ ] **Audit scenes with zero recent code commits**: runtime config keys, kill-switches, and A/B experiments can drift even when source code `HEAD` has not moved.
- [ ] **Inside-out audit**: Re-verify recorded L1–L4 hops, `dependsOn`, sibling detail docs (`*.md`), and `anchors[]` against live `HEAD`.
- [ ] **Outside-in audit**: Re-enumerate controllers, MQ listeners, scheduled tasks, and strategy registries to uncover undocumented chains or new dependencies.
- [ ] **Discoverability calibration**: Review `olw eval route` and `olw eval logs` diagnostics to fix missing business `aliases` or ambiguous summaries.

---

## 6. `wiki.config.yaml` `repositories[].localPath` Resolution Rules

When verifying anchors (`--check-anchors`) or running `olw diff-impact`, `open-livex-wiki` resolves each repository's local checkout in this precedence order:

1. **Explicit per-repo overrides** (`repoPaths` in core/MCP options).
2. **`wiki.config.yaml` `repositories[].localPath`**:
   - **Relative paths** (e.g. `../repos/core-service`) are resolved relative to the **directory containing `wiki.config.yaml`** (`wiki.rootDir`). Always use **POSIX forward slashes (`/`)** so paths work across Windows, macOS, and Linux.
   - **Absolute paths** (e.g. `/srv/repos/core-service`) are supported for single-host workstations, but avoid committing machine-specific absolute paths to shared Git repositories.
3. **CLI `--repos-dir <dir>` fallback**: Searches `<reposDir>/<org/repo>`, `<reposDir>/<org/repo>.git`, `<reposDir>/<repoName>`, and `<reposDir>/<repoName>.git` (supporting both working trees and bare Git clones).

---

## 7. Tiered Git Governance Gate & Local Pre-PR Checklist

Every PR runs `olw validate --strict` and `olw gate --base <base> --head <head> --strict --json`:

| Decision | Trigger Condition | Release Action |
| --- | --- | --- |
| **`blocked`** | Any schema/frontmatter error, folder-ID mismatch, missing section, dangling `dependsOn`, broken anchor (`--check-anchors`), or strict warning. | CI fails (exit `1`); PR cannot merge. |
| **`maintainer_review`** | Any file deletion/rename, any edit to governance files (`wiki.config.yaml`, `AGENTS.md`, `MAINTENANCE.md`, `CODEOWNERS`, `.github/`, `.agents/`), any `domain-index/v1` or `infrastructure-index/v1` edit, any scene with `confidence < 0.9`, or any active item in `4. Pending Confirmations`. | Requires explicit CODEOWNER / maintainer approval. |
| **`auto_merge`** | Diff only adds/updates `scene-index/v1` files, all touched scenes satisfy `confidence >= 0.9` and zero pending confirmations, and all strict checks pass. | Eligible for automated squash merge in `wiki-ci.yml`. |

```bash
# Run locally before pushing any candidate PR
olw validate --strict --check-anchors --repos-dir <reposDir>
olw gate --base origin/main --head HEAD --strict --json
olw graph build --out .olw-graph
```
