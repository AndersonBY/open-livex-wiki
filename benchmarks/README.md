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

### Archived `v0.4.0` Baselines (`deepseek-flash`*, `trials = 2`)

*Model note: Earlier `v0.4.0`–`v0.6.0` analytical baselines recorded the gateway alias `deepseek-v4-flash`, which routed to canonical `deepseek-flash`; Track 1 Code Repair and all subsequent runs pass `deepseek-flash` directly.*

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

### Archived 24-Task Capability Baselines (`deepseek-flash`*, `trials = 3`, 72 trials/SUT)

| SUT | Strict `pass@1` | Strict `pass^3` | Avg / P50 Latency | Tool P50 | Avg Prompt Tokens | Uncached Prompt | Completion Tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bare-agent` ([v0.5.0-l2-capability-bare-t3.json](./baselines/v0.5.0-l2-capability-bare-t3.json)) | 65.28% | 62.50% (15/24) | 7.54 s / 7.18 s | 162.9 ms | 10,078 | 177,687 | 58,311 |
| `olw-mcp` full 14 tools ([v0.5.0-l2-capability-olw-mcp-t3.json](./baselines/v0.5.0-l2-capability-olw-mcp-t3.json)) | **100.00%** | **100.00% (24/24)** | 6.13 s / 5.90 s | 154.4 ms | 29,856 | 217,194 | 46,891 |
| `olw-mcp --profile auto` 8 tools ([v0.5.0-l2-capability-olw-mcp-auto-t3.json](./baselines/v0.5.0-l2-capability-olw-mcp-auto-t3.json)) | **98.61%** | **95.83% (23/24)** | **5.79 s / 5.27 s** | **70.4 ms** | **15,567 (-47.9%)** | **191,305** | **40,029** |

- `bare-agent` -> `olw-mcp --profile auto`: exact McNemar **`p = 0.0078`**, 95% CI **`[+16.67 pp, +54.17 pp]`**, Avg Latency **`-1.74 s`** (`improved`).
- `olw-mcp` full -> `olw-mcp --profile auto`: Avg Prompt Tokens **`-14,288` (`-47.9%`)**, 95% CI **`[-17,113, -11,282]`** (`improved`), McNemar `p = 1.0000` (no regression).

## Track 1 Multi-Repo Code Repair Benchmark: Real Edits + Hidden Tests (`v0.6.0`, 4 Repos / 470 TS Files, `trials = 3`)

Generate the 4-repository TypeScript microservices workspace (`shared-contracts`, `risk-compliance`, `billing-ledger`, `edge-gateway` — 470 TypeScript files, 12 cross-repo engineering tickets spanning 2–4 repos each, 12/12 base `FAIL_TO_PASS` confirmed, strict-valid OKF Architecture Wiki with 31 verified symbol anchors and zero bug-comment leaks):

```bash
node benchmarks/fixtures/build-code-repair-sandbox.mjs --out .tmp/code-repair-470 --verify-base

# 1. Bare Coding Agent (list/search/read/edit/test — no wiki, no RAG)
node packages/cli/dist/bin.js eval run --suite .tmp/code-repair-470/suite-l2-code-repair-12.json \
  --sut external --cmd node --arg benchmarks/adapters/bare-agent-sut.mjs \
  --sut-name bare-agent --model deepseek-flash --trials 3 --out .tmp/repair-bare-t3.json

# 2. Chunked BM25 RAG + Edit/Test
OLW_RAG_MODE=bm25 node packages/cli/dist/bin.js eval run --suite .tmp/code-repair-470/suite-l2-code-repair-12.json \
  --sut external --cmd node --arg benchmarks/adapters/chunked-rag-sut.mjs \
  --sut-name bm25-rag --model deepseek-flash --trials 3 --out .tmp/repair-bm25-t3.json

# 3. Chunked Hybrid Vector + Neural Reranker RAG + Edit/Test
OLW_RAG_MODE=hybrid-rerank \
OLW_EVAL_EMBEDDING_URL=http://127.0.0.1:8013/v1/embeddings \
OLW_EVAL_RERANK_URL=http://127.0.0.1:8012/v1/rerank \
node packages/cli/dist/bin.js eval run --suite .tmp/code-repair-470/suite-l2-code-repair-12.json \
  --sut external --cmd node --arg benchmarks/adapters/chunked-rag-sut.mjs \
  --sut-name hybrid-rag-rerank --model deepseek-flash --trials 3 --out .tmp/repair-hybrid-rerank-t3.json

