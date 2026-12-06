import process from "node:process";
import { getGraphUiDistDir } from "@open-livex-wiki/graph-ui";
import { Command, CommanderError } from "commander";
import pc from "picocolors";
import { runCoverageCommand } from "./commands/coverage.js";
import { runDiffImpactCommand } from "./commands/diff-impact.js";
import { runDiscoverCommand } from "./commands/discover.js";
import {
  runEvalCompareCommand,
  runEvalGenerateCommand,
  runEvalLogsCommand,
  runEvalRouteCommand,
  runEvalRunCommand,
  runEvalScaleCommand,
} from "./commands/eval.js";
import { runGateCommand } from "./commands/gate.js";
import {
  buildGraphBundle,
  GRAPH_SESSION_COOKIE_NAME,
  type GraphBuildResult,
  type GraphServerHandle,
  isLoopbackHost,
  runGraphBuildCommand,
  runGraphServeCommand,
  type StartGraphServerOptions,
  startGraphServer,
} from "./commands/graph.js";
import {
  type IngestDocsResult,
  ingestDocs,
  parseIngestManifest,
  runIngestDocsCommand,
} from "./commands/ingest-docs.js";
import {
  type BuildBuiltinStarterOptions,
  buildBuiltinStarterFiles,
  getStarterBundleCandidates,
  type InitCommandResult,
  loadStarterBundleFiles,
  runInitCommand,
} from "./commands/init.js";
import {
  type LinkCommandResult,
  parseTomlKeySegments,
  runLinkCommand,
  upsertAgentsMdBoundedSection,
  upsertAntigravityPluginJson,
  upsertCodexConfigToml,
  upsertMcpJson,
} from "./commands/link.js";
import { runMcpCommand } from "./commands/mcp.js";
import { registerRenderPageCommand } from "./commands/render-page.js";
import { registerRowsCommand } from "./commands/rows.js";
import { registerSqlCommand } from "./commands/sql.js";
import { registerReferenceCommands } from "./commands/refs.js";
import { runRelationsCommand } from "./commands/relations.js";
import {
  type DailySyncIssueReport,
  type DeclaredWikiRepository,
  formatDailySyncIssueReport,
  listDeclaredWikiRepositories,
  type ReposListResult,
  type ReposSyncResult,
  runReposListCommand,
  runReposSyncCommand,
  syncWikiRepositories,
} from "./commands/repos.js";
import {
  DEFAULT_DRAFT_SCENE_CONFIDENCE,
  type DomainNewResult,
  runDomainNewCommand,
  runSceneNewCommand,
  type SceneNewResult,
} from "./commands/scaffold.js";
import { runSchemaCommand } from "./commands/schema.js";
import { runValidateCommand } from "./commands/validate.js";
import { type CliContext, type CliIo, createDefaultCliIo, writeErrorLine } from "./io.js";
import {
  assertTargetWithinRoot,
  extractRepoSlug,
  extractRepoSlugFromGitUrl,
  sanitizeRemoteUrl,
  serializeWikiConfigYaml,
  yamlQuote,
} from "./repo-utils.js";

export const CLI_VERSION = "0.6.0";

export interface RunCliOptions {
  io?: CliIo;
  from?: "node" | "user";
}

