import { exportJsonSchemas } from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";

export interface SchemaCommandOptions {
  json?: boolean;
}

export type CanonicalContractId =
  | "wiki-config/v1"
  | "domain-index/v1"
  | "scene-index/v1"
  | "infrastructure-index/v1"
  | "livex-graph/v1";

export interface ContractDocEntry {
  contract: CanonicalContractId;
  pathPattern: string;
  keyRules: string[];
  example: string;
  jsonSchema: Record<string, unknown>;
}

const CONTRACT_ALIASES: Record<string, CanonicalContractId> = {
  "wiki-config": "wiki-config/v1",
  config: "wiki-config/v1",
  "wiki-config/v1": "wiki-config/v1",
  domain: "domain-index/v1",
  "domain-index": "domain-index/v1",
  "domain-index/v1": "domain-index/v1",
  scene: "scene-index/v1",
  "scene-index": "scene-index/v1",
  "scene-index/v1": "scene-index/v1",
  infra: "infrastructure-index/v1",
  infrastructure: "infrastructure-index/v1",
  "infrastructure-index": "infrastructure-index/v1",
  "infrastructure-index/v1": "infrastructure-index/v1",
  graph: "livex-graph/v1",
  "livex-graph": "livex-graph/v1",
  "livex-graph/v1": "livex-graph/v1",
};

const AUTHORING_CONTRACT_ORDER: CanonicalContractId[] = [
  "wiki-config/v1",
  "domain-index/v1",
  "scene-index/v1",
  "infrastructure-index/v1",
];

