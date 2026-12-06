import { describe, expect, it } from "vitest";
import {
  compareScaleBenchmarks,
  EVAL_SCALE_SCHEMA_VERSION,
  formatScaleBenchmarkMarkdown,
  formatScaleCompareMarkdown,
  parseScaleBenchmarkReport,
  runScaleBenchmark,
} from "../src/index.js";

describe("Track 5 scale & multilingual benchmark", () => {
  it("runs multilingual page tiers and graph reverse-traversal tier at 100% recall", async () => {
    const report = await runScaleBenchmark({
      pageCounts: [12, 40],
      sceneCount: 30,
      queryIterations: 4,
      seed: "unit-scale-seed",
    });

    const parsed = parseScaleBenchmarkReport(report);
    expect(parsed.schema).toBe(EVAL_SCALE_SCHEMA_VERSION);
    expect(parsed.allPassed).toBe(true);
    expect(parsed.pageTiers).toHaveLength(2);

    for (const tier of parsed.pageTiers) {
      expect(tier.passed).toBe(true);
      expect(tier.ftsMatchRecall).toBe(1);
      expect(tier.cjkLikeRecall).toBe(1);
      expect(tier.citationRecall).toBe(1);
      expect(tier.spoofRejected).toBe(true);
      expect(tier.sqliteSizeKb).toBeGreaterThan(0);
    }

    expect(parsed.graphTier).toBeDefined();
    expect(parsed.graphTier?.passed).toBe(true);
    expect(parsed.graphTier?.sceneCount).toBe(30);
    expect(parsed.graphTier?.relationsReverseRecall).toBe(1);
    expect(parsed.graphTier?.sqlRecursiveRecall).toBe(1);
    expect(parsed.graphTier?.expectedHubDependents).toBeGreaterThan(0);

    const md = formatScaleBenchmarkMarkdown(parsed);
    expect(md).toContain("Track 5 Scale & Multilingual Benchmark (PASS)");
    expect(md).toContain("BLOCKED");
    expect(md).toContain("WITH RECURSIVE");
  });

  it("detects recall regressions and latency warnings in compareScaleBenchmarks", async () => {
    const base = await runScaleBenchmark({
      pageCounts: [10],
      sceneCount: 20,
      queryIterations: 3,
      seed: "cmp-seed",
    });

    const slowerCand = {
      ...base,
      runId: "scale-slower",
      pageTiers: base.pageTiers.map((t) => ({
        ...t,
        coldSqlBuildMs: t.coldSqlBuildMs + 80,
      })),
    };
    const warnDiff = compareScaleBenchmarks(base, slowerCand, {
      maxLatencyRegressionRatio: 0.25,
      minLatencyDeltaMs: 15,
    });
    expect(warnDiff.verdict).toBe("WARN");
    expect(formatScaleCompareMarkdown(warnDiff)).toContain("WARN");

    const brokenCand = {
      ...base,
      runId: "scale-broken",
      allPassed: false,
      pageTiers: base.pageTiers.map((t) => ({
        ...t,
        cjkLikeRecall: 0.5,
        passed: false,
      })),
    };
    const regDiff = compareScaleBenchmarks(base, brokenCand);
    expect(regDiff.verdict).toBe("REGRESSION");
    expect(regDiff.recallFailures.length).toBe(1);
  });
});
