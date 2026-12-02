---
schema: scene-index/v1
sceneId: retention-cost-audit
title: Quarterly Retention Cost Audit (QRA-2025)
aliases:
  - QRA-2025
  - QRA 2025
  - Quarterly Retention Audit
  - 留存补贴成本审计
  - 积分补贴审计
summary: Content-addressed audit scene for QRA-2025 reconciling daily check-in direct point subsidies against total retention budget and Figure 1 cohort breakdown.
maintainers:
  - "@growth-maintainers"
confidence: 0.95
confidenceBreakdown:
  architecture: 0.96
  chain: 0.95
  config: 0.95
  experiment: 0.95
dependsOn:
  - demo-growth/daily-check-in
repositories: []
sources:
  - source: retention-reports
    path: QRA-2025_Quarterly-Retention-Audit.md
    sha256: 3faf9fef37ff56dbdc28696fa29107e75ebca04bde30bc3dff48595b6aff4623
    pageCount: 2
anchors:
  - source: retention-reports
    file: QRA-2025_Quarterly-Retention-Audit.md
    kind: section
    pageRange:
      - 1
      - 2
    sectionTitle: "Section 1: Quarterly Retention Subsidy Baseline & Section 2: Figure Breakdown"
    handle: SEC-1
  - source: retention-reports
    file: QRA-2025_Quarterly-Retention-Audit.md
    kind: figure
    pageRange:
      - 2
      - 2
    sectionTitle: "Figure 1: Direct Point Subsidy by Check-In Cohort (QRA-2025)"
    assetId: img_qra_2025_fig1
    handle: FIG-1
    scopeNote: "Chart bars cover direct point subsidies only; total retention budget also includes push-channel infrastructure costs."
---

# Quarterly Retention Cost Audit (QRA-2025)

## 1. Business Background

This scene models the synthetic **QRA-2025 Quarterly Retention Subsidy Audit** (`QRA 2025`) pinned by SHA-256 to the `retention-reports` corpus (`corpus/QRA-2025_Quarterly-Retention-Audit.md`). It demonstrates pure document/corpus pinning (`repositories: []` + `sources[].sha256`) alongside multimodal evidence anchors (`section` and `figure`) linked to the live `demo-growth/daily-check-in` gameplay scene.

- **Scope Boundary**: Tracks FY2025 Q4 retention subsidy totals (1.42M USD direct point subsidies + 0.28M USD push-channel infrastructure = 1.70M USD total retention budget) and Figure 1 (`[FIG-1]`, `img_qra_2025_fig1`) cohort breakdowns.
- **Citation Integrity**: When quoting Figure 1 (`[FIG-1]`), always preserve its scope qualifier: chart bars cover direct point subsidies only; total retention budget also includes push-channel infrastructure costs.

## 2. Change History

| Date | Summary | Source Baseline |
| --- | --- | --- |
| 2026-02-01 | Initial content-addressed scene creation for QRA-2025 with section (`SEC-1`) and figure (`FIG-1`) anchors | `retention-reports:QRA-2025_Quarterly-Retention-Audit.md@3faf9fef37ff` |

## 3. Chain Details

### Chain 1: QRA-2025 Direct Subsidy Reconciliation & Figure Audit

- **L1 Entry Evidence**: `[SEC-1]` (`QRA-2025_Quarterly-Retention-Audit.md`, pp. 1–2) establishes the FY2025 Q4 baseline separating direct point subsidies (1.42M USD) from push-channel infrastructure costs (0.28M USD).
- **L2 Visual Breakdown**: `[FIG-1]` (`img_qra_2025_fig1`, p. 2) disaggregates direct point subsidies by check-in cohort (Day 1–3: 0.38M USD; Day 4–6: 0.41M USD; Day 7+ streak bonus: 0.63M USD).
- **L3 Cross-Scene Linkage**: Reconciles cohort bonus issuance against `demo-growth/daily-check-in` (`mtop.example.checkin.do` and `checkin.reward.v1`).
- **L4 Downstream / Caveats**: Figure bars exclude push-channel infrastructure overhead (`0.28M USD`); total retention budget must sum both line items (`1.70M USD`).

## 4. Pending Confirmations

None