function collectRepeatable(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

const KNOWN_TOP_LEVEL_ARGS = new Set([
  "init",
  "domain",
  "scene",
  "schema",
  "link",
  "repos",
  "discover",
  "coverage",
  "ingest-docs",
  "relations",
  "refs",
  "rows",
  "sql",
  "render-page",
  "verify-citations",
  "validate",
  "gate",
  "diff-impact",
  "graph",
  "eval",
  "mcp",
  "help",
  "-h",
  "--help",
  "-V",
  "--version",
]);

function inferArgvSource(argv: string[]): "node" | "user" {
  if (argv.length === 0) {
    return "user";
  }
  if (KNOWN_TOP_LEVEL_ARGS.has(argv[0] ?? "")) {
    return "user";
  }
  return "node";
}

export function createProgram(ctx?: CliContext): Command {
  const context: CliContext = ctx ?? {
    io: createDefaultCliIo(),
    exitCode: 0,
  };

  const program = new Command();
  program
    .name("olw")
    .description("Open LiveX Wiki — Git-native, OKF-compatible Agent Knowledge Base toolkit")
    .version(CLI_VERSION)
    .configureOutput({
      writeOut: (str) => context.io.stdout(str),
      writeErr: (str) => context.io.stderr(str),
    });

  program
    .command("init")
    .description("Scaffold a new Open LiveX Wiki repository")
    .argument("[dir]", "Target directory to initialize", ".")
    .option("--name <name>", "Wiki display name for wiki.config.yaml")
    .option("--template <dir>", "Path to a custom starter template directory")
    .option(
      "--bare",
      "Scaffold an empty domains/ directory and clean wiki.config.yaml without starter demo scenes",
      false,
    )
    .option(
      "--repo <localRepoDir>",
      "Link a local Git repository checkout into wiki.config.yaml (repeatable)",
      collectRepeatable,
      [],
    )
    .option("--force", "Overwrite existing files in target directory", false)
    .option("--json", "Output machine-readable JSON", false)
    .action(async (dir: string | undefined, opts) => {
      await runInitCommand(dir, opts, context);
    });

  const domainCmd = program
    .command("domain")
    .description("Create and manage domain-index/v1 entries");

  domainCmd
    .command("new")
    .description("Scaffold a schema-valid domains/<domainId>/index.md (domain-index/v1)")
    .argument("<domainId>", "Kebab-case domain identifier")
    .option("--title <title>", "Human-readable domain title")
    .option("--summary <text>", "Concise 1-2 sentence domain summary")
    .option("--aliases <csv>", "Comma-separated business jargon aliases")
    .option("--maintainers <csv>", "Comma-separated maintainer handles")
    .option(
      "--infra",
      "Mark as a shared infrastructure domain and register in wiki.config.yaml",
      false,
    )
    .option("--force", "Overwrite existing domain index.md", false)
    .option("--wiki <dir>", "Path to wiki repository root", process.cwd())
    .option("--json", "Output machine-readable JSON", false)
    .action(async (domainId: string, opts) => {
      await runDomainNewCommand(domainId, opts, context);
    });

  const sceneCmd = program
    .command("scene")
    .description("Create and manage scene-index/v1 and infrastructure-index/v1 entries");

  sceneCmd
    .command("new")
    .description(
      "Scaffold a strict-valid domains/<domainId>/<sceneId>/index.md with pinned Git repo SHAs and ### Chain template",
    )
    .argument("<sceneRef>", "Canonical scene reference (<domainId>/<sceneId>)")
    .option("--title <title>", "Human-readable scene title")
    .option(
      "--kind <kind>",
      "Explicit schema kind: scene or infrastructure (auto-detects infrastructure in infrastructureDomains)",
    )
    .option("--summary <text>", "Concise scene summary")
    .option("--aliases <csv>", "Comma-separated business jargon aliases")
    .option("--maintainers <csv>", "Comma-separated maintainer handles")
    .option("--depends-on <csv>", "Comma-separated <domainId>/<sceneId> dependencies")
    .option(
      "--repo <localRepoDirOrName>",
      "Local Git repo directory (auto-pins HEAD SHA + localPath) or logical repo name (repeatable)",
      collectRepeatable,
      [],
    )
    .option(
      "--paths <csv>",
      "Comma-separated repository subpaths (e.g. src/checkin/) to scope diff-impact when multiple scenes share a repo",
    )
    .option(
      "--confidence <n>",
      `Initial confidence score in [0, 1] (defaults to ${DEFAULT_DRAFT_SCENE_CONFIDENCE} draft so unverified drafts route to maintainer_review)`,
    )
    .option(
      "--verified",
      "Mark scaffolded scene as live-verified (sets default confidence to 0.95 and Pending Confirmations to None when a real commit SHA is pinned)",
      false,
    )
    .option("--force", "Overwrite existing scene index.md", false)
    .option("--wiki <dir>", "Path to wiki repository root", process.cwd())
    .option("--json", "Output machine-readable JSON", false)
    .action(async (sceneRef: string, opts) => {
      await runSceneNewCommand(sceneRef, opts, context);
    });

  program
    .command("schema")
    .description(
      "Display canonical copy-pasteable OKF Markdown/YAML examples and exported JSON Schemas",
    )
    .argument(
      "[contract]",
      "Optional contract filter: domain-index/v1 | scene-index/v1 | infrastructure-index/v1 | wiki-config/v1",
    )
    .option("--json", "Output machine-readable JSON including JSON Schemas", false)
    .action(async (contract: string | undefined, opts) => {
      await runSchemaCommand(contract, opts, context);
    });

  program
    .command("link")
    .description(
      "Link a business code or QA repository to a LiveX Wiki (installs wiki-consume skill, .codex/config.toml, .mcp.json, .agents/plugins/open-livex-wiki/, and bounded AGENTS.md block)",
    )
    .argument("[targetProjectDir]", "Target code/QA repository directory", process.cwd())
    .option("--wiki <wikiDir>", "Path to the LiveX Wiki repository (or OLW_WIKI_DIR)")
    .option(
      "--repos-dir <dir>",
      "Optional base directory containing local source checkouts (or OLW_REPOS_DIR)",
    )
    .option(
      "--cli-path <binJsPath>",
      "Explicit path to CLI bin.js for MCP server launch (uses `node <binJsPath>` instead of `npx`)",
    )
    .option(
      "--local",
      "Launch MCP server via this CLI installation's local dist/bin.js instead of `npx`",
      false,
    )
    .option("--json", "Output machine-readable JSON", false)
    .action(async (targetProjectDir: string | undefined, opts) => {
      await runLinkCommand(targetProjectDir, opts, context);
    });

  const reposCmd = program
    .command("repos")
    .description(
      "Inspect and synchronize declared source repositories from wiki.config.yaml and scenes",
    );

  reposCmd
    .command("list")
    .description("List all unique source repositories declared in wiki.config.yaml and scenes")
    .option(
      "--wiki <dir>",
      "Path to wiki repository root (defaults to OLW_WIKI_DIR, linked .mcp.json, or cwd)",
    )
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runReposListCommand(opts, context);
    });

  reposCmd
    .command("sync")
    .description(
      "Clone or fetch declared source repositories into --repos-dir for CI diff-impact & anchor checks",
    )
    .option(
      "--repos-dir <dir>",
      "Destination directory for cloned source repositories (default: .repos or OLW_REPOS_DIR)",
    )
    .option(
      "--wiki <dir>",
      "Path to wiki repository root (defaults to OLW_WIKI_DIR, linked .mcp.json, or cwd)",
    )
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runReposSyncCommand(opts, context);
    });

  program
    .command("discover")
    .option("--catalog", "Compact 1-line-per-scene catalog view (allows --limit up to 500)")
    .description("Progressive discovery of wiki domains (Level-1) and scenes (Level-2)")
    .option("--domain <id>", "Filter scenes by kebab-case domain ID")
    .option("--query <q>", "Filter by keyword, alias, repo, or chain name")
    .option(
      "--queries <queries...>",
      "Multi-entity sub-queries fused via Reciprocal Rank Fusion (e.g. --queries AX-12 BX-24)",
    )
    .option("--limit <number>", "Maximum number of results (1-100)")
    .option(
      "--expand-relations [depth]",
      "Expand seed scenes through relations (depth 1-5, default 2)",
    )
    .option("--kind <kind>", "Filter scene kind: scene, infrastructure, or all")
    .option(
      "-w, --wiki <dir>",
      "Path to wiki repository root (defaults to OLW_WIKI_DIR, linked .mcp.json, or cwd)",
    )
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runDiscoverCommand(opts, context);
    });

  program
    .command("coverage")
    .description(
      "Tier-0 route coverage gate: decide fast_path vs escalate_to_agent for a query (targets, modalities, confidence)",
    )
    .argument("[query]", "User question or short keyword query")
    .option("--requests <json>", "JSON array of structured evidence requests")
    .option(
      "-w, --wiki <dir>",
      "Path to wiki repository root (defaults to OLW_WIKI_DIR, linked .mcp.json, or cwd)",
    )
    .option("-d, --domain <domainId>", "Restrict candidate scenes to a domain")
    .option("--queries <queries...>", "Per-entity sub-queries for multi-query RRF discovery")
    .option("-t, --targets <targets...>", "Explicit target entities that must be covered")
    .option(
      "-m, --modality <modalities...>",
      "Required evidence modalities: figure, table, section, code",
    )
    .option(
      "--expand-relations [depth]",
      "Expand seed scenes through relations (depth 1-5, default 2)",
    )
    .option("--top-k <number>", "Number of candidate scenes to inspect (1-50)")
    .option("--min-confidence <number>", "Minimum trusted scene confidence in [0, 1] (default 0.7)")
    .option("--json", "Output machine-readable JSON", false)
    .action(async (query: string | undefined, opts) => {
      await runCoverageCommand(query, opts, context);
    });

  program
    .command("ingest-docs")
    .description(
      "Ingest a document manifest or directory of Markdown, text, CSV, TSV, PDF and DOCX files into SHA-256-pinned scenes",
    )
    .option("--preserve-unmarked-derived", "Keep unmarked legacy dependencies as manual")
    .option(
      "--keep-edge <edge>",
      "Keep a specific directed dependency (from->to) as manual (repeatable)",
      collectRepeatable,
      [],
    )
    .option("--link-refs", "Link documents sharing scoped references")
    .option("--no-link-refs", "Disable cross-document reference linking")
    .option("--ref-scope <mode>", "Reference scope: auto, series-year, or global", "auto")
    .argument("<inputPath>", "Manifest file (*.json) or document directory")
    .option("-w, --wiki <dir>", "Path to wiki repository root", process.cwd())
    .requiredOption("-d, --domain <domainId>", "Target kebab-case business domain ID")
    .option(
      "--source <sourceId>",
      "Corpus source ID for wiki.config.yaml (default: <domainId>-corpus)",
    )
    .option("--maintainers <list>", "Comma-separated maintainer handles", "@wiki-maintainers")
    .option("--confidence <n>", "Scene confidence in [0, 1] (default 0.85 -> maintainer_review)")
    .option("--force", "Overwrite existing scenes / update a conflicting source localPath", false)
    .option("--json", "Output machine-readable JSON", false)
    .action(async (inputPath: string, opts) => {
      await runIngestDocsCommand(inputPath, opts, context);
    });

  program
    .command("relations")
    .description("Inspect direct or transitive dependencies and dependents for a scene")
    .argument("<sceneId>", "Canonical scene ID (<domainId>/<sceneId>)")
    .option(
      "--direction <dir>",
      "Traversal direction: both, deps, dependents, or undirected",
      "both",
    )
    .option("--depth <n>", "Maximum traversal depth", "1")
    .option(
      "--wiki <dir>",
      "Path to wiki repository root (defaults to OLW_WIKI_DIR, linked .mcp.json, or cwd)",
    )
    .option("--json", "Output machine-readable JSON", false)
    .action(async (sceneId: string, opts) => {
      await runRelationsCommand(sceneId, opts, context);
    });

  program
    .command("validate")
    .description(
      "Validate OKF frontmatter schemas, sections, dependency graph, and optional anchors",
    )
    .option("--strict", "Treat warnings as errors", false)
    .option("--check-anchors", "Verify code anchors against local source repositories", false)
    .option(
      "--repos-dir <dir>",
      "Base directory containing local repository checkouts (defaults to OLW_REPOS_DIR or linked .mcp.json)",
    )
    .option(
      "--wiki <dir>",
      "Path to wiki repository root (defaults to OLW_WIKI_DIR, linked .mcp.json, or cwd)",
    )
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runValidateCommand(opts, context);
    });

  program
    .command("gate")
    .description("Evaluate tiered Git governance gate (auto_merge | maintainer_review | blocked)")
    .option("--base <ref>", "Base Git ref", "HEAD~1")
    .option("--head <ref>", "Head Git ref", "HEAD")
    .option("--strict", "Treat validation warnings as errors", false)
    .option("--check-anchors", "Verify code anchors against local source repositories", false)
    .option(
      "--repos-dir <dir>",
      "Base directory containing local repository checkouts (defaults to OLW_REPOS_DIR)",
    )
    .option("--wiki <dir>", "Path to wiki repository root", process.cwd())
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runGateCommand(opts, context);
    });

  program
    .command("diff-impact")
    .description("Analyze pinned commitId drift against local source repositories")
    .option(
      "--repos-dir <dir>",
      "Base directory containing local repository checkouts (defaults to OLW_REPOS_DIR or linked .mcp.json)",
    )
    .option("--target-ref <ref>", "Target Git ref to compare against", "HEAD")
    .option("--no-dependents", "Disable 1-hop reverse dependent propagation")
    .option(
      "--wiki <dir>",
      "Path to wiki repository root (defaults to OLW_WIKI_DIR, linked .mcp.json, or cwd)",
    )
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runDiffImpactCommand(opts, context);
    });

  const graphCmd = program
    .command("graph")
    .description("Build or serve the interactive LiveX Wiki dependency graph");

  graphCmd
    .command("build")
    .description("Build static Graph UI bundle and graph.json")
    .option("--out <dir>", "Output directory (default: <wiki>/dist-graph)")
    .option(
      "--repos-dir <dir>",
      "Optional local repositories dir to flag stale scenes (defaults to OLW_REPOS_DIR)",
    )
    .option(
      "--no-markdown",
      "Omit embedded Markdown content from graph.json to reduce payload size",
    )
    .option("--wiki <dir>", "Path to wiki repository root", process.cwd())
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runGraphBuildCommand(opts, context);
    });

  graphCmd
    .command("serve")
    .description("Serve the interactive Graph UI with live /graph.json")
    .option("--port <port>", "HTTP port to listen on", "4173")
    .option("--host <host>", "Host interface to bind (loopback by default)", "127.0.0.1")
    .option(
      "--allow-remote",
      "Explicitly allow binding to a non-loopback network interface (e.g. 0.0.0.0)",
      false,
    )
    .option(
      "--token <token>",
      "Require Bearer / x-olw-token / ?token= / session-cookie authentication (or set OLW_GRAPH_TOKEN)",
    )
    .option(
      "--auth-token <token>",
      "Alias for --token <token> (establishes HttpOnly SameSite=Strict browser session cookie on ?token=)",
    )
    .option(
      "--repos-dir <dir>",
      "Optional local repositories dir to flag stale scenes (defaults to OLW_REPOS_DIR)",
    )
    .option(
      "--no-markdown",
      "Omit embedded Markdown content from /graph.json (lazy-load via /api/nodes/:id/markdown)",
    )
    .option("--wiki <dir>", "Path to wiki repository root", process.cwd())
    .action(async (opts) => {
      await runGraphServeCommand(opts, context);
    });

  const evalCmd = program
    .command("eval")
    .description("Run routing evaluation benchmarks and telemetry reports");

  evalCmd
    .command("route")
    .description("Evaluate 4D routing F1 and covered/uncovered split against a dataset")
    .requiredOption("--dataset <file>", "Path to ground-truth routing dataset JSON/JSONL")
    .requiredOption("--predictions <file>", "Path to agent routing predictions JSON/JSONL")
    .option("--wiki <dir>", "Path to wiki repository root", process.cwd())
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runEvalRouteCommand(opts, context);
    });

  evalCmd
    .command("logs")
    .description("Summarize wiki consumption telemetry logs (relevance, adoption, mismatches)")
    .requiredOption("--file <file>", "Path to consumption logs JSON/JSONL")
    .option("--wiki <dir>", "Path to wiki repository root", process.cwd())
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runEvalLogsCommand(opts, context);
    });

  evalCmd
    .command("run")
    .description(
      "Execute an olw-eval-suite/v1 benchmark suite with deterministic or external SUT grading",
    )
    .requiredOption("--suite <file>", "Path to olw-eval-suite/v1 JSON manifest")
    .option("--sut <kind>", "SUT mode: deterministic, external, or predictions")
    .option("--cmd <executable>", "External SUT executable (stdin/stdout JSON protocol)")
    .option("--arg <value>", "Argument passed to --cmd (repeatable)", collectRepeatable, [])
    .option("--predictions <file>", "Path to recorded trial outputs JSON for predictions SUT mode")
    .option("--sut-name <name>", "Display label for the system under test")
    .option("--model <name>", "Model identifier recorded in the run artifact")
    .option("--trials <k>", "Independent trials per task for pass@k and pass^k", "1")
    .option("--timeout-ms <ms>", "Per-trial timeout for external SUT commands")
    .option("--wiki <dir>", "Override wiki directory declared in suite manifest")
    .option("--out <file>", "Write olw-eval-run/v1 JSON report to file")
    .option("--fail-below <rate>", "Exit non-zero if strict pass^k is below threshold in [0, 1]")
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runEvalRunCommand(opts, context);
    });

  evalCmd
    .command("compare")
    .description(
      "Compare baseline vs candidate olw-eval-run/v1 reports with McNemar and paired bootstrap CI",
    )
    .requiredOption("--baseline <file>", "Path to baseline olw-eval-run/v1 JSON")
    .requiredOption("--candidate <file>", "Path to candidate olw-eval-run/v1 JSON")
    .option("--alpha <n>", "Significance level for McNemar test", "0.05")
    .option("--epsilon <n>", "Minimum pass^k delta threshold before flagging regression", "0")
    .option("--fail-on-regression", "Exit non-zero when verdict is REGRESSION", false)
    .option("--out <file>", "Write Markdown (.md) or JSON (.json) diff report")
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runEvalCompareCommand(opts, context);
    });

  evalCmd
    .command("generate")
    .description(
      "Generate a seeded procedural anti-contamination OKF wiki and paired L1/L2 eval suites",
    )
    .option("--preset <name>", "Generator preset (analytical-ledger)", "analytical-ledger")
    .requiredOption("--seed <seed>", "Deterministic PRNG seed (e.g. v0.5.0)")
    .option("--count <n>", "Voucher item count in [6, 24]")
    .requiredOption("--out <dir>", "Output directory for generated wiki and suite JSON files")
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runEvalGenerateCommand(opts, context);
    });

  evalCmd
    .command("scale")
    .description(
      "Run Track 5 deterministic scale & multilingual stress benchmark (cold/warm SQLite, CJK LIKE/FTS5, 500-scene graph)",
    )
    .option("--pages <list>", "Comma-separated page counts (e.g. 100,1000,3000)", "100,1000,3000")
    .option("--scenes <n>", "Scene count for dependency graph tier (0 to skip)", "500")
    .option("--iterations <n>", "Query iterations per tier for P50/P95 latency", "15")
    .option("--seed <seed>", "Deterministic seed", "olw-scale-v1")
    .option("--out <file>", "Write olw-eval-scale/v1 JSON report to file")
    .option("--compare <baseline>", "Compare against a baseline olw-eval-scale/v1 JSON report")
    .option("--fail-on-regression", "Exit non-zero if recall/guard regresses", false)
    .option("--json", "Output machine-readable JSON", false)
    .action(async (opts) => {
      await runEvalScaleCommand(opts, context);
    });

  program
    .command("mcp")
    .description("Start the read-only LiveX Wiki MCP server over stdio")
    .option("--wiki <dir>", "Path to wiki repository root (defaults to OLW_WIKI_DIR or cwd)")
    .option(
      "--profile <mode>",
      "Tool exposure profile: auto (capability-detected, default), core, or full (all 14 tools)",
    )
    .action(async (opts) => {
      await runMcpCommand(opts);
    });

  registerReferenceCommands(program, context);
  registerRowsCommand(program, context);
  registerSqlCommand(program, context);
  registerRenderPageCommand(program, context);
  return program;
}

