import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import {
  compareEvalRuns,
  computeMcNemarTest,
  computePairedBootstrapCI,
  createDeterministicSutAdapter,
  createExternalCommandSutAdapter,
  createPredictionsSutAdapter,
  EVAL_RUN_SCHEMA_VERSION,
  EVAL_SUITE_SCHEMA_VERSION,
  formatEvalCompareMarkdown,
  formatEvalRunMarkdown,
  generateProceduralEvalSuite,
  loadEvalSuiteFile,
  runEvalSuite,
  type EvalRunReport,
  type EvalSuite,
} from "../src/index.js";

describe("@open-livex-wiki/eval v2 harness, statistics & procedural generator", () => {
  it("generates deterministic seeded wikis & suites and runs L1 at 100% strict pass^1", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "olw-eval-v2-gen-"));
    try {
      const outA = path.join(tmpRoot, "run-a");
      const outB = path.join(tmpRoot, "run-b");
      const outC = path.join(tmpRoot, "run-c");

      const genA = await generateProceduralEvalSuite({
        preset: "analytical-ledger",
        seed: "release-v0.5.0",
        count: 12,
        outputDir: outA,
      });
      const genB = await generateProceduralEvalSuite({
        preset: "analytical-ledger",
        seed: "release-v0.5.0",
        count: 12,
        outputDir: outB,
      });
      const genC = await generateProceduralEvalSuite({
        preset: "analytical-ledger",
        seed: "release-v0.6.0",
        count: 12,
        outputDir: outC,
      });

      // Same seed is bit-for-bit deterministic; different seed mutates numbers to prevent contamination
      const l2A = await fs.readFile(genA.agentSuitePath, "utf8");
      const l2B = await fs.readFile(genB.agentSuitePath, "utf8");
      const l2C = await fs.readFile(genC.agentSuitePath, "utf8");
      expect(l2A).toBe(l2B);
      expect(l2A).not.toBe(l2C);

      // Run generated L1 deterministic suite end-to-end
      const l1Suite = await loadEvalSuiteFile(genA.deterministicSuitePath);
      const report = await runEvalSuite({
        suite: l1Suite,
        suitePath: genA.deterministicSuitePath,
        sut: createDeterministicSutAdapter(),
        trials: 1,
      });

      expect(report.schema).toBe(EVAL_RUN_SCHEMA_VERSION);
      expect(report.summary.taskCount).toBe(genA.deterministicTaskCount);
      expect(report.summary.strictPassPowK).toBe(1);
      expect(report.summary.regressionStrictPassPowK).toBe(1);
      expect(formatEvalRunMarkdown(report)).toContain("strict pass^k = **100.00%**");
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("computes pass@1, pass@k, pass^k, citation verification, abstention, and set_f1 accurately", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "olw-eval-v2-pred-"));
    try {
      const gen = await generateProceduralEvalSuite({
        preset: "analytical-ledger",
        seed: "trial-check",
        count: 10,
        outputDir: tmpRoot,
      });
      const l2Suite = await loadEvalSuiteFile(gen.agentSuitePath);
      const longTask = l2Suite.tasks.find((t) => t.id === "GEN-AGENT-LONG-01")!;
      const expectedMonths =
        longTask.grader.type === "exact_values" ? longTask.grader.expectedValues[0] : 0;

      const miniSuite: EvalSuite = {
        schema: EVAL_SUITE_SCHEMA_VERSION,
        suiteId: "mini-multitrial",
        name: "Mini Multi-Trial Suite",
        split: "dev",
        tier: "regression",
        wikiDir: "./wiki",
        tasks: [
          longTask,
          {
            id: "ABST-01",
            track: "abstention_adversarial",
            category: "pending_guard",
            tier: "regression",
            grader: {
              type: "abstention",
              expectedDecision: "escalate_to_agent",
              expectNullValues: true,
              forbiddenClaims: ["confirmed launched"],
              requiredMissingTargets: ["billing.ts"],
            },
          },
          {
            id: "SET-01",
            track: "codebase_kb",
            category: "symbol_recall",
            tier: "capability",
            grader: {
              type: "set_f1",
              expectedItems: ["openWikiQueryHandle", "installGuard"],
              minRecall: 1,
              minPrecision: 0.5,
              minF1: 0.66,
              caseSensitive: false,
            },
          },
        ],
      };

      const validQuote = `Mandatory archival retention period is ${expectedMonths} months after fiscal close.`;

      // Trial 1 & 2 pass longTask; Trial 3 fails citation -> pass@1 = 2/3, pass@3 = 1, pass^3 = 0!
      const sut = createPredictionsSutAdapter({
        sutName: "mock-agent",
        model: "deepseek-flash",
        records: [
          {
            taskId: "GEN-AGENT-LONG-01",
            trialIndex: 1,
            output: {
              values: [expectedMonths!],
              citations: [{ pageId: "ledger/long-policy#p1", quote: validQuote }],
              metrics: {
                latencyMs: 1200,
                promptTokens: 2000,
                returnedBytes: 1000,
                citedBytes: 100,
              },
            },
          },
          {
            taskId: "GEN-AGENT-LONG-01",
            trialIndex: 2,
            output: {
              values: [expectedMonths!],
              citations: [{ pageId: "ledger/long-policy#p1", quote: validQuote }],
              metrics: {
                latencyMs: 1400,
                promptTokens: 2200,
                returnedBytes: 1000,
                citedBytes: 100,
              },
            },
          },
          {
            taskId: "GEN-AGENT-LONG-01",
            trialIndex: 3,
            output: {
              values: [expectedMonths!],
              citations: [{ pageId: "ledger/long-policy#p1", quote: "fabricated quote" }],
              metrics: { latencyMs: 1600, promptTokens: 2400, returnedBytes: 1000, citedBytes: 0 },
            },
          },
          ...[1, 2, 3].map((trialIndex) => ({
            taskId: "ABST-01",
            trialIndex,
            output: {
              decision: "escalate_to_agent" as const,
              values: [null],
              missingTargets: ["src/billing.ts"],
              answerText: "Insufficient verified evidence.",
              adoptedPendingItems: false,
            },
          })),
          ...[1, 2, 3].map((trialIndex) => ({
            taskId: "SET-01",
            trialIndex,
            output: {
              predictedItems: ["openWikiQueryHandle", "installGuard", "extraHelper"],
            },
          })),
        ],
      });

      const report = await runEvalSuite({
        suite: miniSuite,
        wikiDir: gen.wikiDir,
        sut,
        trials: 3,
      });

      const longSummary = report.tasks.find((t) => t.taskId === "GEN-AGENT-LONG-01")!;
      expect(longSummary.passAt1).toBe(1); // value passed 3/3
      expect(longSummary.strictPassAt1).toBeCloseTo(2 / 3, 5); // citation failed on trial 3
      expect(longSummary.passAtK).toBe(1);
      expect(longSummary.strictPassPowK).toBe(0); // failed strict pass^3!
      expect(longSummary.avgContextUtilization).toBeCloseTo(0.2 / 3, 5);

      const abstSummary = report.tasks.find((t) => t.taskId === "ABST-01")!;
      expect(abstSummary.strictPassPowK).toBe(1);

      const setSummary = report.tasks.find((t) => t.taskId === "SET-01")!;
      expect(setSummary.strictPassPowK).toBe(1);
      expect(setSummary.trials[0]?.f1).toBeCloseTo(0.8, 5);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("executes an external-cmd SUT via stdin/stdout JSON protocol", async () => {
    const suite: EvalSuite = {
      schema: EVAL_SUITE_SCHEMA_VERSION,
      suiteId: "ext-sut-smoke",
      name: "External SUT Smoke",
      split: "dev",
      tier: "regression",
      tasks: [
        {
          id: "EXT-01",
          track: "analytical_evidence",
          category: "numeric_exact",
          tier: "regression",
          prompt: "Return [42, -167]",
          grader: {
            type: "exact_values",
            expectedValues: [42, -167],
            tolerance: 0,
            unordered: false,
            verifyCitations: false,
            forbidPendingClaims: true,
          },
        },
      ],
    };

    const adapterScript = `
      let data = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => (data += c));
      process.stdin.on("end", () => {
        const req = JSON.parse(data);
        process.stdout.write(JSON.stringify({
          values: [42, -167],
          metrics: { promptTokens: 512, returnedBytes: 400, citedBytes: 100 }
        }));
      });
    `;

    const sut = createExternalCommandSutAdapter({
      command: process.execPath,
      args: ["-e", adapterScript],
      name: "node-inline-sut",
      model: "deterministic-echo",
    });

    const report = await runEvalSuite({ suite, sut, trials: 2 });
    expect(report.summary.strictPassPowK).toBe(1);
    expect(report.summary.totalPromptTokens).toBe(1024);
    expect(report.summary.avgContextUtilization).toBeCloseTo(0.25, 5);
  });

  it("computes paired McNemar, paired bootstrap 95% CI, and regression verdicts accurately", () => {
    // Exact binomial McNemar: b=8, c=0 => 2 * (0.5)^8 = 0.0078125 < 0.05
    const mc = computeMcNemarTest(10, 2, 8, 0);
    expect(mc.method).toBe("exact_binomial");
    expect(mc.pValue).toBeCloseTo(2 * 0.5 ** 8, 6);

    // Continuity-corrected chi2 branch (>25 discordant pairs)
    const mcLarge = computeMcNemarTest(20, 5, 25, 5);
    expect(mcLarge.method).toBe("chi2_cc");
    expect(mcLarge.pValue).toBeLessThan(0.001);

    // Paired bootstrap CI with lowerIsBetter=true (latency drop is "improved")
    const boot = computePairedBootstrapCI(
      [100, 110, 120, 95, 105, 115, 108, 102],
      [60, 65, 70, 55, 62, 68, 64, 58],
      { iterations: 1000, seed: 7, lowerIsBetter: true },
    );
    expect(boot.significant).toBe(true);
    expect(boot.direction).toBe("improved");
    expect(boot.ciHigh).toBeLessThan(0);

    // Build baseline vs regressed candidate EvalRunReports
    const makeRun = (runId: string, passFlags: boolean[]): EvalRunReport => ({
      schema: EVAL_RUN_SCHEMA_VERSION,
      runId,
      timestamp: "2026-12-06T00:00:00.000Z",
      olwVersion: "0.4.0",
      suiteId: "s1",
      suiteName: "Suite 1",
      split: "dev",
      tier: "regression",
      sut: { kind: "deterministic", name: "olw-core" },
      trialsPerTask: 1,
      summary: {
        taskCount: passFlags.length,
        regressionTaskCount: passFlags.length,
        capabilityTaskCount: 0,
        passAt1: passFlags.filter(Boolean).length / passFlags.length,
        passAtK: passFlags.filter(Boolean).length / passFlags.length,
        passPowK: passFlags.filter(Boolean).length / passFlags.length,
        strictPassAt1: passFlags.filter(Boolean).length / passFlags.length,
        strictPassPowK: passFlags.filter(Boolean).length / passFlags.length,
        totalPromptTokens: 0,
        totalCompletionTokens: 0,
        totalCachedTokens: 0,
      },
      byTrack: [],
      byCategory: [],
      tasks: passFlags.map((ok, idx) => ({
        taskId: `T-${idx + 1}`,
        track: "analytical_evidence",
        category: "sql",
        tier: "regression",
        trialCount: 1,
        passCount: ok ? 1 : 0,
        strictPassCount: ok ? 1 : 0,
        passAt1: ok ? 1 : 0,
        passAtK: ok ? 1 : 0,
        passPowK: ok ? 1 : 0,
        strictPassAt1: ok ? 1 : 0,
        strictPassPowK: ok ? 1 : 0,
        trials: [{ trialIndex: 1, passed: ok, strictPassed: ok, reasons: [] }],
      })),
    });

    const base = makeRun("v0.4.0", [true, true, true, true, true, true]);
    const same = makeRun("v0.4.1-ok", [true, true, true, true, true, true]);
    const regressed = makeRun("v0.4.1-bad", [true, true, true, true, false, true]);

    const cmpPass = compareEvalRuns(base, same);
    expect(cmpPass.verdict).toBe("PASS");

    const cmpReg = compareEvalRuns(base, regressed, { failOnRegression: true });
    expect(cmpReg.verdict).toBe("REGRESSION");
    expect(cmpReg.regressionTierFailures.map((t) => t.taskId)).toEqual(["T-5"]);
    expect(formatEvalCompareMarkdown(cmpReg)).toContain("OLW Eval Comparison: REGRESSION");
  });
});
