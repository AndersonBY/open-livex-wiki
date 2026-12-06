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

Any agent or knowledge system (OLW MCP, Bare Coding Agent, BM25 / Vector RAG, LightRAG / GraphRAG, PageIndex, or a custom CLI) can be evaluated on the exact same frozen suite by reading one JSON object from `stdin` and writing one `EvalTrialOutput` JSON object to `stdout`:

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