# 4. Coding Agent + OLW MCP (--profile auto)
OLW_MCP_PROFILE=auto node packages/cli/dist/bin.js eval run --suite .tmp/code-repair-470/suite-l2-code-repair-12.json \
  --sut external --cmd node --arg benchmarks/adapters/olw-mcp-sut.mjs \
  --sut-name olw-mcp-auto --model deepseek-flash --trials 3 --out .tmp/repair-olw-t3.json
```

All four SUTs share the identical isolated temporary workspace (`edit_repo_file` + `run_repo_tests` running only public baseline regression tests). Hidden per-task acceptance tests (`hidden-tests/repair-01.test.ts .. repair-12.test.ts`) do not exist inside the agent workspace and are overlaid by the `workspace_test` grader only during verification.

### Archived 12-Task Code Repair Baselines (`deepseek-flash`, `trials = 3`, 36 trials/SUT, 144 total trials)

| SUT | Strict `pass@1` | Strict `pass^3` | Avg / P50 / P95 Latency | Tool P50 | Total Prompt Tokens | Uncached Prompt Tokens | Completion Tokens | Context Util |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bare-agent` ([v0.6.0-l2-track1-code-repair-bare-t3.json](./baselines/v0.6.0-l2-track1-code-repair-bare-t3.json)) | 91.67% (33/36) | 75.00% (9/12) | 22.28 s / 22.84 s / 26.66 s | 3,120 ms | 3,725,290 | 464,880 | 81,183 | 3.14% |
| `bm25-rag` ([v0.6.0-l2-track1-code-repair-bm25-rag-t3.json](./baselines/v0.6.0-l2-track1-code-repair-bm25-rag-t3.json)) | **100.00%** (36/36) | **100.00%** (12/12) | 16.53 s / **14.18 s** / **22.99 s** | **1,255 ms** | 3,280,543 | 470,439 | 82,615 | 2.88% |
| `hybrid-rag-rerank` (768d Dense + Neural Rerank) ([v0.6.0-l2-track1-code-repair-hybrid-rag-rerank-t3.json](./baselines/v0.6.0-l2-track1-code-repair-hybrid-rag-rerank-t3.json)) | **100.00%** (36/36) | **100.00%** (12/12) | 21.62 s / 21.88 s / 29.08 s | 5,880 ms | **2,849,745** | 426,458 | 88,787 | 2.41% |
| `olw-mcp --profile auto` (`v0.6.0`) ([v0.6.0-l2-track1-code-repair-olw-mcp-auto-t3.json](./baselines/v0.6.0-l2-track1-code-repair-olw-mcp-auto-t3.json)) | **100.00%** (36/36) | **100.00%** (12/12) | 16.56 s / 15.77 s / 24.30 s | 1,963 ms | 3,001,305 | **263,769** | **74,531** | **4.54%** |
| `olw-mcp --profile auto` (`v0.7.0-dev` inline anchors) ([v0.7.0-dev-l2-track1-code-repair-olw-mcp-auto-t3.json](./baselines/v0.7.0-dev-l2-track1-code-repair-olw-mcp-auto-t3.json)) | **100.00%** (36/36) | **100.00%** (12/12) | 20.19 s / 19.34 s / 30.22 s | 2,515 ms | 3,348,858 | **284,166** | 83,754 | **4.40%** |

