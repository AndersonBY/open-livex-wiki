import type { GraphData, GraphEdge, GraphNode } from "@open-livex-wiki/core/browser";

/**
 * Rich synthetic `livex-graph/v1` dataset used ONLY when `?demo=1` is explicitly passed in URL
 * or inside automated unit tests.
 */
export function createDemoGraphData(): GraphData {
  const nodes: GraphNode[] = [
    {
      id: "business-infrastructure",
      type: "domain",
      domainId: "business-infrastructure",
      title: "基建域",
      aliases: ["业务基础设施", "公共底座", "business-infrastructure"],
      summary: "沉淀跨业务域复用的动态配置、AB 实验分流、限流防刷与账本幂等客户端等共享知识。",
      maintainers: ["@infra-arch", "@livex-core"],
      path: "domains/business-infrastructure/index.md",
      dependsOn: [],
      repositories: [],
      markdown: `## 域身份与边界

基建域（\`business-infrastructure\`）承载跨互动业务域复用的公共 SDK、接入契约与平台护栏规范。

- **准入标准**：被 2 个及以上业务场景直接依赖的公共能力，独立建档为 \`infrastructure-index/v1\`。
- **治理规则**：所有针对共享知识的变更默认触发 Owner 人工审批，禁止自动合并。`,
    },
    {
      id: "demo-growth",
      type: "domain",
      domainId: "demo-growth",
      title: "示例互动增长",
      aliases: ["互动增长", "用户促活", "签到领积分"],
      summary: "负责用户日常签到、积分商城兑换、裂变拉新与首播促活等增长闭环场景。",
      maintainers: ["@growth-owner", "@checkin-dev"],
      path: "domains/demo-growth/index.md",
      dependsOn: [],
      repositories: [],
      markdown: `## 域身份与边界

\`demo-growth\` 聚焦直播间外与直播间内的用户促活与积分留存闭环。

- **核心场景**：签到领积分、积分商城兑换、裂变助力领券、新客首播礼包。
- **外部边界**：底层权益发放统一走基建域 \`reward-ledger-client\` 幂等入账。`,
    },
    {
      id: "live-interaction",
      type: "domain",
      domainId: "live-interaction",
      title: "直播间互动玩法",
      aliases: ["互动玩法", "红包雨", "主播PK"],
      summary: "覆盖直播间高并发实时互动场景，包含红包雨、主播连麦 PK 投票与答题冲顶。",
      maintainers: ["@live-play-owner", "@realtime-dev"],
      path: "domains/live-interaction/index.md",
      dependsOn: [],
      repositories: [],
      markdown: `## 域身份与边界

\`live-interaction\` 负责直播间百万级并发下的实时互动玩法编排与状态同步。`,
    },
    {
      id: "creator-incentive",
      type: "domain",
      domainId: "creator-incentive",
      title: "主播成长激励",
      aliases: ["主播激励", "流量加热", "等级结算"],
      summary: "围绕开播任务、主播等级日结与流量加热卡发放构建供给侧激励体系。",
      maintainers: ["@creator-ops-tech"],
      path: "domains/creator-incentive/index.md",
      dependsOn: [],
      repositories: [],
      markdown: `## 域身份与边界

\`creator-incentive\` 管理主播侧任务激励计算、开播时长核销与加热券投放。`,
    },
    // Shared Infrastructure (03 知识)
    {
      id: "business-infrastructure/demo-config-sdk",
      type: "infrastructure",
      domainId: "business-infrastructure",
      sceneId: "demo-config-sdk",
      title: "通用动态配置 SDK",
      aliases: ["ConfigSDK", "动态开关", "initBiz"],
      summary: "提供毫秒级热更新的业务参数读取、分桶灰度覆盖与默认值兜底契约。",
      maintainers: ["@infra-arch"],
      path: "domains/business-infrastructure/demo-config-sdk/index.md",
      confidence: 0.96,
      confidenceBreakdown: { architecture: 0.98, chain: 0.96, config: 0.97, experiment: 0.96 },
      dependsOn: [],
      dependents: [
        "creator-incentive/anchor-level-settlement",
        "demo-growth/daily-check-in",
        "demo-growth/invite-fission-task",
        "demo-growth/points-mall-exchange",
        "live-interaction/anchor-pk-vote",
        "live-interaction/red-packet-rain",
      ],
      repositories: [
        {
          repo: "demo-common-libs",
          gitUrl: "https://github.com/example/demo-common-libs.git",
          branch: "main",
          commitId: "a7c16bf6c9ba4d1088e12ef0192b34c190a1b2c3",
          paths: ["packages/config-sdk/src/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      detailPaths: [
        "domains/business-infrastructure/demo-config-sdk/initBiz.md",
        "domains/business-infrastructure/demo-config-sdk/getData.md",
      ],
      markdown: `## 接入指南与公共约束

1. 业务启动期必须调用 \`ConfigClient.initBiz(namespace)\` 完成本地快照预热。
2. 读取配置统一通过 \`ConfigClient.getData<T>(key, fallback)\`，严禁裸读未设兜底值的远程键。

| 接口 | 用途 | 详情文档 |
| --- | --- | --- |
| \`initBiz\` | 注册命名空间与监听热更新 | \`initBiz.md\` |
| \`getData\` | 类型安全读取与兜底回退 | \`getData.md\` |`,
    },
    {
      id: "business-infrastructure/experiment-ab-sdk",
      type: "infrastructure",
      domainId: "business-infrastructure",
      sceneId: "experiment-ab-sdk",
      title: "直播 AB 实验分流 SDK",
      aliases: ["ABSDK", "实验分桶", "hitLayer"],
      summary: "统一正交实验层人群命中判定、曝光埋点染色与白名单强制命中逻辑。",
      maintainers: ["@infra-arch", "@data-exp"],
      path: "domains/business-infrastructure/experiment-ab-sdk/index.md",
      confidence: 0.94,
      confidenceBreakdown: { architecture: 0.95, chain: 0.95, config: 0.94, experiment: 0.94 },
      dependsOn: ["business-infrastructure/demo-config-sdk"],
      dependents: [
        "demo-growth/daily-check-in",
        "demo-growth/new-user-welcome-pack",
        "live-interaction/quiz-challenge",
        "live-interaction/red-packet-rain",
      ],
      repositories: [
        {
          repo: "demo-common-libs",
          gitUrl: "https://github.com/example/demo-common-libs.git",
          branch: "main",
          commitId: "a7c16bf6c9ba4d1088e12ef0192b34c190a1b2c3",
          paths: ["packages/experiment-ab-sdk/src/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      markdown: `## 接入指南与公共约束

调用 \`ExperimentClient.evaluate(uid, layerKey)\` 获取正交分层实验桶参数并自动写入曝光 traceId。`,
    },
    {
      id: "business-infrastructure/rate-limiter-starter",
      type: "infrastructure",
      domainId: "business-infrastructure",
      sceneId: "rate-limiter-starter",
      title: "分布式限流防刷组件",
      aliases: ["RateLimiter", "防刷限流", "滑窗限流"],
      summary: "基于 Redis Lua 令牌桶与房间级本地降级开关的高并发脉冲削峰组件。",
      maintainers: ["@stability-team"],
      path: "domains/business-infrastructure/rate-limiter-starter/index.md",
      confidence: 0.93,
      dependsOn: [],
      dependents: ["live-interaction/anchor-pk-vote", "live-interaction/red-packet-rain"],
      repositories: [
        {
          repo: "demo-common-libs",
          gitUrl: "https://github.com/example/demo-common-libs.git",
          branch: "main",
          commitId: "a7c16bf6c9ba4d1088e12ef0192b34c190a1b2c3",
          paths: ["packages/rate-limiter/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      markdown: `## 接入指南与公共约束

秒杀与红包雨入口必须同时配置 UID 维度频控与 RoomID 维度总吞吐阈值。`,
    },
    {
      id: "business-infrastructure/reward-ledger-client",
      type: "infrastructure",
      domainId: "business-infrastructure",
      sceneId: "reward-ledger-client",
      title: "权益账本幂等客户端",
      aliases: ["积分账本", "RewardLedger", "幂等发奖"],
      summary: "提供基于业务幂等单号（bizOrderId）的积分入账、扣减与冲正流水能力。",
      maintainers: ["@ledger-owner"],
      path: "domains/business-infrastructure/reward-ledger-client/index.md",
      confidence: 0.95,
      dependsOn: [],
      dependents: [
        "creator-incentive/anchor-level-settlement",
        "demo-growth/daily-check-in",
        "demo-growth/points-mall-exchange",
        "live-interaction/red-packet-rain",
      ],
      repositories: [
        {
          repo: "demo-common-libs",
          gitUrl: "https://github.com/example/demo-common-libs.git",
          branch: "main",
          commitId: "a7c16bf6c9ba4d1088e12ef0192b34c190a1b2c3",
          paths: ["packages/reward-ledger-client/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      markdown: `## 接入指南与公共约束

所有积分与红包入账调用必须携带确定性 \`bizOrderId = "{scene}:{uid}:{bizDate}"\` 防止重复发放。`,
    },
    // Scenes in demo-growth (02 场景)
    {
      id: "demo-growth/daily-check-in",
      type: "scene",
      domainId: "demo-growth",
      sceneId: "daily-check-in",
      title: "签到领积分",
      aliases: ["每日签到", "连签奖励", "checkin"],
      summary: "用户每日进入活动页查询连签进度并完成签到领奖，支持连签阶梯翻倍实验。",
      maintainers: ["@growth-owner", "@checkin-dev"],
      path: "domains/demo-growth/daily-check-in/index.md",
      confidence: 0.92,
      confidenceBreakdown: { architecture: 0.96, chain: 0.92, config: 0.94, experiment: 0.92 },
      dependsOn: [
        "business-infrastructure/demo-config-sdk",
        "business-infrastructure/experiment-ab-sdk",
        "business-infrastructure/reward-ledger-client",
      ],
      dependents: ["demo-growth/points-mall-exchange", "live-interaction/red-packet-rain"],
      repositories: [
        {
          repo: "demo-app-server",
          gitUrl: "https://github.com/example/demo-app-server.git",
          branch: "main",
          commitId: "4f8b92e17c3a65d09e1123456789abcdef012345",
          paths: ["src/modules/checkin/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      markdown: `## 1. 业务背景

签到领积分（\`demo-growth/daily-check-in\`）是用户每日促活主入口，暴露两个核心接口：
- \`mtop.example.checkin.init\`：面板状态与连签阶梯预览
- \`mtop.example.checkin.do\`：执行当日签到并发放积分

## 2. 变更历史

- \`2026-11-18\`：接入 \`experiment-ab-sdk\` 支持 7 日连签惊喜翻倍实验。

## 3. 链路详解

\`\`\`mermaid
flowchart LR
  L1["L1 CheckInController"] --> L2["L2 CheckInOrchestrator"]
  L2 --> L3["L3 StreakDomainService"]
  L3 --> L4A["L4 demo-config-sdk"]
  L3 --> L4B["L4 reward-ledger-client"]
\`\`\`

- **L1 接口层**：\`CheckInController.doCheckIn\` 校验登录态与基础参数。
- **L2 编排层**：\`CheckInOrchestrator\` 串联分桶实验、连签计算与账本发放。
- **L3 核心模块**：\`StreakDomainService\` 计算自然日窗口连签天数。
- **L4 下游与配置**：读取 \`checkin.streak_rewards\` 动态配置并调用 \`reward-ledger-client\` 入账。

## 4. 待确认项

无`,
    },
    {
      id: "demo-growth/points-mall-exchange",
      type: "scene",
      domainId: "demo-growth",
      sceneId: "points-mall-exchange",
      title: "积分商城兑换",
      aliases: ["积分兑券", "商城核销"],
      summary: "校验用户可用积分余额与连签等级门槛，原子扣减积分并发放实物/虚拟权益券。",
      maintainers: ["@growth-owner"],
      path: "domains/demo-growth/points-mall-exchange/index.md",
      confidence: 0.9,
      confidenceBreakdown: { architecture: 0.93, chain: 0.9, config: 0.92, experiment: 0.91 },
      dependsOn: [
        "demo-growth/daily-check-in",
        "business-infrastructure/demo-config-sdk",
        "business-infrastructure/reward-ledger-client",
      ],
      dependents: [],
      repositories: [
        {
          repo: "demo-app-server",
          gitUrl: "https://github.com/example/demo-app-server.git",
          branch: "main",
          commitId: "4f8b92e17c3a65d09e1123456789abcdef012345",
          paths: ["src/modules/mall/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: true,
      staleReason: "demo-app-server HEAD 新增库存预占脚本，距锚定 commit 落后 2 个提交",
      markdown: `## 1. 业务背景

承接用户签到沉淀的积分资产，提供限时秒杀券与主播粉丝牌兑换。

## 2. 变更历史

- \`2026-11-22\`：新增连签满 3 天专属兑换门槛校验。

## 3. 链路详解

- **L1 接口层**：\`PointsMallController.exchange\`
- **L2 编排层**：\`MallExchangeWorkflow\` 先查连签资格，再冻结库存并扣减账本积分。

## 4. 待确认项

无`,
    },
    {
      id: "demo-growth/invite-fission-task",
      type: "scene",
      domainId: "demo-growth",
      sceneId: "invite-fission-task",
      title: "裂变助力领券",
      aliases: ["好友助力", "拉新裂变"],
      summary: "发起人与被邀好友绑定助力关系，通过风控反作弊核验后阶梯开奖。",
      maintainers: ["@growth-owner"],
      path: "domains/demo-growth/invite-fission-task/index.md",
      confidence: 0.84,
      confidenceBreakdown: { architecture: 0.9, chain: 0.86, config: 0.88, experiment: 0.84 },
      dependsOn: ["business-infrastructure/demo-config-sdk"],
      dependents: [],
      repositories: [
        {
          repo: "demo-app-server",
          gitUrl: "https://github.com/example/demo-app-server.git",
          branch: "main",
          commitId: "4f8b92e17c3a65d09e1123456789abcdef012345",
          paths: ["src/modules/fission/"],
        },
      ],
      hasPendingConfirmations: true,
      stale: false,
      markdown: `## 1. 业务背景

负责大促期社交分享拉新助力任务与设备指纹去重校验。

## 2. 变更历史

- \`2026-11-15\`：初始化场景文档。

## 3. 链路详解

- **L1 接口层**：\`FissionController.assist\`
- **L2 编排层**：\`FissionAssistService\` 调用风控评分与进度累加。

## 4. 待确认项

- [待核实] 跨端唤端场景下渠道归因超时阈值在配置中心线上真实取值待运营平台核对。`,
    },
    {
      id: "demo-growth/new-user-welcome-pack",
      type: "scene",
      domainId: "demo-growth",
      sceneId: "new-user-welcome-pack",
      title: "新客首播礼包",
      aliases: ["首进直播间礼包", "新人红包"],
      summary: "针对近 30 天未观看直播的召回与纯新客展示首播停留倒计时礼盒。",
      maintainers: ["@checkin-dev"],
      path: "domains/demo-growth/new-user-welcome-pack/index.md",
      confidence: 0.91,
      dependsOn: ["business-infrastructure/experiment-ab-sdk"],
      dependents: [],
      repositories: [
        {
          repo: "demo-app-server",
          gitUrl: "https://github.com/example/demo-app-server.git",
          branch: "main",
          commitId: "4f8b92e17c3a65d09e1123456789abcdef012345",
          paths: ["src/modules/welcome/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      markdown: `## 1. 业务背景

新客进入直播间停留满 15 秒即可拆开欢迎礼盒。

## 2. 变更历史

- \`2026-11-20\`：完成双人群实验合并。

## 3. 链路详解

- **L1 接口层**：\`WelcomePackController.claim\`

## 4. 待确认项

无`,
    },
    // Scenes in live-interaction (02 场景)
    {
      id: "live-interaction/red-packet-rain",
      type: "scene",
      domainId: "live-interaction",
      sceneId: "red-packet-rain",
      title: "直播间红包雨",
      aliases: ["整点红包雨", "天降红包"],
      summary: "整点触发全屏红包雨倒计时，支持高并发防刷削峰、连签加成系数与实时入账。",
      maintainers: ["@live-play-owner", "@realtime-dev"],
      path: "domains/live-interaction/red-packet-rain/index.md",
      confidence: 0.93,
      confidenceBreakdown: { architecture: 0.95, chain: 0.93, config: 0.94, experiment: 0.93 },
      dependsOn: [
        "business-infrastructure/demo-config-sdk",
        "business-infrastructure/experiment-ab-sdk",
        "business-infrastructure/rate-limiter-starter",
        "business-infrastructure/reward-ledger-client",
        "demo-growth/daily-check-in",
      ],
      dependents: [],
      repositories: [
        {
          repo: "live-interaction-service",
          gitUrl: "https://github.com/example/live-interaction-service.git",
          branch: "main",
          commitId: "91d0e4f28a3c7b6512340987fedcba6543210fed",
          paths: ["src/plays/red-packet-rain/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      markdown: `## 1. 业务背景

S 级直播间峰值百万 QPS 互动发奖玩法，结合用户连签活跃度动态提升中奖权重。

## 2. 变更历史

- \`2026-11-25\`：联动 \`demo-growth/daily-check-in\` 连签加成倍率。

## 3. 链路详解

- **L1 接口层**：\`RedPacketRainController.grab\`
- **L2 编排层**：\`RainGrabOrchestrator\` 先过 \`rate-limiter-starter\`，再算概率并落账本。

## 4. 待确认项

无`,
    },
    {
      id: "live-interaction/anchor-pk-vote",
      type: "scene",
      domainId: "live-interaction",
      sceneId: "anchor-pk-vote",
      title: "主播连麦 PK 投票",
      aliases: ["连麦PK", "助力值PK"],
      summary: "双直播间实时同步 PK 进度条、秒级阵营排行榜广播与绝杀时刻加成。",
      maintainers: ["@realtime-dev"],
      path: "domains/live-interaction/anchor-pk-vote/index.md",
      confidence: 0.91,
      dependsOn: [
        "business-infrastructure/demo-config-sdk",
        "business-infrastructure/rate-limiter-starter",
      ],
      dependents: [],
      repositories: [
        {
          repo: "live-interaction-service",
          gitUrl: "https://github.com/example/live-interaction-service.git",
          branch: "main",
          commitId: "91d0e4f28a3c7b6512340987fedcba6543210fed",
          paths: ["src/plays/pk-vote/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      markdown: `## 1. 业务背景

主播连麦对战期间观众投票与礼物积分实时汇总。

## 2. 变更历史

- \`2026-11-19\`：补充绝杀 30 秒倍率配置说明。

## 3. 链路详解

- **L1 接口层**：\`PkVoteController.vote\`

## 4. 待确认项

无`,
    },
    {
      id: "live-interaction/quiz-challenge",
      type: "scene",
      domainId: "live-interaction",
      sceneId: "quiz-challenge",
      title: "答题冲顶瓜分奖励",
      aliases: ["互动答题", "冲顶闯关"],
      summary: "多轮限时出题、淘汰判定、复活卡核销与通关奖池均分结算。",
      maintainers: ["@live-play-owner"],
      path: "domains/live-interaction/quiz-challenge/index.md",
      confidence: 0.9,
      dependsOn: ["business-infrastructure/experiment-ab-sdk"],
      dependents: [],
      repositories: [
        {
          repo: "live-interaction-service",
          gitUrl: "https://github.com/example/live-interaction-service.git",
          branch: "main",
          commitId: "91d0e4f28a3c7b6512340987fedcba6543210fed",
          paths: ["src/plays/quiz/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      markdown: `## 1. 业务背景

12 题连答通关瓜分直播间奖池。

## 2. 变更历史

- \`2026-11-12\`：建档归档。

## 3. 链路详解

- **L1 接口层**：\`QuizController.submitAnswer\`

## 4. 待确认项

无`,
    },
    // Scenes in creator-incentive (02 场景)
    {
      id: "creator-incentive/anchor-level-settlement",
      type: "scene",
      domainId: "creator-incentive",
      sceneId: "anchor-level-settlement",
      title: "主播等级日结",
      aliases: ["等级成长分", "日结激励"],
      summary: "每日凌晨汇总有效开播时长、互动率与成交指标，计算主播成长分并发放激励。",
      maintainers: ["@creator-ops-tech"],
      path: "domains/creator-incentive/anchor-level-settlement/index.md",
      confidence: 0.94,
      dependsOn: [
        "business-infrastructure/demo-config-sdk",
        "business-infrastructure/reward-ledger-client",
      ],
      dependents: ["creator-incentive/traffic-boost-card"],
      repositories: [
        {
          repo: "creator-incentive-job",
          gitUrl: "https://github.com/example/creator-incentive-job.git",
          branch: "main",
          commitId: "77c2d9a1b04e88f1234567890abcdef123456789",
          paths: ["src/jobs/daily-settlement/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      markdown: `## 1. 业务背景

T+1 计算主播成长等级积分与保级状态。

## 2. 变更历史

- \`2026-11-10\`：全量切换新等级系数表。

## 3. 链路详解

- **L1 调度入口**：\`DailyLevelSettlementJob.execute\`

## 4. 待确认项

无`,
    },
    {
      id: "creator-incentive/traffic-boost-card",
      type: "scene",
      domainId: "creator-incentive",
      sceneId: "traffic-boost-card",
      title: "流量加热卡发放",
      aliases: ["加热券", "开播助推卡"],
      summary: "根据主播日结达标档位自动配发次日开播曝光助推卡。",
      maintainers: ["@creator-ops-tech"],
      path: "domains/creator-incentive/traffic-boost-card/index.md",
      confidence: 0.91,
      dependsOn: ["creator-incentive/anchor-level-settlement"],
      dependents: [],
      repositories: [
        {
          repo: "creator-incentive-job",
          gitUrl: "https://github.com/example/creator-incentive-job.git",
          branch: "main",
          commitId: "77c2d9a1b04e88f1234567890abcdef123456789",
          paths: ["src/modules/boost-card/"],
        },
      ],
      hasPendingConfirmations: false,
      stale: false,
      markdown: `## 1. 业务背景

衔接主播等级日结结果，向晋级主播自动发放公域流量加热权益。

## 2. 变更历史

- \`2026-11-14\`：支持分时段使用限制。

## 3. 链路详解

- **L1 消息消费**：\`LevelUpEventConsumer.onMessage\`

## 4. 待确认项

无`,
    },
  ];

  const edges: GraphEdge[] = [];
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  let dependencyEdgeCount = 0;

  for (const node of nodes) {
    if (node.type === "domain") {
      continue;
    }
    if (nodeMap.has(node.domainId)) {
      edges.push({
        id: `belongs_to:${node.domainId}->${node.id}`,
        source: node.domainId,
        target: node.id,
        type: "belongs_to",
        crossDomain: false,
      });
    }
    for (const depId of node.dependsOn) {
      const depNode = nodeMap.get(depId);
      if (!depNode) {
        continue;
      }
      dependencyEdgeCount += 1;
      edges.push({
        id: `depends_on:${node.id}->${depId}`,
        source: node.id,
        target: depId,
        type: "depends_on",
        crossDomain: node.domainId !== depNode.domainId,
      });
    }
  }

  return {
    schema: "livex-graph/v1",
    generatedAt: "2026-11-30T04:00:00.000Z",
    snapshot: "a7c16bf6c9ba",
    wikiName: "LiveX Demo Wiki",
    stats: {
      domainCount: nodes.filter((n) => n.type === "domain").length,
      sceneCount: nodes.filter((n) => n.type === "scene").length,
      infrastructureCount: nodes.filter((n) => n.type === "infrastructure").length,
      dependencyEdgeCount,
      totalNodes: nodes.length,
      totalEdges: edges.length,
    },
    nodes,
    edges,
  };
}
