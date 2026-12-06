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
