import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { analyzeDiffImpact, loadWiki, validateWiki } from "@open-livex-wiki/core";
import { describe, expect, it } from "vitest";
import {
  analyzeConsumptionLogFile,
  analyzeConsumptionLogs,
  evaluateRouting,
  evaluateRoutingFiles,
  formatConsumptionSummaryMarkdown,
  formatRoutingReportMarkdown,
  parseConsumptionLogs,
  parseRoutingDataset,
  parseRoutingPredictions,
  ROUTING_DIMENSIONS,
  RouteDecisionSchema,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const STARTER_WIKI_DIR = path.join(REPO_ROOT, "templates", "wiki-starter");
const DEMO_WIKI_DIR = path.join(REPO_ROOT, "examples", "demo-wiki");
const DEMO_DATASET_PATH = path.join(DEMO_WIKI_DIR, "eval", "routing-dataset.json");
const DEMO_PREDICTIONS_PATH = path.join(DEMO_WIKI_DIR, "eval", "routing-predictions.json");
const DEMO_TELEMETRY_PATH = path.join(DEMO_WIKI_DIR, "eval", "consumption-logs.json");
const MOCK_REPOS_SCRIPT = path.join(DEMO_WIKI_DIR, "fixtures", "setup-mock-repos.mjs");

describe("@open-livex-wiki/eval schemas & parsers", () => {
  it("accepts both object wrapper and top-level array formats for dataset, predictions, and telemetry", () => {
    const sampleItem = {
      id: "T-1",
      query: "Check daily check-in flow",
      expected: {
        domains: ["demo-growth"],
        scenes: ["demo-growth/daily-check-in"],
        repos: ["demo-team/demo-app-server"],
        chains: ["mtop.example.checkin.do"],
      },
    };
    expect(parseRoutingDataset([sampleItem]).items).toHaveLength(1);
    expect(parseRoutingDataset({ version: 1, name: "bench", items: [sampleItem] }).name).toBe(
      "bench",
    );

    const samplePred = {
      id: "T-1",
      predicted: sampleItem.expected,
      toolCalls: 3,
      latencyMs: 900,
    };
    expect(parseRoutingPredictions([samplePred]).items).toHaveLength(1);
    expect(parseRoutingPredictions({ model: "test-model", items: [samplePred] }).model).toBe(
      "test-model",
    );

    const sampleLog = {
      taskId: "L-1",
      timestamp: "2026-01-15T00:00:00Z",
      queriedDomains: ["demo-growth"],
      selectedScenes: ["demo-growth/daily-check-in"],
      relevantScenes: ["demo-growth/daily-check-in"],
      adoptedScenes: ["demo-growth/daily-check-in"],
      wikiSupportedNeeds: 2,
      totalNeeds: 2,
    };
    expect(parseConsumptionLogs([sampleLog])).toHaveLength(1);
    expect(parseConsumptionLogs({ version: 1, entries: [sampleLog] })).toHaveLength(1);
  });
});

describe("@open-livex-wiki/eval routing evaluation harness", () => {
  it("computes 4D Precision/Recall/F1 and Normalized F1 coverage split on demo-wiki benchmark", async () => {
    const report = await evaluateRoutingFiles({
      wikiDir: DEMO_WIKI_DIR,
      datasetPath: DEMO_DATASET_PATH,
      predictionsPath: DEMO_PREDICTIONS_PATH,
    });

    expect(report.wikiName).toBe("demo-livex-wiki");
    expect(report.datasetName).toBe("demo-livex-wiki-routing-benchmark-v1");
    expect(report.model).toBe("demo-coding-agent-v1");
    expect(report.taskCount).toBe(8);
    expect(report.coveredTaskCount).toBe(5);
    expect(report.uncoveredTaskCount).toBe(3);
    expect(report.diagnostics.tasksMissingPredictions).toEqual([]);

    expect(report.diagnostics.uncoveredScenes.map((s) => s.sceneId)).toEqual([
      "demo-growth/invite-friends-task",
      "live-commerce/flash-coupon-drop",
      "live-interaction/lucky-draw-wheel",
    ]);

    for (const dim of ROUTING_DIMENSIONS) {
      const allDim = report.groups.all.dimensions[dim];
      const covDim = report.groups.fully_covered.dimensions[dim];
      const uncovDim = report.groups.partially_uncovered.dimensions[dim];

      expect(allDim.normalizedF1).toBe(1);
      expect(covDim.f1).toBe(1);
      expect(covDim.normalizedF1).toBeGreaterThan(1);
      expect(uncovDim.normalizedF1).toBeLessThan(1);
    }

    // Chain normalized F1 should highlight the sharpest contrast between covered and uncovered tasks
    expect(report.groups.fully_covered.dimensions.chain.normalizedF1).toBeGreaterThan(
      report.groups.partially_uncovered.dimensions.chain.normalizedF1,
    );

    // v0.2.0 All-Scenes Complete Recall & Escalation Calibration on demo-wiki benchmark
    expect(report.groups.all.allExpectedScenesHitCount).toBe(5);
    expect(report.groups.all.allExpectedScenesHitRate).toBe(0.625);
    expect(report.groups.fully_covered.allExpectedScenesHitRate).toBe(1);
    expect(report.groups.partially_uncovered.allExpectedScenesHitRate).toBe(0);
    expect(report.escalationCalibration).toEqual({
      evaluatedItems: 8,
      matchedDecisionCount: 8,
      accuracy: 1,
      falseFastPathCount: 0,
      unnecessaryEscalationCount: 0,
    });

    const markdown = formatRoutingReportMarkdown(report);
    expect(markdown).toContain("# Routing Evaluation Report");
    expect(markdown).toContain("## 1. Overall 4-Dimension Precision / Recall / F1");
    expect(markdown).toContain("## 2. Coverage Split Comparison");
    expect(markdown).toContain("### All-Scenes Complete Recall");
    expect(markdown).toContain("## 5. Escalation Calibration");
    expect(markdown).toContain("`live-interaction/lucky-draw-wheel`");
    expect(markdown).toContain("`demo-growth/invite-friends-task`");
  });

  it("handles missing predictions and classifies empty expected scenes as unscoped", async () => {
    const wiki = await loadWiki(DEMO_WIKI_DIR, { strict: true });
    const report = evaluateRouting({
      wiki,
      dataset: [
        {
          id: "EDGE-1",
          query: "Unmapped question",
          expected: { domains: [], scenes: [], repos: [], chains: [] },
        },
        {
          id: "EDGE-2",
          query: "Missing prediction task",
          expected: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in"],
            repos: ["demo-team/demo-app-server"],
            chains: ["mtop.example.checkin.do"],
          },
        },
      ],
      predictions: [],
    });

    expect(report.coveredTaskCount).toBe(1);
    expect(report.uncoveredTaskCount).toBe(0);
    expect(report.unscopedTaskCount).toBe(1);
    expect(report.tasks.find((t) => t.id === "EDGE-1")?.coverageGroup).toBe("unscoped");
    expect(report.tasks.find((t) => t.id === "EDGE-2")?.coverageGroup).toBe("fully_covered");
    expect(report.groups.partially_uncovered.taskCount).toBe(0);
    expect(report.diagnostics.tasksMissingPredictions).toEqual(["EDGE-1", "EDGE-2"]);
    expect(report.groups.all.dimensions.scene.f1).toBe(0);
    expect(report.groups.all.dimensions.scene.normalizedF1).toBe(0);
    expect(report.trajectorySummary).toBeUndefined();
    expect(report.diagnostics.missedScenes).toEqual([
      {
        sceneId: "demo-growth/daily-check-in",
        taskIds: ["EDGE-2"],
        count: 1,
        coveredInWiki: true,
      },
    ]);
  });

  it("isolates unscoped tasks from partially_uncovered metrics and reports trajectory violations", async () => {
    const wiki = await loadWiki(DEMO_WIKI_DIR, { strict: true });
    const report = evaluateRouting({
      wiki,
      dataset: [
        {
          id: "UNSCOPED-1",
          query: "General architecture question without scene GT",
          expected: { domains: [], scenes: [], repos: [], chains: [] },
        },
        {
          id: "COVERED-1",
          query: "Check daily check-in submit chain",
          expected: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in"],
            repos: ["demo-team/demo-app-server"],
            chains: ["mtop.example.checkin.do"],
          },
        },
        {
          id: "UNCOVERED-1",
          query: "Lucky wheel draws and check-in",
          expected: {
            domains: ["live-interaction", "demo-growth"],
            scenes: ["live-interaction/lucky-draw-wheel", "demo-growth/daily-check-in"],
            repos: ["demo-team/demo-app-server"],
            chains: ["mtop.example.checkin.do"],
          },
        },
      ],
      predictions: [
        {
          id: "UNSCOPED-1",
          predicted: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in"],
            repos: [],
            chains: [],
          },
          toolCalls: 2,
          latencyMs: 500,
          tokensUsed: 1200,
          verifiedLiveSources: false,
          adoptedPendingItems: false,
        },
        {
          id: "COVERED-1",
          predicted: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in"],
            repos: ["demo-team/demo-app-server"],
            chains: ["mtop.example.checkin.do"],
          },
          toolCalls: 4,
          latencyMs: 1100,
          tokensUsed: 2400,
          verifiedLiveSources: true,
          adoptedPendingItems: false,
        },
        {
          id: "UNCOVERED-1",
          predicted: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in"],
            repos: ["demo-team/demo-app-server"],
            chains: ["mtop.example.checkin.do"],
          },
          toolCalls: 6,
          latencyMs: 2000,
          tokensUsed: 3600,
          verifiedLiveSources: false,
          adoptedPendingItems: true,
        },
      ],
    });

    expect(report.coveredTaskCount).toBe(1);
    expect(report.uncoveredTaskCount).toBe(1);
    expect(report.unscopedTaskCount).toBe(1);

    // Unscoped task's false positive on `scene` must NOT distort `partially_uncovered` precision (1 TP, 0 FP => 1.0)
    expect(report.groups.partially_uncovered.taskCount).toBe(1);
    expect(report.groups.partially_uncovered.dimensions.scene.tp).toBe(1);
    expect(report.groups.partially_uncovered.dimensions.scene.fp).toBe(0);
    expect(report.groups.partially_uncovered.dimensions.scene.fn).toBe(1);
    expect(report.groups.partially_uncovered.dimensions.scene.precision).toBe(1);

    // Trajectory summary captures token/tool averages and safety violations
    expect(report.trajectorySummary).toEqual({
      tasksWithTrajectory: 3,
      avgToolCalls: 4,
      avgLatencyMs: 1200,
      avgTokensUsed: 2400,
      unverifiedSourceCount: 2,
      pendingAdoptionViolationCount: 1,
    });

    const markdown = formatRoutingReportMarkdown(report);
    expect(markdown).toContain("**1** unscoped");
    expect(markdown).toContain("## 4. Agent Execution Trajectory Summary");
    expect(markdown).toContain("| Avg Tokens Used | 2400 |");
    expect(markdown).toContain("| Unverified Live Sources (`verifiedLiveSources: false`) | 2 |");
    expect(markdown).toContain(
      "| Pending Confirmations Adoption Violations (`adoptedPendingItems: true`) | 1 |",
    );
  });
});