function buildContractMetadata(
  jsonSchemas: Record<string, Record<string, unknown>>,
): Record<CanonicalContractId, ContractDocEntry> {
  return {
    "wiki-config/v1": {
      contract: "wiki-config/v1",
      pathPattern: "wiki.config.yaml",
      keyRules: [
        "`domainsDir` must be a contained relative POSIX directory (default `domains`).",
        "Every domain listed in `infrastructureDomains` enforces `schema: infrastructure-index/v1` on its member scenes.",
        "`repositories[].localPath` resolves relative to the directory containing `wiki.config.yaml` (use POSIX `/` slashes).",
        "Optional `sources[]` (`{ source, localPath?, description? }`) register content-addressed document corpora (PDF/Markdown/text) referenced by scene `sources[]` and `source`-backed anchors; `localPath` resolves relative to the wiki root (or `--sources-dir` / `OLW_SOURCES_DIR`). `olw ingest-docs` registers them automatically.",
      ],
      example: [
        "version: 1",
        "name: my-team-wiki",
        'description: "Git-native, OKF-compatible Agent Knowledge Base"',
        "domainsDir: domains",
        "infrastructureDomains:",
        "  - business-infrastructure",
        "repositories:",
        "  - repo: example/core-service",
        "    gitUrl: https://example.com/example/core-service.git",
        "    branch: main",
        "    localPath: ../core-service",
        "sources:",
        "  - source: team-documents",
        "    localPath: ../corpus/documents",
        "    description: Annual PDF reports",
        "governance:",
        "  autoMergeMinConfidence: 0.9",
        "  requireZeroPendingForAutoMerge: true",
        "  protectedSchemas:",
        "    - domain-index/v1",
        "    - infrastructure-index/v1",
      ].join("\n"),
      jsonSchema: jsonSchemas["wiki-config/v1"] ?? {},
    },
    "domain-index/v1": {
      contract: "domain-index/v1",
      pathPattern: "domains/<domainId>/index.md",
      keyRules: [
        "`domainId` must be lowercase kebab-case and match the folder name `<domainId>`.",
        "`maintainers` must contain at least one owner handle.",
        "Markdown body MUST contain heading `## Domain Identity & Boundaries` (or `## 域身份与边界`).",
      ],
      example: [
        "---",
        "schema: domain-index/v1",
        "domainId: user-growth",
        "title: User Growth Domain",
        "aliases:",
        "  - growth",
        "  - retention",
        "summary: Owns user check-in, points rewards, and retention campaign workflows.",
        "maintainers:",
        '  - "@growth-maintainers"',
        "---",
        "",
        "# User Growth Domain",
        "",
        "## Domain Identity & Boundaries",
        "",
        "- **In Scope**: Daily check-in, streak calculation, and campaign reward orchestration.",
        "- **Out of Scope**: Underlying config SDKs and experiment assignment engines (`business-infrastructure`).",
      ].join("\n"),
      jsonSchema: jsonSchemas["domain-index/v1"] ?? {},
    },
    "scene-index/v1": {
      contract: "scene-index/v1",
      pathPattern: "domains/<domainId>/<sceneId>/index.md",
      keyRules: [
        "`sceneId` must be lowercase kebab-case and match the folder name `<sceneId>`.",
        "When `confidenceBreakdown` is present, `confidence` MUST equal `min(architecture, chain, config, experiment)`.",
        "`dependsOn` entries must match `<domainId>/<sceneId>` and resolve to existing scenes without cycles.",
        "`repositories[].commitId` must be a 7–40 character hexadecimal Git SHA (`git rev-parse HEAD`).",
        "Markdown body MUST contain all 4 canonical sections (`1. Business Background`, `2. Change History`, `3. Chain Details`, `4. Pending Confirmations` — or Chinese equivalents `1. 业务背景`, `2. 变更历史`, `3. 链路详解`, `4. 待确认项`).",
        "Section 3 (`Chain Details` / `链路详解`) MUST include `### <Chain Name> (<entryPoint>)` subheadings for each interface call chain; Section 4 treats `None` or `无` (with no bullets) as 0 unresolved items.",
        "`anchors[]` entries (`{ repo, file, symbol?, kind? }`): `symbol` accepts plain identifier (`doCheckin`, `CheckinService`, `RECORD_TABLE`) or `Owner#member` / `Owner.member` (`CheckinController#doDailyCheckin`); `kind` is one of `interface | class | function | config | table | document | section | figure | dataset`.",
        "Document corpora: optional `sources[]` (`{ source, path?, sha256?, pageCount? }`) pin a document by 64-hex `sha256` (drift is reported by `--check-anchors`, `diff-impact`, and `gate`); `source`-backed anchors (`{ source, file, kind: document | section | figure, pageRange?: [start, end], sectionTitle?, caption?, assetId?, handle?, scopeNote? }`) give agents deterministic citation handles (`[FIG-1]`, scene-scoped `[FIG-<SCENE>-<number>]`, or an explicit short alphanumeric handle with underscores or hyphens). Every anchor needs `repo` or `source`; always preserve `scopeNote` qualifiers verbatim.",
        "Local repo lookup order for `--check-anchors` & `diff-impact`: `wiki.config.yaml` `repositories[].localPath` -> `<reposDir>/<org>/<name>` -> `<reposDir>/<name>`; corpus sources resolve via `wiki.config.yaml` `sources[].localPath`.",
      ],
      example: [
        "---",
        "schema: scene-index/v1",
        "sceneId: daily-check-in",
        "title: Daily Check-In",
        "aliases:",
        "  - check-in",
        "  - attendance",
        "summary: Handles daily user check-in eligibility, streak tracking, and reward dispatch.",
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
        "sources:",
        "  - source: growth-docs-corpus",
        "    path: prd/daily-check-in.pdf",
        '    sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"',
        "    pageCount: 12",
        "anchors:",
        "  - repo: example/core-service",
        "    file: src/checkin/CheckinController.ts",
        "    symbol: postDailyCheckin",
        "    kind: function",
        "  - source: growth-docs-corpus",
        "    file: prd/daily-check-in.pdf",
        "    kind: section",
        '    sectionTitle: "3.2 Streak Rewards"',
        "    pageRange: [4, 6]",
        "  - source: growth-docs-corpus",
        "    file: prd/daily-check-in.pdf",
        "    kind: figure",
        "    handle: FIG-STREAK",
        "    assetId: fig-3-streak-curve",
        "    pageRange: [5, 5]",
        '    scopeNote: "Illustrative 2025 pilot data only; not production thresholds"',
        "---",
        "",
        "# Daily Check-In",
        "",
        "## 1. Business Background",
        "",
        "Rewards daily active users with streak-based points.",
        "",
        "## 2. Change History",
        "",
        "| Date | Summary | Source Baseline |",
        "| --- | --- | --- |",
        "| 2026-01-01 | Initial scene documentation | `example/core-service@22222222` |",
        "",
        "## 3. Chain Details",
        "",
        "### Chain 1: Submit Check-In (POST /api/v1/checkin)",
        "",
        "- **L1 Entry Interface**: `POST /api/v1/checkin` (`src/checkin/CheckinController.ts#postDailyCheckin`)",
        "- **L2 Service Orchestration**: `CheckinService#execute` validates user state and idempotency.",
        "- **L3 Core Module**: `StreakCalculator#advance` updates streak counters.",
        "- **L4 Downstream / Config / Experiment / DB**: Reads `checkin.rules` via `business-infrastructure/shared-config`; writes `user_checkin_log`.",
        "",
        "## 4. Pending Confirmations",
        "",
        "None",
      ].join("\n"),
      jsonSchema: jsonSchemas["scene-index/v1"] ?? {},
    },
    "infrastructure-index/v1": {
      contract: "infrastructure-index/v1",
      pathPattern: "domains/business-infrastructure/<sceneId>/index.md",
      keyRules: [
        "Required for EVERY scene placed under `business-infrastructure` (or any domain in `wiki.config.yaml` `infrastructureDomains`).",
        "Supports `repositories[]` (with `paths`), `sources[]` (with `sha256`), `anchors[]` (code or document/section/figure), `dependsOn[]`, and `confidence` identically to `scene-index/v1`, while allowing free-form `##` Markdown sections (no 4-section requirement).",
        "Protected by governance gate: edits always return `maintainer_review` and are never auto-merged.",
        "Optional sibling `*.md` files in the same folder (`initBiz.md`, `getData.md`) are automatically indexed as detail docs.",
      ],
      example: [
        "---",
        "schema: infrastructure-index/v1",
        "sceneId: shared-config",
        "title: Shared Config SDK",
        "aliases:",
        "  - config-sdk",
        "  - runtime-config",
        "summary: Typed runtime configuration client with namespace isolation and safe fallback.",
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
        "Initialize once via `SharedConfig.initBiz(bizCode)` and query keys via `SharedConfig.getData(key, fallback)`.",
        "",
        "## Shared Constraints",
        "",
        "1. Always provide a deterministic fallback value.",
      ].join("\n"),
      jsonSchema: jsonSchemas["infrastructure-index/v1"] ?? {},
    },
    "livex-graph/v1": {
      contract: "livex-graph/v1",
      pathPattern: "dist-graph/graph.json",
      keyRules: [
        "Generated automatically by `olw graph build` and served live at `/graph.json` by `olw graph serve`.",
      ],
      example: JSON.stringify(
        {
          schema: "livex-graph/v1",
          generatedAt: "2026-01-01T00:00:00.000Z",
          wikiName: "my-team-wiki",
          stats: {
            domainCount: 2,
            sceneCount: 1,
            infrastructureCount: 1,
            dependencyEdgeCount: 1,
            totalNodes: 4,
            totalEdges: 3,
          },
          nodes: [],
          edges: [],
        },
        null,
        2,
      ),
      jsonSchema: jsonSchemas["livex-graph/v1"] ?? {},
    },
  };
}

