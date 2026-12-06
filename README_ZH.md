# Open LiveX Wiki

[English](./README.md) · **简体中文**

**给 Coding Agent 一张能回到源码的业务地图。**  
`olw` 是一套开源、Git 原生、兼容 OKF 的工具链，用来按业务场景建立和维护团队知识库。

[![npm version](https://img.shields.io/npm/v/open-livex-wiki?color=cb3837&logo=npm)](https://www.npmjs.com/package/open-livex-wiki)
[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](./package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

![Open LiveX Wiki — Git 原生、兼容 OKF 的业务知识地图，连接业务领域、核心场景与直接依赖的共享基建](./docs/media/hero-banner-zh.svg)

- **先找到场景，再查具体链路。** 从领域目录出发，只展开当前任务需要的直接依赖。
- **让知识有源码依据。** 用 Git 提交锁定基线，源码变更后定位受影响的场景。
- **让变更按规则过门禁。** 用两种布局看清同一张图，再由 Git 门禁判断哪些修订可以自动合入。

### v0.3.0 更新内容

Agent 或文件选择器可以为每个文件、目录中的场景或报告版本提交一项 `requests`，分别指定物理页码、证据类型和可选的 `visualHint`。闭区间表示在范围内查找证据。`everyPage: true` 要求逐页核验，省略 `pages` 时核验整份文档。

```sh
olw coverage --requests '[{"source":"archive/Survey.pdf","pages":[[2,4]],"everyPage":true,"modalities":["figure"]}]' --json
```

非空 `requests` 优先于 `targets`，可省略查询文本。结果中的 `resolutionMode` 标明解析方式。优先匹配完整的相对路径。简称对应多条路径时，`ambiguousSources` 列出候选项，传入相对路径即可选定文件。

### 30 秒快速体验（`npx`）

```bash
npx -y open-livex-wiki init ./olw-demo
npx -y open-livex-wiki discover --wiki ./olw-demo
# 可选：在 http://127.0.0.1:4173 启动交互式图谱界面
npx -y open-livex-wiki graph serve --wiki ./olw-demo --port 4173
```

### 16 秒全链路动态演示

![16 秒产品动态演示：零散检索切片重组为 OKF 图谱、五步渐进式发现与回源核验、有机布局与依赖层次丝滑切换、源码漂移波及分析与 auto_merge 治理门禁](./docs/media/olw-demo-zh.webp)

> **高清完整版视频**：[观看或下载 1080p 60fps MP4 动态演示（`olw-demo-zh.mp4`）](./docs/media/olw-demo-zh.mp4)

<details>
<summary><strong>展开双布局 2× 高清真实界面截图（有机布局与依赖层次）</strong></summary>

<br />

![Open LiveX Wiki 有机布局真实截图 —— 力导向拓扑直观呈现业务领域、场景、共享基建、虚线领域归属与实线直接依赖](./docs/media/graph-organic@2x.webp)

*有机布局（Organic Layout）：基于确定性种子的力导向拓扑视图，直观展现跨领域核心枢纽、领域归属与直接依赖关系。*

<br />

![Open LiveX Wiki 依赖层次布局真实截图 —— 左侧锚定共享基建列、三层水平泳道、正交依赖连线以及右侧 90% 置信度与代码仓库详情抽屉](./docs/media/graph-hierarchy@2x.webp)

*依赖层次布局（Dependency Hierarchy）：无碰撞多领域分列泳道（`01 领域 / 02 场景 / 03 知识`）、正交 `depends_on` 连线，以及展示 `90%` 四维置信度与锁定源码仓库 SHA 的侧滑详情抽屉。*

</details>

**文档导航**：[为什么选择 Open LiveX Wiki？](#为什么选择-open-livex-wiki) · [五分钟快速上手](#五分钟快速上手) · [命令行完整参考](#olw-命令行完整参考) · [MCP 与 Agent 接入](#mcp-服务端与-coding-agent-接入配置) · [OKF 契约与 Git 门禁](#okf-数据契约与分级-git-治理) · [本地开发与贡献](#本地开发与贡献指南)

---

## 为什么选择 Open LiveX Wiki？

当 Coding Agent 面对复杂的多仓库业务系统时，通用编码能力往往不是瓶颈，真正的瓶颈在于**业务上下文的完整性与事实的时效性**。传统的向量检索（Vector RAG）方案按语义相似度召回零散片段，却把拼装业务边界、梳理跨仓调用链路、确认共享 SDK 约束以及核实文档是否仍与最新 `HEAD` 一致等难题全部推给了 Agent。

受淘宝直播互动团队的 **LiveX Wiki** 工程实践、Google Cloud 的 **Open Knowledge Format（OKF）** 以及 Andrej Karpathy 的 **LLM Wiki** 启发，`open-livex-wiki` 为 Agent 知识库确立了四条第一性约束：

| 对比维度 | 传统向量检索（Vector RAG） | Open LiveX Wiki（`olw`） |
| --- | --- | --- |
| **知识建模单元** | 碎片化文本切片或孤立的类/接口文档 | **业务场景（`<domainId>/<sceneId>`）**，具备清晰域边界与 L1–L4 完整链路 |
| **上下文供给方式** | 按 Top-$k$ 一次性灌入提示词 | **五步渐进式消费**（单行领域目录 → 目标场景 → 核心链路 → 有界展开 `dependsOn`） |
| **事实可信机制** | 将静态文档视为最终结论 | **导航地图 + 回源核验**（显式输出断言、实时证据与结论，严格隔离 `待确认项`） |
| **生命周期与保鲜** | 文档与源码提交历史脱节 | **Commit 基线绑定的 Git 生命周期**（`olw diff-impact`、代码锚点校验、`olw gate` 分级自动合入） |
| **基础设施依赖** | 向量数据库与向量化检索服务 | **零外部数据库与付费 SaaS** —— 纯 Git + Markdown + YAML Frontmatter + 静态 `graph.json` |

### 架构与职责边界

`open-livex-wiki` 严格划分**确定性程序的保证范围**、**Coding Agent 的调研职责**以及 **Git 与 CI 的治理职责**：

```mermaid
flowchart TB
  subgraph UserWiki["用户知识库 Git 仓库（olw init 初始化）"]
    CFG["wiki.config.yaml 与 CODEOWNERS"]
    DOM["domains/<domainId>/index.md（domain-index/v1）"]
    SCN["domains/<domainId>/<sceneId>/index.md（scene-index/v1）"]
    INF["domains/business-infrastructure/<id>/index.md（infrastructure-index/v1）"]
    SKL[".agents/skills/* 与 AGENTS.md"]
  end

  subgraph Engine["确定性工具链（@open-livex-wiki/*）"]
    CORE["@open-livex-wiki/core（Schema 校验、发现、关系、影响分析与治理门禁）"]
    CLI["olw CLI（创作脚手架、项目关联、图谱服务与结构化输出）"]
MCP["@open-livex-wiki/mcp（14 个只读 Stdio 工具）"]
    UI["@open-livex-wiki/graph-ui（有机布局与依赖层次双视图前端）"]
    EVAL["@open-livex-wiki/eval（四维路由 F1 评测与消费日志分析）"]
  end

  subgraph Agents["Agent 无关的运行时"]
    AG["Claude Code / Cursor / Codex / Antigravity / Windsurf"]
  end

  subgraph LiveRepos["源码仓库与 Git CI 门禁"]
    GIT["Commit 基线与 HEAD 差异对比 + 代码符号锚点校验"]
    GATE["GitHub Actions 与 olw gate（auto_merge | maintainer_review | blocked）"]
  end

  UserWiki --> CORE
  CORE --> CLI
  CORE --> MCP
  CORE --> UI
  CORE --> EVAL
  MCP <--> AG
  CLI <--> AG
  SKL --> AG
  GIT --> CORE
  AG -->|"回源核验代码并提交候选 PR"| GATE
  GATE -->|"分级门禁受控合入"| UserWiki
```

### 五步渐进式消费与回源核验协议

`@open-livex-wiki/mcp` 与 `.agents/skills/wiki-consume/SKILL.md` 共同强制执行**严格只读**的渐进式消费流程，并明确界定停止条件：

```mermaid
flowchart LR
  S1["1. 发现领域（单行摘要与业务别名）"] --> S2["2. 定位场景（读取域边界与场景 index.md）"]
  S2 --> S3["3. 选取核心链路（L1 入口 -> L2 编排 -> L3 核心 -> L4 下游）"]
  S3 --> S4["4. 展开直接依赖（有界深度与 visited 防环）"]
  S4 --> S5["5. 回源事实核验（知识断言 -> 实时证据 -> 核验结论）"]
```

**强制停止条件**：
- **证据充分即停止**：一旦确认任务入口、约束条件与直接依赖，即停止继续向深层展开。
- **遇环或未命中即停止**：使用 `visited` 集合防止循环展开；若领域或场景未收录，直接报告**知识覆盖缺口**，不得臆测补全。
- **严禁采信 `4. 待确认项`**：未核实内容被严格隔离，任何情况下都不能作为已确认事实使用。
- **源码不可达不得推断“无影响”**：代码锚点失效或本地源码仓缺失时，必须显式输出核验告警。

---

## 引用追踪与引文核验

用 `olw refs audit` 检查旧版 `dependsOn` 的来源。先用 `olw refs migrate` 预览，再加 `--apply` 写入 `autoDependsOn`。JSON 字段 `unattributedDerivedEdges` 列出方向与自动生成结果一致的未标记依赖。迁移默认将这些依赖标为自动依赖。`olw ingest-docs --keep-edge "from->to"` 和 `olw refs migrate --keep-edge "from->to"` 均将指定方向的依赖保留为手工依赖。可重复使用该选项指定多条依赖，也可用 `--preserve-unmarked-derived` 保留所有匹配的依赖。迁移时，`--prune-unattributed` 会在重建自动依赖前移除未标记的边。

用 `olw refs trace --code QA-123` 或 MCP `trace_references` 按编号跨文档追踪，包括依赖图省略的引用组。同一份传阅通知至少有三份逐字相同的副本时，追踪会过滤重复副本，但保留金额或明细不同的凭证。标题中 `|` 前的部分若含编号，则视为记录标签，而非机构系列名称。CLI 的 `--json` 输出和 SDK 的 `traceReferences` 结果均用 `suppressedTerminalCount` 给出每一步及整个追踪中过滤的数量。要包含这些副本，在 CLI 中加 `--include-all-terminals`，或在 SDK 中设置 `includeAllTerminals: true`。

导入以换页符（`\f`）分页的源文档时，`olw ingest-docs` 在 `pages.md` 中记录每个物理页的文本长度（`olw-page-lengths`）。页界由长度确定，正文中的 `(p.N)` 页码引用和转载的标题仍归入各自所在的物理页。同时引用跨页素材和具体页码时，核验器既检查引文是否属于该素材，也检查引文是否出现在该页。

修改源文件或清单后，重新运行原导入命令即可更新受管理的场景。输入未变时保留文件时间戳。

当源文件以代号命名时，自动生成的摘要会包含文档标题，`evidenceHandles` 也会提供 `sceneTitle`，便于按标题选择场景。

使用 `olw discover --catalog` 或向 `discover_scenes` 传入 `view: "catalog"`，每行可查看一个场景的文件名、别名、图数与表格状态，最多列出 500 个场景。

未分页的 Markdown、纯文本和 DOCX 提取文本保存在 `source.md`。核验引文时查看 `provenanceStatus`、`matchedSourceSha256` 和 `matchedLocation`；仅匹配摘要会返回 `summaryOnlyMatch` 并判为无效。超过 16 MiB 的文本文件须查阅原件。

PDF 导入需要 Node.js 22.13 或更高版本。`pdfjs-dist` 与 `@napi-rs/canvas` 渲染完整物理页，保留图上文字、描边、裁剪路径和页面旋转。扫描页、纯矢量图页和含较大二维矢量图形的文字页会生成 PNG。混合页面的文本层缺少查询关键词时，需要查看该页图像。

DOCX 内嵌图片的 `mediaPath` 是相对于场景目录的路径，`mediaSha256` 用于校验图片内容。默认图片句柄按场景顺序编号，格式为 `FIG-<SCENE>-<N>`。多个场景的局部句柄重名时，各自使用 `<domain>/<scene>#<handle>`，与结果顺序无关。

不超过 16 MiB 的 CSV 和 TSV 会保留完整的 `rows.md`。场景索引最多预览前 30 行和末 10 行，并汇总全表的维度值。超过上限会产生警告和待确认项，核验行值时须查看原文件。`olw rows` 与 MCP `query_table_rows` 支持按词和行号查询，跨行的引号字段计为一条记录。行偏移索引可复用，按列筛选使用 CLI 的 `--column`、MCP 的 `column` 或 `read_scene` 的 `rowColumn`，支持列名和从 1 开始的列号。

`traceReferences` 和 `olw refs trace --json` 在每一步及汇总结果的 `suppressedSceneIds` 中列出省略的重复传阅件。含数值的原件、明确引用的页，以及仅因结果数量上限而未返回的场景，都不计为重复件。

多页续文因场景检索的 `limit` 或覆盖检查的 `topK` 而未完整返回时，`missingContinuationSceneIds` 列出缺失片段的场景 ID。

`verified_verbatim`（`exactMatch: true`）表示引文与源文本、页面或表格行中的片段逐字一致。`verified_normalized`（`exactMatch: false`）表示引文经规范化或跨页拼接后匹配。`matchedLocation.carrier` 标明偏移量对应的文本。带原文映射的页面还提供 `rawPageCharOffset` 和 `rawSourceCharOffset`，分别以 UTF-16 码元定位到原始页和源文件。`anchor_metadata_only`（`anchorOnlyMatch`）表示仅在锚点元数据中找到引文，核验失败，结果不含源文件摘要。

跨报告查图时，将各报告的图名和限定条件写在同一子句中。引用须给出已交付的 `<domain>/<scene>`、`<domain>:<page>` 或 `[handle]`，并附上连续逐字引文。单独的源文件名（如 `Foo.md`）不足以定位证据。用 `olw verify-citations --citations evidence.json` 或 MCP `verify_citations` 核验。`ambiguous_reference` 表示引用有多个可能指向，`conflicting_reference` 表示各字段指向不一致，`page_unverified` 表示逐字引文在场景中存在，但缺少将其归到指定页的证据。交付范围和必引分组均保留页码与句柄粒度。每组使用一次 `--required-group`，组内备选引用用逗号分隔。引用 JSON 对象也可提供 `evidence`、`allowedSceneIds` 和 `requiredSceneGroups`。

## 仓库结构

`open-livex-wiki` 将**开源框架工具链**（本 Monorepo）与**轻量级用户知识库仓库**（通过 `olw init` 初始化）彻底解耦：

```text
open-livex-wiki/
├── packages/
│   ├── core/               # @open-livex-wiki/core — OKF Zod Schema、JSON Schema 导出、加载器、渐进发现、依赖图谱、校验器、影响分析与治理门禁
│   ├── cli/                # open-livex-wiki（命令名：olw）— 统一命令行工具、静态图谱服务与仓库脚手架
│   ├── mcp/                # @open-livex-wiki/mcp — 基于 stdio 的只读 MCP Server，内置五步渐进式消费引导
│   ├── graph-ui/           # @open-livex-wiki/graph-ui — 基于 React 19 + Tailwind + Cytoscape 的双布局交互式图谱应用
│   └── eval/               # @open-livex-wiki/eval — 四维路由 F1 评测（区分覆盖组与未覆盖组）与消费遥测日志分析器
├── templates/
│   └── wiki-starter/       # `olw init` 使用的生产级知识库启动模板（含 AGENTS.md、4 个技能与 3 个 GitHub Actions 工作流）
├── examples/
│   └── demo-wiki/          # 端到端可运行的示例知识库、确定性本地 Git 源码夹具与 8 条路由评测基准
└── scripts/
    └── demo-verify.mjs     # 零 Mock 的端到端全链路验证脚本（`pnpm demo:verify`）
```

| 子包 | 说明 |
| --- | --- |
| [`@open-livex-wiki/core`](./packages/core) | OKF 数据契约的唯一权威实现（`domain-index/v1`、`scene-index/v1`、`infrastructure-index/v1`、`livex-graph/v1`），提供渐进发现打分、防环依赖遍历、裸仓与工作树代码锚点核验、`analyzeDiffImpact` 与 `evaluateGovernanceGate`。 |
| [`open-livex-wiki`](./packages/cli) | 提供 `olw` 命令行工具，内置空库与实体创作脚手架（`init --bare`、`domain new`、`scene new`、`schema`）、业务代码仓一键关联（`olw link`）、可读终端报告与确定性 `--json` 输出。 |
| [`@open-livex-wiki/mcp`](./packages/mcp) | Model Context Protocol 服务端，暴露 14 个只读工具（含单信封批量读取 `read_scenes` 与零命中自恢复提示），内嵌渐进式消费指令。 |
| [`@open-livex-wiki/graph-ui`](./packages/graph-ui) | 浅色系交互式知识图谱单页应用，支持**有机布局**与**依赖层次**两种视图切换、`⌘K`/`Ctrl+K` 瞬时搜索、健康度与陈旧状态筛选，以及 Markdown 详情抽屉。 |
| [`@open-livex-wiki/eval`](./packages/eval) | 离线与 CI 评测套件，计算 `domain`、`scene`、`repo`、`chain` 四维精确率/召回率/F1、按 `fully_covered` 与 `partially_uncovered` 拆分的**归一化 F1**，以及消费遥测统计指标。 |

---

## 五分钟快速上手

### 环境要求
- **Node.js** `>= 22`
- **Git** `>= 2.30`

### 1. 通过 npm 安装（推荐）

全局安装 `open-livex-wiki`，即可在任意目录使用 `olw` 命令行工具：

```bash
npm install -g open-livex-wiki
# 或使用 pnpm：
# pnpm add -g open-livex-wiki

olw --version
```

### 2. 初始化、创作并关联你的团队知识库仓库

```bash
# 方式 A：生成带示例领域与场景的入门知识库
olw init ./my-team-wiki --name my-team-wiki

# 方式 B（真实项目推荐）：初始化干净的空知识库，并自动绑定本地源码 Git 仓库
olw init ./my-team-wiki --bare --name my-team-wiki --repo ../core-service --repo ../shared-sdk
olw domain new user-growth --title "用户增长域" --wiki ./my-team-wiki
olw domain new business-infrastructure --title "业务基础设施" --infra --wiki ./my-team-wiki
olw scene new business-infrastructure/shared-config --title "统一配置 SDK" --repo ../shared-sdk --wiki ./my-team-wiki
olw scene new user-growth/daily-check-in --title "每日签到" --repo ../core-service --depends-on business-infrastructure/shared-config --wiki ./my-team-wiki

# 随时查看可直接复制的 OKF Markdown/YAML 规范示例与 JSON Schema
olw schema

# 将业务研发仓或测试仓一键关联至知识库（自动配置 Codex / Claude / Cursor MCP 与消费技能）
olw link ../core-service --wiki ./my-team-wiki

# 严格校验 OKF Schema、必填章节与依赖图谱完整性
olw validate --wiki ./my-team-wiki --strict

# 渐进式领域检索与交互式知识图谱可视化服务
olw discover --wiki ./my-team-wiki
olw graph serve --wiki ./my-team-wiki --port 4173
```

`olw init` 会生成一个独立、可直接纳入 Git 管理的轻量知识库，包含 `wiki.config.yaml`、`AGENTS.md`、`MAINTENANCE.md`、`CODEOWNERS`、`.agents/skills/{wiki-consume,wiki-bootstrap,wiki-incremental-update,wiki-full-review}/SKILL.md` 与 `.github/workflows/{wiki-ci,wiki-daily-sync,wiki-weekly-review}.yml`（未传 `--bare` 时附带初始示例 `domains/`）。

### 3. 免安装使用 `npx`

如果不想全局安装，可以直接通过 `npx` 运行任意 `olw` 命令：

```bash
npx open-livex-wiki init ./my-team-wiki --name my-team-wiki
npx open-livex-wiki validate --wiki ./my-team-wiki --strict
npx open-livex-wiki discover --wiki ./my-team-wiki
npx open-livex-wiki graph serve --wiki ./my-team-wiki --port 4173
```

### 4. 以编程方式集成核心 SDK

如需在自定义 Node.js 工具链或 CI 脚本中直接调用 OKF 解析、渐进式发现、结构校验、变更影响分析或治理门禁能力：

```bash
npm install @open-livex-wiki/core
```

> 除 `open-livex-wiki` 命令行包外，所有作用域子包（`@open-livex-wiki/core`、`@open-livex-wiki/mcp`、`@open-livex-wiki/eval`、`@open-livex-wiki/graph-ui`）均已发布至公共 npm 仓库。如需体验仓库内置的多领域示例 `examples/demo-wiki` 或从源码构建贡献代码，请参阅[本地开发与贡献指南](#本地开发与贡献指南)。

---

## `olw` 命令行完整参考

所有只读查询与校验命令均支持 `--json` 输出，便于 Coding Agent 与 CI 流水线确定性解析。所有文件路径与规范场景标识（`<domainId>/<sceneId>`）在 Windows、macOS 与 Linux 上均统一使用 POSIX 正斜杠（`/`）。

| 命令 | 说明 | 常用选项 |
| --- | --- | --- |
| `olw coverage [query]` | 核查每个请求的页码和证据类型，返回证据句柄与缺口 | `--requests <json>`、`--targets`、`--modality`、`--json` |
| `olw init [dir]` | 初始化新的 Open LiveX Wiki 仓库（支持带示例或纯净 `--bare` 空库模式） | `--bare`、`--repo <localRepoDir>`（可重复）、`--name <name>`、`--template <dir>`、`--force`、`--json` |
| `olw domain new <domainId>` | 创建符合规范的领域文档 `domains/<domainId>/index.md`（`domain-index/v1`） | `--title <title>`、`--summary <text>`、`--aliases <csv>`、`--maintainers <csv>`、`--infra`、`--force`、`--wiki <dir>`、`--json` |
| `olw scene new <sceneRef>` | 创建严格合规的 `scene-index/v1` 或 `infrastructure-index/v1`（自动锁定源码 `HEAD` SHA 并生成 `###` 链路模板，默认 `0.85` 草稿置信度以防未核实草稿自动合入） | `--title <title>`、`--kind <scene\|infrastructure>`、`--repo <dirOrName>`（可重复）、`--paths <csv>`、`--depends-on <csv>`、`--confidence <n>`、`--verified`、`--wiki <dir>`、`--json` |
| `olw schema [contract]` | 展示规范 Markdown/YAML 示例模板与导出的 JSON Schema | `[domain-index/v1 \| scene-index/v1 \| infrastructure-index/v1 \| wiki-config/v1]`、`--json` |
| `olw link [targetProjectDir]` | 将业务研发仓或测试仓关联至 `<wikiDir>`（写入 `.agents/skills/wiki-consume`、`.codex/config.toml`、`.mcp.json`、`.agents/plugins/open-livex-wiki/` 与幂等受控的 `AGENTS.md` 区块） | `--wiki <wikiDir>`、`--repos-dir <dir>`、`--local`、`--cli-path <binJsPath>`、`--json` |
| `olw repos list` | 列出 `wiki.config.yaml` 与各场景文档声明的全部去重源码仓库清单 | `--wiki <dir>`、`--json` |
| `olw repos sync` | 将知识库声明的源码仓库克隆或拉取更新至 `--repos-dir`，供 CI 影响分析与锚点校验使用 | `--repos-dir <dir>`（默认 `".repos"` 或 `OLW_REPOS_DIR`）、`--wiki <dir>`、`--json` |
| `olw discover` | 一级领域发现与二级场景发现 / 关键词与别名路由 | `--domain <id>`、`--query <q>`、`--kind <scene\|infrastructure\|all>`、`--wiki <dir>`、`--json` |
| `olw ingest-docs <inputPath>` | 从 Markdown、文本、CSV/TSV、PDF、DOCX 或 JSON 清单导入场景，按 SHA-256 固定来源 | `--domain <id>`、`--source <sourceId>`、`--maintainers <csv>`、`--keep-edge "from->to"`（可重复）、`--preserve-unmarked-derived`、`--wiki <dir>`、`--json` |
| `olw rows <sceneId>` | 按内容或行号查询 CSV/TSV 原始记录 | `--query <q>`、`--range <start:end>`、`--context <n>`、`--limit <n>`、`--wiki <dir>`、`--json` |
| `olw sql [query]` | 查询可重建的 `.olw/query.sqlite`。仅 SQL 功能要求运行时支持 FTS5 与 `setAuthorizer`（如 Node 24.10+）。 | `--schema`、`--param`、`--params-json`、`--max-rows`、`--in-memory`、`--rebuild`、`--build-only`、`--wiki`、`--json` |
| `olw relations <sceneId>` | 遍历依赖或反向依赖。`both` 和 `undirected` 在每一跳都沿两个方向查找。 | `--direction <both\|deps\|dependents\|undirected>`（默认 `"both"`）、`--depth <n>`（默认 `"1"`）、`--wiki <dir>`、`--json` |
| `olw validate` | 校验 Frontmatter Schema、目录与 ID 一致性、必填章节、图谱及锚点 | `--strict`、`--check-anchors`、`--repos-dir <dir>`（或 `OLW_REPOS_DIR`）、`--wiki <dir>`、`--json` |
| `olw gate` | 评估分级 Git 治理门禁（`auto_merge` \| `maintainer_review` \| `blocked`） | `--base <ref>`（`"HEAD~1"`）、`--head <ref>`（`"HEAD"`）、`--strict`、`--check-anchors`、`--repos-dir <dir>`（或 `OLW_REPOS_DIR`）、`--wiki <dir>`、`--json` |
| `olw diff-impact` | 对比知识库锁定的 `commitId` 与源码仓 `HEAD`，并扩散 1 跳反向依赖 | `--repos-dir <dir>`（或 `OLW_REPOS_DIR`）、`--target-ref <ref>`（`"HEAD"`）、`--no-dependents`、`--wiki <dir>`、`--json` |
| `olw graph build` | 导出静态图谱前端构建产物与 `graph.json`（`livex-graph/v1`） | `--out <dir>`（默认 `<wiki>/dist-graph`）、`--repos-dir <dir>`（或 `OLW_REPOS_DIR`）、`--no-markdown`、`--wiki <dir>`、`--json` |
| `olw graph serve` | 启动交互式图谱服务并实时提供 `/graph.json`（启用 `--no-markdown` 时按需懒加载节点正文） | `--port <port>`（`"4173"`）、`--host <host>`（`"127.0.0.1"`）、`--allow-remote`、`--token <token>`、`--repos-dir <dir>`（或 `OLW_REPOS_DIR`）、`--no-markdown`、`--wiki <dir>` |
| `olw eval route` | 计算四维路由精确率/召回率/F1 与按覆盖情况拆分的归一化 F1 | `--dataset <file>`、`--predictions <file>`、`--wiki <dir>`、`--json` |
| `olw eval logs` | 汇总知识消费遥测日志（命中率、采纳率与失配分布） | `--file <file>`、`--json` |
| `olw eval run` | 运行 `olw-eval-suite/v1` 基准套件（支持 `deterministic`、`external` 外部 stdin/stdout 适配器与 `predictions`），输出 `pass@1` 与 `pass^k` | `--suite <file>`、`--sut <kind>`、`--cmd <bin>`、`--arg <v>`（可重复）、`--trials <k>`、`--out <file>`、`--fail-below <rate>`、`--json` |
| `olw eval compare` | 对比两份 `olw-eval-run/v1` 快照，输出配对 McNemar 检验与 10,000 次配对 Bootstrap 95% 置信区间 | `--baseline <file>`、`--candidate <file>`、`--fail-on-regression`、`--out <file>`、`--json` |
| `olw eval generate` | 按种子程序化生成防过拟合 OKF 知识库及配套 L1/L2 评测套件 | `--preset analytical-ledger`、`--seed <seed>`、`--count <n>`、`--out <dir>`、`--json` |
| `olw eval scale` | 运行 Track 5 确定性规模与多语言压测（100/1,000/3,000 页中英日韩冷热 SQLite、FTS5 与 2 字中文 LIKE、500 场景反向依赖图） | `--pages <csv>`、`--scenes <n>`、`--iterations <n>`、`--compare <baseline>`、`--out <file>`、`--fail-on-regression`、`--json` |
| `olw mcp` | 通过 `stdio` 启动只读 LiveX Wiki MCP 服务端（支持按 Wiki 资产自适应裁剪工具集） | `--wiki <dir>`、`--profile <auto\|core\|full>`（默认 `auto`，支持 `OLW_WIKI_DIR`、`OLW_REPOS_DIR`、`OLW_MCP_PROFILE`） |

<details>
<summary><strong>展开常用命令示例</strong></summary>

```bash
# 以 JSON 格式按领域检索场景，供脚本或 Coding Agent 消费
olw discover --wiki ./my-team-wiki --domain core-business --json

# 列出并同步知识库声明的源码仓库，供 CI 影响分析与代码锚点校验使用
olw repos list --wiki ./my-team-wiki --json
olw repos sync --wiki ./my-team-wiki --repos-dir ./.repos --json

# 在 CI 中对比 PR 的 base 与 head 提交并执行治理门禁（blocked 返回退出码 1，其余返回 0）
olw gate --wiki ./my-team-wiki --base origin/main --head HEAD --strict --json

# 构建静态图谱站点与 graph.json，可直接部署至 GitHub Pages
olw graph build --wiki examples/demo-wiki --out ./dist-pages

# 运行四维路由评测与消费遥测日志报告
olw eval route \
  --wiki examples/demo-wiki \
  --dataset examples/demo-wiki/eval/routing-dataset.json \
  --predictions examples/demo-wiki/eval/routing-predictions.json

olw eval logs --file examples/demo-wiki/eval/consumption-logs.json

# 运行 Track 5 多语言与 500 场景依赖图规模压测
olw eval scale --pages 100,1000,3000 --scenes 500

# 启动 MCP 服务端（默认 --profile auto 按资产自适应，或 --profile full 显式暴露全量 14 工具）
olw mcp --wiki ./my-team-wiki --profile auto
olw mcp --wiki ./my-team-wiki --profile full
```

</details>

---

## MCP 服务端与 Coding Agent 接入配置

> **业务研发仓 / 测试仓最快接入方式**：直接运行 `olw link /path/to/your-app-repo --wiki /absolute/path/to/your-wiki [--repos-dir /path/to/repos]`，即可一键配置 `.codex/config.toml`、`.mcp.json`、`.agents/skills/wiki-consume/SKILL.md`，并在目标项目 `AGENTS.md` 中幂等更新 `<!-- open-livex-wiki:start -->` 受控区块（完整保留原有项目规范）。

`olw mcp --wiki <path>`（或直接运行 `packages/mcp/dist/stdio.js`）最多支持 **14 个只读工具**（全部标注 `readOnlyHint: true`）。`stdio` 启动默认启用 `--profile auto`，自动探测当前 Wiki 实际资产并仅注册匹配的工具与精简 Schema/指令（如纯代码库 Wiki 自动收口为 8 个核心工具，每轮静态开销降低 53%–63%，端到端 `trials=3` 配对实测 Prompt Tokens 降低 43%–48%）；如需最精简核心集可传 `--profile core`，如需无条件暴露全部 14 个工具可传 `--profile full`（或设置 `OLW_MCP_PROFILE=full`）：

1. `discover_domains` — 返回紧凑的单行领域目录，包含别名、场景数、相关性得分、命中摘要，并在查询零命中时自动内联全量领域目录以实现零轮次恢复。
2. `discover_scenes` — 按 `domainId`、精炼的 1–3 词 `query` 或 `kind` 筛选业务场景与共享基础设施，内置领域内零命中兜底列表与目录概览问题的提前停止提示。
3. `read_domain` — 读取完整的领域 `index.md` 身份定义、域边界与成员场景清单。
4. `read_scene` — 支持按 Token 预算分层读取单场景或基础设施 `index.md`：通过 `detailLevel`（`"frontmatter" | "chains" | "full"`）控制披露粒度，支持 `chainId` 单链路过滤、自动展示已解析的本地源码仓路径（`localPath`）与同级子文档状态、`maxChars` 截断上限，并在存在 `待确认项` 时给出醒目告警。
5. `read_scenes` — 在**单个** `<untrusted_wiki_content>` 信封内批量读取 1–10 个场景或基础设施文档，消除多场景对比或直接依赖展开时的重复包装开销。
6. `get_relations` — 支持 `direction`、有界深度 `depth`（`1..5`）与 `visited` 防环跟踪的依赖关系查询。
7. `validate_wiki` — 执行结构、Schema、必填章节、依赖图谱以及可选实时代码锚点校验（支持 `OLW_REPOS_DIR` 环境变量）。
8. `analyze_diff_impact` — 结合本地源码仓检出目录，识别陈旧场景、失效锚点、远端跟踪分支漂移与受影响的 1 跳反向依赖（支持 `OLW_REPOS_DIR` 环境变量）。
9. `evaluate_route_coverage` — 对文件、报告、页码和证据类型的要求，逐项填入 `requests`。每项用 `source`、`sceneId` 或 `target` 标识，非空时可省略 `query`。
10. `trace_references` — 在指定跳数和场景数内沿引用编号跨文档追踪。
11. `verify_citations` — 核验引用是否指向已交付的场景、页码或锚点，以及逐字引文是否连续。
12. `query_table_rows` — 按文本或行号读取 CSV/TSV 记录，可附带相邻行。`read_scene` 也接受 `rowQuery` 和 `rowRange`，省略筛选时按字符预算显示表格首尾。
13. `render_pdf_page` — 按物理页码渲染本地 PDF，核对已记录或传入的源文件 SHA-256，返回 PNG 及源文件和图片的摘要。CLI 用法为 `olw render-page <sceneId> --page 2 --out page.png`。
14. `query_wiki_sql` — 跨 CSV/TSV 联表、汇总多个场景、检索完整物理页或递归追踪凭证。用 `olw sql --schema` 查看字段与示例，最终引文仍用 `verify_citations` 核验。

### Claude Code（`.mcp.json` 或 CLI）

```bash
claude mcp add open-livex-wiki -- npx -y open-livex-wiki mcp --wiki /absolute/path/to/your-wiki
```

或在项目根目录的 `.mcp.json` 中配置：

```json
{
  "mcpServers": {
    "open-livex-wiki": {
      "command": "npx",
      "args": [
        "-y",
        "open-livex-wiki",
        "mcp",
        "--wiki",
        "/absolute/path/to/your-wiki"
      ]
    }
  }
}
```

### Cursor（`.cursor/mcp.json`）

```json
{
  "mcpServers": {
    "open-livex-wiki": {
      "command": "npx",
      "args": [
        "-y",
        "open-livex-wiki",
        "mcp",
        "--wiki",
        "/absolute/path/to/your-wiki"
      ]
    }
  }
}
```

### OpenAI Codex CLI（`~/.codex/config.toml` 或 `.codex/config.toml`）

在用户级 `~/.codex/config.toml` 或项目级 `.codex/config.toml` 中添加以下配置：

```toml
[mcp_servers.open-livex-wiki]
command = "npx"
args = ["-y", "open-livex-wiki", "mcp", "--wiki", "/absolute/path/to/your-wiki"]
startup_timeout_sec = 60
```

> **Windows TOML 说明**：在 Windows 环境下，如果 TOML 无法直接拉起 `npx`，可改为通过 `cmd`（或 `command = "npx.cmd"`）调用：
>
> ```toml
> [mcp_servers.open-livex-wiki]
> command = "cmd"
> args = ["/c", "npx", "-y", "open-livex-wiki", "mcp", "--wiki", "C:/absolute/path/to/your-wiki"]
> startup_timeout_sec = 60
> ```

除了调用 MCP 工具外，OpenAI Codex 还会原生读取通过 `olw init` 初始化的知识库仓库中的 `AGENTS.md` 与 `.agents/skills/`（`wiki-consume`、`wiki-bootstrap`、`wiki-incremental-update`、`wiki-full-review`），自动遵循只读五步渐进式消费协议与标准化知识维护流程。若使用 `olw link` 生成的项目级 `.codex/config.toml`，首次在该业务仓运行 `codex` 或 `codex exec` 时请附带 `--trust` 以启用项目级 MCP 服务（若基于本地构建产物运行而非 `npx`，可在执行 `olw link` 时附加 `--local` 或 `--cli-path <binJsPath>`）。

### Antigravity（`mcp_config.json`）

```json
{
  "mcpServers": {
    "open-livex-wiki": {
      "command": "npx",
      "args": [
        "-y",
        "open-livex-wiki",
        "mcp",
        "--wiki",
        "/absolute/path/to/your-wiki"
      ],
      "env": {
        "OLW_WIKI_DIR": "/absolute/path/to/your-wiki"
      }
    }
  }
}
```

> **本地源码构建运行方式**：如果你直接运行本 Monorepo 的本地构建产物，可将上述 `"command": "npx", "args": ["-y", "open-livex-wiki", ...]` 替换为 `"command": "node", "args": ["/path/to/open-livex-wiki/packages/cli/dist/bin.js", "mcp", "--wiki", "/absolute/path/to/your-wiki"]`。

### 内置 Agent 技能集（`.agents/skills/`）

每个通过 `olw init` 初始化的知识库都默认携带四个简洁、与具体运行时解耦的标准技能，可直接用于 Claude Code、Cursor、Codex、Cline、Windsurf 与 Antigravity：
- **`wiki-consume`**：执行严格只读的五步渐进发现、有界 `dependsOn` 展开，以及“断言 → 实时证据 → 核验结论”回源校验。
- **`wiki-bootstrap`**：指导两阶段术语与符号勘察、入口到下游的双向链路追踪、Commit 锁定与初始场景文档沉淀。
- **`wiki-incremental-update`**：借助 `olw diff-impact` 将源码仓基线变更（`pinnedCommitId..HEAD`）精准转化为受影响场景的增量修订。
- **`wiki-full-review`**：执行周期性全量回源复核，及时发现未收录的新入口与配置漂移。

---

## OKF 数据契约与分级 Git 治理

### 1. 三类规范文档 Schema（`domains/<domainId>/...`）

| Schema | 路径约定 | 用途与核心契约 |
| --- | --- | --- |
| `domain-index/v1` | `domains/<domainId>/index.md` | 声明 `domainId`（须与目录名一致）、`title`、业务黑话 `aliases`、`summary`、`maintainers`，并要求包含 **`域身份与边界`** 章节。 |
| `scene-index/v1` | `domains/<domainId>/<sceneId>/index.md` | 核心业务场景单元。声明区间 `[0, 1]` 内的 `confidence`（配置了 `confidenceBreakdown` 时强制等于各维度最小值）、`dependsOn`（`<domainId>/<sceneId>`）、锁定 7–40 位十六进制 SHA 的 `repositories`、可选代码 `anchors`，以及 **4 个必填 Markdown 章节**：<br/>`1. 业务背景`<br/>`2. 变更历史`<br/>`3. 链路详解`（L1 → L2 → L3 → L4）<br/>`4. 待确认项`（无未决项时填写 `无`） |
| `infrastructure-index/v1` | `domains/business-infrastructure/<sceneId>/index.md` | 跨领域复用的基础 SDK、配置中心与实验分流框架，支持同级细节子文档（如 `initBiz.md`、`getData.md`）。受治理门禁保护，禁止自动合入。 |

> **说明**：解析器同时兼容上述中文规范章节标题及其对应的英文规范标题。可通过 `@open-livex-wiki/core` 导出的 `exportJsonSchemas()` 方法以编程方式生成标准 JSON Schema。
>
> **源码仓 `localPath` 路径解析规则（`wiki.config.yaml`）**：当配置了 `repositories[].localPath` 时，相对路径（例如 `../repos/core-service`，推荐使用 POSIX 正斜杠 `/`）均以 **`wiki.config.yaml` 所在目录** 为基准进行解析；绝对路径按宿主机路径直接解析。若未配置 `localPath`，则 `--repos-dir <dir>` 会依次查找 `<reposDir>/<org/repo>`、`<reposDir>/<org/repo>.git`、`<reposDir>/<repoName>` 与 `<reposDir>/<repoName>.git`。

### 2. 分级 Git 治理门禁（`olw gate`）

`olw gate --base <ref> --head <ref>` 将结构与图谱校验结果与 Git Diff 分析相结合（以 `baseRef` 中的基线配置作为治理规则依据），为 CI 工作流（`wiki-ci.yml`）输出三种确定性合入决策：

| 决策结果 | 退出码 | 触发条件 |
| --- | --- | --- |
| **`blocked`** | `1` | 存在任意 Zod Frontmatter 校验错误、目录与 ID 不匹配、缺失必填章节、`dependsOn` 悬空引用、锚点失效（启用 `--check-anchors` 时）或严格模式下的告警。 |
| **`maintainer_review`** | `0` | 包含任意文件删除或重命名，修改了治理文件（`wiki.config.yaml`、`AGENTS.md`、`MAINTENANCE.md`、`CODEOWNERS`、`.github/`、`.agents/`）或 `domain-index/v1`、`infrastructure-index/v1`，任意变更场景的 `confidence < 0.9`，或任意变更场景在 `4. 待确认项` 中仍存在未解决条目。 |
| **`auto_merge`** | `0` | 本次变更仅新增或更新 `scene-index/v1` 文档，所有触及场景均满足 `confidence >= 0.9` 且无未决待确认项，同时全部结构与图谱校验通过。 |

### 3. 四维路由评测与覆盖分组归一化 F1（`olw eval route`）

为了将**知识覆盖缺口**与**Agent 路由准确性**清晰分离，`@open-livex-wiki/eval` 在对 **`domain`**、**`scene`**、**`repo`**、**`chain`** 四个维度打分前，会先对照当前知识库目录对每条基准任务进行覆盖分组：

- **`fully_covered`（全覆盖组）**：标准答案中涉及的所有目标场景均已在当前知识库中建模。
- **`partially_uncovered`（含未覆盖组）**：标准答案中至少存在一个尚未录入知识库的场景。
- **`unscoped`（无场景标注组）**：`expected.scenes` 为空的任务会单独归类，避免扭曲 `partially_uncovered` 组的精确率、召回率与 F1。
- **`normalizedF1`（归一化 F1）**：按各维度计算 $\text{分组 } F_1 \div \text{全量任务 } F_1$（全量基准为 `1.00`），复现 LiveX Wiki 的评估方法。以下为 `examples/demo-wiki/eval/`（8 条任务：5 条全覆盖、3 条含未覆盖）的 CLI 实测输出：

| 维度 | 全量 F1（基准） | 全覆盖组 F1 | 全覆盖组归一化 F1 | 含未覆盖组 F1 | 含未覆盖组归一化 F1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `domain`（业务域） | 86.7% (1.00) | 100.0% | **1.15** | 50.0% | **0.58** |
| `scene`（场景） | 81.1% (1.00) | 100.0% | **1.23** | 22.2% | **0.27** |
| `repo`（仓库） | 96.8% (1.00) | 100.0% | **1.03** | 88.9% | **0.92** |
| `chain`（链路） | 80.0% (1.00) | 100.0% | **1.25** | 40.0% | **0.50** |

预测结果还支持附带可选的 **Agent 执行轨迹遥测字段**（`toolCalls`、`latencyMs`、`tokensUsed`、`verifiedLiveSources`、`adoptedPendingItems`），`olw eval route` 会自动汇总输出 `trajectorySummary`，标记未执行回源核验与违规采信 `4. 待确认项` 的任务数。

---

## 公开实证评测（双模型矩阵）

所有评测套件、标准协议适配器（`bare-agent`、`bm25-rag`、`hybrid-rag-rerank`、`olw-mcp --profile auto`）、随机语料生成器及原始归档快照均公开于 [`benchmarks/`](./benchmarks/README.md)，并统一附带配对 McNemar 检验与 10,000 次配对 Bootstrap 95% 置信区间：

- **Track 1 多仓真实代码修复（4 仓 / 470 个 TypeScript 文件，12 道跨仓改代码 + 隐藏单测验收题）**：
  - **`deepseek-flash`（`trials=3`）**：`olw-mcp-auto` 达成 **100.00% `pass^3`**（对比 `bare-agent` **75.00%**），Uncached 上下文下降 **`38.9%`–`43.3%`**（`465k -> 264k` / `284k`）；对比 `hybrid-rag-rerank`（本地 768 维向量 + 神经重排），工具 P50 快 **`2.3×`–`3.0×`**、Uncached 少 **`33%`–`38%`**、上下文利用率显著高出 **`1.8×`–`1.9×`**（`4.40%`–`4.54%` vs `2.41%`）。
  - **`gpt-6-astra`（`trials=2`）**：`olw-mcp-auto`（`v0.7.0-dev` 发现结果内联代码锚点）达成 **100.00% `pass^2`（24/24）**，对比 `bare-agent` 平均耗时显著快 **`4.65 s`（`-15.8%`）**、平均 Prompt 降 **`31.2%`**、Uncached 降 **`31.0%`**（`111.9k -> 77.2k`）、上下文利用率 **`+1.88 pp`**（三项均通过 95% Bootstrap 显著性检验）；对比 `hybrid-rag-rerank` P95 更快（**`36.09 s` vs `40.05 s`**）、工具 P50 快 **`2.3 倍`**、Uncached 少 **`27.4%`**。
- **Track 2 & Track 4 企业级盲测分析与对抗集（`v0.6.0-blind-hard-r1`，183 KB：96 页凭证、1,298 行 CSV/TSV、32k 长文、中英跨语、伪造页眉、待确认项隔离）**：
  - **`deepseek-flash`（`trials=3`）**：`olw-mcp-auto`（`v0.7.0-dev`）达成 **100.00% `pass^3`（48/48 全过）**，显著领先 `bare-agent`（**75.00%**）、`bm25-rag`（**87.50%**，伪造页眉 `0/3`）与 `hybrid-rag-rerank`（**81.25%**，伪造页眉 `0/3`）；Uncached 上下文比三方少 **`70.2%`–`76.6%`（`3.36×`–`4.28×`）**，上下文利用率达 **`2.95%`**。
  - **`gpt-6-astra`（`trials=2`）**：`olw-mcp-auto`（`v0.7.0-dev`）达成 **100.00% `pass^2`（32/32 全过）**（对比 `hybrid-rag-rerank` **93.75%**），Uncached 上下文比 `bare-agent` 少 **`3.83 倍`**、比 `hybrid-rag-rerank` 少 **`4.91 倍`**（`57.2k` vs `219.1k` / `280.7k`），上下文利用率达 **`5.33%`**（对两方均统计显著提升），工具 P50 **`79.8 ms`**（比 `hybrid-rag-rerank` 快 **`21.5 倍`**）。
- **Track 5 规模与多语言确定性门禁（`pnpm eval:scale`，已接入 CI）**：
  - **3,000 页中英日韩语料（1.39 MB）**：冷建库 `150.9 ms`、热打开 `8.5 ms`、FTS5 P95 `2.03 ms`（`100%` 召回）、2 字中文 `LIKE` P95 `9.69 ms`（`100%` 召回）、伪造页眉 `BLOCKED`。
  - **500 场景依赖图**：3 跳反向依赖 P95 `1.38 ms`（`getRelations`）/ `2.59 ms`（SQL `WITH RECURSIVE`），`100%` 召回。

完整对比表、配对统计置信区间、复现命令与原始基线快照详见 [`benchmarks/README.md`](./benchmarks/README.md)。

---

## 交互式知识图谱可视化（`@open-livex-wiki/graph-ui`）

运行 `olw graph serve --wiki ./my-team-wiki`（或通过 `olw graph build` 构建静态站点），即可直观探索整个业务知识网络：

- **双模式视图一键切换**：
  - **有机布局**：基于确定性种子的力导向拓扑视图，直观呈现跨领域枢纽、领域归属与局部依赖聚类。
  - **依赖层次**：确定性无碰撞的多领域分列布局，左侧锚定共享基础设施，内置 `01 领域 / 02 场景 / 03 知识` 泳道与正交 `depends_on` 依赖连线。
- **瞬时搜索与健康度排查**：支持 `⌘K` / `Ctrl+K` 按标题、ID 与业务别名即时检索；支持按领域、节点类型、代码基线漂移（`stale`）及未解决 `待确认项` 筛选。
- **结构化详情抽屉**：展示置信度仪表与四维分项进度条、可点击跳转的上下游依赖标签、锁定仓库 Commit SHA、同级细节子文档路径以及 Markdown 正文预览。

---

## 本地开发与贡献指南

如需从源码构建全部工作区子包、体验仓库内置的 `examples/demo-wiki` 或参与贡献：

### 环境要求
- **Node.js** `>= 22`
- **pnpm** `>= 9`（当前基于 `pnpm` 11 开发验证）
- **Git** `>= 2.30`

### 1. 克隆仓库、构建并运行质量门禁

```bash
git clone https://github.com/AndersonBY/open-livex-wiki.git
cd open-livex-wiki

pnpm install        # 安装工作区依赖
pnpm build          # 编译 ESM 产物、类型声明与 Vite 图谱单页应用
pnpm typecheck      # 对全部 5 个子包执行 TypeScript 严格类型检查
pnpm lint           # 使用 Biome 检查 packages、templates、examples 与 scripts
pnpm test           # 运行 Vitest 单元测试以及真实 Git / MCP stdio 集成测试
pnpm demo:verify    # 执行 8 阶段零 Mock 端到端冒烟验证
pnpm pack:verify    # 打包全部 5 个 .tgz 发布包并在工作区外执行独立 npm 安装冒烟测试
```

在本仓库内可直接通过 `node packages/cli/dist/bin.js` 调用本地构建的 CLI（也可使用 `pnpm --silent --filter open-livex-wiki exec olw`）。

### 2. 体验可运行的示例知识库 `examples/demo-wiki`

```bash
# 一级渐进式领域发现与业务术语/别名检索
node packages/cli/dist/bin.js discover --wiki examples/demo-wiki
node packages/cli/dist/bin.js discover --wiki examples/demo-wiki --query 签到

# 查看指定场景的上游依赖与下游被依赖关系
node packages/cli/dist/bin.js relations demo-growth/daily-check-in --wiki examples/demo-wiki --direction both

# 严格校验 OKF Schema、必填章节与依赖图谱完整性
node packages/cli/dist/bin.js validate --wiki examples/demo-wiki --strict

# 生成带真实 Commit-1 -> Commit-2 变更的本地模拟 Git 仓库，并执行锚点核验与影响分析
node examples/demo-wiki/fixtures/setup-mock-repos.mjs .tmp-demo-repos
node packages/cli/dist/bin.js validate --wiki examples/demo-wiki --strict --check-anchors --repos-dir .tmp-demo-repos
node packages/cli/dist/bin.js diff-impact --wiki examples/demo-wiki --repos-dir .tmp-demo-repos

# 在 http://127.0.0.1:4173 启动交互式知识图谱可视化服务（含实时陈旧状态标识）
node packages/cli/dist/bin.js graph serve --wiki examples/demo-wiki --repos-dir .tmp-demo-repos --port 4173
```

### 3. 问题反馈与贡献

欢迎在 [AndersonBY/open-livex-wiki](https://github.com/AndersonBY/open-livex-wiki/issues) 提交 Issue 或 Pull Request；提交前请确保本地完整通过 `pnpm typecheck && pnpm lint && pnpm build && pnpm test && pnpm demo:verify`。

---

## 致谢与参考

`open-livex-wiki` 的设计与实现致敬并受益于以下前沿工程实践与开放规范：

1. **淘宝直播互动团队 — *LiveX Wiki***：乔羽、青忻、达一，《基于 LLM Wiki、OKF 与 Git 的Agent知识库：淘宝直播互动团队的AI Coding实践》—— 提出了以“域—场景—共享基建”为核心的知识组织模型、五步渐进式消费与回源核验协议、Commit 基线驱动的自更新机制，以及按覆盖率拆分的四维路由评测方法。
2. **Google Cloud — *Open Knowledge Format（OKF）***（[规范文档](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)）—— 提供了基于 Markdown 与 YAML、兼顾人类可读性与机器可校验性的轻量级知识契约设计。
3. **Andrej Karpathy — *LLM Wiki***（[原始提案](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)）—— 提出了将大语言模型视为结构化领域知识的持续编译与维护者，而非一次性对话消费方的核心视角。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 协议开源。