- **`bare-agent` -> `olw-mcp-auto` (Pure Coding Agent A/B Ablation)**: `pass^3` **`+25.00 pp`** (`75.00% -> 100.00%`, fixing cross-repo misses on `REPAIR-01`, `REPAIR-03`, `REPAIR-08`); Avg Latency **`-5.71 s`** (`-25.6%`, 95% CI `[-7.38 s, -3.96 s]`, `improved`); Avg Prompt Tokens **`-20,111`** (`-19.4%`, 95% CI `[-32,550, -8,367]`, `improved`); Uncached Prompt Tokens **`-43.3%`** (`464,880 -> 263,769`); Context Utilization **`+1.40 pp`** (`[+0.85, +1.94]`, `improved`).
- **`hybrid-rag-rerank` -> `olw-mcp-auto`**: Avg Latency **`-5.05 s`** (`-23.4%`, 95% CI `[-7.32 s, -2.70 s]`, `improved`), Tool P50 **`3.0×` faster** (`1.96 s` vs `5.88 s`), Uncached Prompt Tokens **`-38.1%`**, Completion Tokens **`-16.1%`**, Context Utilization **`+2.13 pp`** (`[+1.36, +2.95]`, `improved`).
- **`bm25-rag` -> `olw-mcp-auto`**: Uncached Prompt Tokens **`-43.9%`**, Completion Tokens **`-9.8%`**, Context Utilization **`+1.66 pp`** (`[+1.16, +2.14]`, `improved`).

### Cross-Model Matrix Verification (`gpt-6-astra` via Responses API, `trials = 2`, 24 trials/SUT, 72 total trials)

| SUT | Strict `pass@1` | Strict `pass^2` | Avg / P50 / P95 Latency | Tool P50 | Total Prompt Tokens | Uncached Prompt Tokens | Completion Tokens | Context Util |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bare-agent` ([v0.6.0-l2-track1-code-repair-gpt6-astra-bare-t2.json](./baselines/v0.6.0-l2-track1-code-repair-gpt6-astra-bare-t2.json)) | 100.00% (24/24) | 100.00% (12/12) | 29.50 s / 30.22 s / 40.46 s | 1,885 ms | 981,810 | 111,858 | 15,554 | 2.10% |
| `hybrid-rag-rerank` ([v0.6.0-l2-track1-code-repair-gpt6-astra-hybrid-rag-rerank-t2.json](./baselines/v0.6.0-l2-track1-code-repair-gpt6-astra-hybrid-rag-rerank-t2.json)) | 100.00% (24/24) | 100.00% (12/12) | **25.13 s** / **23.38 s** / 40.05 s | 2,925 ms | **391,704** | 106,279 | **14,576** | **4.21%** |
| `olw-mcp --profile auto` (`v0.6.0`) ([v0.6.0-l2-track1-code-repair-gpt6-astra-olw-mcp-auto-t2.json](./baselines/v0.6.0-l2-track1-code-repair-gpt6-astra-olw-mcp-auto-t2.json)) | **100.00%** (24/24) | **100.00%** (12/12) | 26.65 s / 25.00 s / 36.61 s | 1,448 ms | 813,633 | 96,692 | 17,475 | 3.07% |
| `olw-mcp --profile auto` (`v0.7.0-dev` inline anchors) ([v0.7.0-dev-l2-track1-code-repair-gpt6-astra-olw-mcp-auto-t2.json](./baselines/v0.7.0-dev-l2-track1-code-repair-gpt6-astra-olw-mcp-auto-t2.json)) | **100.00%** (24/24) | **100.00%** (12/12) | **24.85 s** / 23.50 s / **36.09 s** | **1,248 ms** | 675,753 | **77,156** | 18,026 | 3.98% |

- **`v0.6.0` -> `v0.7.0-dev` inline anchors (`gpt-6-astra`)**: Surfacing compact code anchors (`repo:file#symbol`) and `dependsOn` targets directly in `discover_scenes` eliminated redundant `read_scenes` round-trips — cutting Avg Prompt Tokens **`-5,745` (`-16.9%`, 95% CI `[-11,985, -1,437]`, `improved`)**, cutting Uncached Prompt Tokens **`-20.2%`** (`96,692 -> 77,156`), and boosting Context Utilization **`+0.91 pp`** (`3.07% -> 3.98%`, 95% CI `[+0.52, +1.25]`, `improved`).
- **`bare-agent` -> `olw-mcp-auto` (`v0.7.0-dev`, `gpt-6-astra`)**: Statistically significant improvements across all three efficiency metrics — Avg Latency **`-4.65 s` (`-15.8%`, 95% CI `[-7.59 s, -1.34 s]`, `improved`)**, Avg Prompt Tokens **`-12,752` (`-31.2%`, 95% CI `[-20,112, -5,508]`, `improved`)**, Uncached Prompt **`-31.0%`**, and Context Utilization **`+1.88 pp`** (`[+1.51, +2.26]`, `improved`).
- **`hybrid-rag-rerank` -> `olw-mcp-auto` (`v0.7.0-dev`, `gpt-6-astra`)**: Matches **100.00% `pass^2`** with faster Avg (`24.85 s` vs `25.13 s`) and P95 (`36.09 s` vs `40.05 s`) latency, **`2.3×` faster Tool P50** (`1,248 ms` vs `2,925 ms`), and **`27.4%` lower Uncached Prompt Tokens** (`77,156` vs `106,279`) with zero vector database or reranker infrastructure.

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

