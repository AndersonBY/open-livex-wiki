---
schema: scene-index/v1
sceneId: daily-check-in
title: 签到领积分
aliases:
  - 签到
  - 每日签到
  - 积分签到
summary: 用户通过每日签到累积积分并在积分商城兑换奖励的示例互动玩法。
maintainers:
  - "@growth-maintainers"
confidence: 0.9
confidenceBreakdown:
  architecture: 0.95
  chain: 0.9
  config: 0.92
  experiment: 0.9
dependsOn:
  - business-infrastructure/demo-config-sdk
  - business-infrastructure/experiment-ab-sdk
repositories:
  - repo: demo-team/demo-app-server
    gitUrl: https://example.com/demo-team/demo-app-server.git
    branch: main
    commitId: fb416b93b06677bfdc4b1b88a8b7651b02ef931c
    paths:
      - src/checkin/
anchors:
  - repo: demo-team/demo-app-server
    file: src/checkin/CheckinController.ts
    symbol: initCheckinHome
    kind: function
  - repo: demo-team/demo-app-server
    file: src/checkin/CheckinController.ts
    symbol: doDailyCheckin
    kind: function
  - repo: demo-team/demo-app-server
    file: src/checkin/CheckinService.ts
    symbol: evaluateStreakBonus
    kind: function
---

# 签到领积分

## 1. 业务背景

### 业务定位

签到领积分是示例 App 内面向消费者的日常互动玩法。用户每日签到累积积分，并在积分商城兑换奖励，形成“签到 → 累积积分 → 兑换奖励”的用户激励闭环。本场景为演示用 synthetic 知识，全部业务名称、接口、配置与仓库均为示例文本。

三端分工：前端（H5 页面）负责签到主页的交互承接、签到动画和弹窗展示；客户端（示例 App）通过 H5 容器加载前端页面并提供设备信息和安全能力；服务端负责签到状态管理、积分发放与扣减、活动配置读取。

### 整体架构

```mermaid
flowchart LR
  User["用户"] --> App["客户端 (示例 App H5 容器)"]
  App --> H5["前端 H5 页面 (签到主页)"]
  H5 --> InitApi["签到主页初始化: mtop.example.checkin.init"]
  H5 --> DoApi["每日签到: mtop.example.checkin.do"]
  InitApi --> Service["CheckinService (签到、积分发放、连签激励)"]
  DoApi --> Service
  Service --> Config["business-infrastructure/demo-config-sdk"]
  Service --> AB["business-infrastructure/experiment-ab-sdk"]
  Service --> DB[("user_checkin_record & user_points_ledger")]
```

### 核心接口

| 场景动作 | MTOP 接口 | 服务端入口 |
| --- | --- | --- |
| 签到主页初始化 | `mtop.example.checkin.init` | `CheckinController#initCheckinHome` |
| 每日签到 | `mtop.example.checkin.do` | `CheckinController#doDailyCheckin` |

## 2. 变更历史

| 日期 | 变更摘要 | 源码基线 |
| --- | --- | --- |
| 2026-01-01 | 冷启建档，完成主页初始化与每日签到核心链路核验 | `demo-team/demo-app-server@fb416b93` |

## 3. 链路详解

### 签到主页初始化: mtop.example.checkin.init

- **L1 入口接口**: `mtop.example.checkin.init` -> `CheckinController#initCheckinHome` (`src/checkin/CheckinController.ts`)
- **L2 服务编排**: `CheckinService#loadCheckinHome` 校验用户态并拼装今日签到状态与连续签到天数。
- **L3 核心模块**: 连签状态读取器结合自然日边界判断是否断签。
- **L4 下游依赖 / 配置 / 实验 / 数据库**:
  - **配置**: 通过 `business-infrastructure/demo-config-sdk` 读取 `demo-growth / daily-check-in / checkin.home.v1`。
  - **实验**: 通过 `business-infrastructure/experiment-ab-sdk` 读取 `exp.checkin.home.banner` 控制首页横幅样式。
  - **数据库表**: 读取 `user_checkin_record`（索引 `(user_id, biz_date)`）。

### 每日签到: mtop.example.checkin.do

- **L1 入口接口**: `mtop.example.checkin.do` -> `CheckinController#doDailyCheckin` (`src/checkin/CheckinController.ts`)
- **L2 服务编排**: `CheckinService#doCheckin` 校验幂等键 `(userId, bizDate)`，触发连签奖励计算并写入积分流水。
- **L3 核心模块**: `CheckinService#evaluateStreakBonus` 判断连续签到天数是否达到 7 天奖励阈值。
- **L4 下游依赖 / 配置 / 实验 / 数据库**:
  - **配置**: 通过 `DemoConfig#getData` 读取 `checkin.reward.v1`（`basePoints`、`streakBonusThreshold`、`streakBonusPoints`）。
  - **实验**: `exp.checkin.streak.bonus` 控制连签额外积分实验分桶。
  - **数据库表**: 事务写入 `user_checkin_record`（唯一键 `(user_id, biz_date)`）与 `user_points_ledger`。

## 4. 待确认项

无