export async function runSchemaCommand(
  contractArg: string | undefined,
  options: SchemaCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const jsonSchemas = exportJsonSchemas();
  const docs = buildContractMetadata(jsonSchemas);

  const normalizedArg = contractArg?.trim().toLowerCase();
  let selectedIds: CanonicalContractId[];

  if (!normalizedArg || normalizedArg === "all") {
    selectedIds =
      normalizedArg === "all"
        ? [...AUTHORING_CONTRACT_ORDER, "livex-graph/v1"]
        : AUTHORING_CONTRACT_ORDER;
  } else {
    const matched = CONTRACT_ALIASES[normalizedArg];
    if (!matched) {
      const validList = [
        "wiki-config/v1",
        "domain-index/v1",
        "scene-index/v1",
        "infrastructure-index/v1",
        "livex-graph/v1",
      ].join(", ");
      const msg = `Unknown schema contract "${contractArg}". Expected one of: ${validList} (or short aliases: wiki-config, domain, scene, infrastructure, graph).`;
      if (options.json) {
        writeJson(ctx.io, { ok: false, error: msg });
      } else {
        writeErrorLine(ctx.io, pc.red(`Error: ${msg}`));
      }
      ctx.exitCode = 1;
      return;
    }
    selectedIds = [matched];
  }

  if (options.json) {
    const contractsMap: Record<string, ContractDocEntry> = {};
    for (const id of selectedIds) {
      contractsMap[id] = docs[id];
    }
    writeJson(ctx.io, {
      ok: true,
      selected: selectedIds,
      contracts: contractsMap,
    });
    return;
  }

  for (let i = 0; i < selectedIds.length; i++) {
    const id = selectedIds[i]!;
    const entry = docs[id];
    if (i > 0) {
      writeLine(ctx.io, "");
      writeLine(ctx.io, pc.dim("─".repeat(72)));
      writeLine(ctx.io, "");
    }
    writeLine(ctx.io, `${pc.bold(pc.cyan(entry.contract))}  ${pc.dim(`(${entry.pathPattern})`)}`);
    writeLine(ctx.io, "");
    writeLine(ctx.io, pc.bold("Key Contract Rules:"));
    for (const rule of entry.keyRules) {
      writeLine(ctx.io, `  - ${rule}`);
    }
    writeLine(ctx.io, "");
    writeLine(ctx.io, pc.bold("Canonical Copy-Paste Example:"));
    const fenceLang =
      id === "wiki-config/v1" ? "yaml" : id === "livex-graph/v1" ? "json" : "markdown";
    writeLine(ctx.io, `\`\`\`${fenceLang}`);
    writeLine(ctx.io, entry.example);
    writeLine(ctx.io, "```");

    if (selectedIds.length === 1) {
      writeLine(ctx.io, "");
      writeLine(ctx.io, pc.bold("Exported JSON Schema:"));
      writeLine(ctx.io, "```json");
      writeLine(ctx.io, JSON.stringify(entry.jsonSchema, null, 2));
      writeLine(ctx.io, "```");
    }
  }

  if (selectedIds.length > 1) {
    writeLine(ctx.io, "");
    writeLine(
      ctx.io,
      pc.dim(
        "Tip: Run `olw schema <contract>` (e.g. `olw schema scene-index/v1`) or `olw schema --json` to inspect full exported JSON Schemas.",
      ),
    );
  }
}
