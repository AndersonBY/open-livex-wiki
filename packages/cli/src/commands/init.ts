import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseSafeYaml,
  sanitizeGitRemoteUrl,
  toPosixPath,
  type WikiConfig,
  WikiConfigSchema,
  type WikiRepoConfig,
} from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import {
  assertTargetWithinRoot,
  inspectLocalGitRepo,
  serializeWikiConfigYaml,
  upsertWikiConfigRepositories,
  writeFileAtomic,
} from "../repo-utils.js";

export interface InitCommandOptions {
  name?: string;
  template?: string;
  bare?: boolean;
  repo?: string[];
  force?: boolean;
  json?: boolean;
}

export interface InitCommandResult {
  ok: boolean;
  targetDir: string;
  wikiName: string;
  bare: boolean;
  source: "template" | "builtin";
  templateDir?: string;
  repositories: WikiRepoConfig[];
  createdFiles: string[];
}

export interface BuildBuiltinStarterOptions {
  bare?: boolean;
  repositories?: WikiRepoConfig[];
}

function getCliPackageRoot(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../..");
}

export function getStarterTemplateCandidates(): string[] {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const cliPkgRoot = getCliPackageRoot();
  const distDir = path.resolve(cliPkgRoot, "dist");
  const candidates = [
    path.resolve(distDir, "templates/wiki-starter"),
    path.resolve(currentDir, "../templates/wiki-starter"),
    path.resolve(cliPkgRoot, "../../templates/wiki-starter"),
    path.resolve(cliPkgRoot, "templates/wiki-starter"),
  ];
  return Array.from(new Set(candidates));
}

export function getStarterBundleCandidates(): string[] {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const cliPkgRoot = getCliPackageRoot();
  const distDir = path.resolve(cliPkgRoot, "dist");
  return Array.from(
    new Set([
      path.resolve(distDir, "templates/starter-bundle.json"),
      path.resolve(currentDir, "../templates/starter-bundle.json"),
    ]),
  );
}

export async function loadStarterBundleFiles(
  bundlePath?: string,
): Promise<Record<string, string> | undefined> {
  const candidates = bundlePath ? [path.resolve(bundlePath)] : getStarterBundleCandidates();
  for (const candidate of candidates) {
    try {
      const raw = await fs.readFile(candidate, "utf8");
      const parsed = JSON.parse(raw) as { version?: number; files?: Record<string, unknown> };
      if (
        !parsed ||
        typeof parsed !== "object" ||
        !parsed.files ||
        typeof parsed.files !== "object"
      ) {
        continue;
      }
      const files: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.files)) {
        if (typeof v === "string") {
          files[toPosixPath(k)] = v;
        }
      }
      if ("wiki.config.yaml" in files) {
        return files;
      }
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

async function isValidStarterTemplate(dir: string): Promise<boolean> {
  try {
    const [configStat, domainsStat] = await Promise.all([
      fs.stat(path.join(dir, "wiki.config.yaml")),
      fs.stat(path.join(dir, "domains")),
    ]);
    return configStat.isFile() && domainsStat.isDirectory();
  } catch {
    return false;
  }
}

async function listFilesRecursively(baseDir: string, currentDir = baseDir): Promise<string[]> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") {
      continue;
    }
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      const nested = await listFilesRecursively(baseDir, absPath);
      files.push(...nested);
    } else if (entry.isFile()) {
      files.push(toPosixPath(path.relative(baseDir, absPath)));
    }
  }
  return files.sort((a, b) => a.localeCompare(b));
}

