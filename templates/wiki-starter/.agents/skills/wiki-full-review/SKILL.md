---
name: wiki-full-review
description: Conduct a periodic full source re-verification and coverage audit across wiki scenes, checking anchors, hidden entry points, runtime config drift, and alias/dependency hygiene.
---

# Skill: `wiki-full-review` (Periodic Full Self-Review)

Diff-only incremental updates cannot catch undocumented entry points, untracked repositories, or runtime config/experiment drift that happened without code commits. Run this skill weekly or before major releases.

## 1. Baseline Structural & Anchor Audit

Run strict validation and anchor verification across the entire wiki:

```bash
olw validate --strict --check-anchors --repos-dir <reposDir> --json
olw diff-impact --repos-dir <reposDir> --json
```

Record all broken anchors, unreachable sources, duplicate aliases, dependency cycles, and stale `commitId` pins.

## 2. Two-Direction Deep Audit Per Target Scene

For each scene scheduled for review (including scenes with **no recent commits**):

1. **Verify Recorded Facts (Inside-Out)**
   - Re-verify every entry point, L1–L4 call hop, config key, experiment flag, DB table, and `dependsOn` target against current `HEAD` and live configuration sources.
   - Confirm sibling detail docs (`*.md`) under `infrastructure-index/v1` match current SDK signatures.
2. **Hunt for Undocumented Coverage Gaps (Outside-In)**
   - Re-enumerate HTTP/RPC/MTOP controllers, MQ listeners, scheduled tasks, strategy registrations, and feature flags in the scene's watched repositories.
   - Identify newly added chains, shadow branches, or cross-domain dependencies missing from Section 3 or `dependsOn`.
3. **Calibrate Discoverability & Confidence**
   - Review recent consumption telemetry or routing eval diagnostics (`olw eval route`) to see if missing aliases or unclear summaries caused routing misses.
   - Recompute `confidenceBreakdown` and set `confidence = min(confidenceBreakdown)`.
   - Resolve closed items in Section 4 (`Pending Confirmations` / `待确认项`) and add any newly discovered ambiguities.

## 3. Produce Candidate Revision & Audit Summary

```bash
olw validate --strict --check-anchors --repos-dir <reposDir>
olw gate --base origin/main --head HEAD --json
olw graph build --out .olw-graph
```

Open a review PR summarizing:
- Audited scenes and updated `commitId` baselines.
- Newly discovered chains, dependencies, or fixed anchors.
- Remaining unresolved `Pending Confirmations` requiring owner sign-off.