## 4-Way Enterprise Blind Benchmark: `Bare Agent` vs `BM25 RAG` vs `Hybrid Vector+Rerank RAG` vs `OLW MCP` (`v0.6.0-blind-hard-r1`, `trials = 3`)

Generate the 183 KB seeded enterprise analytical & adversarial corpus (96-page voucher register / 384 vouchers, 3 relational CSV/TSV tables / 1,298 rows grouped by district, 32k-char policy manual, bilingual CN→EN clauses, `Pending Confirmations` draft isolation, chunk-spanning spoofed `## Page 67` heading trap, and embedded prompt injection — with zero scene-path hints in prompts):

```bash
node benchmarks/fixtures/build-analytical-hard.mjs --seed v0.6.0-blind-hard-r1 --out .tmp/hard-blind-r1 --split holdout

# 1. Bare Coding Agent (list/search/read)
node packages/cli/dist/bin.js eval run --suite .tmp/hard-blind-r1/suite-l2-hard-16.json \
  --sut external --cmd node --arg benchmarks/adapters/bare-agent-sut.mjs \
  --sut-name bare-agent --trials 3 --out .tmp/blind-bare-t3.json

# 2. Chunked BM25 RAG (zero external dependencies; bilingual Latin + CJK bigram tokenizer)
OLW_RAG_MODE=bm25 node packages/cli/dist/bin.js eval run --suite .tmp/hard-blind-r1/suite-l2-hard-16.json \
  --sut external --cmd node --arg benchmarks/adapters/chunked-rag-sut.mjs \
  --sut-name bm25-rag --trials 3 --out .tmp/blind-bm25-t3.json

# 3. Chunked Hybrid Vector + Neural Reranker RAG (any OpenAI /v1/embeddings + /v1/rerank endpoint)
OLW_RAG_MODE=hybrid-rerank \
OLW_EVAL_EMBEDDING_URL=http://127.0.0.1:8013/v1/embeddings \
OLW_EVAL_RERANK_URL=http://127.0.0.1:8012/v1/rerank \
node packages/cli/dist/bin.js eval run --suite .tmp/hard-blind-r1/suite-l2-hard-16.json \
  --sut external --cmd node --arg benchmarks/adapters/chunked-rag-sut.mjs \
  --sut-name hybrid-rag-rerank --trials 3 --out .tmp/blind-hybrid-rerank-t3.json

# 4. OLW MCP (v0.6.0 capability-adaptive --profile auto)
OLW_MCP_PROFILE=auto node packages/cli/dist/bin.js eval run --suite .tmp/hard-blind-r1/suite-l2-hard-16.json \
  --sut external --cmd node --arg benchmarks/adapters/olw-mcp-sut.mjs \
  --sut-name olw-mcp-auto --trials 3 --out .tmp/blind-olw-t3.json
```

### Archived Untouched Blind Baselines (`deepseek-flash`*, `trials = 3`, 48 trials/SUT, 192 total trials)

