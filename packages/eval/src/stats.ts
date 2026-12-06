import type { EvalRunReport, EvalTaskSummary } from "./suite-schemas.js";

export interface McNemarResult {
  bothPass: number;
  bothFail: number;
  candidateOnlyPass: number;
  baselineOnlyPass: number;
  discordantTotal: number;
  pValue: number;
  method: "exact_binomial" | "chi2_cc" | "degenerate";
}

export interface PairedBootstrapResult {
  sampleSize: number;
  baselineMean: number;
  candidateMean: number;
  deltaMean: number;
  ciLow: number;
  ciHigh: number;
  significant: boolean;
  direction: "improved" | "regressed" | "neutral";
}

export interface CompareEvalRunsOptions {
  alpha?: number;
  epsilon?: number;
  bootstrapIterations?: number;
  bootstrapSeed?: number;
  failOnRegression?: boolean;
}

export interface EvalTaskDelta {
  taskId: string;
  track: string;
  category: string;
  tier: "regression" | "capability";
  baselineStrictPassPowK: number;
  candidateStrictPassPowK: number;
  deltaStrictPassPowK: number;
  baselineStrictPassAt1: number;
  candidateStrictPassAt1: number;
  baselineLatencyMs?: number;
  candidateLatencyMs?: number;
}

export interface EvalComparisonReport {
  baselineRunId: string;
  candidateRunId: string;
  baselineSuiteId: string;
  candidateSuiteId: string;
  baselineSut: string;
  candidateSut: string;
  pairedTaskCount: number;
  unmatchedBaselineTaskIds: string[];
  unmatchedCandidateTaskIds: string[];
  strictPassPowK: PairedBootstrapResult;
  strictPassAt1: PairedBootstrapResult;
  mcnemarStrictPowK: McNemarResult;
  latencyMs?: PairedBootstrapResult;
  promptTokens?: PairedBootstrapResult;
  contextUtilization?: PairedBootstrapResult;
  regressedTasks: EvalTaskDelta[];
  improvedTasks: EvalTaskDelta[];
  regressionTierFailures: EvalTaskDelta[];
  verdict: "PASS" | "IMPROVED" | "REGRESSION";
  verdictReasons: string[];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Abramowitz & Stegun 7.1.26 approximation for erfc(x) (max error < 1.5e-7).
 */
function erfcApprox(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const poly =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? poly : 2 - poly;
}

function logFactorial(n: number): number {
  let acc = 0;
  for (let i = 2; i <= n; i++) {
    acc += Math.log(i);
  }
  return acc;
}

function binomialTailTwoSided(k: number, n: number): number {
  const minK = Math.min(k, n - k);
  const logN = logFactorial(n);
  const lnHalf = Math.log(0.5);
  let tail = 0;
  for (let i = 0; i <= minK; i++) {
    const logProb = logN - logFactorial(i) - logFactorial(n - i) + n * lnHalf;
    tail += Math.exp(logProb);
  }
  return Math.min(1, 2 * tail);
}

/**
 * Paired McNemar test over binary task outcomes:
 * - `candidateOnlyPass`: baseline failed, candidate passed
 * - `baselineOnlyPass`: baseline passed, candidate failed
 */
export function computeMcNemarTest(
  bothPass: number,
  bothFail: number,
  candidateOnlyPass: number,
  baselineOnlyPass: number,
): McNemarResult {
  const discordant = candidateOnlyPass + baselineOnlyPass;
  if (discordant === 0) {
    return {
      bothPass,
      bothFail,
      candidateOnlyPass,
      baselineOnlyPass,
      discordantTotal: 0,
      pValue: 1,
      method: "degenerate",
    };
  }
  if (discordant <= 25) {
    return {
      bothPass,
      bothFail,
      candidateOnlyPass,
      baselineOnlyPass,
      discordantTotal: discordant,
      pValue: binomialTailTwoSided(Math.min(candidateOnlyPass, baselineOnlyPass), discordant),
      method: "exact_binomial",
    };
  }
  const diff = Math.abs(candidateOnlyPass - baselineOnlyPass) - 1;
  const chi2 = diff <= 0 ? 0 : (diff * diff) / discordant;
  // For df=1, P(Chi2 >= x) = erfc(sqrt(x / 2))
  const pValue = Math.min(1, Math.max(0, erfcApprox(Math.sqrt(chi2 / 2))));
  return {
    bothPass,
    bothFail,
    candidateOnlyPass,
    baselineOnlyPass,
    discordantTotal: discordant,
    pValue,
    method: "chi2_cc",
  };
}

export function computePercentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const clamped = Math.min(1, Math.max(0, p));
  const idx = (sorted.length - 1) * clamped;
  const lower = Math.floor(idx);
  const upper = Math.ceil(idx);
  if (lower === upper) return sorted[lower];
  const weight = idx - lower;
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
}

