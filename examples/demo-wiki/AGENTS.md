# AGENTS.md — `demo-livex-wiki` Consumption Contract

This repository is a runnable **LiveX Wiki** example demonstrating OKF-compatible domain/scene/shared-infrastructure modeling, progressive consumption, multi-repo `diff-impact`, and 4D routing evaluation.

## 1. Read-Only Consumption Boundary

- Normal coding, debugging, and impact-analysis tasks are **strictly read-only** against `domains/`.
- Never write unverified assumptions into wiki files during consumption; switch to an explicit maintenance flow defined in [MAINTENANCE.md](./MAINTENANCE.md) to propose updates.

## 2. Five-Step Progressive Consumption Flow

1. **Discover Domains**: Run `discover_domains` (or `olw discover --wiki examples/demo-wiki --json`) to inspect domain IDs, aliases, and 1-line summaries.
2. **Select Scene**: Run `discover_scenes` for candidate domain(s), then read the **full** domain `index.md` and **full** matched scene `index.md`.
3. **Select Core Chain**: From `3. 链路详解`, select only the interface chain(s) relevant to the current task.
4. **Expand Direct Dependencies**: Query `get_relations` (or `olw relations <domain>/<scene> --direction deps --depth 1 --json`), track a `visited` set, and read only required `dependsOn` entries (such as `business-infrastructure/demo-config-sdk` and its sibling docs `initBiz.md` / `getData.md`).
5. **Verify Against Live Sources**: Check live repository checkouts against pinned `commitId` and `anchors`, outputting an `Assertion -> Live Evidence -> Verdict` verification table.

## 3. Hard Stop Conditions

- Stop expanding once evidence is sufficient.
- Stop on cycle/duplicate or miss and report a knowledge coverage gap.
- Never treat items under `4. 待确认项` (`4. Pending Confirmations`) as verified facts.
- Never infer "no impact" when a source checkout is unreachable or an anchor is broken.
