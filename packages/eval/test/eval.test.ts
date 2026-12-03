import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadWiki } from "@open-livex-wiki/core";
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
const DEMO_WIKI_DIR = path.join(REPO_ROOT, "examples", "demo-wiki");
const DEMO_DATASET_PATH = path.join(DEMO_WIKI_DIR, "eval", "routing-dataset.json");
const DEMO_PREDICTIONS_PATH = path.join(DEMO_WIKI_DIR, "eval", "routing-predictions.json");
const DEMO_TELEMETRY_PATH = path.join(DEMO_WIKI_DIR, "eval", "consumption-logs.json");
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
