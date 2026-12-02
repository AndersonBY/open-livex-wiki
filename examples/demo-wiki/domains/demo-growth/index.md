---
schema: domain-index/v1
domainId: demo-growth
title: 示例互动增长
aliases:
  - 互动增长
  - 示例互动
  - 签到领积分
summary: 示例 App 内以签到与积分为核心的互动增长玩法，用于演示 Git Wiki 的域结构与发现路由。
maintainers:
  - "@growth-maintainers"
---

# 示例互动增长

## 域身份与边界

示例 App 内以签到积分为核心的互动增长玩法，覆盖每日签到状态管理、连签奖励计算以及积分商城奖励兑换。本域全部内容为 synthetic 示例文本，不对应任何真实业务。

- **域内场景**：`demo-growth/daily-check-in`（签到领积分）、`demo-growth/points-mall-exchange`（积分商城兑换）、`demo-growth/retention-cost-audit`（留存补贴成本审计 `QRA-2025`）。
- **域外边界**：基础配置与 AB 实验接入归属 `business-infrastructure`；直播间实时互动玩法归属 `live-interaction`。
