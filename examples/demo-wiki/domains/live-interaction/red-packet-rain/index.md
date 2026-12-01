---
schema: scene-index/v1
sceneId: red-packet-rain
title: 直播间红包雨
aliases:
  - 红包雨
  - 天降红包
  - 直播抢红包
summary: 主播在直播间定时触发红包雨，观众实时点击抢领并结算积分奖励的跨域互动场景。
maintainers:
  - "@live-maintainers"
confidence: 0.91
confidenceBreakdown:
  architecture: 0.94
  chain: 0.91
  config: 0.92
  experiment: 0.93
dependsOn:
  - business-infrastructure/demo-config-sdk
  - business-infrastructure/experiment-ab-sdk
  - demo-growth/daily-check-in
repositories:
  - repo: demo-team/live-interaction-service
    gitUrl: https://example.com/demo-team/live-interaction-service.git
    branch: main
    commitId: c21b11042e2c35166f3d9e3d99d44198a82bab20
    paths:
      - src/redpacket/
anchors:
  - repo: demo-team/live-interaction-service
    file: src/redpacket/RedPacketRainController.ts
    symbol: triggerRedPacketRain
    kind: function
  - repo: demo-team/live-interaction-service
    file: src/redpacket/RedPacketRainController.ts
    symbol: claimRedPacket
    kind: function
  - repo: demo-team/live-interaction-service
    file: src/redpacket/RedPacketRainService.ts
    symbol: settleRedPacketPoints
    kind: function
---

# 直播间红包雨

## 1. 业务背景

### 业务定位

直播间红包雨用于直播高潮阶段拉升停留与互动率：主播或运营定时下发红包雨广播，观众在 15 秒窗口内点击抢领，命中的积分奖励实时写入互动增长积分体系（跨域依赖 `demo-growth/daily-check-in`）。

### 整体架构

```mermaid
flowchart LR
  Host["主播中控"] --> Trigger["mtop.example.live.redpacket.trigger"]
  Viewer["直播间观众"] --> Claim["mtop.example.live.redpacket.claim"]
  Trigger --> RainSvc["RedPacketRainService"]
  Claim --> RainSvc
  RainSvc --> Config["business-infrastructure/demo-config-sdk"]
  RainSvc --> AB["business-infrastructure/experiment-ab-sdk"]
  RainSvc --> CheckinLedger["demo-growth/daily-check-in (积分账本契约)"]
```

## 2. 变更历史

| 日期 | 变更摘要 | 源码基线 |
| --- | --- | --- |
| 2026-01-01 | 冷启建档，梳理红包雨触发与抢领两条核心链路及跨域积分依赖 | `demo-team/live-interaction-service@c21b1104` |

## 3. 链路详解

### 触发直播间红包雨: mtop.example.live.redpacket.trigger

- **L1 入口接口**: `mtop.example.live.redpacket.trigger` -> `RedPacketRainController#triggerRedPacketRain` (`src/redpacket/RedPacketRainController.ts`)
- **L2 服务编排**: `RedPacketRainService#dispatchRoomRain` 校验直播间场次与频控，创建 `rainId` 并广播至间内连接通道。
- **L3 核心模块**: 场次频控器读取活动持续时长（默认 15s）与单场预算上限。
- **L4 下游依赖 / 配置 / 实验 / 数据库**:
  - **配置**: 通过 `business-infrastructure/demo-config-sdk` 读取 `live-interaction / red-packet-rain / rain.rule.v1`。
  - **实验**: 无。
  - **数据库表**: 写入 `live_redpacket_campaign`。

### 抢领红包雨奖励: mtop.example.live.redpacket.claim

- **L1 入口接口**: `mtop.example.live.redpacket.claim` -> `RedPacketRainController#claimRedPacket` (`src/redpacket/RedPacketRainController.ts`)
- **L2 服务编排**: `RedPacketRainService#settleRedPacketPoints` 校验用户单轮抢领资格，按实验分桶计算奖励积分。
- **L3 核心模块**: 跨服务调用积分记账契约（与 `demo-growth/daily-check-in` 共用积分账本规则）入账。
- **L4 下游依赖 / 配置 / 实验 / 数据库**:
  - **配置**: 读取 `rain.reward.v1` 奖池配置。
  - **实验**: 通过 `business-infrastructure/experiment-ab-sdk` 读取 `exp.live.rain.reward_tier` 控制中奖档位。
  - **数据库表**: 写入 `live_redpacket_claim`（唯一键 `(rain_id, user_id)`）并同步积分流水。

## 4. 待确认项

无
