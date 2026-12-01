---
schema: infrastructure-index/v1
sceneId: experiment-ab-sdk
title: AB实验分流接入
aliases:
  - AB实验
  - ExperimentAbSdk
  - 实验分桶
summary: 统一的客户端与服务端 AB 实验分桶与曝光打点 SDK 接入规范。
maintainers:
  - "@infra-maintainers"
dependsOn: []
repositories:
  - repo: demo-team/demo-common-libs
    gitUrl: https://example.com/demo-team/demo-common-libs.git
    branch: main
    commitId: 6eeff0a2ce76bb2d29322e6e716215d9a1380252
    paths:
      - src/experiment/
confidence: 0.94
anchors:
  - repo: demo-team/demo-common-libs
    file: src/experiment/ExperimentAbSdk.ts
    symbol: ExperimentAbSdk
    kind: class
  - repo: demo-team/demo-common-libs
    file: src/experiment/ExperimentAbSdk.ts
    symbol: assignBucket
    kind: function
---

# AB实验分流接入

## 适用场景

为互动增长与直播间玩法提供确定性用户分桶（`control` / `treatment_a` / `treatment_b`）及实验曝光上报能力。

## 服务说明

| 接口类型 | 服务接口 | 能力 |
| --- | --- | --- |
| SDK | `ExperimentAbSdk#assignBucket` | 基于 `experimentKey` 与 `userId` 计算稳定分桶 |
| SDK | `ExperimentAbSdk#exposeVariation` | 命中实验策略后上报曝光事件用于归因分析 |

## 约束条件

1. 必须在命中核心分支逻辑时显式调用 `exposeVariation`，避免过早曝光污染实验指标。
2. 实验下线或全量后需同步清理场景文档中的实验键并更新 `confidenceBreakdown.experiment`。