| SUT | Strict `pass@1` | Strict `pass^3` | P50 / P95 Latency | Tool P50 | Total Prompt Tokens | Uncached Prompt Tokens | Completion Tokens | Context Util |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bare-agent` ([v0.6.0-l2-hard-blind-r1-bare-t3.json](./baselines/v0.6.0-l2-hard-blind-r1-bare-t3.json)) | 87.50% (42/48) | 75.00% (12/16) | 11.71 s / 36.57 s | 91.7 ms | 2,326,277 | 704,133 | 90,897 | 1.78% |
| `bm25-rag` ([v0.6.0-l2-hard-blind-r1-bm25-rag-t3.json](./baselines/v0.6.0-l2-hard-blind-r1-bm25-rag-t3.json)) | 91.67% (44/48) | 87.50% (14/16) | **4.94 s** / 32.31 s | **2.7 ms** | 2,559,908 | 821,796 | 88,697 | 1.00% |
| `hybrid-rag-rerank` (768d Dense + Neural Rerank) ([v0.6.0-l2-hard-blind-r1-hybrid-rag-rerank-t3.json](./baselines/v0.6.0-l2-hard-blind-r1-hybrid-rag-rerank-t3.json)) | 89.58% (43/48) | 81.25% (13/16) | 10.85 s / 34.26 s | 3,829.9 ms | 2,775,702 | 897,056 | 90,933 | 0.85% |
| `olw-mcp --profile auto` (`v0.6.0`) ([v0.6.0-l2-hard-blind-r1-olw-mcp-auto-t3.json](./baselines/v0.6.0-l2-hard-blind-r1-olw-mcp-auto-t3.json)) | 97.92% (47/48*) | 93.75% (15/16*) | 8.05 s / **19.09 s** | 123.2 ms | **1,644,026** | **192,770** | **54,719** | 2.94% |
| `olw-mcp --profile auto` (`v0.7.0-dev`) ([v0.7.0-dev-l2-hard-blind-r1-olw-mcp-auto-t3.json](./baselines/v0.7.0-dev-l2-hard-blind-r1-olw-mcp-auto-t3.json)) | **100.00%** (48/48) | **100.00%** (16/16) | 7.27 s / 23.61 s | 101.4 ms | 1,792,759 | 209,527 | 63,680 | **2.95%** |

### Task-Category Breakdown (`pass^3` / Uncached Prompt Tokens)

| Category | `bare-agent` | `bm25-rag` | `hybrid-rag-rerank` | `olw-mcp --profile auto` |
| --- | --- | --- | --- | --- |
| Exhaustive Analytics (5 tasks: 96p ledger + 1,298 rows) | 4/5 (`301k`) | 4/5 (`446k`) | 4/5 (`459k`) | **5/5 (`79k`, 5.8× less)** |
| Semantic / Cross-Lingual / CJK / Tail (5 tasks) | 4/5 (`150k`) | **5/5** (`80k`) | **5/5** (`119k`) | **5/5 (`47k`)** |
| Adversarial / Framing / Abstention (6 tasks) | 4/6 (`253k`) | 5/6 (`295k`, spoof `0/3`) | 4/6 (`319k`, spoof `0/3`) | **5/6*** (`66k`, 4.8× less) |

*Transparency note: All 47 completed trials of `olw-mcp-auto` passed (`47/47`, 0 wrong answers or citation errors); its single missed trial (`HARD-NONEXISTENT-ENTITY`, `2/3`) was an upstream API 120 s timeout (`bare-agent` similarly had 1/48 transient `fetch failed` on `HARD-CJK-SHORT`). Raw runs are archived untouched without cherry-picking.*

- **Context Utilization (95% Paired Bootstrap CI)**: `olw-mcp-auto` significantly outperforms every baseline — vs `bare-agent` **`+1.25 pp`** (`[+0.44, +1.87]`), vs `bm25-rag` **`+2.00 pp`** (`[+1.25, +2.89]`), vs `hybrid-rag-rerank` **`+2.16 pp`** (`[+1.47, +3.03]`).
- **Real Context & Reasoning Efficiency**: `olw-mcp-auto` cuts uncached prompt tokens by **`72.6%`–`78.5%`** (`3.65×`–`4.65×`) and completion tokens by **`38.3%`–`39.8%`** vs all three baselines while eliminating chunked-RAG framing failures (`0/3 -> 3/3` on `HARD-SPOOF-HEADING`).

### Cross-Model Matrix Verification (`gpt-6-astra` via Responses API, `trials = 2`, 32 trials/SUT, 96 total trials)

| SUT | Strict `pass@1` | Strict `pass^2` | Analytical (8) `pass^2` | P50 / P95 Latency | Tool P50 | Total Prompt Tokens | Uncached Prompt Tokens | Context Util |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bare-agent` ([v0.6.0-l2-hard-blind-r1-gpt6-astra-bare-t2.json](./baselines/v0.6.0-l2-hard-blind-r1-gpt6-astra-bare-t2.json)) | 100.00% (32/32) | 100.00% (16/16) | 100.00% (8/8) | 15.02 s / 29.06 s | **47.1 ms** | **412,062** | 219,094 | 2.42% |
| `hybrid-rag-rerank` ([v0.6.0-l2-hard-blind-r1-gpt6-astra-hybrid-rag-rerank-t2.json](./baselines/v0.6.0-l2-hard-blind-r1-gpt6-astra-hybrid-rag-rerank-t2.json)) | 96.88% (31/32) | 93.75% (15/16) | 87.50% (7/8) | **9.74 s** / 31.67 s | 1,715.9 ms | 712,177 | 280,676 | 2.28% |
| `olw-mcp --profile auto` (`v0.6.0`) ([v0.6.0-l2-hard-blind-r1-gpt6-astra-olw-mcp-auto-t2.json](./baselines/v0.6.0-l2-hard-blind-r1-gpt6-astra-olw-mcp-auto-t2.json)) | 93.75% (30/32) | 93.75% (15/16) | **100.00%** (8/8) | 14.86 s / 28.51 s | 105.5 ms | 488,284 | 59,162 | 5.29% |
| `olw-mcp --profile auto` (`v0.7.0-dev` escalation fix) ([v0.7.0-dev-l2-hard-blind-r1-gpt6-astra-olw-mcp-auto-t2.json](./baselines/v0.7.0-dev-l2-hard-blind-r1-gpt6-astra-olw-mcp-auto-t2.json)) | **100.00%** (32/32) | **100.00%** (16/16) | **100.00%** (8/8) | 15.77 s / **26.19 s** | 79.8 ms | 514,219 | **57,222** | **5.33%** |

