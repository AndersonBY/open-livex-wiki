# MAINTENANCE.md — `demo-livex-wiki` Lifecycle, Rubric & Governance

This manual governs knowledge production, incremental self-updates, periodic reviews, and tiered Git releases for `examples/demo-wiki/` (`demo-livex-wiki`).

---

## 1. OKF Contracts & Maintenance Skills

- **Domains (`domain-index/v1`)**: `domains/<domainId>/index.md` (`demo-growth`, `live-interaction`, `business-infrastructure`).
- **Scenes (`scene-index/v1`)**: `domains/<domainId>/<sceneId>/index.md` — 4 mandatory sections (`1. Business Background`, `2. Change History`, `3. Chain Details`, `4. Pending Confirmations`), commit-pinned `repositories[]`, optional `anchors[]`, and `confidence === min(confidenceBreakdown)`.
- **Shared Infrastructure (`infrastructure-index/v1`)**: `domains/business-infrastructure/<sceneId>/index.md` (+ optional sibling detail docs like `initBiz.md`, `getData.md`). Never auto-merged.
- **Skills**:
  - Cold-start production: `.agents/skills/wiki-bootstrap/SKILL.md`
  - Incremental diff-impact sync: `.agents/skills/wiki-incremental-update/SKILL.md`
  - Periodic full self-review: `.agents/skills/wiki-full-review/SKILL.md`
  - Read-only consumption: `.agents/skills/wiki-consume/SKILL.md`

---

## 2. Cold-Start 4-Step Production Protocol (`wiki-bootstrap`)

1. **Pin Repo Commit SHAs & Environment**: Record immutable 40-char SHAs (`git rev-parse HEAD`), target branch, and config/experiment environment before inspecting code.
2. **Two-Pass Cross-Terminology Search**:
   - **Pass 1 (Business Terms)**: Search by business behavior, UI copy, PRD wording, and aliases (e.g. `签到`, `红包雨`, `积分兑换`) to identify candidate entry points.
   - **Pass 2 (Code Symbols)**: Pivot from confirmed MTOP/RPC APIs (`mtop.example.checkin.do`), classes (`CheckinService`), config keys, and event names to find callers, clients, and strategy implementations missed in Pass 1.
3. **Forward Entry-to-DB + Reverse Caller/Compensation Trace**: Trace L1 Entry -> L2 Orchestration -> L3 Core Module -> L4 Downstream/Config/Experiment/DB, then check callers, registries, strategy families, and compensation handlers to confirm completeness.
4. **Compile Verified Chains & Isolate Unverified Items**: Write verified L1–L4 paths and `anchors[]` in Sections 1–3; place all unclosed gaps in `4. Pending Confirmations` (`4. 待确认项`).

---

## 3. 4D Confidence Rubric (`confidenceBreakdown`) & Pending Isolation

`confidence` MUST equal `min(architecture, chain, config, experiment)` (enforced by `olw validate`). Any scene with `confidence < 0.9` or any active item in `4. Pending Confirmations` escalates to `maintainer_review`:

| Dimension | `0.90 – 1.00` (Auto-Merge Eligible) | `0.70 – 0.89` (Maintainer Review) | `< 0.70` (Draft) |
| --- | --- | --- | --- |
| **`architecture`** | Domain boundary, owner, and `dependsOn` verified against code. | Minor cross-domain ownership nuance pending owner review. | Boundary unclear. |
| **`chain`** | Full L1–L4 code path, error/compensation branches, and `anchors[]` verified at pinned SHA. | Main happy path verified; secondary paths/strategies incomplete. | Inferred from PRD/docs without code trace. |
| **`config`** | Config keys, defaults, fallback, and kill-switch verified in code & live config source. | Keys found in code; live defaults/overrides unconfirmed. | Assumed or unreachable. |
| **`experiment`** | A/B buckets, rollout switches, and defaults verified (or `1.0` if none apply). | Hooks found in code; bucket rules unconfirmed. | Unverified experiment gating. |

- **Pending Confirmations Isolation**: Never mix unverified items into Sections 1–3, and never trust Section 4 as verified facts during consumption. Use `None` / `无` only when every item is resolved.

---

## 4. Incremental Update, Periodic Review & `localPath` Rules

- **Incremental Update Checklist**: Run `olw diff-impact`, triage `direct` + 1-hop `dependent` + `unverified_source` (never infer "no impact" when a repo is unreachable), update only semantically affected sections + `2. Change History` + `commitId` pins, and re-verify anchors.
- **Periodic Full Self-Review Checklist**: Run `olw validate --strict --check-anchors`, re-enumerate entry points/strategies outside existing anchors, **check runtime config & experiment drift even on scenes with zero recent commits**, and calibrate aliases using `olw eval route` / `olw eval logs`.
- **`wiki.config.yaml` `repositories[].localPath` Resolution**:
  - Relative paths are resolved from the directory containing `wiki.config.yaml` (`examples/demo-wiki/`); prefer POSIX forward slashes (`/`).
  - Absolute host paths work locally (avoid committing machine-specific paths); CI and shared runs prefer `--repos-dir <dir>` (which checks `<reposDir>/<org/repo>`, `<reposDir>/<org/repo>.git`, `<reposDir>/<repoName>`, `<reposDir>/<repoName>.git`).

---

## 5. Local Verification Commands

```bash
# 1. Validate OKF frontmatter, sections, and dependency graph strictly
olw validate --wiki examples/demo-wiki --strict

# 2. Generate deterministic mock git repos & test diff-impact + live anchors
node examples/demo-wiki/fixtures/setup-mock-repos.mjs .tmp/demo-repos
olw validate --wiki examples/demo-wiki --strict --check-anchors --repos-dir .tmp/demo-repos
olw diff-impact --wiki examples/demo-wiki --repos-dir .tmp/demo-repos --json

# 3. Run 4D routing evaluation & consumption telemetry report
olw eval route --wiki examples/demo-wiki \
  --dataset examples/demo-wiki/eval/routing-dataset.json \
  --predictions examples/demo-wiki/eval/routing-predictions.json
olw eval logs --file examples/demo-wiki/eval/consumption-logs.json

# 4. Build static knowledge graph bundle
olw graph build --wiki examples/demo-wiki --repos-dir .tmp/demo-repos --out .tmp/demo-graph
```
