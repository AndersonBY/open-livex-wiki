---
schema: domain-index/v1
domainId: live-interaction
title: 直播间互动玩法
aliases:
  - 直播互动
  - 直播玩法
  - 间内互动
summary: 直播间实时互动与促活玩法域，覆盖主播发红包雨及观众实时抢领奖励等高并发互动场景。
maintainers:
  - "@live-maintainers"
---

# 直播间互动玩法

## 域身份与边界

本域负责直播间内实时互动组件、广播下发与高并发抢领玩法。本域所有场景均为演示用 synthetic 示例内容。

- **域内场景**：`live-interaction/red-packet-rain`（直播间红包雨）。
- **跨域依赖**：红包雨奖励积分沉淀依赖 `demo-growth/daily-check-in` 的积分账本契约，配置与实验依赖 `business-infrastructure`。
