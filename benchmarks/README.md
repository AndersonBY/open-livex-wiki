# `open-livex-wiki` Benchmark & Evaluation Suite

This directory holds the public `dev` regression suites, compact fixtures (`< 100 KB`), and versioned baseline snapshots (`olw-eval-run/v1`) used to verify every OLW release objectively.

Frozen `holdout` suites and large real-world PDF corpora live outside this public repository to prevent benchmark contamination and keep clone/tarball sizes small.

## Evaluation Tiers

| Tier | Trigger | Scope | Cost / Time | Gate |
| --- | --- | --- | --- | --- |
| **L0** | Every commit / PR | `typecheck`, `lint`, `build`, `test`, `demo:verify`, `wiki:validate`, `pack:verify` | `$0` / ~2–4m | Hard block |
| **L1** | Every PR (`pnpm eval:l1`) | `l1-analytical-dev.json` (16 tasks) + `l1-codebase-selfhost.json` (8 tasks) compared vs baseline | `$0` / < 2s | Hard block (`--fail-on-regression`) |
| **L2** | Minor/Major release candidates | End-to-end LLM + MCP/Agent suites (`trials=3`, `pass@1` & `pass^3`, paired McNemar + Bootstrap 95% CI) | Low / ~5–10m | Block release on significant regression |
| **L3** | Milestones | Procedural fresh-seed suites (`olw eval generate`) + cross-system comparison against public baselines (`Bare Agent`, `BM25 / Vector RAG`, `GraphRAG / LightRAG`, `PageIndex`) | Medium | Archived in release notes |

## Common Commands

```bash
# Run deterministic L1 regression suites and compare against the v0.4.0 baseline
pnpm eval:l1

# Run a single suite and save a run snapshot
node packages/cli/dist/bin.js eval run \
  --suite benchmarks/suites/l1-analytical-dev.json \
  --out .tmp/cand-analytical.json \
  --fail-below 1

# Paired statistical comparison (McNemar + 95% Paired Bootstrap CI)
node packages/cli/dist/bin.js eval compare \
  --baseline benchmarks/baselines/v0.4.0-l1-analytical.json \
  --candidate .tmp/cand-analytical.json \
  --fail-on-regression

# Generate a fresh anti-contamination procedural wiki + L1/L2 suites for a new release seed
node packages/cli/dist/bin.js eval generate \
  --preset analytical-ledger \
  --seed v0.5.0 \
  --out .tmp/gen-v050
```

## External SUT Adapter Protocol (`--sut external`)

Any agent or knowledge retrieval system (OLW MCP, Bare Coding Agent, BM25 / Vector RAG, LightRAG / GraphRAG, PageIndex, or a custom CLI) can be evaluated on the exact same frozen suite by reading one JSON object from `stdin` and writing one `EvalTrialOutput` JSON object to `stdout`:

```bash
node packages/cli/dist/bin.js eval run \
  --suite benchmarks/fixtures/analytical-dev/suite-l2-agent.json \
  --sut external \
  --cmd python \
  --arg path/to/my_rag_adapter.py \
  --sut-name vector-rag-baseline \
  --model deepseek-flash \
  --trials 3 \
  --out .tmp/vector-rag-l2.json
```

- **stdin**: `{ "task": { ... }, "wikiDir": "/abs/path/to/wiki", "trialIndex": 1, "model": "deepseek-flash" }`
- **stdout**: `{ "values": [...], "citations": [{ "pageId": "ledger/vouchers#p4", "quote": "..." }], "metrics": { "latencyMs": 1200, "promptTokens": 4200, "returnedBytes": 1800, "citedBytes": 120 } }`

## Track 1 Multi-Repo Codebase Head-to-Head (`OLW` vs `Bare Agent`)

`benchmarks/fixtures/multi-repo-sandbox/` hosts 3 realistic services (`edge-gateway`, `billing-ledger`, `shared-contracts`) paired with a strict-valid OKF wiki and the 12-task `benchmarks/suites/l2-track1-multirepo-dev.json` suite.

Run head-to-head with any OpenAI-compatible API (`OLW_EVAL_API_BASE`, `OLW_EVAL_API_KEY`, `OLW_EVAL_MODEL`):

