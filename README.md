# Open LiveX Wiki

**English** · [简体中文](./README_ZH.md)

**Give coding agents a map back to the source.**  
`olw` is an open-source, Git-native, OKF-compatible toolkit for building and maintaining a knowledge base around business scenarios and source documents.

[![npm version](https://img.shields.io/npm/v/open-livex-wiki?color=cb3837&logo=npm)](https://www.npmjs.com/package/open-livex-wiki)
[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](./package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

![Open LiveX Wiki — Git-native, OKF-compatible source-linked knowledge map connecting domains, business scenes, and shared infrastructure](./docs/media/hero-banner.svg)

- **Find the right scenario fast.** Start from a domain catalog, locate target scenes, chains, and code/document anchors in milliseconds, and check coverage before spending agent turns.
- **Ground every answer in live sources.** Pin scenes to Git commits (`commitId`) or content-addressed documents (`sha256`), render physical PDF pages, and verify verbatim or visual citations deterministically.
- **Govern knowledge with Git and CI.** Inspect topology in two interactive graph layouts, trace commit-drift blast radius with `olw diff-impact`, and enforce tiered `auto_merge` gates via `olw gate`.

**Quick Links**: [Quickstart](#quickstart) · [Why OLW?](#why-open-livex-wiki) · [Coding Agents & MCP](#connect-coding-agents) · [Benchmarks](#benchmark-highlights) · [Docs](#documentation) · [Contributing](#contributing)

---

## Product Walkthrough

![16-second product walkthrough: fragmented RAG snippets structured into an OKF graph, 5-step progressive source verification, Organic-to-Hierarchy morph, commit drift blast radius, and auto_merge governance gate](./docs/media/olw-demo-en.webp)

> **Full-resolution video**: [Watch or download the 1080p 60fps MP4 walkthrough (`olw-demo-en.mp4`)](./docs/media/olw-demo-en.mp4)

<details>
<summary><strong>Explore Dual-Layout Interactive Graph Views (Organic &amp; Dependency Hierarchy)</strong></summary>

<br />

![Open LiveX Wiki Organic Layout — Force-directed topology highlighting domains, business scenes, shared infrastructure, dashed belongs_to edges, and solid depends_on edges](./docs/media/graph-organic@2x.webp)

*Organic Layout: Seeded force-directed topology revealing cross-domain hubs, domain membership, and neighborhood clusters.*

<br />

![Open LiveX Wiki Dependency Hierarchy Layout — Three-tier swimlanes with shared infrastructure column on the left, orthogonal dependency routing, and right-side 90% confidence &amp; repository inspector drawer](./docs/media/graph-hierarchy@2x.webp)

*Dependency Hierarchy Layout: Collision-free domain columns (`01 Domain / 02 Scene / 03 Infra`), orthogonal `depends_on` routing, `⌘K`/`Ctrl+K` instant search, staleness/pending filters, and an inspector drawer with 4D confidence breakdown and pinned repository SHAs.*

</details>

---

## Quickstart

### Try in 30 Seconds (`npx`)

```bash
npx -y open-livex-wiki init ./olw-demo
npx -y open-livex-wiki discover --wiki ./olw-demo
# Optional: launch the interactive graph UI at http://127.0.0.1:4173
npx -y open-livex-wiki graph serve --wiki ./olw-demo --port 4173
```

### Set Up a Team Wiki

```bash
# 1. Install the CLI globally
npm install -g open-livex-wiki

# 2. Initialize a clean wiki wired to your Git repositories
olw init ./my-team-wiki --bare --name my-team-wiki --repo ../core-service --repo ../shared-sdk
olw domain new user-growth --title "User Growth" --wiki ./my-team-wiki
olw scene new user-growth/daily-check-in --title "Daily Check-In" --repo ../core-service --wiki ./my-team-wiki

# Or ingest Markdown, TXT, DOCX, PDF, or CSV/TSV files into SHA-256-pinned scenes
olw ingest-docs ./reports --wiki ./my-team-wiki --domain audit-reports

# 3. Link a code or QA repo to consume this wiki via Codex / Claude / Cursor MCP
olw link ../core-service --wiki ./my-team-wiki

# 4. Validate schemas, anchors, and browse the dependency graph
olw validate --wiki ./my-team-wiki --strict
olw graph serve --wiki ./my-team-wiki --port 4173
```

`olw init` scaffolds a standalone Git repository with `wiki.config.yaml`, `AGENTS.md`, `MAINTENANCE.md`, `CODEOWNERS`, 4 bundled skills under `.agents/skills/`, and 3 GitHub Actions workflows (`wiki-ci`, `wiki-daily-sync`, `wiki-weekly-review`).

### Programmatic SDK & Runtime Requirements

- **SDK**: `npm install @open-livex-wiki/core` to embed OKF parsing, discovery, coverage routing, diff-impact, citation grounding, or governance gates in Node.js tooling. All scoped packages (`@open-livex-wiki/{core,mcp,eval,graph-ui}`) are published on npm alongside `open-livex-wiki`.
- **Runtime**: **Node.js `>= 22`** and **Git `>= 2.30`** for core CLI/MCP/graph workflows; **Node.js `>= 22.13`** for physical PDF page rendering; **Node.js `>= 24.10`** for `olw sql` / `query_wiki_sql` (`node:sqlite` FTS5 + `setAuthorizer`).

---

## Why Open LiveX Wiki?

When coding agents work on multi-repository systems or complex document corpora, the bottleneck is rarely code syntax—it is **business context completeness and factual freshness**. Vector RAG returns isolated chunks and leaves the agent to reconstruct scene boundaries, cross-repo call chains, and whether a snippet still matches `HEAD`.

| Dimension | Traditional Vector RAG | Open LiveX Wiki (`olw`) |
| --- | --- | --- |
| **Knowledge Unit** | Fragmented text chunks or isolated class docs | **Business Scene (`<domainId>/<sceneId>`)** with explicit boundaries and L1–L4 chains |
| **Context Delivery** | Top-$k$ bulk injection into prompts | **5-Step Progressive Consumption** (domain catalog → scene → core chain → bounded `dependsOn`) |
| **Truthfulness** | Static text treated as final truth | **Navigation Map + Live Verification** (`Assertion -> Live Evidence -> Verdict`, isolated `Pending Confirmations`) |
| **Lifecycle & Freshness** | Decoupled from source changes | **Commit & SHA-256 Pinned Lifecycle** (`olw diff-impact`, anchor checks, `olw gate` tiered CI auto-merge) |
| **Infrastructure** | Vector database and embedding service | **Zero external databases or SaaS** — pure Git + Markdown + YAML Frontmatter + static `graph.json` |

### 5-Step Progressive Consumption

Both `@open-livex-wiki/mcp` and `.agents/skills/wiki-consume/SKILL.md` enforce a strictly read-only progressive navigation flow:

```mermaid
flowchart LR
  S1["1. Discover Domains"] --> S2["2. Select Scene"]
  S2 --> S3["3. Select Core Chain (L1-L4)"]
  S3 --> S4["4. Expand Direct Deps"]
  S4 --> S5["5. Verify Live Sources"]
```

- **Stop on sufficient evidence**: Stop expanding once entry points, constraints, and direct dependencies are confirmed.
- **Stop on cycle or miss**: Track `visited` scenes; report a **knowledge coverage gap** instead of guessing.
- **Never trust `4. Pending Confirmations`**: Unverified items are strictly isolated from established facts.
- **Never infer "no impact" on unreachable sources**: Broken anchors or missing checkouts emit explicit warnings.

---

## Connect Coding Agents

**Fastest setup**: run `olw link` inside any business code or QA repository to auto-configure `.mcp.json`, `.codex/config.toml`, `.agents/skills/wiki-consume`, `.agents/plugins/open-livex-wiki/`, and a bounded `AGENTS.md` section:

```bash
olw link /path/to/your-app-repo --wiki /absolute/path/to/your-wiki
# Or register directly in Claude Code:
claude mcp add open-livex-wiki -- npx -y open-livex-wiki mcp --wiki /absolute/path/to/your-wiki
```

`olw mcp` exposes **up to 14 read-only tools** (`readOnlyHint: true`) with capability-adaptive `--profile auto` enabled by default—exposing only tools backed by the wiki's actual assets (e.g., 8 tools for pure codebase wikis, cutting per-turn prompt overhead by 53%–63%). Every initialized wiki also ships with 4 agent-agnostic skills (`wiki-consume`, `wiki-bootstrap`, `wiki-incremental-update`, `wiki-full-review`).

<details>
<summary><strong>Manual MCP configuration (Claude Code, Cursor, Antigravity, Codex CLI)</strong></summary>

For **Claude Code** (`.mcp.json`), **Cursor** (`.cursor/mcp.json`), or **Antigravity** (`mcp_config.json`):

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

For **OpenAI Codex CLI** (`~/.codex/config.toml` or `.codex/config.toml`):

```toml
[mcp_servers.open-livex-wiki]
command = "npx"
args = ["-y", "open-livex-wiki", "mcp", "--wiki", "/absolute/path/to/your-wiki"]
startup_timeout_sec = 60
```

See the [CLI & MCP Reference](./docs/guides/cli-and-mcp.md#coding-agent-client-setup) for Windows TOML notes, `--profile core|full`, local source builds, and the full 14-tool reference.

</details>

---

## Benchmark Highlights

Evaluated across a dual-model matrix (`deepseek-flash` `trials=3` & `gpt-6-astra` `trials=2`) against `bare-agent`, `bm25-rag`, and `hybrid-rag-rerank` with paired McNemar & 10,000-resample Bootstrap 95% CIs:

| Suite | `olw-mcp --profile auto` Pass Rate | Efficiency & Speed Highlights |
| --- | --- | --- |
| **Multi-Repo Code Repair** *(4 repos, 470 TS files, 12 hidden-test tasks)* | **100% `pass^3` & `pass^2`** *(vs. `bare-agent` 75% on `deepseek-flash`)* | **`-31%` to `-43%`** uncached prompt tokens & **`-16%` to `-26%`** avg latency vs. `bare-agent`; **`2.3×–3.0×`** faster tool P50 vs. `hybrid-rag-rerank` |
| **Enterprise Analytical & Adversarial Blind** *(183 KB: 96p ledger, 1,298 rows, CN→EN, spoofed headings)* | **100% `pass^3` (48/48) & `pass^2` (32/32)** *(vs. 75%–93.75% baselines; spoof `0/3 → 3/3`)* | **`3.4×–4.9×`** fewer uncached prompt tokens; up to **`21.5×`** faster tool P50 vs. `hybrid-rag-rerank` |
| **Scale & Multilingual CI Gate** *(3,000 Latin+CJK pages / 500-scene graph)* | **100% recall**, spoofed heading `BLOCKED` | **`150.9 ms`** cold SQL build (`8.5 ms` warm), **`2.03 ms`** FTS5 P95, **`1.38 ms`** 3-hop reverse graph P95 |

Full tables, statistical CIs, reproduction commands, and archived JSON snapshots live in [`benchmarks/README.md`](./benchmarks/README.md).

---

## Documentation

| Guide | Covers |
| --- | --- |
| [**CLI & MCP Reference**](./docs/guides/cli-and-mcp.md) | All 30 `olw` commands grouped by workflow, common recipes, 14 MCP tools, `--profile`, agent client configs, and 4 bundled skills |
| [**Document Ingestion, Tracing & Citations**](./docs/guides/ingestion-and-citations.md) | Multi-format ingestion (MD/TXT/DOCX/PDF/CSV/TSV), `olw coverage --requests`, `olw refs audit/migrate/trace`, `olw verify-citations`, and `olw sql` |
| [**OKF Contracts, Git Gate & Routing Eval**](./docs/guides/contracts-and-governance.md) | System architecture, 3 OKF document schemas, `localPath` rules, `olw gate` (`auto_merge`), 4D routing F1, and `examples/demo-wiki` walkthrough |
| [**Benchmarks & Reproducibility**](./benchmarks/README.md) | L0–L3 evaluation tiers, external SUT adapter protocol, dual-model baselines, and Track 5 scale gates |
| [**Self-Hosted Architecture Wiki**](./docs/wiki/) | Code-anchored internal contracts for contributors and coding agents (indexed in [`AGENTS.md`](./AGENTS.md)) |

---

## Contributing

Requires **Node.js `>= 22`** (`>= 24.10` for SQLite & full CI), **pnpm `>= 9`**, and **Git `>= 2.30`**:

```bash
git clone https://github.com/AndersonBY/open-livex-wiki.git
cd open-livex-wiki
pnpm install && pnpm build && pnpm test
```

See [`AGENTS.md`](./AGENTS.md) for the monorepo package map and all 8 required verification gates (`typecheck`, `lint`, `build`, `test`, `demo:verify`, `wiki:validate`, `eval:l1`, `pack:verify`), and [OKF Contracts & Governance](./docs/guides/contracts-and-governance.md#6-exploring-the-demo-wiki-locally) to run the bundled `examples/demo-wiki`. Issues and PRs are welcome at [AndersonBY/open-livex-wiki](https://github.com/AndersonBY/open-livex-wiki/issues).

---

## Acknowledgments

`open-livex-wiki` builds on pioneering engineering work in agentic knowledge management:

1. **Taobao Live Interaction Team — *LiveX Wiki***: Qiaoyu, Qingxin, and Dayi, *"Agent Knowledge Base Based on LLM Wiki, OKF, and Git: AI Coding Practices of the Taobao Live Interaction Team"* — for the domain/scene/shared-infrastructure model, 5-step progressive consumption and live-source verification protocol, commit-pinned lifecycle, and coverage-split 4D routing evaluation methodology.
2. **Google Cloud — *Open Knowledge Format (OKF)*** ([Specification](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)) — for lightweight, machine-checkable, human-readable knowledge contracts in Markdown and YAML.
3. **Andrej Karpathy — *LLM Wiki*** ([Proposal](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)) — for framing LLMs as continuous compilers and maintainers of structured domain knowledge.

## License

Released under the [MIT License](./LICENSE).
