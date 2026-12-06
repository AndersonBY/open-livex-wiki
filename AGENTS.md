# AGENTS.md — `open-livex-wiki`

> Compact directory index for AI coding agents working on `open-livex-wiki`.
> Detailed cross-package contracts, runtime invariants, and release procedures live in our self-hosted OLW wiki at `docs/wiki/`.

## 1. Mission & Non-Negotiable Principles

`open-livex-wiki` is an open-source, Git-native, OKF-compatible Agent Knowledge Base toolkit (zero external databases, agent-agnostic via CLI, MCP, and Skills).

- **Toolkit vs. User Wiki Decoupling**: This repo ships reusable packages; end users scaffold standalone wikis via `olw init`.
- **Single Source of Truth**: `packages/core` owns all OKF schemas, validation, derived SQLite querying, citation grounding, diff-impact, and governance gates. Never duplicate schemas in `cli`, `mcp`, `graph-ui`, or `eval`.
- **Browser Purity**: `packages/core/src/browser.ts` MUST NOT import Node-only built-ins (`node:fs`, `node:child_process`, `node:sqlite`).
- **Cross-Platform Paths**: All logical IDs (`<domainId>/<sceneId>`), Markdown links, and `graph.json` paths MUST use POSIX `/`. Never assume POSIX shell syntax in scripts or tests.
- **No Fake Passing**: Use real temporary directories and local Git repos in tests; never lower strict TypeScript checks or swallow errors.

## 2. Self-Hosted Architecture Wiki (`docs/wiki/`)

Before editing cross-package contracts, query `docs/wiki/` progressively instead of blindly grepping the monorepo:

```bash
# Discover domains & scenes (after `pnpm build`)
node packages/cli/dist/bin.js discover --wiki docs/wiki --json
node packages/cli/dist/bin.js relations olw-architecture/mcp-and-cli --wiki docs/wiki --direction both --json
node packages/cli/dist/bin.js sql --wiki docs/wiki "SELECT scene_id, schema_type, title FROM scenes ORDER BY scene_id" --json

# Check live anchor & contract integrity (also enforced in CI)
pnpm wiki:validate

# Check which scenes drifted since the last release commit baseline
node packages/cli/dist/bin.js diff-impact --wiki docs/wiki --json
```

| Domain / Scene | Owns |
| --- | --- |
| `olw-architecture/core-contracts` (`infrastructure-index/v1`) | OKF Zod schemas, `browser.ts` purity boundary, path/remote guards, governance gate |
| `olw-architecture/sqlite-analytical-engine` | `.olw/query.sqlite`, `trigram` FTS5, 4-action `setAuthorizer` sandbox, Node 24 lazy load |
| `olw-architecture/citation-grounding` | `pages.md` UTF-16 framing, verbatim `rows.md`, deterministic `verifyEvidenceCitations` |
| `olw-architecture/mcp-and-cli` | 14 read-only MCP tools (tuple-free schemas), persistent SQL cache, `olw` CLI & starter copy |
| `olw-architecture/graph-ui-and-eval` | Vite/React/Cytoscape static viewer (`dist/` + `dist-lib/`) & 4D routing eval harness |
| `olw-engineering/release-and-packaging` | 8 CI gates (incl. `eval:l1`), `pnpm version:bump`, `pack:verify`, topological `publish-packages.mjs` |

## 3. Monorepo Layout & Ownership

- `packages/core` (`@open-livex-wiki/core`): Schemas, loader, validator, discover, relations, diff-impact, graph builder, citations, derived SQLite engine.
- `packages/cli` (`open-livex-wiki`, bin `olw`): CLI commands, static graph server, starter scaffolder, MCP launcher.
- `packages/mcp` (`@open-livex-wiki/mcp`): Read-only stdio MCP server (14 tools).
- `packages/graph-ui` (`@open-livex-wiki/graph-ui`): Static dual-layout dependency graph SPA.
- `packages/eval` (`@open-livex-wiki/eval`): 4D routing F1 eval harness & consumption telemetry analyzer.
- `templates/wiki-starter/` & `examples/demo-wiki/`: Starter template (`olw init`) and runnable end-to-end demo wiki.

## 4. Verification Gates (All Must Pass Before Completion)

Node `>= 22` for non-SQL commands, Node `>= 24.10` for `node:sqlite` (`setAuthorizer`) and CI:

```bash
pnpm typecheck
pnpm lint
pnpm build
pnpm test
pnpm demo:verify
pnpm wiki:validate
pnpm eval:l1
pnpm pack:verify
```

Update the corresponding scene under `docs/wiki/` whenever changing cross-package contracts, public schemas, or anchored symbols; refresh scene `commitId` baselines on release milestones rather than every individual commit.
