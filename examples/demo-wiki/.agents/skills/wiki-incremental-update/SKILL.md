---
name: wiki-incremental-update
description: Perform diff-impact-driven incremental wiki updates by comparing pinned scene commitIds against target repository HEADs, re-verifying impacted chains and 1-hop dependents, and submitting a gated PR.
---

# Skill: `wiki-incremental-update` (Diff-Impact Self-Update)

Use this skill during daily syncs or post-release maintenance to keep scenes synchronized with source repository changes.

## 1. Detect Impacted Scenes Deterministically

Run `analyze_diff_impact` (MCP) or CLI:

```bash
olw diff-impact --repos-dir <reposDir> --json
```

Inspect:
- `impactedScenes` with `impactType: "direct"` (watched paths changed or anchors broke between pinned `commitId` and `HEAD`).
- `impactedScenes` with `impactType: "dependent"` (1-hop reverse dependents whose integration assumptions may be affected).
- `impactedScenes` with `impactType: "unverified_source"` (unreachable checkouts — **never assume zero impact**; report or restore checkout first).

## 2. Investigate & Re-Verify Per Scene

Work in an isolated candidate Git branch (one logical scene or tightly coupled batch per PR):

1. Inspect `git diff <pinnedCommitId>..<headCommitId> -- <paths>` in each impacted repository.
2. Check whether business behavior, L1–L4 interface chains, configs, experiments, DB tables, `dependsOn`, or `anchors` actually changed.
3. For 1-hop `dependent` scenes, verify whether their usage of the upstream contract is still accurate.
4. **Minimal Semantic Revision**:
   - If the diff is pure formatting/unrelated refactoring and all chains/anchors remain valid, update only `repositories[].commitId` (or skip committing if no semantic or pin update is needed).
   - If chains, anchors, or rules changed, update the affected sections, append a concise entry in `2. Change History` (`2. 变更历史`), update `repositories[].commitId`, and recalculate `confidenceBreakdown` + `confidence = min(...)`.
   - Record any unverified runtime config or ambiguous business change under `4. Pending Confirmations` (`4. 待确认项`), which automatically routes the PR to `maintainer_review`.

## 3. Quality Gate & Release Check

Before pushing the candidate branch, run:

```bash
olw validate --strict --check-anchors --repos-dir <reposDir>
olw gate --base origin/main --head HEAD --json
```

- If `decision` is `blocked`, fix all schema/graph/anchor issues immediately.
- If `decision` is `maintainer_review`, summarize the reasons (e.g. `infrastructure-index/v1` edit, `confidence < 0.9`, or active pending items) in the PR description for CODEOWNERS.
- If `decision` is `auto_merge`, the PR qualifies for automated merge once CI passes.