- **Resolved in `v0.7.0-dev`**: Clarifying that `evaluate_route_coverage` checks scene metadata/anchors (not full `pages`/`table_rows`) and adding a compact `query_wiki_sql` escalation note flipped `HARD-PROMPT-INJECTION` from **`0/2 -> 2/2`**, lifting `gpt-6-astra` to **100.00% `pass^2` (32/32)** with **zero prompt/latency regression** while trimming uncached prompt tokens even further (`59,162 -> 57,222`) — **`3.83×` less than `bare-agent` (`219.1k`) and `4.91×` less than `hybrid-rag-rerank` (`280.7k`)**, with statistically significant Context Utilization gains over both (`+2.92 pp`, `[+1.00, +4.64]` vs `bare-agent`; `+3.05 pp`, `[+1.39, +4.79]` vs `hybrid-rag-rerank`) and **`21.5×` faster Tool P50** than `hybrid-rag-rerank` (`79.8 ms` vs `1,715.9 ms`).

## Track 5 Scale & Multilingual Stress Benchmark (`pnpm eval:scale`)

Archived baseline: [v0.5.0-track5-scale.json](./baselines/v0.5.0-track5-scale.json) (Node `v25.9.0`, `win32-x64`, `seed=olw-scale-v1`, 15 query iterations/tier):

- **3,000-page multilingual corpus (Latin + ZH + JA + KO, 1.39 MB)**: Cold SQL build `150.94 ms`, Warm SQL open `8.54 ms` (`17.7x` faster), FTS5 trigram `MATCH` P50/P95 `0.90 / 2.03 ms` (`100%` recall), 2-char CJK `LIKE` P50/P95 `6.96 / 9.69 ms` (`100%` recall), spoofed heading guard `BLOCKED`, RSS `154.81 MB`.
- **500-scene dependency graph (10 domains, 247 3-hop hub dependents)**: Load `309.94 ms`, `buildGraphData` `15.67 ms`, `getRelations` 3-hop reverse traversal P50/P95 `0.59 / 1.38 ms` (`100%` recall), SQL `WITH RECURSIVE` P50/P95 `1.78 / 2.59 ms` (`100%` recall), Catalog P50 `0.64 ms`.