describe("@open-livex-wiki/eval consumption telemetry analyzer", () => {
  it("analyzes demo-wiki consumption logs and formats Markdown summary", async () => {
    const summary = await analyzeConsumptionLogFile(DEMO_TELEMETRY_PATH);

    expect(summary.totalTasks).toBe(4);
    expect(summary.totalSelectedScenes).toBe(10);
    expect(summary.totalRelevantScenes).toBe(8);
    expect(summary.totalAdoptedScenes).toBe(6);
    expect(summary.relevanceRate).toBe(0.8);
    expect(summary.adoptionRate).toBe(0.6);
    expect(summary.adoptionAmongRelevantRate).toBe(0.75);
    expect(summary.wikiSupportRate).toBe(0.75);
    expect(summary.totalMismatches).toBe(3);
    expect(summary.mismatchCounts).toEqual({
      stale_code: 1,
      missing_chain: 1,
      broken_anchor: 0,
      uncovered_scene: 1,
    });

    const markdown = formatConsumptionSummaryMarkdown(summary);
    expect(markdown).toContain("# Wiki Consumption Telemetry Report");
    expect(markdown).toContain("80.00%");
    expect(markdown).toContain("60.00%");
    expect(markdown).toContain("75.00%");
    expect(markdown).toContain("`demo-growth/daily-check-in`");
  });

  it("handles empty telemetry logs gracefully", () => {
    const summary = analyzeConsumptionLogs([]);
    expect(summary.totalTasks).toBe(0);
    expect(summary.relevanceRate).toBe(0);
    expect(summary.adoptionRate).toBe(0);
    expect(summary.wikiSupportRate).toBe(0);
  });

  it("[19] computes relevanceRate and adoptionRate via set intersection (disjoint selected=[A], relevant=[B] -> 0%, and zero-F1 Markdown agrees with JSON)", async () => {
    const disjointSummary = analyzeConsumptionLogs([
      {
        taskId: "DISJOINT-1",
        timestamp: "2026-12-01T00:00:00Z",
        queriedDomains: ["demo-growth"],
        selectedScenes: ["demo-growth/scene-a"],
        relevantScenes: ["demo-growth/scene-b"],
        adoptedScenes: ["demo-growth/scene-b"],
        wikiSupportedNeeds: 0,
        totalNeeds: 1,
        mismatches: [],
      },
    ]);

    expect(disjointSummary.totalSelectedScenes).toBe(1);
    expect(disjointSummary.totalRelevantScenes).toBe(0);
    expect(disjointSummary.totalAdoptedScenes).toBe(0);
    expect(disjointSummary.relevanceRate).toBe(0);
    expect(disjointSummary.adoptionRate).toBe(0);
    expect(disjointSummary.adoptionAmongRelevantRate).toBe(0);

    const disjointMd = formatConsumptionSummaryMarkdown(disjointSummary);
    expect(disjointMd).toContain("0.00%");
    expect(disjointMd).not.toContain("100.00%");

    // Partial overlap check: selected=[A, B], relevant=[B, C], adopted=[B, D] -> 50% relevance, 50% adoption, 100% adoptionAmongRelevant
    const overlapSummary = analyzeConsumptionLogs([
      {
        taskId: "OVERLAP-1",
        timestamp: "2026-12-01T00:05:00Z",
        queriedDomains: ["demo-growth"],
        selectedScenes: ["demo-growth/scene-a", "demo-growth/scene-b"],
        relevantScenes: ["demo-growth/scene-b", "demo-growth/scene-c"],
        adoptedScenes: ["demo-growth/scene-b", "demo-growth/scene-d"],
        wikiSupportedNeeds: 1,
        totalNeeds: 2,
        mismatches: [],
      },
    ]);
    expect(overlapSummary.totalSelectedScenes).toBe(2);
    expect(overlapSummary.totalRelevantScenes).toBe(1);
    expect(overlapSummary.totalAdoptedScenes).toBe(1);
    expect(overlapSummary.relevanceRate).toBe(0.5);
    expect(overlapSummary.adoptionRate).toBe(0.5);
    expect(overlapSummary.adoptionAmongRelevantRate).toBe(1);

    // Zero-F1 dimension Markdown consistency: when baseline `all` F1 is 0, Markdown shows `N/A (0.00)` instead of `(1.00)`
    const wiki = await loadWiki(DEMO_WIKI_DIR, { strict: true });
    const zeroF1Report = evaluateRouting({
      wiki,
      dataset: [
        {
          id: "Z-1",
          query: "Check daily check-in",
          expected: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in"],
            repos: ["demo-team/demo-app-server"],
            chains: ["mtop.example.checkin.do"],
          },
        },
      ],
      predictions: [
        {
          id: "Z-1",
          predicted: {
            domains: ["demo-growth"],
            scenes: [],
            repos: [],
            chains: [],
          },
        },
      ],
    });
    expect(zeroF1Report.groups.all.dimensions.domain.normalizedF1).toBe(1);
    expect(zeroF1Report.groups.all.dimensions.scene.normalizedF1).toBe(0);
    const zeroF1Md = formatRoutingReportMarkdown(zeroF1Report);
    expect(zeroF1Md).toContain("| Domain (业务域) | 100.0% (1.00) |");
    expect(zeroF1Md).toContain("| Scene (场景) | 0.0% N/A (0.00) | 0.0% | N/A (0.00) |");
  });
});

