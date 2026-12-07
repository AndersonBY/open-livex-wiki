# Open LiveX Wiki

[English](./README.md) · **简体中文**

**给 Coding Agent 一张能回到源码与原件的知识地图。**  
`olw` 是一套开源、Git 原生、兼容 OKF 的工具链，用来围绕业务场景与源文档建立、校验并持续维护团队知识库。

[![npm version](https://img.shields.io/npm/v/open-livex-wiki?color=cb3837&logo=npm)](https://www.npmjs.com/package/open-livex-wiki)
[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](./package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

![Open LiveX Wiki — Git 原生、兼容 OKF 的业务知识地图，连接业务领域、核心场景与直接依赖的共享基建](./docs/media/hero-banner-zh.svg)

- **先找场景，再查链路。** 从领域目录出发，毫秒级定位目标场景、核心链路与代码/文档锚点，并在消耗 Agent 轮次前先做确定性覆盖校验。
- **每条结论都能回源核验。** 用 Git 提交（`commitId`）或内容哈希（`sha256`）锁定源码与文档基线，支持物理 PDF 渲染以及逐字与图像锚点引文核验。
- **用 Git 与 CI 治理知识演进。** 通过双布局图谱看清全局依赖，用 `olw diff-impact` 追踪代码漂移波及范围，并由 `olw gate` 执行分级自动合入门禁。

**快速导航**：[快速上手](#快速上手) · [核心差异](#为什么选择-open-livex-wiki) · [接入 Agent](#接入-coding-agent) · [实证评测](#实证评测亮点) · [文档导航](#文档导航) · [本地开发](#本地开发与贡献)

---

## 产品演示

![16 秒产品动态演示：零散检索切片重组为 OKF 图谱、五步渐进式发现与回源核验、有机布局与依赖层次丝滑切换、源码漂移波及分析与 auto_merge 治理门禁](./docs/media/olw-demo-zh.webp)

> **高清完整版视频**：[观看或下载 1080p 60fps MP4 动态演示（`olw-demo-zh.mp4`）](./docs/media/olw-demo-zh.mp4)

<details>
<summary><strong>展开双布局交互式知识图谱截图（有机布局与依赖层次）</strong></summary>

<br />

![Open LiveX Wiki 有机布局真实截图 —— 力导向拓扑直观呈现业务领域、场景、共享基建、虚线领域归属与实线直接依赖](./docs/media/graph-organic@2x.webp)

*有机布局（Organic Layout）：基于确定性种子的力导向拓扑视图，直观呈现跨领域核心枢纽、领域归属与局部依赖聚类。*

<br />

![Open LiveX Wiki 依赖层次布局真实截图 —— 左侧锚定共享基建列、三层水平泳道、正交依赖连线以及右侧 90% 置信度与代码仓库详情抽屉](./docs/media/graph-hierarchy@2x.webp)

*依赖层次布局（Dependency Hierarchy）：无碰撞多领域分列泳道（`01 领域 / 02 场景 / 03 知识`）、正交 `depends_on` 连线、支持 `⌘K`/`Ctrl+K` 瞬时搜索与陈旧/待确认状态筛选，以及展示四维置信度与锁定仓库 SHA 的侧滑详情抽屉。*

</details>

---

## 快速上手

### 30 秒免安装体验（`npx`）

```bash
npx -y open-livex-wiki init ./olw-demo
npx -y open-livex-wiki discover --wiki ./olw-demo
# 可选：在 http://127.0.0.1:4173 启动交互式知识图谱界面
npx -y open-livex-wiki graph serve --wiki ./olw-demo --port 4173
```

### 落地团队知识库

```bash
# 1. 全局安装 CLI
npm install -g open-livex-wiki

# 2. 初始化干净的知识库并绑定本地源码仓库
olw init ./my-team-wiki --bare --name my-team-wiki --repo ../core-service --repo ../shared-sdk
olw domain new user-growth --title "用户增长域" --wiki ./my-team-wiki
olw scene new user-growth/daily-check-in --title "每日签到" --repo ../core-service --wiki ./my-team-wiki

# 或将 Markdown、TXT、DOCX、PDF、CSV/TSV 语料导入为 SHA-256 锁定的场景
olw ingest-docs ./reports --wiki ./my-team-wiki --domain audit-reports

# 3. 一键关联业务研发仓或测试仓（自动配置 Codex / Claude / Cursor MCP 与消费技能）
olw link ../core-service --wiki ./my-team-wiki

# 4. 严格校验 Schema 与锚点，并启动可视化图谱
olw validate --wiki ./my-team-wiki --strict
olw graph serve --wiki ./my-team-wiki --port 4173
```

`olw init` 会生成一个独立、可直接纳入 Git 管理的知识库，内置 `wiki.config.yaml`、`AGENTS.md`、`MAINTENANCE.md`、`CODEOWNERS`、`.agents/skills/` 下的 4 个内置技能与 3 条 GitHub Actions 工作流（`wiki-ci`、`wiki-daily-sync`、`wiki-weekly-review`）。

### 核心 SDK 与运行环境

- **编程集成**：执行 `npm install @open-livex-wiki/core` 可在 Node.js 工具链或 CI 脚本中直接调用 OKF 解析、渐进发现、覆盖路由、变更影响分析、引文核验与治理门禁。全部作用域子包（`@open-livex-wiki/{core,mcp,eval,graph-ui}`）均与 `open-livex-wiki` 同步发布在 npm。
- **环境要求**：核心 CLI / MCP / 图谱需 **Node.js `>= 22`** 与 **Git `>= 2.30`**；PDF 物理页渲染需 **Node.js `>= 22.13`**；`olw sql` / `query_wiki_sql` 需 **Node.js `>= 24.10`**（依赖 `node:sqlite` FTS5 与 `setAuthorizer`）。

---

## 为什么选择 Open LiveX Wiki？

当 Coding Agent 面对多仓库业务系统或复杂文档语料时，瓶颈很少是编码能力，而是**业务上下文的完整性与事实时效性**。传统向量检索（Vector RAG）只召回零散片段，把还原场景边界、串联跨仓调用链以及确认文档是否仍与最新 `HEAD` 一致的难题全部留给了 Agent。

| 对比维度 | 传统向量检索（Vector RAG） | Open LiveX Wiki（`olw`） |
| --- | --- | --- |
| **知识建模单元** | 碎片化文本切片或孤立的类/接口文档 | **业务场景（`<domainId>/<sceneId>`）**，具备清晰域边界与 L1–L4 完整链路 |
| **上下文供给方式** | 按 Top-$k$ 一次性灌入提示词 | **五步渐进式消费**（领域目录 → 目标场景 → 核心链路 → 有界展开 `dependsOn`） |
| **事实可信机制** | 将静态文档视为最终结论 | **导航地图 + 回源核验**（断言 → 实时证据 → 结论，严格隔离 `待确认项`） |
| **生命周期与保鲜** | 文档与源变更脱节 | **Commit 与 SHA-256 锁定生命周期**（`olw diff-impact`、锚点校验、`olw gate` 分级自动合入） |
| **基础设施依赖** | 向量数据库与向量化检索服务 | **零外部数据库与付费 SaaS** —— 纯 Git + Markdown + YAML Frontmatter + 静态 `graph.json` |

### 五步渐进式消费

`@open-livex-wiki/mcp` 与 `.agents/skills/wiki-consume/SKILL.md` 共同强制执行严格只读的渐进式消费流程：

```mermaid
flowchart LR
  S1["1. 发现领域"] --> S2["2. 定位场景"]
  S2 --> S3["3. 选取核心链路 (L1-L4)"]
  S3 --> S4["4. 展开直接依赖"]
  S4 --> S5["5. 回源事实核验"]
```

- **证据充分即停止**：确认任务入口、约束条件与直接依赖后立即停止向深层展开。
- **遇环或未命中即停止**：维护 `visited` 防环集合；若领域或场景缺失，直接报告**知识覆盖缺口**，不得臆测补全。
- **严禁采信 `4. 待确认项`**：未核实内容被严格隔离，不得当作已确认事实使用。
- **源码不可达不得推断“无影响”**：锚点失效或本地源码仓缺失时显式输出核验告警。

---

## 接入 Coding Agent

**最快方式**：在任意业务研发仓或测试仓中运行 `olw link`，一键写入 `.mcp.json`、`.codex/config.toml`、`.agents/skills/wiki-consume`、`.agents/plugins/open-livex-wiki/` 以及 `AGENTS.md` 中的受控区块：

```bash
olw link /path/to/your-app-repo --wiki /absolute/path/to/your-wiki
# 或在 Claude Code 中直接注册：
claude mcp add open-livex-wiki -- npx -y open-livex-wiki mcp --wiki /absolute/path/to/your-wiki
```

`olw mcp` 最多提供 **14 个只读工具**（全部标注 `readOnlyHint: true`），默认开启按资产自适应的 `--profile auto`——仅注册当前 Wiki 实际用到的工具与精简指令（例如纯代码库 Wiki 自动收口为 8 个核心工具，每轮静态开销降低 53%–63%）。每个由 `olw init` 初始化的仓库还自带 4 个跨运行时标准技能（`wiki-consume`、`wiki-bootstrap`、`wiki-incremental-update`、`wiki-full-review`）。

<details>
<summary><strong>手工 MCP 配置示例（Claude Code、Cursor、Antigravity、Codex CLI）</strong></summary>

**Claude Code**（`.mcp.json`）、**Cursor**（`.cursor/mcp.json`）与 **Antigravity**（`mcp_config.json`）通用配置：

```json
{
  "mcpServers": {
    "open-livex-wiki": {
      "command": "npx",
      "args": ["-y", "open-livex-wiki", "mcp", "--wiki", "/absolute/path/to/your-wiki"]
    }
  }
}
```

**OpenAI Codex CLI**（`~/.codex/config.toml` 或 `.codex/config.toml`）：

```toml
[mcp_servers.open-livex-wiki]
command = "npx"
args = ["-y", "open-livex-wiki", "mcp", "--wiki", "/absolute/path/to/your-wiki"]
startup_timeout_sec = 60
```

Windows TOML 写法、`--profile core|full`、本地源码构建运行方式及 14 个工具明细见 [CLI 与 MCP 完整参考（英文）](./docs/guides/cli-and-mcp.md#coding-agent-client-setup)。

</details>

---

## 实证评测亮点

基于双模型矩阵（`deepseek-flash` `trials=3` 与 `gpt-6-astra` `trials=2`），与 `bare-agent`、`bm25-rag`、`hybrid-rag-rerank` 同台对比，所有结论均附配对 McNemar 与 10,000 次 Bootstrap 95% 置信区间：

| 评测赛道 | `olw-mcp --profile auto` 通过率 | 效率与延迟对比亮点 |
| --- | --- | --- |
| **多仓真实代码修复** *（4 仓 / 470 个 TS 文件，12 道隐藏单测题）* | **100% `pass^3` 与 `pass^2`** *（对比 `bare-agent` 在 `deepseek-flash` 仅 75%）* | Uncached Prompt 降 **`31%`–`43%`**、平均耗时快 **`16%`–`26%`**（对比 `bare-agent`）；工具 P50 比 `hybrid-rag-rerank` 快 **`2.3×–3.0×`** |
| **企业级分析与对抗盲测** *（183 KB：96 页凭证、1,298 行表、中英跨语、伪造页眉）* | **100% `pass^3`（48/48）与 `pass^2`（32/32）** *（对比三方基线 75%–93.75%；伪造页眉 `0/3 → 3/3`）* | Uncached Prompt 减少 **`3.4×–4.9×`**；工具 P50 较 `hybrid-rag-rerank` 最高快 **`21.5×`** |
| **规模与多语言 CI 门禁** *（3,000 页中英日韩语料 / 500 场景依赖图）* | **100% 召回**，伪造页眉 `BLOCKED` | 冷建库 **`150.9 ms`**（热打开 `8.5 ms`）、FTS5 P95 **`2.03 ms`**、3 跳反向依赖 P95 **`1.38 ms`** |

完整对比表、配对统计置信区间、复现命令与原始基线快照见 [`benchmarks/README.md`](./benchmarks/README.md)。

---

## 文档导航

深度参考手册采用英文单一事实源，与代码同步维护：

| 文档 | 内容范围 |
| --- | --- |
| [**CLI 与 MCP 完整参考**](./docs/guides/cli-and-mcp.md) | 按工作流分组的全部 30 个 `olw` 命令、常用示例、14 个 MCP 工具、`--profile`、客户端配置与 4 个内置技能 |
| [**文档导入、引用追踪与引文核验**](./docs/guides/ingestion-and-citations.md) | 多格式导入（MD/TXT/DOCX/PDF/CSV/TSV）、`olw coverage --requests`、`olw refs audit/migrate/trace`、`olw verify-citations` 与 `olw sql` |
| [**OKF 数据契约、Git 门禁与路由评测**](./docs/guides/contracts-and-governance.md) | 整体架构、3 类 OKF Schema、`localPath` 路径规则、`olw gate`（`auto_merge`）、四维路由 F1 与 `examples/demo-wiki` 体验指南 |
| [**公开评测与复现套件**](./benchmarks/README.md) | L0–L3 评测分层、外部 SUT 适配器协议、双模型基线快照与 Track 5 规模门禁 |
| [**自托管架构知识库**](./docs/wiki/) | 面向贡献者与 Coding Agent 的代码锚定内部契约（目录索引见 [`AGENTS.md`](./AGENTS.md)） |

---

## 本地开发与贡献

需 **Node.js `>= 22`**（运行 SQLite 与完整 CI 需 `>= 24.10`）、**pnpm `>= 9`** 与 **Git `>= 2.30`**：

```bash
git clone https://github.com/AndersonBY/open-livex-wiki.git
cd open-livex-wiki
pnpm install && pnpm build && pnpm test
```

Monorepo 子包职责与全部 8 项必过质量门禁（`typecheck`、`lint`、`build`、`test`、`demo:verify`、`wiki:validate`、`eval:l1`、`pack:verify`）见 [`AGENTS.md`](./AGENTS.md)，内置多领域示例体验步骤见 [本地运行 `examples/demo-wiki`](./docs/guides/contracts-and-governance.md#6-exploring-the-demo-wiki-locally)。欢迎在 [AndersonBY/open-livex-wiki](https://github.com/AndersonBY/open-livex-wiki/issues) 提交 Issue 或 PR。

---

## 致谢与参考

`open-livex-wiki` 的设计与实现受益于以下前沿工程实践与开放规范：

1. **淘宝直播互动团队 — *LiveX Wiki***：乔羽、青忻、达一，《基于 LLM Wiki、OKF 与 Git 的Agent知识库：淘宝直播互动团队的AI Coding实践》—— 提出了“域—场景—共享基建”模型、五步渐进式消费与回源核验协议、Commit 锁定自更新机制及覆盖分组四维路由评测方法。
2. **Google Cloud — *Open Knowledge Format（OKF）***（[规范文档](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)）—— 提供了基于 Markdown 与 YAML、兼顾人类可读性与机器可校验性的轻量级知识契约。
3. **Andrej Karpathy — *LLM Wiki***（[原始提案](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)）—— 提出了将大语言模型视为结构化领域知识的持续编译与维护者的核心视角。

## 开源协议

本项目基于 [MIT License](./LICENSE) 协议开源。