export async function runCli(
  argv: string[] = process.argv,
  options: RunCliOptions = {},
): Promise<number> {
  const context: CliContext = {
    io: options.io ?? createDefaultCliIo(),
    exitCode: 0,
  };

  const program = createProgram(context);
  program.exitOverride();

  const from = options.from ?? inferArgvSource(argv);

  try {
    await program.parseAsync(argv, { from });
    return context.exitCode;
  } catch (err) {
    if (err instanceof CommanderError) {
      if (err.code === "commander.helpDisplayed" || err.code === "commander.version") {
        return 0;
      }
      return err.exitCode || 1;
    }
    const message = err instanceof Error ? err.message : String(err);
    writeErrorLine(context.io, pc.red(`Error: ${message}`));
    return 1;
  }
}

export {
  assertTargetWithinRoot,
  buildBuiltinStarterFiles,
  buildGraphBundle,
  DEFAULT_DRAFT_SCENE_CONFIDENCE,
  extractRepoSlug,
  extractRepoSlugFromGitUrl,
  formatDailySyncIssueReport,
  getGraphUiDistDir,
  getStarterBundleCandidates,
  GRAPH_SESSION_COOKIE_NAME,
  ingestDocs,
  isLoopbackHost,
  listDeclaredWikiRepositories,
  loadStarterBundleFiles,
  parseIngestManifest,
  parseTomlKeySegments,
  sanitizeRemoteUrl,
  serializeWikiConfigYaml,
  startGraphServer,
  syncWikiRepositories,
  upsertAgentsMdBoundedSection,
  upsertAntigravityPluginJson,
  upsertCodexConfigToml,
  upsertMcpJson,
  yamlQuote,
  type BuildBuiltinStarterOptions,
  type CliContext,
  type CliIo,
  type DailySyncIssueReport,
  type DeclaredWikiRepository,
  type DomainNewResult,
  type GraphBuildResult,
  type GraphServerHandle,
  type IngestDocsResult,
  type InitCommandResult,
  type LinkCommandResult,
  type ReposListResult,
  type ReposSyncResult,
  type SceneNewResult,
  type StartGraphServerOptions,
};