```bash
# Bare Coding Agent baseline (list/search/read over 3 repos, no wiki)
node packages/cli/dist/bin.js eval run \
  --suite benchmarks/suites/l2-track1-multirepo-dev.json \
  --sut external --cmd node --arg benchmarks/adapters/bare-agent-sut.mjs \
  --sut-name bare-agent --trials 2 --out .tmp/bare-t2.json

# OLW SUT (progressive catalog + relations + SQL + targeted repo read)
node packages/cli/dist/bin.js eval run \
  --suite benchmarks/suites/l2-track1-multirepo-dev.json \
  --sut external --cmd node --arg benchmarks/adapters/olw-sut.mjs \
  --sut-name olw-v040 --trials 2 --out .tmp/olw-t2.json

# Paired statistical comparison
node packages/cli/dist/bin.js eval compare \
  --baseline .tmp/bare-t2.json --candidate .tmp/olw-t2.json
```

### Archived `v0.4.0` Baselines (`deepseek-v4-flash`, `trials = 2`)

| SUT | Strict `pass^2` | `codebase_kb` Avg Latency | P95 Latency | Tool P50 | Uncached Prompt Tokens | Completion Tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `bare-agent` ([v0.4.0-l2-track1-bare.json](./baselines/v0.4.0-l2-track1-bare.json)) | 83.33% (10/12) | 6.14 s | 13.20 s | 101.8 ms | 60,233 | 18,584 |
| `olw-v040` ([v0.4.0-l2-track1-olw.json](./baselines/v0.4.0-l2-track1-olw.json)) | **100.00% (12/12)** | **4.40 s** | **9.03 s** | **28.8 ms** | **51,423** | **12,565** |

## Track 1 Capability & Git-Drift Benchmark (24 Tasks, Real Stdio `olw mcp`)

Generate the 3-repo real Git-drift sandbox (50+ files, live post-baseline commits, 1 broken symbol anchor) and run the real 14-tool stdio MCP server (`olw-mcp-sut.mjs`) head-to-head against `bare-agent-sut.mjs`:

```bash
node benchmarks/fixtures/build-drift-sandbox.mjs --out .tmp/drift-sandbox

node packages/cli/dist/bin.js eval run \
  --suite .tmp/drift-sandbox/suite-l2-capability-24.json \
  --sut external --cmd node --arg benchmarks/adapters/olw-mcp-sut.mjs \
  --sut-name olw-mcp --out .tmp/cap-mcp.json
```

### Archived 24-Task Capability Baselines (`deepseek-v4-flash`, `trials = 3`, 72 trials/SUT)

| SUT | Strict `pass@1` | Strict `pass^3` | Avg / P50 Latency | Tool P50 | Avg Prompt Tokens | Uncached Prompt | Completion Tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bare-agent` ([v0.5.0-l2-capability-bare-t3.json](./baselines/v0.5.0-l2-capability-bare-t3.json)) | 65.28% | 62.50% (15/24) | 7.54 s / 7.18 s | 162.9 ms | 10,078 | 177,687 | 58,311 |
| `olw-mcp` full 14 tools ([v0.5.0-l2-capability-olw-mcp-t3.json](./baselines/v0.5.0-l2-capability-olw-mcp-t3.json)) | **100.00%** | **100.00% (24/24)** | 6.13 s / 5.90 s | 154.4 ms | 29,856 | 217,194 | 46,891 |
| `olw-mcp --profile auto` 8 tools ([v0.5.0-l2-capability-olw-mcp-auto-t3.json](./baselines/v0.5.0-l2-capability-olw-mcp-auto-t3.json)) | **98.61%** | **95.83% (23/24)** | **5.79 s / 5.27 s** | **70.4 ms** | **15,567 (-47.9%)** | **191,305** | **40,029** |

- `bare-agent` -> `olw-mcp --profile auto`: exact McNemar **`p = 0.0078`**, 95% CI **`[+16.67 pp, +54.17 pp]`**, Avg Latency **`-1.74 s`** (`improved`).
- `olw-mcp` full -> `olw-mcp --profile auto`: Avg Prompt Tokens **`-14,288` (`-47.9%`)**, 95% CI **`[-17,113, -11,282]`** (`improved`), McNemar `p = 1.0000` (no regression).

## Track 2 & Track 4 Analytical, Citation & Adversarial L2 (`trials = 3`)

Suite: [l2-track2-track4-dev.json](./suites/l2-track2-track4-dev.json) (8 tasks: multi-page voucher sum, CSV/TSV join & multi-row sum, >14k long-doc tail, 2-char CJK `表一`/`附注`, missing-row `null`, spoofed `## Page 2 (p.2)` heading trap, non-existent vendor abstention).

