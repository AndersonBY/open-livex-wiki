---
schema: scene-index/v1
sceneId: points-mall-exchange
title: 积分商城兑换
aliases:
  - 积分商城
  - 积分兑换
  - 奖励核销
summary: 用户消费签到及互动玩法累积的积分，在积分商城中兑换虚拟权益或优惠券的核销链路。
maintainers:
  - "@growth-maintainers"
confidence: 0.92
confidenceBreakdown:
  architecture: 0.95
  chain: 0.92
  config: 0.92
  experiment: 0.95
dependsOn:
  - demo-growth/daily-check-in
  - business-infrastructure/demo-config-sdk
repositories:
  - repo: demo-team/demo-app-server
    gitUrl: https://example.com/demo-team/demo-app-server.git
    branch: main
    commitId: fb416b93b06677bfdc4b1b88a8b7651b02ef931c
    paths:
      - src/mall/
anchors:
  - repo: demo-team/demo-app-server
    file: src/mall/PointsMallController.ts
    symbol: exchangeReward
    kind: function
  - repo: demo-team/demo-app-server
    file: src/mall/PointsMallService.ts
    symbol: redeemPointsForReward
    kind: function
---

# 积分商城兑换

## 1. 业务背景

### 业务定位

积分商城兑换承接 `demo-growth/daily-check-in` 产出的用户积分资产，提供 SKU 展示、库存校验、积分扣减与权益履约闭环，保证单次兑换幂等不超发。

### 整体架构

```mermaid
flowchart LR
  User["用户"] --> MallApi["mtop.example.mall.exchange"]
  MallApi --> MallSvc["PointsMallService"]
  MallSvc --> Config["business-infrastructure/demo-config-sdk"]
  MallSvc --> Ledger[("user_points_ledger (共享积分账本)")]
  MallSvc --> OrderDB[("points_mall_order")]
```

## 2. 变更历史

| 日期 | 变更摘要 | 源码基线 |
| --- | --- | --- |
| 2026-01-01 | 冷启建档，确认积分兑换与签到积分账本的直接依赖关系 | `demo-team/demo-app-server@fb416b93` |

## 3. 链路详解

### 积分兑换奖励: mtop.example.mall.exchange

- **L1 入口接口**: `mtop.example.mall.exchange` -> `PointsMallController#exchangeReward` (`src/mall/PointsMallController.ts`)
- **L2 服务编排**: `PointsMallService#redeemPointsForReward` 按 `requestId` 执行幂等校验，锁定 SKU 库存并扣减积分。
- **L3 核心模块**: 积分账本扣减器校验可用余额与 `demo-growth/daily-check-in` 写入的 `user_points_ledger` 保持一致。
- **L4 下游依赖 / 配置 / 实验 / 数据库**:
  - **配置**: 通过 `business-infrastructure/demo-config-sdk` 读取 `demo-growth / points-mall / mall.sku.v1`。
  - **实验**: 无。
  - **数据库表**: 更新 `user_points_ledger`，写入 `points_mall_order`（唯一键 `request_id`）。

## 4. 待确认项

无