/**
 * Deterministic paired bootstrap 95% confidence interval for `candidate - baseline`.
 * Set `lowerIsBetter = true` for latency/token metrics so `direction` reflects improvement.
 */
export function computePairedBootstrapCI(
  baselineValues: readonly number[],
  candidateValues: readonly number[],
  options: {
    iterations?: number;
    seed?: number;
    lowerIsBetter?: boolean;
  } = {},
): PairedBootstrapResult {
  const n = Math.min(baselineValues.length, candidateValues.length);
  if (n === 0) {
    return {
      sampleSize: 0,
      baselineMean: 0,
      candidateMean: 0,
      deltaMean: 0,
      ciLow: 0,
      ciHigh: 0,
      significant: false,
      direction: "neutral",
    };
  }

  let baseSum = 0;
  let candSum = 0;
  const deltas: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = baselineValues[i]!;
    const c = candidateValues[i]!;
    baseSum += b;
    candSum += c;
    deltas[i] = c - b;
  }

  const baselineMean = baseSum / n;
  const candidateMean = candSum / n;
  const deltaMean = candidateMean - baselineMean;

  const iterations = Math.max(100, options.iterations ?? 2000);
  const rand = mulberry32(options.seed ?? 20260400);
  const means: number[] = new Array(iterations);

  for (let iter = 0; iter < iterations; iter++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += deltas[Math.floor(rand() * n)]!;
    }
    means[iter] = sum / n;
  }

  means.sort((a, b) => a - b);
  const ciLow = means[Math.floor(0.025 * (iterations - 1))]!;
  const ciHigh = means[Math.floor(0.975 * (iterations - 1))]!;
  const significant = ciLow > 0 || ciHigh < 0;
  const lowerIsBetter = options.lowerIsBetter ?? false;

  let direction: "improved" | "regressed" | "neutral" = "neutral";
  if (significant) {
    if (lowerIsBetter) {
      direction = ciHigh < 0 ? "improved" : "regressed";
    } else {
      direction = ciLow > 0 ? "improved" : "regressed";
    }
  }

  return {
    sampleSize: n,
    baselineMean,
    candidateMean,
    deltaMean,
    ciLow,
    ciHigh,
    significant,
    direction,
  };
}

function collectPairedMetric(
  pairs: ReadonlyArray<{ baseline: EvalTaskSummary; candidate: EvalTaskSummary }>,
  getter: (task: EvalTaskSummary) => number | undefined,
  options: { iterations: number; seed: number; lowerIsBetter?: boolean },
): PairedBootstrapResult | undefined {
  const bVals: number[] = [];
  const cVals: number[] = [];
  for (const pair of pairs) {
    const b = getter(pair.baseline);
    const c = getter(pair.candidate);
    if (b !== undefined && c !== undefined) {
      bVals.push(b);
      cVals.push(c);
    }
  }
  if (bVals.length === 0) return undefined;
  return computePairedBootstrapCI(bVals, cVals, options);
}