| SUT | Strict `pass@1` | Strict `pass^3` | P95 Latency | Tool P50 | Avg Prompt Tokens | Uncached Prompt | Context Util |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bare-agent` ([v0.5.0-l2-track2-track4-bare-t3.json](./baselines/v0.5.0-l2-track2-track4-bare-t3.json)) | 75.00% | 62.50% (5/8) | 16.74 s | 30.6 ms | 10,824 | 75,834 | 3.53% |
| `olw-mcp` full 14 tools ([v0.5.0-l2-track2-track4-olw-mcp-t3.json](./baselines/v0.5.0-l2-track2-track4-olw-mcp-t3.json)) | 91.67% | 75.00% (6/8) | 12.10 s | 144.6 ms | 43,985 | 95,373 | 3.26% |
| `olw-mcp --profile auto` 8 tools ([v0.5.0-l2-track2-track4-olw-mcp-auto-t3.json](./baselines/v0.5.0-l2-track2-track4-olw-mcp-auto-t3.json)) | **100.00%** | **100.00% (8/8)** | **11.89 s** | **81.3 ms** | **24,895 (-43.4%)** | **66,027** | **4.26%** |

*Note: `T2-CJK-SHORT-01` prompt gained an explicit JSON integer clarification before the `auto` run; `T4-ABST-VENDOR-02` improved `2/3 -> 3/3` solely from the compact stop-early guardrail.*

## Fresh-Seed Procedural Anti-Contamination Blind Eval (`v0.5.0-blind-r2`, `trials = 3`)

Generated via `olw eval generate --preset analytical-ledger --seed v0.5.0-blind-r2 --count 15` (5 tasks, untouched across all 3 SUTs):

| SUT | Strict `pass^3` | P95 Latency | Tool P50 | Avg Prompt Tokens | Uncached Prompt | Context Util |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `bare-agent` ([v0.5.0-l2-blind-r2-bare-t3.json](./baselines/v0.5.0-l2-blind-r2-bare-t3.json)) | 100.00% (5/5) | 12.22 s | 35.5 ms | 9,969 | 41,499 | 3.73% |
| `olw-mcp` full 14 tools ([v0.5.0-l2-blind-r2-olw-mcp-t3.json](./baselines/v0.5.0-l2-blind-r2-olw-mcp-t3.json)) | 100.00% (5/5) | **9.80 s** | 150.0 ms | 43,083 | 50,142 | 2.68% |
| `olw-mcp --profile auto` 8 tools ([v0.5.0-l2-blind-r2-olw-mcp-auto-t3.json](./baselines/v0.5.0-l2-blind-r2-olw-mcp-auto-t3.json)) | **100.00% (5/5)** | 10.55 s | **61.4 ms** | **23,665 (-45.1%)** | **40,614** | **3.58%** |

## Track 5 Scale & Multilingual Stress Benchmark (`pnpm eval:scale`)

Archived baseline: [v0.5.0-track5-scale.json](./baselines/v0.5.0-track5-scale.json) (Node `v25.9.0`, `win32-x64`, `seed=olw-scale-v1`, 15 query iterations/tier):

- **3,000-page multilingual corpus (Latin + ZH + JA + KO, 1.39 MB)**: Cold SQL build `150.94 ms`, Warm SQL open `8.54 ms` (`17.7x` faster), FTS5 trigram `MATCH` P50/P95 `0.90 / 2.03 ms` (`100%` recall), 2-char CJK `LIKE` P50/P95 `6.96 / 9.69 ms` (`100%` recall), spoofed heading guard `BLOCKED`, RSS `154.81 MB`.
- **500-scene dependency graph (10 domains, 247 3-hop hub dependents)**: Load `309.94 ms`, `buildGraphData` `15.67 ms`, `getRelations` 3-hop reverse traversal P50/P95 `0.59 / 1.38 ms` (`100%` recall), SQL `WITH RECURSIVE` P50/P95 `1.78 / 2.59 ms` (`100%` recall), Catalog P50 `0.64 ms`.