async function pathExistsAny(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function buildBuiltinStarterFiles(
  wikiName: string,
  options: BuildBuiltinStarterOptions = {},
): Record<string, string> {
  const gha = (expr: string): string => `$\x7B\x7B ${expr} }}`;
  const bare = Boolean(options.bare);
  const defaultStarterRepos: WikiRepoConfig[] = [
    {
      repo: "example/core-service",
      gitUrl: "https://example.com/example/core-service.git",
      branch: "main",
    },
    {
      repo: "example/shared-sdk",
      gitUrl: "https://example.com/example/shared-sdk.git",
      branch: "main",
    },
  ];
  const configuredRepos = options.repositories ?? (bare ? [] : defaultStarterRepos);

  const baseFiles: Record<string, string> = {
    "wiki.config.yaml": serializeWikiConfigYaml({
      version: 1,
      name: wikiName,
      description: "Git-native, OKF-compatible Agent Knowledge Base",
      domainsDir: "domains",
      infrastructureDomains: ["business-infrastructure"],
      repositories: configuredRepos,
      governance: {
        autoMergeMinConfidence: 0.9,
        requireZeroPendingForAutoMerge: true,
        protectedSchemas: ["domain-index/v1", "infrastructure-index/v1"],
      },
    }),

    "AGENTS.md": [
      `# ${wikiName} — Agent Knowledge Base Entry Contract`,
      "",
      "> **Consumption sessions against this wiki repository are strictly read-only.**",
      "",
      "## 5-Step Progressive Consumption Protocol",
      "",
      "1. **Discover Domains**: Start with `olw discover` (or MCP `discover_domains`) using short 1–3 keyword queries (never full sentences).",
      "2. **Select Scene (or Stop Early on Catalog Questions)**: Expand candidate domain(s) via `discover_scenes`. If answering a high-level catalog/overview question, summarize from `discover_domains` + `discover_scenes` directly without bulk-reading every scene. Otherwise call `read_domain` and `read_scene` (or batch `read_scenes`) ONLY on the 1–3 relevant scenes.",
      "3. **Select Core Chain**: Focus on the relevant `###` chain(s) under Section 3 (`Chain Details` / `链路详解`).",
      "4. **Expand Direct Dependencies**: Run `olw relations <domain>/<scene> --direction deps --depth 1` (or MCP `get_relations`) while maintaining a `visited` set.",
      "5. **Verify Against Live Sources**: Verify assertions against the reported `localPath` source repository checkouts and output `Assertion -> Live Evidence -> Verdict`.",
      "",
      "## Hard Stop Rules",
      "",
      "- Stop expanding once evidence is sufficient.",
      "- Stop on cycle/duplicate or miss and report the knowledge gap.",
      "- **NEVER** treat items under `4. Pending Confirmations` (`待确认项`) as verified facts.",
      '- **NEVER** infer "no impact" when a source repository is unreachable or an anchor is broken.',
      "",
      "## Maintenance & Governance",
      "",
      "See `MAINTENANCE.md`, `olw schema`, and `.agents/skills/` (`wiki-consume`, `wiki-bootstrap`, `wiki-incremental-update`, `wiki-full-review`).",
      "",
    ].join("\n"),

    "MAINTENANCE.md": [
      "# MAINTENANCE.md — Knowledge Lifecycle, Production Rubric & Git Governance",
      "",
      "This document defines how knowledge in this wiki is **produced**, **updated**, **reviewed**, and **released** via Git and CI.",
      "",
      "## 1. Authoring Quick Commands",
      "",
      "- Empty wiki initialization: `olw init <dir> --bare --repo <localRepoDir>`",
      '- Create domain: `olw domain new <domainId> --title "..." [--infra]`',
      '- Create scene / shared infra: `olw scene new <domainId>/<sceneId> --title "..." --repo <localRepoDir>`',
      "- View canonical YAML/Markdown contracts & JSON Schemas: `olw schema [domain|scene|infrastructure|wiki-config]`",
      "- Link a business code/QA repo to this wiki: `olw link <projectDir> --wiki <wikiDir>`",
      "",
      "## 2. Directory & OKF Schema Contracts",
      "",
      "All knowledge lives under `domains/` using POSIX forward-slash IDs (`<domainId>/<sceneId>`):",
      "",
      "- `domains/<domainId>/index.md` — `schema: domain-index/v1`",
      "  - Required section: `Domain Identity & Boundaries` (or `域身份与边界`).",
      "- `domains/<domainId>/<sceneId>/index.md` — `schema: scene-index/v1`",
      "  - Required 4-part structure:",
      "    1. `1. Business Background` (`1. 业务背景`)",
      "    2. `2. Change History` (`2. 变更历史`)",
      "    3. `3. Chain Details` (`3. 链路详解`) — MUST include `### <Chain Name>` subheadings for each interface chain!",
      "    4. `4. Pending Confirmations` (`4. 待确认项` — use `None` or `无` when clean)",
      "  - Confidence rubric: when `confidenceBreakdown` (`architecture`, `chain`, `config`, `experiment`) is specified, `confidence` MUST equal `min(confidenceBreakdown)`. Scenes with `confidence < 0.9` require `maintainer_review`.",
      "  - Every `repositories[]` entry MUST pin an immutable Git SHA (`commitId`, 7–40 hex chars) and high-confidence scenes should attach `anchors[]`.",
      "- `domains/business-infrastructure/<sceneId>/index.md` — `schema: infrastructure-index/v1`",
      "  - Every scene inside any domain listed in `wiki.config.yaml` `infrastructureDomains` MUST use `schema: infrastructure-index/v1`. **Never auto-merged.**",
      "",
      "## 3. Cold-Start 4-Step Production Protocol (`wiki-bootstrap`)",
      "",
      "1. **Pin Source Commit SHAs & Runtime Environment**: Record immutable 40-char Git SHAs (`git rev-parse HEAD`), branch, and target environment before reading code.",
      "2. **Two-Pass Cross-Terminology Search**: Pass 1 searches business terms/PRDs/routes (`aliases`); Pass 2 pivots from confirmed APIs, classes/methods, config keys, and DB tables across related repos.",
      "3. **Forward + Reverse Tracing**: Trace L1 Entry -> L2 Orchestration -> L3 Core Module -> L4 Downstream/Config/Experiment/DB, and reverse-check callers, strategy registries, and compensation paths.",
      "4. **Compile L1–L4 `###` Chains & Isolate Uncertainty**: Attach `anchors[]` for deterministic symbol checks and quarantine all unverified items strictly inside `4. Pending Confirmations`.",
      "",
      "## 4. Incremental Self-Update & Periodic Full Self-Review",
      "",
      "- **Incremental Self-Update** (`wiki-incremental-update`): Run `olw diff-impact --repos-dir <path> --json` (or set `OLW_REPOS_DIR`) to detect drifted `commitId` pins, broken anchors, and 1-hop dependents. Never infer zero impact when a repository is unreachable.",
      "- **Periodic Full Self-Review** (`wiki-full-review`): Run `olw validate --strict --check-anchors --repos-dir <path> --json` and audit inside-out & outside-in.",
      "- **`repositories[].localPath` Resolution**: Relative paths in `wiki.config.yaml` resolve from the directory containing `wiki.config.yaml` using POSIX `/` slashes; `--repos-dir <dir>` or `OLW_REPOS_DIR` acts as the fallback.",
      "",
      "## 5. Quality Gate & Tiered Git Governance",
      "",
      "Every PR runs `olw validate --strict` and `olw gate --base <base> --head <head> --strict --json` (evaluating governance thresholds from `baseRef:wiki.config.yaml`):",
      "",
      "- **`blocked`**: Any schema error, folder-ID mismatch, missing required section, dangling `dependsOn`, or strict warning.",
      "- **`maintainer_review`**: Any file deletion, sibling detail/other file edit, governance config/workflow/skill/CODEOWNERS edit, `domain-index/v1` edit, `infrastructure-index/v1` edit, scene with `confidence < 0.9`, or active item in `4. Pending Confirmations`.",
      "- **`auto_merge`**: Only `scene-index/v1` additions/updates, all touched scenes have `confidence >= 0.9`, zero unresolved pending confirmations, and all structural/graph checks pass.",
      "",
    ].join("\n"),

    CODEOWNERS: [
      "# LiveX Wiki CODEOWNERS — Tiered Governance & Ownership Mapping",
      "/AGENTS.md @wiki-maintainers",
      "/MAINTENANCE.md @wiki-maintainers",
      "/wiki.config.yaml @wiki-maintainers",
      "/CODEOWNERS @wiki-maintainers",
      "/.github/** @wiki-maintainers",
      "/.agents/** @wiki-maintainers",
      "/domains/*/index.md @wiki-maintainers",
      "/domains/*/*/index.md @wiki-maintainers",
      "/domains/business-infrastructure/** @infra-maintainers",
      "",
    ].join("\n"),

    ".agents/skills/wiki-consume/SKILL.md": [
      "---",
      "name: wiki-consume",
      "description: Read-only progressive consumption of a LiveX Wiki to locate business domains, scenes, interface chains, and direct dependencies, then verify assertions against live source checkouts before coding.",
      "---",
      "",
      "# Skill: `wiki-consume` (Read-Only Progressive Consumption)",
      "",
      "Use this skill whenever a coding, debugging, QA, or impact-analysis task needs business context from this wiki.",
      "**Never modify wiki files during a consumption session.**",
      "",
      "> **Linking a Business Code / QA Repo**: Run `olw link <projectDir> --wiki <wikiDir> [--repos-dir <dir>]` once to install this skill, `.codex/config.toml`, `.mcp.json`, and bounded `AGENTS.md` instructions into your app repository.",
      "",
      "## Prerequisites & Tool Mapping",
      "",
      "| Step | MCP Tool | CLI Equivalent |",
      "| --- | --- | --- |",
      "| Discover domains | `discover_domains` | `olw discover --json` |",
      '| Discover scenes | `discover_scenes` | `olw discover --domain <domainId> --query "<q>" --json` |',
      "| Read domain / scene(s) | `read_domain`, `read_scene`, `read_scenes` | Read `domains/<domainId>/index.md` or scene `index.md` |",
      "| Expand dependencies | `get_relations` | `olw relations <domainId>/<sceneId> --direction both --depth 1 --json` |",
      "| Check repo freshness | `analyze_diff_impact` | `olw diff-impact --repos-dir <dir> --json` |",
      "",
      "## Query & Token Efficiency Rules",
      "",
      "1. **Query Wiki BEFORE Grepping Code**: Always call `discover_domains` / `discover_scenes` first before running broad `rg` / `grep` scans across repositories.",
      '2. **Use Short 1–3 Keyword Queries**: Pass concise domain, feature, or code-symbol terms to `query` (e.g. `"check-in"`, `"settings_api"`, `"高超音速"`), **never** full natural-language sentences.',
      "3. **Catalog Overview Fast-Path (Stop Early!)**: When the user asks what domains or scenes the wiki covers, `discover_domains()` + `discover_scenes()` ALREADY returns the complete catalog — summarize directly and **DO NOT** call `read_scene` on every scene.",
      '4. **Batch Multi-Scene Reads (`read_scenes`)**: When 2–10 scenes are relevant, call `read_scenes({ sceneIds: [...], detailLevel: "chains" })` to fetch them in a single envelope instead of firing repeated per-scene calls.',
      "",
      "## 5-Step Progressive Flow",
      "",
      "1. **Discover Domains**: Call `discover_domains` (`olw discover --json`) and select 1–2 candidate domains.",
      '2. **Select Scene**: Call `discover_scenes` for candidate domain(s). Read the parent domain (`read_domain`) and ONLY the 1–3 task-relevant scenes via `read_scene` or `read_scenes` (`detailLevel: "chains"` or `chainId` for token efficiency).',
      "3. **Select Core Chain**: Pick only the relevant `###` chain(s) under Section `3. Chain Details` (`3. 链路详解`).",
      '4. **Expand Direct Dependencies**: Call `get_relations` (`direction: "deps"`, `depth: 1`) with a `visited` set.',
      "5. **Verify Against Live Sources & Check Baseline Drift**: Call MCP `analyze_diff_impact` first to check baseline `commitId` drift, changed files, and 1-hop dependents in 1 step, then use the reported absolute `localPath` to verify exact files/symbols (`Assertion -> Live Evidence -> Verdict`; never blind-crawl `..`).",
      "",
      "## Hard Stop Rules",
      "",
      "- Stop expanding once evidence is sufficient; stop on cycle/duplicate or miss and report a **knowledge coverage gap**.",
      "- Strictly read-only: do not modify wiki files during consumption.",
      "- Never treat Section 4 (`Pending Confirmations` / `待确认项`) as verified facts.",
      '- Never infer "no impact" if sources are unreachable or anchors are broken.',
      "",
    ].join("\n"),

    ".agents/skills/wiki-bootstrap/SKILL.md": [
      "---",
      "name: wiki-bootstrap",
      "description: Cold-start production of a new OKF-compliant domain, business scene, or shared infrastructure knowledge entry via CLI scaffolding, two-round cross-repo investigation, forward/reverse tracing, and strict validation.",
      "---",
      "",
      "# Skill: `wiki-bootstrap` (Cold-Start Knowledge Production)",
      "",
      "Use this skill ONLY in an explicit maintenance session to initialize a wiki or author `domain-index/v1`, `scene-index/v1`, and `infrastructure-index/v1` entries.",
      "",
      "## 1. Scaffold via `olw` CLI (Never Hand-Roll Boilerplate or Delete Demo Files Manually)",
      "",
      "```bash",
      "# Initialize a clean empty wiki pre-wired to real local Git checkouts (zero starter demo files):",
      "olw init <wikiDir> --bare --repo <localRepoDir1> --repo <localRepoDir2>",
      "",
      "# Inspect canonical YAML/Markdown templates & JSON Schemas anytime without reading source code:",
      "olw schema",
      "olw schema scene-index/v1",
      "",
      "# Create domains (pass --infra for shared infrastructure domains):",
      'olw domain new <domainId> --title "<Domain Title>" --aliases "alias1,alias2" --maintainers "@team" --wiki <wikiDir>',
      'olw domain new business-infrastructure --title "Business Infrastructure" --infra --maintainers "@infra-maintainers" --wiki <wikiDir>',
      "",
      "# Create scenes (auto-pins 40-char HEAD commitId, gitUrl, branch, localPath, and auto-selects infrastructure-index/v1 in infra domains; pass --paths when multiple scenes share a repo):",
      'olw scene new <domainId>/<sceneId> --title "<Scene Title>" --repo <localRepoDir1> --paths "src/<module>/" --depends-on "business-infrastructure/<sdk>" --wiki <wikiDir>',
      "```",
      "",
      "## 2. Four-Step Investigation & Authoring Workflow",
      "",
      "1. **Pin Source Versions**: `olw scene new --repo <dir>` pins the exact 40-char `HEAD` SHA automatically; never mix findings from unpinned commits.",
      "2. **Two-Round Search**: Round 1 searches business terms, routes, and PRDs (`aliases`); Round 2 pivots from confirmed APIs, classes, config keys, and DB tables.",
      "3. **Top-Down & Bottom-Up Tracing**: Trace L1 Entry -> L2 Orchestration -> L3 Core Module -> L4 Downstream/Config/Experiment/DB, and check reverse callers/fallbacks.",
      "4. **Mandatory Structural Rules** (do NOT inspect `olw` or `node_modules` dist files — complete rules below):",
      "   - **Infrastructure Schema Rule**: Every entry under `business-infrastructure` (or any domain in `wiki.config.yaml` `infrastructureDomains`) MUST use `schema: infrastructure-index/v1` (supports `repositories[].paths`, `anchors`, `dependsOn`, and free-form `##` sections).",
      "   - **Explicit `###` Chain Subheadings & Clean Pending Marker**: Section `## 3. Chain Details` (`## 3. 链路详解`) in `scene-index/v1` MUST break each call flow into `### Chain N: <Name> (<Entry API/Handler>)` subheadings; Section 4 uses `None` or `无` (with no bullets) once live verification is complete and `confidence` is raised `>= 0.9`.",
      "   - **Code Anchors & Repo Lookup**: Populate `anchors:` (`{ repo, file, symbol?, kind? }`) where `symbol` is an identifier (`doCheckin`) or `Owner#member` (`CheckinController#doDailyCheckin`), and `kind` is `interface | class | function | config | table`. Lookup order: `wiki.config.yaml` `localPath` -> `<reposDir>/<org>/<name>` -> `<reposDir>/<name>`.",
      "   - **Bilingual `aliases` Hygiene**: Include both business-language terms (e.g. Chinese jargon) and English code terms in `aliases`.",
      "   - **Confidence Math**: `confidence` MUST equal `min(confidenceBreakdown)`.",
      "   - **Windows PowerShell Pitfall Warning**: Avoid PowerShell heredocs or single-quoted `` `n `` string replacements that corrupt YAML indentation or UTF-8 encoding; scaffold with `olw domain new` / `olw scene new` and edit files with UTF-8 tools (`[System.IO.File]::WriteAllText(..., [System.Text.UTF8Encoding]::new($false))` or Node `fs.writeFileSync`).",
      "",
      "## 3. Canonical Copy-Paste Templates",
      "",
      "### `scene-index/v1` (`domains/<domainId>/<sceneId>/index.md`)",
      "",
      "```markdown",
      "---",
      "schema: scene-index/v1",
      "sceneId: daily-check-in",
      "title: Daily Check-In",
      "aliases:",
      "  - check-in",
      "  - user-attendance",
      "summary: Handles daily check-in eligibility, streak calculation, and reward dispatch.",
      "maintainers:",
      '  - "@growth-maintainers"',
      "confidence: 0.95",
      "confidenceBreakdown:",
      "  architecture: 0.95",
      "  chain: 0.95",
      "  config: 0.95",
      "  experiment: 1.0",
      "dependsOn:",
      "  - business-infrastructure/shared-config",
      "repositories:",
      "  - repo: example/core-service",
      "    gitUrl: https://example.com/example/core-service.git",
      "    branch: main",
      '    commitId: "222222222222222222222222222222222222222b"',
      "    paths:",
      "      - src/checkin/",
      "anchors:",
      "  - repo: example/core-service",
      "    file: src/checkin/CheckinController.ts",
      "    symbol: postDailyCheckin",
      "    kind: function",
      "---",
      "",
      "# Daily Check-In",
      "",
      "## 1. Business Background",
      "",
      "Core retention scene rewarding daily active users.",
      "",
      "## 2. Change History",
      "",
      "| Date | Summary | Source Baseline |",
      "| --- | --- | --- |",
      "| 2026-01-01 | Initial bootstrap | `example/core-service@22222222` |",
      "",
      "## 3. Chain Details",
      "",
      "### Chain 1: Submit Check-In (POST /api/v1/checkin)",
      "",
      "- **L1 Entry Interface**: `POST /api/v1/checkin` (`src/checkin/CheckinController.ts#postDailyCheckin`)",
      "- **L2 Service Orchestration**: `CheckinService#execute` validates idempotency and streak state.",
      "- **L3 Core Module**: `RewardGrantEngine#dispatch` issues points.",
      "- **L4 Downstream / Config / Experiment / DB**: Reads `checkin.rules` via `business-infrastructure/shared-config`; writes `user_checkin_log`.",
      "",
      "## 4. Pending Confirmations",
      "",
      "None",
      "```",
      "",
      "### `infrastructure-index/v1` (`domains/business-infrastructure/<sceneId>/index.md`)",
      "",
      "```markdown",
      "---",
      "schema: infrastructure-index/v1",
      "sceneId: shared-config",
      "title: Shared Config SDK",
      "aliases:",
      "  - config-sdk",
      "summary: Typed runtime configuration client with local snapshot fallback.",
      "maintainers:",
      '  - "@infra-maintainers"',
      "confidence: 0.95",
      "dependsOn: []",
      "repositories:",
      "  - repo: example/shared-sdk",
      "    gitUrl: https://example.com/example/shared-sdk.git",
      "    branch: main",
      '    commitId: "111111111111111111111111111111111111111a"',
      "    paths:",
      "      - src/config/",
      "anchors:",
      "  - repo: example/shared-sdk",
      "    file: src/config/SharedConfig.ts",
      "    symbol: getData",
      "    kind: function",
      "---",
      "",
      "# Shared Config SDK",
      "",
      "## Integration Guide",
      "",
      "Call `SharedConfig.initBiz(bizCode)` on startup and `SharedConfig.getData(key, fallback)` on reads.",
      "",
      "## Shared Constraints",
      "",
      "1. Always pass a deterministic fallback value.",
      "```",
      "",
      "## 4. Mandatory Validation Before Opening PR",
      "",
      "```bash",
      "olw validate --wiki <wikiDir> --strict --check-anchors",
      "olw relations <domainId>/<sceneId> --wiki <wikiDir> --direction both --depth 1 --json",
      "```",
      "",
    ].join("\n"),

    ".agents/skills/wiki-incremental-update/SKILL.md": [
      "---",
      "name: wiki-incremental-update",
      "description: Perform diff-impact-driven incremental wiki updates by comparing pinned scene commitIds against target repository HEADs, re-verifying impacted chains and 1-hop dependents, and submitting a gated PR.",
      "---",
      "",
      "# Skill: `wiki-incremental-update` (Diff-Impact Self-Update)",
      "",
      "Use this skill during daily syncs or post-release maintenance to keep scenes synchronized with source repository changes.",
      "",
      "## 1. Detect Impacted Scenes Deterministically",
      "",
      "```bash",
      "olw diff-impact --repos-dir <reposDir> --json",
      "```",
      "",
      "Inspect `direct`, `dependent` (1-hop), and `unverified_source` scenes. Never assume zero impact when a source is unreachable.",
      "",
      "## 2. Investigate & Re-Verify Per Scene",
      "",
      "1. Inspect `git diff <pinnedCommitId>..<headCommitId> -- <paths>` in each impacted repository.",
      "2. Update changed `###` chains, `anchors`, `2. Change History`, `repositories[].commitId`, and `confidenceBreakdown` (`confidence = min(...)`).",
      "3. Isolate any unverified runtime config or ambiguous change under `4. Pending Confirmations` (`4. 待确认项`).",
      "",
      "## 3. Quality Gate & Release Check",
      "",
      "```bash",
      "olw validate --strict --check-anchors --repos-dir <reposDir>",
      "olw gate --base origin/main --head HEAD --json",
      "```",
      "",
    ].join("\n"),

    ".agents/skills/wiki-full-review/SKILL.md": [
      "---",
      "name: wiki-full-review",
      "description: Conduct a periodic full source re-verification and coverage audit across wiki scenes, checking anchors, hidden entry points, runtime config drift, and alias/dependency hygiene.",
      "---",
      "",
      "# Skill: `wiki-full-review` (Periodic Full Self-Review)",
      "",
      "Run this skill weekly or before major releases to catch undocumented entry points, config drift, and stale anchors even on scenes with no recent commits.",
      "",
      "## 1. Baseline Structural & Anchor Audit",
      "",
      "```bash",
      "olw validate --strict --check-anchors --repos-dir <reposDir> --json",
      "olw diff-impact --repos-dir <reposDir> --json",
      "```",
      "",
      "## 2. Two-Direction Deep Audit Per Target Scene",
      "",
      "1. **Inside-Out**: Re-verify every recorded L1–L4 call hop, config key, experiment flag, DB table, `dependsOn` target, and sibling detail doc.",
      "2. **Outside-In**: Re-enumerate HTTP/RPC controllers, MQ listeners, scheduled tasks, and feature flags in watched repos to catch undocumented chains.",
      "3. **Calibrate Discoverability & Confidence**: Update aliases/summaries, recompute `confidence = min(confidenceBreakdown)`, and resolve closed `Pending Confirmations`.",
      "",
      "## 3. Produce Candidate Revision & Audit Summary",
      "",
      "```bash",
      "olw validate --strict --check-anchors --repos-dir <reposDir>",
      "olw gate --base origin/main --head HEAD --json",
      "olw graph build --out .olw-graph",
      "```",
      "",
    ].join("\n"),

    ".github/workflows/wiki-ci.yml": [
      "name: Wiki CI & Tiered Governance Gate",
      "",
      "on:",
      "  pull_request:",
      "    branches: [main]",
      "  push:",
      "    branches: [main]",
      "",
      "# Configure GitHub Branch Protection on `main` (Require PR reviews + CODEOWNERS + Allow auto-merge)",
      "# so `maintainer_review` PRs require human sign-off while `auto_merge` PRs squash-merge automatically.",
      "permissions:",
      "  contents: read",
      "",
      "jobs:",
      "  validate-and-gate:",
      "    name: Validate OKF Contracts & Evaluate Governance Gate",
      "    runs-on: ubuntu-latest",
      "    permissions:",
      "      contents: read",
      "    outputs:",
      `      decision: ${gha("steps.gate.outputs.decision")}`,
      "    steps:",
      "      - name: Checkout wiki repository at exact target commit",
      "        uses: actions/checkout@v4",
      "        with:",
      `          ref: ${gha("github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.sha")}`,
      "          fetch-depth: 0",
      "      - name: Setup Node.js",
      "        uses: actions/setup-node@v4",
      "        with:",
      '          node-version: "22"',
      "      - name: Install open-livex-wiki CLI",
      "        run: npm install -g open-livex-wiki",
      "      - name: Run strict structural & graph validation",
      "        run: olw validate --wiki . --strict --json",
      "      - name: Evaluate tiered Git governance gate (PR only)",
      "        if: github.event_name == 'pull_request'",
      "        id: gate",
      "        run: |",
      `          BASE_SHA="${gha("github.event.pull_request.base.sha")}"`,
      `          HEAD_SHA="${gha("github.event.pull_request.head.sha")}"`,
      '          git cat-file -e "$BASE_SHA^{commit}" 2>/dev/null || git fetch --no-tags origin "$BASE_SHA"',
      '          git cat-file -e "$HEAD_SHA^{commit}" 2>/dev/null || git fetch --no-tags origin "$HEAD_SHA"',
      '          olw gate --wiki . --base "$BASE_SHA" --head "$HEAD_SHA" --strict --json > gate-result.json',
      "          cat gate-result.json",
      "          DECISION=$(node -e \"const r = JSON.parse(require('node:fs').readFileSync('gate-result.json','utf8')); console.log(r.decision);\")",
      '          echo "decision=$DECISION" >> "$GITHUB_OUTPUT"',
      '          if [ "$DECISION" = "blocked" ]; then',
      '            echo "::error::Governance gate BLOCKED this PR. Fix validation errors before merging."',
      "            exit 1",
      "          fi",
      "",
      "  auto-merge:",
      "    name: Enable Tiered Auto-Merge (Eligible PRs Only)",
      "    needs: validate-and-gate",
      "    if: github.event_name == 'pull_request' && needs.validate-and-gate.outputs.decision == 'auto_merge'",
      "    runs-on: ubuntu-latest",
      "    permissions:",
      "      contents: write",
      "      pull-requests: write",
      "    steps:",
      "      - name: Enable auto-merge bound to audited PR head SHA",
      "        env:",
      `          GH_TOKEN: ${gha("secrets.GITHUB_TOKEN")}`,
      "        run: |",
      `          gh pr merge --auto --squash --match-head-commit "${gha("github.event.pull_request.head.sha")}" "${gha("github.event.pull_request.html_url")}" || echo "Auto-merge not enabled in repo settings; skipping."`,
      "",
    ].join("\n"),

    ".github/workflows/wiki-daily-sync.yml": [
      "name: Wiki Daily Diff-Impact Sync",
      "",
      "on:",
      "  schedule:",
      '    - cron: "0 2 * * *"',
      "  workflow_dispatch:",
      "    inputs:",
      "      repos_dir:",
      '        description: "Directory where target source repositories are cloned"',
      "        required: false",
      '        default: ".repos"',
      "",
      "permissions:",
      "  contents: read",
      "  issues: write",
      "",
      "jobs:",
      "  diff-impact:",
      "    name: Analyze Multi-Repo Diff Impact",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Checkout wiki repository",
      "        uses: actions/checkout@v4",
      "      - name: Setup Node.js",
      "        uses: actions/setup-node@v4",
      "        with:",
      '          node-version: "22"',
      "      - name: Install open-livex-wiki CLI",
      "        run: npm install -g open-livex-wiki",
      "      - name: Sync target source repositories via olw repos sync",
      "        env:",
      `          REPOS_DIR: ${gha("inputs.repos_dir || '.repos'")}`,
      `          SOURCE_REPO_TOKEN: ${gha("secrets.SOURCE_REPO_TOKEN")}`,
      `          SOURCE_REPO_ALLOWED_HOSTS: ${gha("vars.SOURCE_REPO_ALLOWED_HOSTS")}`,
      `          GITHUB_SERVER_URL: ${gha("github.server_url")}`,
      "        run: |",
      '          olw repos sync --wiki . --repos-dir "$REPOS_DIR" --json > repos-sync.json',
      "          cat repos-sync.json",
      "      - name: Run diff-impact analysis",
      "        id: impact",
      "        env:",
      `          REPOS_DIR: ${gha("inputs.repos_dir || '.repos'")}`,
      "        run: |",
      '          olw diff-impact --wiki . --repos-dir "$REPOS_DIR" --json > diff-impact.json',
      "          cat diff-impact.json",
      "          node --input-type=module -e '",
      '            import fs from "node:fs";',
      '            const r = JSON.parse(fs.readFileSync("diff-impact.json", "utf8"));',
      "            const directCount = r.summary?.directImpactedCount ?? 0;",
      "            const dependentCount = r.summary?.dependentImpactedCount ?? 0;",
      "            const brokenAnchorCount = r.summary?.brokenAnchorCount ?? (r.brokenAnchors?.length ?? 0);",
      "            const unreachableRepoCount = r.summary?.unreachableRepoCount ?? 0;",
      "            const parseErrorCount = r.parseErrorCount ?? 0;",
      "            const hasIncompleteWiki = Boolean(r.hasIncompleteWiki) || parseErrorCount > 0;",
      "            const needsIssue = directCount > 0 || brokenAnchorCount > 0 || unreachableRepoCount > 0 || hasIncompleteWiki;",
      "            fs.appendFileSync(process.env.GITHUB_OUTPUT, [",
      '              "direct_count=" + directCount,',
      '              "dependent_count=" + dependentCount,',
      '              "broken_anchor_count=" + brokenAnchorCount,',
      '              "unreachable_repo_count=" + unreachableRepoCount,',
      '              "parse_error_count=" + parseErrorCount,',
      '              "needs_issue=" + (needsIssue ? "true" : "false"),',
      '            ].join("\\n") + "\\n");',
      "          '",
      "      - name: Upload diff-impact report artifact",
      "        uses: actions/upload-artifact@v4",
      "        with:",
      "          name: wiki-diff-impact-report",
      "          path: diff-impact.json",
      "      - name: Open or update [Wiki Sync] tracking issue",
      "        if: steps.impact.outputs.needs_issue == 'true'",
      "        env:",
      `          GH_TOKEN: ${gha("secrets.GITHUB_TOKEN")}`,
      "        run: |",
      "          node --input-type=module -e '",
      '            import fs from "node:fs";',
      '            const r = JSON.parse(fs.readFileSync("diff-impact.json", "utf8"));',
      "            const s = r.summary ?? {};",
      "            const lines = [",
      '              "### Daily Diff-Impact Sync Report",',
      '              "",',
      '              "- **Direct Impacted Scenes**: " + (s.directImpactedCount ?? 0),',
      '              "- **1-Hop Dependent Scenes**: " + (s.dependentImpactedCount ?? 0),',
      '              "- **Broken Code Anchors**: " + (s.brokenAnchorCount ?? (r.brokenAnchors?.length ?? 0)),',
      '              "- **Unreachable Repositories**: " + (s.unreachableRepoCount ?? 0),',
      '              ...(r.hasIncompleteWiki || (r.parseErrorCount ?? 0) > 0 ? ["- **Wiki Parse Errors**: " + (r.parseErrorCount ?? 0)] : []),',
      '              "",',
      "            ];",
      "            if (Array.isArray(r.impactedScenes) && r.impactedScenes.length > 0) {",
      '              lines.push("#### Impacted Scenes");',
      "              for (const item of r.impactedScenes) {",
      '                lines.push("- **`" + item.sceneId + "`** (`" + item.impactType + "`): " + (item.reasons ?? []).join("; "));',
      "              }",
      '              lines.push("");',
      "            }",
      "            if (Array.isArray(r.brokenAnchors) && r.brokenAnchors.length > 0) {",
      '              lines.push("#### Broken Code Anchors");',
      "              for (const b of r.brokenAnchors) {",
      '                const repo = b.anchor?.repo ?? b.repo ?? "unknown-repo";',
      '                const file = b.anchor?.file ?? b.file ?? "unknown-file";',
      "                const symbol = b.anchor?.symbol ?? b.symbol;",
      '                lines.push("- `" + b.sceneId + "` -> `" + repo + ":" + file + (symbol ? "#" + symbol : "") + "` (`" + b.reason + "`)");',
      "              }",
      '              lines.push("");',
      "            }",
      "            const unreachableRepos = (r.repoStatuses ?? []).filter((x) => !x.reachable);",
      "            if (unreachableRepos.length > 0) {",
      '              lines.push("#### Unreachable Repositories (Verify `SOURCE_REPO_TOKEN` or `gitUrl`)");',
      "              for (const u of unreachableRepos) {",
      '                lines.push("- `" + u.repo + "` (`" + u.gitUrl + "`): " + (u.error ?? "unreachable"));',
      "              }",
      '              lines.push("");',
      "            }",
      '            lines.push("#### Next Step");',
      '            lines.push("Run the `wiki-incremental-update` skill against fresh source checkouts to re-verify impacted chains and open a gated PR.");',
      '            fs.writeFileSync("wiki-sync-issue.md", lines.join("\\n") + "\\n", "utf8");',
      "          '",
      `          TITLE="[Wiki Sync] ${gha("steps.impact.outputs.direct_count")} direct, ${gha("steps.impact.outputs.broken_anchor_count")} broken anchors, ${gha("steps.impact.outputs.unreachable_repo_count")} unreachable repos"`,
      "          EXISTING_NUM=$(gh issue list --state open --search \"[Wiki Sync] in:title\" --json number --jq '.[0].number // empty' || true)",
      '          if [ -n "$EXISTING_NUM" ]; then',
      '            gh issue edit "$EXISTING_NUM" --title "$TITLE" --body-file wiki-sync-issue.md || echo "Issue update skipped."',
      "          else",
      '            gh issue create --title "$TITLE" --body-file wiki-sync-issue.md || echo "Issue creation skipped."',
      "          fi",
      "",
    ].join("\n"),

    ".github/workflows/wiki-weekly-review.yml": [
      "name: Wiki Weekly Full Review & Graph Build",
      "",
      "on:",
      "  schedule:",
      '    - cron: "0 3 * * 1"',
      "  workflow_dispatch:",
      "    inputs:",
      "      check_anchors:",
      '        description: "Clone declared source repos into repos_dir and verify code anchors"',
      "        required: false",
      "        type: boolean",
      "        default: false",
      "      repos_dir:",
      '        description: "Directory where target source repositories are cloned"',
      "        required: false",
      '        default: ".repos"',
      "",
      "permissions:",
      "  contents: read",
      "",
      "jobs:",
      "  weekly-review:",
      "    name: Weekly Strict Validation & Static Graph Snapshot",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Checkout wiki repository",
      "        uses: actions/checkout@v4",
      "      - name: Setup Node.js",
      "        uses: actions/setup-node@v4",
      "        with:",
      '          node-version: "22"',
      "      - name: Install open-livex-wiki CLI",
      "        run: npm install -g open-livex-wiki",
      "      - name: Checkout target source repositories when anchor check is enabled",
      "        if: inputs.check_anchors == true",
      "        id: sync_repos",
      "        env:",
      `          REPOS_DIR: ${gha("inputs.repos_dir || '.repos'")}`,
      `          SOURCE_REPO_TOKEN: ${gha("secrets.SOURCE_REPO_TOKEN")}`,
      `          SOURCE_REPO_ALLOWED_HOSTS: ${gha("vars.SOURCE_REPO_ALLOWED_HOSTS")}`,
      `          GITHUB_SERVER_URL: ${gha("github.server_url")}`,
      "        run: |",
      '          olw repos sync --wiki . --repos-dir "$REPOS_DIR" --json > repos-sync.json',
      "          cat repos-sync.json",
      "          CHECKED_OUT=$(node -e \"const r = JSON.parse(require('node:fs').readFileSync('repos-sync.json','utf8')); console.log((r.clonedCount || 0) + (r.fetchedCount || 0));\")",
      '          echo "checked_out_count=$CHECKED_OUT" >> "$GITHUB_OUTPUT"',
      "      - name: Run strict wiki validation",
      "        env:",
      `          REPOS_DIR: ${gha("inputs.repos_dir || '.repos'")}`,
      "        run: |",
      `          if [ "${gha("inputs.check_anchors")}" = "true" ] && [ "${gha("steps.sync_repos.outputs.checked_out_count || '0'")}" -gt 0 ]; then`,
      '            olw validate --wiki . --strict --check-anchors --repos-dir "$REPOS_DIR" --json > weekly-validation.json',
      "          else",
      `            if [ "${gha("inputs.check_anchors")}" = "true" ]; then`,
      '              echo "::warning::check_anchors was requested, but 0 source repositories were checked out in $REPOS_DIR; running structural validation and reporting uncloned repos."',
      "            fi",
      "            olw validate --wiki . --strict --json > weekly-validation.json",
      "          fi",
      "          cat weekly-validation.json",
      "      - name: Build static knowledge graph bundle",
      "        run: olw graph build --wiki . --out .olw-graph",
      "      - name: Upload weekly audit artifacts",
      "        uses: actions/upload-artifact@v4",
      "        with:",
      "          name: wiki-weekly-review",
      "          path: |",
      "            weekly-validation.json",
      "            .olw-graph/graph.json",
      "",
    ].join("\n"),
  };

  if (bare) {
    return baseFiles;
  }

  return {
    ...baseFiles,
    "domains/core-business/index.md": [
      "---",
      "schema: domain-index/v1",
      "domainId: core-business",
      "title: Core Business Domain",
      "aliases:",
      "  - core-biz",
      "  - starter-domain",
      "summary: Primary business domain containing starter workflows and scene documentation.",
      "maintainers:",
      "  - '@wiki-maintainers'",
      "---",
      "",
      "# Core Business Domain",
      "",
      "## Domain Identity & Boundaries",
      "",
      "- **In Scope**: Core end-user business workflows, onboarding scenes, and domain orchestration.",
      "- **Out of Scope**: Cross-domain runtime SDKs and shared configuration primitives (owned by `business-infrastructure`).",
      "",
    ].join("\n"),

    "domains/core-business/getting-started/index.md": [
      "---",
      "schema: scene-index/v1",
      "sceneId: getting-started",
      "title: Getting Started Feature",
      "aliases:",
      "  - sample-scene",
      "  - onboarding-flow",
      "summary: Minimal starter business scene illustrating the 4-part OKF structure, L1-L4 interface chain, and direct shared dependency.",
      "maintainers:",
      "  - '@wiki-maintainers'",
      "confidence: 0.95",
      "confidenceBreakdown:",
      "  architecture: 0.95",
      "  chain: 0.95",
      "  config: 0.95",
      "  experiment: 1.0",
      "dependsOn:",
      "  - business-infrastructure/shared-config",
      "repositories:",
      "  - repo: example/core-service",
      "    gitUrl: https://example.com/example/core-service.git",
      "    branch: main",
      "    commitId: 222222222222222222222222222222222222222b",
      "    paths:",
      "      - src/onboarding/",
      "anchors:",
      "  - repo: example/core-service",
      "    file: src/onboarding/OnboardingController.ts",
      "    symbol: getOnboardingStatus",
      "    kind: function",
      "---",
      "",
      "# Getting Started Feature",
      "",
      "## 1. Business Background",
      "",
      "Provides the starter business workflow demonstrating how domain scenes link to shared infrastructure.",
      "",
      "## 2. Change History",
      "",
      "| Date | Summary | Source Baseline |",
      "| --- | --- | --- |",
      "| 2026-01-01 | Initial starter scene scaffolded via `olw init` | `example/core-service@22222222` |",
      "",
      "## 3. Chain Details",
      "",
      "### Chain 1: Query Onboarding Status (/api/v1/onboarding/status)",
      "",
      "- **L1 Entry Interface**: `GET /api/v1/onboarding/status` (`src/onboarding/OnboardingController.ts#getOnboardingStatus`)",
      "- **L2 Service Orchestration**: `OnboardingService#loadUserProgress`",
      "- **L3 Core Module**: `StepEvaluator#computeNextStep`",
      "- **L4 Downstream / Config / Experiment / DB**: Loads runtime flags via `business-infrastructure/shared-config`; reads `onboarding_state`.",
      "",
      "## 4. Pending Confirmations",
      "",
      "None",
      "",
    ].join("\n"),

    "domains/business-infrastructure/index.md": [
      "---",
      "schema: domain-index/v1",
      "domainId: business-infrastructure",
      "title: Business Infrastructure",
      "aliases:",
      "  - shared-infra",
      "  - platform-sdk",
      "summary: Reusable cross-domain infrastructure, SDKs, and shared runtime capabilities.",
      "maintainers:",
      "  - '@platform-owners'",
      "---",
      "",
      "# Business Infrastructure",
      "",
      "## Domain Identity & Boundaries",
      "",
      "- **In Scope**: Cross-domain SDKs, shared configuration loaders, and platform runtime components.",
      "- **Governance**: Changes under this domain require explicit maintainer approval and are never auto-merged.",
      "",
    ].join("\n"),

    "domains/business-infrastructure/shared-config/index.md": [
      "---",
      "schema: infrastructure-index/v1",
      "sceneId: shared-config",
      "title: Shared Config SDK",
      "aliases:",
      "  - config-sdk",
      "  - runtime-config",
      "summary: Shared runtime configuration and feature-flag resolution library consumed by business scenes.",
      "maintainers:",
      "  - '@infra-maintainers'",
      "confidence: 0.95",
      "dependsOn: []",
      "repositories:",
      "  - repo: example/shared-sdk",
      "    gitUrl: https://example.com/example/shared-sdk.git",
      "    branch: main",
      "    commitId: 111111111111111111111111111111111111111a",
      "    paths:",
      "      - src/config/",
      "---",
      "",
      "# Shared Config SDK",
      "",
      "## Integration Guide",
      "",
      "Business scenes resolve typed runtime feature flags and namespace defaults via `SharedConfig.getData(key, fallback)`.",
      "",
      "## Shared Constraints",
      "",
      "- All namespace keys must declare explicit fallback defaults.",
      "- Schema updates require backward-compatible rollout across dependent scenes.",
      "",
    ].join("\n"),
  };
}

function failInit(
  ctx: CliContext,
  json: boolean | undefined,
  targetDir: string,
  message: string,
  conflicts?: string[],
): undefined {
  if (json) {
    writeJson(ctx.io, {
      ok: false,
      error: message,
      targetDir,
      ...(conflicts ? { conflicts } : {}),
    });
  } else {
    writeErrorLine(ctx.io, pc.red(`Error: ${message}`));
  }
  ctx.exitCode = 1;
  return undefined;
}

export async function runInitCommand(
  dirArg: string | undefined,
  options: InitCommandOptions,
  ctx: CliContext,
): Promise<InitCommandResult | undefined> {
  const targetDir = path.resolve(dirArg ?? ".");
  const wikiName = options.name?.trim() || path.basename(targetDir) || "open-livex-wiki";
  const bare = Boolean(options.bare);

  // 1. Validate explicit --template or resolve starter template / starter-bundle.json BEFORE touching targetDir
  let resolvedTemplateDir: string | undefined;
  let bundledTemplateFiles: Record<string, string> | undefined;

  if (options.template) {
    const explicitDir = path.resolve(options.template);
    const valid = await isValidStarterTemplate(explicitDir);
    if (!valid) {
      return failInit(
        ctx,
        options.json,
        targetDir,
        `Template directory "${explicitDir}" does not exist or is missing wiki.config.yaml / domains/.`,
      );
    }
    resolvedTemplateDir = explicitDir;
  } else {
    for (const candidate of getStarterTemplateCandidates()) {
      if (await isValidStarterTemplate(candidate)) {
        resolvedTemplateDir = candidate;
        break;
      }
    }
    bundledTemplateFiles = await loadStarterBundleFiles();
  }

  // 2. Inspect --repo arguments BEFORE writing anything
  const inspectedRepos: WikiRepoConfig[] = [];
  for (const rawRepo of options.repo ?? []) {
    try {
      const info = await inspectLocalGitRepo(rawRepo, targetDir);
      inspectedRepos.push({
        repo: info.repo,
        gitUrl: sanitizeGitRemoteUrl(info.gitUrl),
        branch: info.branch,
        localPath: info.localPath,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return failInit(ctx, options.json, targetDir, msg);
    }
  }

  // 3. Build complete in-memory map of files to write (`relPosix -> utf8Content`)
  let source: "template" | "builtin";
  const filesToWrite = new Map<string, string>();

  if (resolvedTemplateDir) {
    source = "template";
    const diskRelFiles = await listFilesRecursively(resolvedTemplateDir);
    for (const relPosix of diskRelFiles) {
      if (bare && (relPosix === "domains" || relPosix.startsWith("domains/"))) {
        continue;
      }
      const absSrc = path.join(resolvedTemplateDir, ...relPosix.split("/"));
      filesToWrite.set(relPosix, await fs.readFile(absSrc, "utf8"));
    }
    // If npm/tar stripped hidden `.agents` or `.github` dotfiles on disk, backfill from `starter-bundle.json`
    if (!options.template && bundledTemplateFiles) {
      for (const [relPosix, content] of Object.entries(bundledTemplateFiles)) {
        if (bare && (relPosix === "domains" || relPosix.startsWith("domains/"))) {
          continue;
        }
        if (!filesToWrite.has(relPosix)) {
          filesToWrite.set(relPosix, content);
        }
      }
    }
  } else if (bundledTemplateFiles) {
    source = "template";
    for (const [relPosix, content] of Object.entries(bundledTemplateFiles)) {
      if (bare && (relPosix === "domains" || relPosix.startsWith("domains/"))) {
        continue;
      }
      filesToWrite.set(relPosix, content);
    }
  } else {
    source = "builtin";
    const builtinMap = buildBuiltinStarterFiles(wikiName, {
      bare,
      ...(bare || inspectedRepos.length > 0
        ? { repositories: bare ? inspectedRepos : undefined }
        : {}),
    });
    for (const [relPosix, content] of Object.entries(builtinMap)) {
      filesToWrite.set(relPosix, content);
    }
  }

  // 4. Compute final `wiki.config.yaml` in memory before any disk write
  let finalRepositories: WikiRepoConfig[] = [];
  try {
    const rawBaseCfg = filesToWrite.get("wiki.config.yaml") ?? "";
    const parsedBaseCfg = WikiConfigSchema.parse(parseSafeYaml(rawBaseCfg));
    let nextConfig: WikiConfig = {
      ...parsedBaseCfg,
      name: wikiName,
    };
    if (bare) {
      nextConfig = {
        ...nextConfig,
        repositories: [],
      };
      nextConfig = upsertWikiConfigRepositories(nextConfig, inspectedRepos);
    } else if (inspectedRepos.length > 0) {
      nextConfig = upsertWikiConfigRepositories(nextConfig, inspectedRepos);
    }
    const validatedConfig = WikiConfigSchema.parse(nextConfig);
    filesToWrite.set("wiki.config.yaml", serializeWikiConfigYaml(validatedConfig));
    finalRepositories = validatedConfig.repositories ?? [];
  } catch (err) {
    return failInit(ctx, options.json, targetDir, err instanceof Error ? err.message : String(err));
  }

  const plannedRelPaths = Array.from(filesToWrite.keys()).sort((a, b) => a.localeCompare(b));

  // 5. Enforce realpath ancestor containment BEFORE creating directories or writing files
  try {
    assertTargetWithinRoot(targetDir, targetDir, true);
    for (const relPosix of plannedRelPaths) {
      const absTarget = path.join(targetDir, ...relPosix.split("/"));
      assertTargetWithinRoot(targetDir, absTarget);
    }
    if (bare) {
      assertTargetWithinRoot(targetDir, path.join(targetDir, "domains"));
    }
  } catch (err) {
    return failInit(ctx, options.json, targetDir, err instanceof Error ? err.message : String(err));
  }

  // 6. Atomic pre-flight conflict check when --force is NOT passed
  if (!options.force) {
    const conflicts: string[] = [];
    for (const relPosix of plannedRelPaths) {
      const absTarget = path.join(targetDir, ...relPosix.split("/"));
      if (await pathExistsAny(absTarget)) {
        conflicts.push(relPosix);
      }
    }
    const targetDomainsDir = path.join(targetDir, "domains");
    if (
      !conflicts.some((c) => c.startsWith("domains/")) &&
      (await pathExistsAny(targetDomainsDir))
    ) {
      conflicts.push("domains");
    }
    if (conflicts.length > 0) {
      conflicts.sort((a, b) => a.localeCompare(b));
      const preview =
        conflicts.length <= 5
          ? conflicts.join(", ")
          : `${conflicts.slice(0, 5).join(", ")} (+${conflicts.length - 5} more)`;
      return failInit(
        ctx,
        options.json,
        targetDir,
        `Target directory already contains conflicting path(s): ${preview}. Pass --force to overwrite.`,
        conflicts,
      );
    }
  }

  // 7. Write all files atomically after pre-flight checks succeed
  await fs.mkdir(targetDir, { recursive: true });
  if (bare) {
    const targetDomains = path.join(targetDir, "domains");
    assertTargetWithinRoot(targetDir, targetDomains);
    if (options.force) {
      await fs.rm(targetDomains, { recursive: true, force: true });
    }
    await fs.mkdir(targetDomains, { recursive: true });
  }

  for (const relPosix of plannedRelPaths) {
    const absPath = path.join(targetDir, ...relPosix.split("/"));
    await writeFileAtomic(absPath, filesToWrite.get(relPosix) ?? "", targetDir);
  }

  const createdFiles = await listFilesRecursively(targetDir);

  const result: InitCommandResult = {
    ok: true,
    targetDir,
    wikiName,
    bare,
    source,
    ...(resolvedTemplateDir ? { templateDir: resolvedTemplateDir } : {}),
    repositories: finalRepositories,
    createdFiles,
  };

  if (options.json) {
    writeJson(ctx.io, result);
  } else {
    writeLine(
      ctx.io,
      pc.green(`Initialized ${bare ? "bare " : ""}LiveX Wiki "${wikiName}" in ${targetDir}`),
    );
    writeLine(
      ctx.io,
      pc.dim(
        `Source: ${source === "template" ? `template (${resolvedTemplateDir ?? "starter-bundle.json"})` : "built-in starter"} | Files created: ${createdFiles.length} | Linked repos: ${finalRepositories.length}`,
      ),
    );
    writeLine(ctx.io, "");
    writeLine(ctx.io, "Next steps:");
    if (bare) {
      writeLine(
        ctx.io,
        `  1. olw domain new <domainId> --title "<Domain Title>" --wiki "${targetDir}"`,
      );
      writeLine(
        ctx.io,
        `  2. olw scene new <domainId>/<sceneId> --title "<Scene Title>" --repo <localRepoDir> --wiki "${targetDir}"`,
      );
      writeLine(ctx.io, `  3. olw validate --wiki "${targetDir}" --strict`);
    } else {
      writeLine(ctx.io, `  1. olw validate --wiki "${targetDir}" --strict`);
      writeLine(ctx.io, `  2. olw discover --wiki "${targetDir}"`);
      writeLine(ctx.io, `  3. olw graph serve --wiki "${targetDir}"`);
    }
  }

  return result;
}