export function compareEvalRuns(
  baseline: EvalRunReport,
  candidate: EvalRunReport,
  options: CompareEvalRunsOptions = {},
): EvalComparisonReport {
  const alpha = options.alpha ?? 0.05;
  const epsilon = options.epsilon ?? 0;
  const iterations = options.bootstrapIterations ?? 2000;
  const seed = options.bootstrapSeed ?? 20260400;

  const baseById = new Map(baseline.tasks.map((task) => [task.taskId, task]));
  const candById = new Map(candidate.tasks.map((task) => [task.taskId, task]));

  const pairs: Array<{ baseline: EvalTaskSummary; candidate: EvalTaskSummary }> = [];
  const unmatchedBaselineTaskIds: string[] = [];
  const unmatchedCandidateTaskIds: string[] = [];

  for (const task of baseline.tasks) {
    const matched = candById.get(task.taskId);
    if (matched) {
      pairs.push({ baseline: task, candidate: matched });
    } else {
      unmatchedBaselineTaskIds.push(task.taskId);
    }
  }
  for (const task of candidate.tasks) {
    if (!baseById.has(task.taskId)) {
      unmatchedCandidateTaskIds.push(task.taskId);
    }
  }

  let bothPass = 0;
  let bothFail = 0;
  let candidateOnlyPass = 0;
  let baselineOnlyPass = 0;
  const regressedTasks: EvalTaskDelta[] = [];
  const improvedTasks: EvalTaskDelta[] = [];
  const regressionTierFailures: EvalTaskDelta[] = [];

  for (const { baseline: b, candidate: c } of pairs) {
    const bPass = b.strictPassPowK >= 1;
    const cPass = c.strictPassPowK >= 1;
    if (bPass && cPass) bothPass += 1;
    else if (!bPass && !cPass) bothFail += 1;
    else if (!bPass && cPass) candidateOnlyPass += 1;
    else baselineOnlyPass += 1;

    const delta: EvalTaskDelta = {
      taskId: b.taskId,
      track: b.track,
      category: b.category,
      tier: c.tier,
      baselineStrictPassPowK: b.strictPassPowK,
      candidateStrictPassPowK: c.strictPassPowK,
      deltaStrictPassPowK: c.strictPassPowK - b.strictPassPowK,
      baselineStrictPassAt1: b.strictPassAt1,
      candidateStrictPassAt1: c.strictPassAt1,
      ...(b.avgLatencyMs !== undefined ? { baselineLatencyMs: b.avgLatencyMs } : {}),
      ...(c.avgLatencyMs !== undefined ? { candidateLatencyMs: c.avgLatencyMs } : {}),
    };

    if (c.strictPassPowK < b.strictPassPowK - epsilon) {
      regressedTasks.push(delta);
    } else if (c.strictPassPowK > b.strictPassPowK + epsilon) {
      improvedTasks.push(delta);
    }
    if (c.tier === "regression" && c.strictPassPowK < 1 && b.strictPassPowK >= 1) {
      regressionTierFailures.push(delta);
    }
  }

  const strictPassPowK = computePairedBootstrapCI(
    pairs.map((p) => p.baseline.strictPassPowK),
    pairs.map((p) => p.candidate.strictPassPowK),
    { iterations, seed },
  );
  const strictPassAt1 = computePairedBootstrapCI(
    pairs.map((p) => p.baseline.strictPassAt1),
    pairs.map((p) => p.candidate.strictPassAt1),
    { iterations, seed: seed + 1 },
  );
  const mcnemarStrictPowK = computeMcNemarTest(
    bothPass,
    bothFail,
    candidateOnlyPass,
    baselineOnlyPass,
  );

  const latencyMs = collectPairedMetric(pairs, (t) => t.avgLatencyMs, {
    iterations,
    seed: seed + 2,
    lowerIsBetter: true,
  });
  const promptTokens = collectPairedMetric(pairs, (t) => t.avgPromptTokens, {
    iterations,
    seed: seed + 3,
    lowerIsBetter: true,
  });
  const contextUtilization = collectPairedMetric(pairs, (t) => t.avgContextUtilization, {
    iterations,
    seed: seed + 4,
    lowerIsBetter: false,
  });

  const verdictReasons: string[] = [];
  let verdict: "PASS" | "IMPROVED" | "REGRESSION" = "PASS";

  const isDeterministicRun =
    baseline.sut.kind === "deterministic" && candidate.sut.kind === "deterministic";

  if (regressionTierFailures.length > 0 && isDeterministicRun) {
    verdict = "REGRESSION";
    verdictReasons.push(
      `${regressionTierFailures.length} deterministic regression-tier task(s) failed: ${regressionTierFailures.map((t) => t.taskId).join(", ")}`,
    );
  } else if (
    strictPassPowK.deltaMean < -epsilon &&
    (mcnemarStrictPowK.pValue < alpha || strictPassPowK.direction === "regressed")
  ) {
    verdict = "REGRESSION";
    verdictReasons.push(
      `Statistically significant strict pass^k regression (${(strictPassPowK.deltaMean * 100).toFixed(2)} pp, McNemar p=${mcnemarStrictPowK.pValue.toFixed(4)}).`,
    );
  } else if (regressionTierFailures.length > 0 && strictPassPowK.deltaMean < -epsilon) {
    verdict = "REGRESSION";
    verdictReasons.push(
      `${regressionTierFailures.length} regression-tier task(s) dropped below 100% strict pass^k: ${regressionTierFailures.map((t) => t.taskId).join(", ")}`,
    );
  } else if (
    strictPassPowK.direction === "improved" ||
    (strictPassPowK.deltaMean > epsilon && mcnemarStrictPowK.pValue < alpha)
  ) {
    verdict = "IMPROVED";
    verdictReasons.push(
      `Statistically significant strict pass^k improvement (+${(strictPassPowK.deltaMean * 100).toFixed(2)} pp, McNemar p=${mcnemarStrictPowK.pValue.toFixed(4)}).`,
    );
  } else {
    verdictReasons.push(
      `No regression detected across ${pairs.length} paired task(s) (strict pass^k delta ${(strictPassPowK.deltaMean * 100).toFixed(2)} pp, McNemar p=${mcnemarStrictPowK.pValue.toFixed(4)}).`,
    );
  }

  return {
    baselineRunId: baseline.runId,
    candidateRunId: candidate.runId,
    baselineSuiteId: baseline.suiteId,
    candidateSuiteId: candidate.suiteId,
    baselineSut: `${baseline.sut.kind}:${baseline.sut.name}${baseline.sut.model ? `@${baseline.sut.model}` : ""}`,
    candidateSut: `${candidate.sut.kind}:${candidate.sut.name}${candidate.sut.model ? `@${candidate.sut.model}` : ""}`,
    pairedTaskCount: pairs.length,
    unmatchedBaselineTaskIds,
    unmatchedCandidateTaskIds,
    strictPassPowK,
    strictPassAt1,
    mcnemarStrictPowK,
    ...(latencyMs ? { latencyMs } : {}),
    ...(promptTokens ? { promptTokens } : {}),
    ...(contextUtilization ? { contextUtilization } : {}),
    regressedTasks,
    improvedTasks,
    regressionTierFailures,
    verdict,
    verdictReasons,
  };
}

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(2)}%`;
}

function fmtSignedPct(v: number): string {
  const sign = v > 0 ? "+" : "";
  return `${sign}${(v * 100).toFixed(2)} pp`;
}

export function formatEvalCompareMarkdown(report: EvalComparisonReport): string {
  const lines: string[] = [
    `# OLW Eval Comparison: ${report.verdict}`,
    "",
    `- **Baseline**: \`${report.baselineRunId}\` (${report.baselineSut}, suite \`${report.baselineSuiteId}\`)`,
    `- **Candidate**: \`${report.candidateRunId}\` (${report.candidateSut}, suite \`${report.candidateSuiteId}\`)`,
    `- **Paired Tasks**: ${report.pairedTaskCount} (unmatched baseline: ${report.unmatchedBaselineTaskIds.length}, candidate: ${report.unmatchedCandidateTaskIds.length})`,
    `- **McNemar (strict pass^k)**: bothPass=${report.mcnemarStrictPowK.bothPass}, bothFail=${report.mcnemarStrictPowK.bothFail}, candidateOnly=${report.mcnemarStrictPowK.candidateOnlyPass}, baselineOnly=${report.mcnemarStrictPowK.baselineOnlyPass}, p=${report.mcnemarStrictPowK.pValue.toFixed(4)} (${report.mcnemarStrictPowK.method})`,
    "",
    "| Metric | Baseline | Candidate | Delta | 95% Paired Bootstrap CI | Signal |",
    "| --- | ---: | ---: | ---: | --- | --- |",
    `| Strict pass^k | ${fmtPct(report.strictPassPowK.baselineMean)} | ${fmtPct(report.strictPassPowK.candidateMean)} | ${fmtSignedPct(report.strictPassPowK.deltaMean)} | [${fmtSignedPct(report.strictPassPowK.ciLow)}, ${fmtSignedPct(report.strictPassPowK.ciHigh)}] | ${report.strictPassPowK.direction} |`,
    `| Strict pass@1 | ${fmtPct(report.strictPassAt1.baselineMean)} | ${fmtPct(report.strictPassAt1.candidateMean)} | ${fmtSignedPct(report.strictPassAt1.deltaMean)} | [${fmtSignedPct(report.strictPassAt1.ciLow)}, ${fmtSignedPct(report.strictPassAt1.ciHigh)}] | ${report.strictPassAt1.direction} |`,
  ];

  if (report.latencyMs) {
    lines.push(
      `| Avg Latency (ms) | ${report.latencyMs.baselineMean.toFixed(2)} | ${report.latencyMs.candidateMean.toFixed(2)} | ${report.latencyMs.deltaMean >= 0 ? "+" : ""}${report.latencyMs.deltaMean.toFixed(2)} | [${report.latencyMs.ciLow.toFixed(2)}, ${report.latencyMs.ciHigh.toFixed(2)}] | ${report.latencyMs.direction} |`,
    );
  }
  if (report.promptTokens) {
    lines.push(
      `| Avg Prompt Tokens | ${report.promptTokens.baselineMean.toFixed(0)} | ${report.promptTokens.candidateMean.toFixed(0)} | ${report.promptTokens.deltaMean >= 0 ? "+" : ""}${report.promptTokens.deltaMean.toFixed(0)} | [${report.promptTokens.ciLow.toFixed(0)}, ${report.promptTokens.ciHigh.toFixed(0)}] | ${report.promptTokens.direction} |`,
    );
  }
  if (report.contextUtilization) {
    lines.push(
      `| Context Utilization | ${fmtPct(report.contextUtilization.baselineMean)} | ${fmtPct(report.contextUtilization.candidateMean)} | ${fmtSignedPct(report.contextUtilization.deltaMean)} | [${fmtSignedPct(report.contextUtilization.ciLow)}, ${fmtSignedPct(report.contextUtilization.ciHigh)}] | ${report.contextUtilization.direction} |`,
    );
  }

  lines.push("", "## Verdict", "");
  for (const reason of report.verdictReasons) {
    lines.push(`- ${reason}`);
  }

  if (report.regressedTasks.length > 0) {
    lines.push("", "## Regressed Tasks", "");
    for (const t of report.regressedTasks) {
      lines.push(
        `- \`${t.taskId}\` (${t.track}/${t.category}, tier=${t.tier}): ${fmtPct(t.baselineStrictPassPowK)} -> ${fmtPct(t.candidateStrictPassPowK)}`,
      );
    }
  }
  if (report.improvedTasks.length > 0) {
    lines.push("", "## Improved Tasks", "");
    for (const t of report.improvedTasks) {
      lines.push(
        `- \`${t.taskId}\` (${t.track}/${t.category}, tier=${t.tier}): ${fmtPct(t.baselineStrictPassPowK)} -> ${fmtPct(t.candidateStrictPassPowK)}`,
      );
    }
  }

  return lines.join("\n");
}