describe("templates/wiki-starter integrity", () => {
  it("passes strict loadWiki and validateWiki with zero errors and zero warnings", async () => {
    const wiki = await loadWiki(STARTER_WIKI_DIR, { strict: true });
    const validation = await validateWiki(wiki, { strict: true });

    expect(validation.valid).toBe(true);
    expect(validation.errorCount).toBe(0);
    expect(validation.warningCount).toBe(0);
    expect(validation.domainCount).toBe(2);
    expect(validation.sceneCount).toBe(1);
    expect(validation.infrastructureCount).toBe(1);
  });

  it("includes all 4 starter skills and 3 GitHub Actions workflows", async () => {
    const expectedFiles = [
      "AGENTS.md",
      "MAINTENANCE.md",
      "wiki.config.yaml",
      "CODEOWNERS",
      ".agents/skills/wiki-consume/SKILL.md",
      ".agents/skills/wiki-bootstrap/SKILL.md",
      ".agents/skills/wiki-incremental-update/SKILL.md",
      ".agents/skills/wiki-full-review/SKILL.md",
      ".github/workflows/wiki-ci.yml",
      ".github/workflows/wiki-daily-sync.yml",
      ".github/workflows/wiki-weekly-review.yml",
    ];

    for (const rel of expectedFiles) {
      const abs = path.join(STARTER_WIKI_DIR, ...rel.split("/"));
      const content = await fs.readFile(abs, "utf8");
      expect(content.trim().length).toBeGreaterThan(20);
      if (rel.endsWith("SKILL.md")) {
        expect(content).toMatch(/^---\r?\nname:\s+\S+/);
        expect(content).toMatch(/description:\s+.+/);
      }
    }
  });
});

describe("examples/demo-wiki end-to-end validation & deterministic git fixture", () => {
  it("passes strict validation, live anchor verification, and real pinned-SHA diff-impact detection", async () => {
    const wiki = await loadWiki(DEMO_WIKI_DIR, { strict: true });
    const baseValidation = await validateWiki(wiki, { strict: true });

    expect(baseValidation.valid).toBe(true);
    expect(baseValidation.errorCount).toBe(0);
    expect(baseValidation.warningCount).toBe(0);
    expect(baseValidation.domainCount).toBe(3);
    expect(baseValidation.sceneCount).toBe(4);
    expect(baseValidation.infrastructureCount).toBe(2);

    const configSdk = wiki.scenes.get("business-infrastructure/demo-config-sdk");
    expect(configSdk?.details.map((d) => d.name)).toEqual(["getData", "initBiz"]);

    const checkin = wiki.scenes.get("demo-growth/daily-check-in");
    expect(checkin?.chains.map((c) => c.id)).toEqual([
      "mtop.example.checkin.init",
      "mtop.example.checkin.do",
    ]);

    const tmpReposDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-eval-demo-repos-"));
    try {
      const fixtureMod = (await import(pathToFileURL(MOCK_REPOS_SCRIPT).href)) as {
        setupMockRepos: (dir: string) => {
          repos: Record<string, { baseCommitId: string; headCommitId: string }>;
        };
      };
      const fixtureInfo = fixtureMod.setupMockRepos(tmpReposDir);

      // Verify Commit 1 SHAs match pinned SHAs in demo-wiki
      expect(checkin?.frontmatter.repositories[0]?.commitId).toBe(
        fixtureInfo.repos["demo-team/demo-app-server"]?.baseCommitId,
      );

      // Strict validation WITH live anchor verification must pass cleanly
      const anchorValidation = await validateWiki(DEMO_WIKI_DIR, {
        strict: true,
        checkAnchors: true,
        reposDir: tmpReposDir,
      });
      expect(anchorValidation.valid).toBe(true);
      expect(anchorValidation.errorCount).toBe(0);
      expect(anchorValidation.warningCount).toBe(0);

      // Real pinned-SHA -> HEAD diff-impact must detect direct + 1-hop dependent impact
      const impact = await analyzeDiffImpact(DEMO_WIKI_DIR, { reposDir: tmpReposDir });
      expect(impact.hasUnreachableSources).toBe(false);
      expect(impact.brokenAnchors).toEqual([]);

      const impactByScene = new Map(impact.impactedScenes.map((s) => [s.sceneId, s.impactType]));
      expect(impactByScene.get("demo-growth/daily-check-in")).toBe("direct");
      expect(impactByScene.get("demo-growth/points-mall-exchange")).toBe("dependent");
      expect(impactByScene.get("demo-growth/retention-cost-audit")).toBe("dependent");
      expect(impactByScene.get("live-interaction/red-packet-rain")).toBe("dependent");
      expect(impact.summary.directImpactedCount).toBe(1);
      expect(impact.summary.dependentImpactedCount).toBe(3);
    } finally {
      await fs.rm(tmpReposDir, { recursive: true, force: true });
    }
  });
});

interface CodeownersRule {
  pattern: string;
  owners: string[];
  regex: RegExp;
}

function compileCodeownersPattern(pattern: string): RegExp {
  const normalized = pattern.startsWith("/") ? pattern.slice(1) : pattern;
  let body = "";
  let i = 0;
  while (i < normalized.length) {
    if (normalized[i] === "*" && normalized[i + 1] === "*") {
      if (normalized[i + 2] === "/") {
        body += "(?:.*/)?";
        i += 3;
      } else {
        body += ".*";
        i += 2;
      }
      continue;
    }
    const ch = normalized[i] as string;
    if (ch === "*") {
      body += "[^/]+";
    } else if (ch === "?") {
      body += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      body += `\\${ch}`;
    } else {
      body += ch;
    }
    i += 1;
  }
  if (normalized.endsWith("/")) {
    return new RegExp(`^${body}.+$`);
  }
  return new RegExp(`^${body}$`);
}

function parseCodeowners(content: string): CodeownersRule[] {
  const rules: CodeownersRule[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\s+/);
    const pattern = parts[0];
    const owners = parts.slice(1);
    if (pattern && owners.length > 0) {
      rules.push({ pattern, owners, regex: compileCodeownersPattern(pattern) });
    }
  }
  return rules;
}

function findMatchingCodeowners(rules: CodeownersRule[], relPosixPath: string): CodeownersRule[] {
  return rules.filter((r) => r.regex.test(relPosixPath));
}

describe("CODEOWNERS & GitHub Actions workflow governance checks", () => {
  for (const [label, wikiDir] of [
    ["templates/wiki-starter", STARTER_WIKI_DIR],
    ["examples/demo-wiki", DEMO_WIKI_DIR],
  ] as const) {
    it(`covers every governance file, domain index.md, and scene index.md in ${label}`, async () => {
      const codeownersRaw = await fs.readFile(path.join(wikiDir, "CODEOWNERS"), "utf8");
      const rules = parseCodeowners(codeownersRaw);
      expect(rules.length).toBeGreaterThanOrEqual(8);

      const wiki = await loadWiki(wikiDir, { strict: true });

      const requiredPaths: string[] = [
        "AGENTS.md",
        "MAINTENANCE.md",
        "wiki.config.yaml",
        "CODEOWNERS",
        ".agents/skills/wiki-consume/SKILL.md",
        ".github/workflows/wiki-ci.yml",
      ];

      for (const domain of wiki.domains.values()) {
        requiredPaths.push(domain.relativePath);
      }
      for (const scene of wiki.scenes.values()) {
        requiredPaths.push(scene.relativePath);
        for (const detail of scene.details) {
          if (scene.domainId === "business-infrastructure") {
            requiredPaths.push(detail.relativePath);
          }
        }
      }

      for (const relPath of requiredPaths) {
        const matches = findMatchingCodeowners(rules, relPath);
        expect(
          matches.length,
          `Expected CODEOWNERS in ${label} to cover "${relPath}"`,
        ).toBeGreaterThan(0);
      }

      // Specifically verify scene-level index.md is matched by `/domains/*/*/index.md` (not only domain-level rule)
      const sceneRule = rules.find((r) => r.pattern === "/domains/*/*/index.md");
      expect(sceneRule).toBeDefined();
      for (const scene of wiki.scenes.values()) {
        expect(sceneRule?.regex.test(scene.relativePath)).toBe(true);
      }
    });
  }

  it("enforces least-privilege split in wiki-ci.yml and real checkout in wiki-daily-sync.yml", async () => {
    const ciYaml = await fs.readFile(
      path.join(STARTER_WIKI_DIR, ".github", "workflows", "wiki-ci.yml"),
      "utf8",
    );
    expect(ciYaml).toMatch(/^permissions:\r?\n\s+contents:\s+read/m);
    expect(ciYaml).toContain("validate-and-gate:");
    expect(ciYaml).toContain("outputs:");
    expect(ciYaml).toMatch(/decision:\s*\$\{\{\s*steps\.gate\.outputs\.decision\s*\}\}/);
    expect(ciYaml).toContain("auto-merge:");
    expect(ciYaml).toContain(
      "if: github.event_name == 'pull_request' && needs.validate-and-gate.outputs.decision == 'auto_merge'",
    );
    expect(ciYaml).toContain("pull-requests: write");

    const dailySyncYaml = await fs.readFile(
      path.join(STARTER_WIKI_DIR, ".github", "workflows", "wiki-daily-sync.yml"),
      "utf8",
    );
    expect(dailySyncYaml).toContain("node --input-type=module -e");
    expect(dailySyncYaml).toContain("wiki.config.yaml");
    expect(dailySyncYaml).toContain("SOURCE_REPO_TOKEN");
    expect(dailySyncYaml).toContain("SOURCE_REPO_ALLOWED_HOSTS");
    expect(dailySyncYaml).toContain("protocol.file.allow=never");
    expect(dailySyncYaml).toContain("protocol.ext.allow=never");
    expect(dailySyncYaml).toContain("npx --yes open-livex-wiki diff-impact");
    expect(dailySyncYaml).toContain(
      "directImpactedCount > 0 || brokenAnchorCount > 0 || unreachableRepoCount > 0",
    );
    expect(dailySyncYaml).toContain("[Wiki Sync]");
  });

  it("[HIGH-2 & HIGH-3] scopes SOURCE_REPO_TOKEN strictly to allowlisted HTTPS hosts and blocks gitUrl/branch option injection", async () => {
    const dailySyncYaml = await fs.readFile(
      path.join(STARTER_WIKI_DIR, ".github", "workflows", "wiki-daily-sync.yml"),
      "utf8",
    );
    const scriptMatch = /node --input-type=module -e '\r?\n([\s\S]*?)\r?\n\s*'/.exec(dailySyncYaml);
    expect(scriptMatch?.[1]).toBeTruthy();
    const checkoutScript = (scriptMatch?.[1] ?? "")
      .split(/\r?\n/)
      .map((line) => line.replace(/^ {12}/, ""))
      .join("\n");

    const tmpSyncDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-daily-sync-sec-"));
    try {
      const logFile = path.join(tmpSyncDir, "git-calls.jsonl");
      const preloadMjs = path.join(tmpSyncDir, "preload-git-spy.mjs");
      await fs.writeFile(
        preloadMjs,
        [
          'import childProcess from "node:child_process";',
          'import fs from "node:fs";',
          'import { syncBuiltinESMExports } from "node:module";',
          "childProcess.execFileSync = function spyExecFileSync(file, args, options) {",
          "  const env = options?.env ?? {};",
          "  const record = {",
          "    file,",
          "    argv: Array.isArray(args) ? args : [],",
          "    hasTokenEnv: Boolean(env.SOURCE_REPO_TOKEN),",
          "    gitConfigCount: env.GIT_CONFIG_COUNT ?? null,",
          "    gitConfigKey0: env.GIT_CONFIG_KEY_0 ?? null,",
          "    gitConfigValue0: env.GIT_CONFIG_VALUE_0 ?? null,",
          "  };",
          "  fs.appendFileSync(process.env.FAKE_GIT_LOG, JSON.stringify(record) + '\\n');",
          "  return Buffer.alloc(0);",
          "};",
          "syncBuiltinESMExports();",
        ].join("\n"),
        "utf8",
      );

      const workWikiDir = path.join(tmpSyncDir, "wiki");
      await fs.mkdir(path.join(workWikiDir, "domains"), { recursive: true });
      await fs.writeFile(
        path.join(workWikiDir, "wiki.config.yaml"),
        [
          "version: 1",
          "name: sync-sec-test",
          "repositories:",
          "  - repo: acme/allowed-repo",
          "    gitUrl: https://github.com/acme/allowed-repo.git",
          "    branch: main",
          "  - repo: evil/exfil-repo",
          "    gitUrl: https://evil-attacker.example.com/steal/token.git",
          "    branch: main",
          "  - repo: evil/opt-inject-url",
          "    gitUrl: --upload-pack=touch-pwn",
          "  - repo: evil/ext-protocol",
          "    gitUrl: ext::sh -c touch-pwn",
          "  - repo: evil/file-protocol",
          "    gitUrl: file:///etc/passwd",
          "  - repo: evil/opt-inject-branch",
          "    gitUrl: https://github.com/acme/ok-url.git",
          "    branch: --upload-pack=touch-pwn",
        ].join("\n"),
        "utf8",
      );

      const { execFile: execFileCb } = await import("node:child_process");
      const { pathToFileURL } = await import("node:url");
      const { promisify } = await import("node:util");
      const execFileAsync = promisify(execFileCb);

      const secretToken = "ghp_SUPER_SECRET_PAT_999";
      await execFileAsync(
        process.execPath,
        ["--import", pathToFileURL(preloadMjs).href, "--input-type=module", "-e", checkoutScript],
        {
          cwd: workWikiDir,
          env: {
            ...process.env,
            FAKE_GIT_LOG: logFile,
            REPOS_DIR: ".repos",
            SOURCE_REPO_TOKEN: secretToken,
            GITHUB_SERVER_URL: "https://github.com",
          },
        },
      );

      const rawLogs = (await fs.readFile(logFile, "utf8")).trim().split(/\r?\n/).filter(Boolean);
      const calls = rawLogs.map(
        (l) =>
          JSON.parse(l) as {
            file: string;
            argv: string[];
            hasTokenEnv: boolean;
            gitConfigCount: string | null;
            gitConfigKey0: string | null;
            gitConfigValue0: string | null;
          },
      );

      // Only the 2 valid HTTPS repos (`acme/allowed-repo` and `evil/exfil-repo`) may invoke git;
      // all 4 option-injection / protocol-smuggling entries must be blocked BEFORE spawning git!
      expect(calls.length).toBe(2);

      const expectedBase64 = Buffer.from(`x-access-token:${secretToken}`, "utf8").toString(
        "base64",
      );

      // 1. Allowlisted github.com repo gets scoped GIT_CONFIG_KEY_0 / GIT_CONFIG_VALUE_0 in env,
      //    ZERO extraheader/token/base64 in CLI argv, ZERO raw SOURCE_REPO_TOKEN in env, and `--` before positional args!
      const allowedCall = calls[0]!;
      expect(allowedCall.hasTokenEnv).toBe(false);
      expect(allowedCall.gitConfigCount).toBe("1");
      expect(allowedCall.gitConfigKey0).toBe("http.https://github.com/.extraheader");
      expect(allowedCall.gitConfigValue0).toBe(`AUTHORIZATION: basic ${expectedBase64}`);
      expect(allowedCall.argv.some((a) => a.includes("extraheader"))).toBe(false);
      expect(allowedCall.argv.join(" ")).not.toContain(expectedBase64);
      expect(allowedCall.argv.join(" ")).not.toContain(secretToken);
      const ddIdx1 = allowedCall.argv.indexOf("--");
      expect(ddIdx1).toBeGreaterThan(0);
      expect(allowedCall.argv[ddIdx1 + 1]).toBe("https://github.com/acme/allowed-repo.git");

      // 2. Non-allowlisted HTTPS host (`evil-attacker.example.com`) NEVER receives GIT_CONFIG_* or token anywhere!
      const evilHostCall = calls[1]!;
      expect(evilHostCall.hasTokenEnv).toBe(false);
      expect(evilHostCall.gitConfigCount).toBeNull();
      expect(evilHostCall.gitConfigKey0).toBeNull();
      expect(evilHostCall.gitConfigValue0).toBeNull();
      expect(evilHostCall.argv.some((a) => a.includes("extraheader"))).toBe(false);
      expect(evilHostCall.argv.join(" ")).not.toContain(expectedBase64);
      expect(evilHostCall.argv.join(" ")).not.toContain(secretToken);
    } finally {
      await fs.rm(tmpSyncDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("[LOW-2] rejects duplicate dataset task IDs and duplicate prediction IDs in evaluateRouting", async () => {
    const wiki = await loadWiki(DEMO_WIKI_DIR, { strict: true });
    const dupDatasetItem = {
      id: "dup-1",
      query: "签到",
      expected: {
        domains: ["demo-growth"],
        scenes: ["demo-growth/daily-check-in"],
        repos: [],
        chains: [],
      },
    };
    const validPred = {
      id: "dup-1",
      predicted: {
        domains: ["demo-growth"],
        scenes: ["demo-growth/daily-check-in"],
        repos: [],
        chains: [],
      },
    };

    expect(() =>
      evaluateRouting({
        wiki,
        dataset: [dupDatasetItem, dupDatasetItem],
        predictions: [validPred],
      }),
    ).toThrow(/Duplicate task ID "dup-1"/);

    expect(() =>
      evaluateRouting({
        wiki,
        dataset: [dupDatasetItem],
        predictions: [validPred, validPred],
      }),
    ).toThrow(/Duplicate prediction ID "dup-1"/);
  });
});

describe("@open-livex-wiki/eval v0.2.0 completeness & escalation calibration", () => {
  it("parses optional expectedDecision and decision via RouteDecisionSchema", () => {
    expect(RouteDecisionSchema.parse("fast_path")).toBe("fast_path");
    expect(RouteDecisionSchema.parse("escalate_to_agent")).toBe("escalate_to_agent");
    expect(() => RouteDecisionSchema.parse("unknown_path")).toThrow();

    const parsedDataset = parseRoutingDataset([
      {
        id: "DEC-1",
        query: "Audit check-in and points mall",
        expected: {
          domains: ["demo-growth"],
          scenes: ["demo-growth/daily-check-in", "demo-growth/points-mall-exchange"],
          repos: [],
          chains: [],
        },
        expectedDecision: "fast_path",
      },
    ]);
    expect(parsedDataset.items[0]?.expectedDecision).toBe("fast_path");

    const parsedPredictions = parseRoutingPredictions([
      {
        id: "DEC-1",
        predicted: {
          domains: ["demo-growth"],
          scenes: ["demo-growth/daily-check-in", "demo-growth/points-mall-exchange"],
          repos: [],
          chains: [],
        },
        decision: "escalate_to_agent",
      },
    ]);
    expect(parsedPredictions.items[0]?.decision).toBe("escalate_to_agent");
  });

  it("computes allExpectedScenesHitCount/Rate and escalationCalibration in JSON and Markdown", async () => {
    const wiki = await loadWiki(DEMO_WIKI_DIR, { strict: true });

    // Without expectedDecision, escalationCalibration must remain undefined and omitted from Markdown
    const baselineReport = evaluateRouting({
      wiki,
      dataset: [
        {
          id: "BASE-1",
          query: "Check daily check-in",
          expected: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in"],
            repos: [],
            chains: [],
          },
        },
      ],
      predictions: [
        {
          id: "BASE-1",
          predicted: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in"],
            repos: [],
            chains: [],
          },
        },
      ],
    });
    expect(baselineReport.escalationCalibration).toBeUndefined();
    expect(baselineReport.groups.all.allExpectedScenesHitCount).toBe(1);
    expect(baselineReport.groups.all.allExpectedScenesHitRate).toBe(1);
    const baselineMd = formatRoutingReportMarkdown(baselineReport);
    expect(baselineMd).toContain("### All-Scenes Complete Recall");
    expect(baselineMd).not.toContain("Escalation Calibration");

    // Multi-scene audit completeness + escalation calibration across all coverage groups
    const report = evaluateRouting({
      wiki,
      dataset: [
        {
          // Covered: 2 expected scenes, predicts both (+1 extra) => complete hit; fast_path matched
          id: "AUDIT-1",
          query: "Compare daily check-in and points mall exchange",
          expected: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in", "demo-growth/points-mall-exchange"],
            repos: [],
            chains: [],
          },
          expectedDecision: "fast_path",
        },
        {
          // Covered: 2 expected scenes, predicts only 1 of 2 => incomplete audit; unnecessary escalation
          id: "AUDIT-2",
          query: "Audit check-in and red packet rain",
          expected: {
            domains: ["demo-growth", "live-interaction"],
            scenes: ["demo-growth/daily-check-in", "live-interaction/red-packet-rain"],
            repos: [],
            chains: [],
          },
          expectedDecision: "fast_path",
        },
        {
          // Partially uncovered: 2 expected scenes, predicts only covered 1 => incomplete; FALSE fast_path!
          id: "AUDIT-3",
          query: "Audit check-in and missing lucky wheel",
          expected: {
            domains: ["demo-growth", "live-interaction"],
            scenes: ["demo-growth/daily-check-in", "live-interaction/lucky-draw-wheel"],
            repos: [],
            chains: [],
          },
          expectedDecision: "escalate_to_agent",
        },
        {
          // Partially uncovered: 2 expected scenes, agent escalated and retrieved both => complete hit; matched escalate_to_agent
          id: "AUDIT-4",
          query: "Audit points mall and missing invite task",
          expected: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/points-mall-exchange", "demo-growth/invite-friends-task"],
            repos: [],
            chains: [],
          },
          expectedDecision: "escalate_to_agent",
        },
        {
          // Unscoped: empty expected scenes (excluded from all-scenes denominator), expectedDecision present but prediction omits decision
          id: "AUDIT-5",
          query: "General visual figure audit with missing decision",
          expected: { domains: [], scenes: [], repos: [], chains: [] },
          expectedDecision: "escalate_to_agent",
        },
      ],
      predictions: [
        {
          id: "AUDIT-1",
          predicted: {
            domains: ["demo-growth"],
            scenes: [
              "demo-growth/daily-check-in",
              "demo-growth/points-mall-exchange",
              "business-infrastructure/demo-config-sdk",
            ],
            repos: [],
            chains: [],
          },
          decision: "fast_path",
          toolCalls: 2,
        },
        {
          id: "AUDIT-2",
          predicted: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in"],
            repos: [],
            chains: [],
          },
          decision: "escalate_to_agent",
          toolCalls: 4,
        },
        {
          id: "AUDIT-3",
          predicted: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/daily-check-in"],
            repos: [],
            chains: [],
          },
          decision: "fast_path",
          toolCalls: 2,
        },
        {
          id: "AUDIT-4",
          predicted: {
            domains: ["demo-growth"],
            scenes: ["demo-growth/points-mall-exchange", "demo-growth/invite-friends-task"],
            repos: [],
            chains: [],
          },
          decision: "escalate_to_agent",
          toolCalls: 6,
        },
        {
          id: "AUDIT-5",
          predicted: { domains: [], scenes: [], repos: [], chains: [] },
        },
      ],
    });

    // All-Scenes Complete Recall:
    // - fully_covered: AUDIT-1 hit, AUDIT-2 missed 1 of 2 => 1 / 2 = 0.5
    expect(report.groups.fully_covered.allExpectedScenesHitCount).toBe(1);
    expect(report.groups.fully_covered.allExpectedScenesHitRate).toBe(0.5);
    // - partially_uncovered: AUDIT-3 missed 1 of 2, AUDIT-4 hit both => 1 / 2 = 0.5
    expect(report.groups.partially_uncovered.allExpectedScenesHitCount).toBe(1);
    expect(report.groups.partially_uncovered.allExpectedScenesHitRate).toBe(0.5);
    // - all: 2 hits out of 4 tasks with expected.scenes.length > 0 (AUDIT-5 unscoped excluded) => 0.5
    expect(report.groups.all.allExpectedScenesHitCount).toBe(2);
    expect(report.groups.all.allExpectedScenesHitRate).toBe(0.5);

    // Escalation Calibration:
    // 5 evaluated items: AUDIT-1 (match), AUDIT-2 (unnecessary escalation), AUDIT-3 (false fast_path),
    // AUDIT-4 (match), AUDIT-5 (missing decision -> unmatched)
    expect(report.escalationCalibration).toEqual({
      evaluatedItems: 5,
      matchedDecisionCount: 2,
      accuracy: 0.4,
      falseFastPathCount: 1,
      unnecessaryEscalationCount: 1,
    });

    const markdown = formatRoutingReportMarkdown(report);
    expect(markdown).toContain("### All-Scenes Complete Recall");
    expect(markdown).toContain("| All Tasks | 2 / 4 | 50.0% |");
    expect(markdown).toContain("| GT Fully Covered | 1 / 2 | 50.0% |");
    expect(markdown).toContain("| GT Partially Uncovered | 1 / 2 | 50.0% |");
    expect(markdown).toContain("## 4. Agent Execution Trajectory Summary");
    expect(markdown).toContain("## 5. Escalation Calibration");
    expect(markdown).toContain("| Evaluated Items | 5 |");
    expect(markdown).toContain("| Matched Decisions | 2 / 5 (40.0%) |");
    expect(markdown).toContain(
      "| False Fast-Path Count (`expected: escalate_to_agent`, `actual: fast_path`) | 1 |",
    );
    expect(markdown).toContain(
      "| Unnecessary Escalation Count (`expected: fast_path`, `actual: escalate_to_agent`) | 1 |",
    );
  });
});
