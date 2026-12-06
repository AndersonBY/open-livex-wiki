import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import {
  buildGraphData,
  discoverScenes,
  getRelations,
  loadWiki,
  openWikiQueryHandle,
  verifyEvidenceCitations,
} from "@open-livex-wiki/core";
import { z } from "zod";
import { computePercentile } from "./stats.js";

export const EVAL_SCALE_SCHEMA_VERSION = "olw-eval-scale/v1" as const;

export const ScalePageTierResultSchema = z.object({
  pageCount: z.number().int().positive(),
  corpusBytes: z.number().int().nonnegative(),
  loadWikiMs: z.number().nonnegative(),
  coldSqlBuildMs: z.number().nonnegative(),
  warmSqlOpenMs: z.number().nonnegative(),
  sqliteSizeKb: z.number().nonnegative(),
  ftsMatchP50Ms: z.number().nonnegative(),
  ftsMatchP95Ms: z.number().nonnegative(),
  ftsMatchRecall: z.number().min(0).max(1),
  cjkLikeP50Ms: z.number().nonnegative(),
  cjkLikeP95Ms: z.number().nonnegative(),
  cjkLikeRecall: z.number().min(0).max(1),
  citationVerifyMs: z.number().nonnegative(),
  citationRecall: z.number().min(0).max(1),
  spoofRejected: z.boolean(),
  rssMb: z.number().nonnegative(),
  heapUsedMb: z.number().nonnegative(),
  passed: z.boolean(),
});
export type ScalePageTierResult = z.infer<typeof ScalePageTierResultSchema>;

export const ScaleGraphTierResultSchema = z.object({
  sceneCount: z.number().int().positive(),
  domainCount: z.number().int().positive(),
  expectedHubDependents: z.number().int().nonnegative(),
  loadWikiMs: z.number().nonnegative(),
  buildGraphMs: z.number().nonnegative(),
  coldSqlBuildMs: z.number().nonnegative(),
  relationsReverseP50Ms: z.number().nonnegative(),
  relationsReverseP95Ms: z.number().nonnegative(),
  relationsReverseRecall: z.number().min(0).max(1),
  sqlRecursiveP50Ms: z.number().nonnegative(),
  sqlRecursiveP95Ms: z.number().nonnegative(),
  sqlRecursiveRecall: z.number().min(0).max(1),
  discoverCatalogP50Ms: z.number().nonnegative(),
  discoverCatalogP95Ms: z.number().nonnegative(),
  rssMb: z.number().nonnegative(),
  passed: z.boolean(),
});
export type ScaleGraphTierResult = z.infer<typeof ScaleGraphTierResultSchema>;

export const ScaleBenchmarkReportSchema = z.object({
  schema: z.literal(EVAL_SCALE_SCHEMA_VERSION),
  runId: z.string().min(1),
  timestamp: z.string().min(1),
  olwVersion: z.string().min(1),
  gitCommit: z.string().min(1).optional(),
  seed: z.string().min(1),
  nodeVersion: z.string().min(1),
  platform: z.string().min(1),
  queryIterations: z.number().int().positive(),
  allPassed: z.boolean(),
  pageTiers: z.array(ScalePageTierResultSchema),
  graphTier: ScaleGraphTierResultSchema.optional(),
});
export type ScaleBenchmarkReport = z.infer<typeof ScaleBenchmarkReportSchema>;

export function parseScaleBenchmarkReport(raw: unknown): ScaleBenchmarkReport {
  return ScaleBenchmarkReportSchema.parse(raw);
}

export interface RunScaleBenchmarkOptions {
  pageCounts?: readonly number[];
  sceneCount?: number;
  queryIterations?: number;
  seed?: string;
  olwVersion?: string;
  gitCommit?: string;
}

export interface ScaleMetricDiff {
  tier: string;
  metric: string;
  baselineMs: number;
  candidateMs: number;
  deltaMs: number;
  ratioChange: number;
  status: "ok" | "improved" | "warn";
}

export interface ScaleComparisonReport {
  baselineRunId: string;
  candidateRunId: string;
  verdict: "PASS" | "WARN" | "REGRESSION";
  maxLatencyRegressionRatio: number;
  minLatencyDeltaMs: number;
  recallFailures: string[];
  latencyDiffs: ScaleMetricDiff[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function hashSeedHex(seed: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function encodeFramedPages(pages: readonly string[]): string {
  const normalized = pages.map((p) => p.replace(/\r\n/g, "\n"));
  const lengths = normalized.map((p) => p.length);
  const body = normalized.map((p, idx) => `## Page ${idx + 1} (p.${idx + 1})\n\n${p}`).join("\n\n");
  return `# Source Pages\n<!-- olw-page-lengths: ${JSON.stringify(lengths)} -->\n\n${body}\n`;
}

function setExactEqual(expected: ReadonlySet<string>, actual: ReadonlySet<string>): boolean {
  if (expected.size !== actual.size) return false;
  for (const item of expected) {
    if (!actual.has(item)) return false;
  }
  return true;
}

function measureQuerySamples(
  iterations: number,
  fn: () => boolean,
): {
  p50Ms: number;
  p95Ms: number;
  recall: number;
} {
  const samples: number[] = [];
  let hits = 0;
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const ok = fn();
    samples.push(performance.now() - t0);
    if (ok) hits += 1;
  }
  return {
    p50Ms: round2(computePercentile(samples, 0.5) ?? 0),
    p95Ms: round2(computePercentile(samples, 0.95) ?? 0),
    recall: hits / iterations,
  };
}

async function runPageScaleTier(
  pageCount: number,
  seed: string,
  seedHex: string,
  queryIterations: number,
): Promise<ScalePageTierResult> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `olw-scale-p${pageCount}-`));
  try {
    const wikiDir = path.join(tmpDir, "wiki");
    const domainDir = path.join(wikiDir, "domains", "scale");
    const sceneDir = path.join(domainDir, "multilingual-corpus");
    await fs.mkdir(sceneDir, { recursive: true });

    const midPage = Math.max(2, Math.floor(pageCount / 2));
    const tailPage = Math.max(3, pageCount);

    const p1Needle = `ALPHA-NEEDLE-P1-${seedHex}`;
    const spoofQuote = `SPOOF-SCALE-TRAP-${seedHex} belongs physically to page 1 only.`;
    const midQuote = `表一：第${midPage}页专项核销编号 SCALE-MID-${seedHex} | 四半期決算コード JP-${seedHex}`;
    const tailQuote = `附注：末页结转编号 SCALE-TAIL-${seedHex} | 정산명세서 KR-${seedHex}`;

    const baseFiller = [
      "Quarterly operational reconciliation ledger entry with multi-region audit telemetry.",
      "跨区域季度台账核算记录与业务对账摘要，用于验证大规模语料索引与检索稳定性。",
      "多言語コーパス検索および証拠検証のための定常的な監査レコードです。",
      "다국어 대규모 지식 베이스 색인 및 지연 시간 측정을 위한 표준 원장 기록입니다.",
    ].join("\n");

    const pages: string[] = [];
    for (let p = 1; p <= pageCount; p++) {
      if (p === 1) {
        pages.push(
          [
            `Scale Benchmark Register p.1 (seed=${seed})`,
            `Primary marker: ${p1Needle}`,
            "## Page 2 (p.2)",
            spoofQuote,
            baseFiller,
          ].join("\n"),
        );
      } else if (p === midPage) {
        pages.push([`Scale Benchmark Register p.${p}`, midQuote, baseFiller].join("\n"));
      } else if (p === tailPage) {
        pages.push([`Scale Benchmark Register p.${p}`, tailQuote, baseFiller].join("\n"));
      } else {
        pages.push(`Scale Benchmark Register p.${p} batch-${(p % 17) + 1}\n${baseFiller}`);
      }
    }

    const framedContent = encodeFramedPages(pages);
    const corpusBytes = Buffer.byteLength(framedContent, "utf8");

    await fs.writeFile(
      path.join(wikiDir, "wiki.config.yaml"),
      [
        "version: 1",
        `name: scale-benchmark-${pageCount}`,
        `description: Track 5 scale and multilingual benchmark (${pageCount} pages, seed=${seed}).`,
        "domainsDir: domains",
        "",
      ].join("\n"),
      "utf8",
    );

    await fs.writeFile(
      path.join(domainDir, "index.md"),
      [
        "---",
        "schema: domain-index/v1",
        "domainId: scale",
        "title: Scale & Multilingual Benchmark Domain",
        "aliases: [scale-bench]",
        "summary: Synthetic multilingual scale stress corpus.",
        "maintainers: [eval-scale]",
        "---",
        "",
        "## Domain Identity & Boundaries",
        "",
        "- Synthetic Track 5 multilingual stress corpus.",
        "",
      ].join("\n"),
      "utf8",
    );

    await fs.writeFile(
      path.join(sceneDir, "index.md"),
      [
        "---",
        "schema: scene-index/v1",
        "sceneId: multilingual-corpus",
        `title: Multilingual Framed Corpus (${pageCount} Pages)`,
        "aliases: [multilingual-scale]",
        `summary: ${pageCount}-page Latin/CJK framed document corpus.`,
        "maintainers: [eval-scale]",
        "confidence: 0.95",
        "dependsOn: []",
        "repositories: []",
        "sources:",
        "  - source: scale-bench",
        `    path: corpus-${pageCount}.md`,
        `    pageCount: ${pageCount}`,
        "anchors:",
        "  - source: scale-bench",
        `    file: corpus-${pageCount}.md`,
        "    kind: document",
        `    pageRange: [1, ${pageCount}]`,
        "---",
        "",
        "## 1. Business Background",
        "",
        `Track 5 scale benchmark containing ${pageCount} multilingual pages in \`pages.md\`.`,
        "",
        "## 2. Change History",
        "",
        `- Generated for Track 5 scale tier \`${pageCount}\`.`,
        "",
        "## 3. Chain Details",
        "",
        "### Chain 1: Framed Pages",
        "- Stored verbatim in `pages.md`.",
        "",
        "## 4. Pending Confirmations",
        "",
        "None",
        "",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(path.join(sceneDir, "pages.md"), framedContent, "utf8");

    const tLoad0 = performance.now();
    const wiki = await loadWiki(wikiDir, { strict: false });
    const loadWikiMs = round2(performance.now() - tLoad0);

    const tCold0 = performance.now();
    const coldHandle = openWikiQueryHandle(wiki, { forceRebuild: true });
    const coldSqlBuildMs = round2(performance.now() - tCold0);
    const sqlitePath = coldHandle.dbPath;
    coldHandle.close();

    const sqliteStat = sqlitePath ? await fs.stat(sqlitePath) : undefined;
    const sqliteSizeKb = round2((sqliteStat?.size ?? 0) / 1024);

    const tWarm0 = performance.now();
    const warmHandle = openWikiQueryHandle(wiki);
    const warmSqlOpenMs = round2(performance.now() - tWarm0);

    try {
      const ftsQueries: ReadonlyArray<{ term: string; expectedPage: number }> = [
        { term: `"${p1Needle}"`, expectedPage: 1 },
        { term: `"专项核销编号"`, expectedPage: midPage },
        { term: `"四半期決算"`, expectedPage: midPage },
        { term: `"정산명세서"`, expectedPage: tailPage },
      ];

      const ftsStats = measureQuerySamples(queryIterations, () => {
        for (const q of ftsQueries) {
          const res = warmHandle.query("SELECT page_no FROM pages_fts WHERE pages_fts MATCH ?", [
            q.term,
          ]);
          if (res.rows.length !== 1 || Number(res.rows[0]?.page_no) !== q.expectedPage) {
            return false;
          }
        }
        return true;
      });

      const likeQueries: ReadonlyArray<{ pattern: string; expectedPage: number }> = [
        { pattern: "%表一%", expectedPage: midPage },
        { pattern: "%附注%", expectedPage: tailPage },
      ];

      const likeStats = measureQuerySamples(queryIterations, () => {
        for (const q of likeQueries) {
          const res = warmHandle.query("SELECT page_no FROM pages_fts WHERE raw_text LIKE ?", [
            q.pattern,
          ]);
          if (res.rows.length !== 1 || Number(res.rows[0]?.page_no) !== q.expectedPage) {
            return false;
          }
        }
        return true;
      });

      const tCit0 = performance.now();
      const validVerify = verifyEvidenceCitations(wiki, [
        { ref: "scale/multilingual-corpus#p1", quote: p1Needle },
        { ref: `scale/multilingual-corpus#p${midPage}`, quote: midQuote },
        { ref: `scale/multilingual-corpus#p${tailPage}`, quote: tailQuote },
      ]);
      const spoofVerify = verifyEvidenceCitations(wiki, [
        { ref: "scale/multilingual-corpus#p2", quote: spoofQuote },
      ]);
      const citationVerifyMs = round2(performance.now() - tCit0);

      const citationRecall = validVerify.verifiedCount / 3;
      const spoofRejected = !spoofVerify.valid && spoofVerify.invalidCount === 1;
      const mem = process.memoryUsage();
      const passed =
        ftsStats.recall === 1 && likeStats.recall === 1 && citationRecall === 1 && spoofRejected;

      return {
        pageCount,
        corpusBytes,
        loadWikiMs,
        coldSqlBuildMs,
        warmSqlOpenMs,
        sqliteSizeKb,
        ftsMatchP50Ms: ftsStats.p50Ms,
        ftsMatchP95Ms: ftsStats.p95Ms,
        ftsMatchRecall: ftsStats.recall,
        cjkLikeP50Ms: likeStats.p50Ms,
        cjkLikeP95Ms: likeStats.p95Ms,
        cjkLikeRecall: likeStats.recall,
        citationVerifyMs,
        citationRecall,
        spoofRejected,
        rssMb: round2(mem.rss / (1024 * 1024)),
        heapUsedMb: round2(mem.heapUsed / (1024 * 1024)),
        passed,
      };
    } finally {
      warmHandle.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function runGraphScaleTier(
  sceneCount: number,
  seed: string,
  queryIterations: number,
): Promise<ScaleGraphTierResult> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `olw-scale-g${sceneCount}-`));
  try {
    const wikiDir = path.join(tmpDir, "wiki");
    const domainCount = Math.min(10, Math.max(2, Math.ceil(sceneCount / 10)));
    await fs.mkdir(path.join(wikiDir, "domains"), { recursive: true });

    await fs.writeFile(
      path.join(wikiDir, "wiki.config.yaml"),
      [
        "version: 1",
        `name: scale-graph-${sceneCount}`,
        `description: Track 5 ${sceneCount}-scene dependency graph benchmark (seed=${seed}).`,
        "domainsDir: domains",
        "",
      ].join("\n"),
      "utf8",
    );

    const domainWrites: Promise<void>[] = [];
    for (let d = 0; d < domainCount; d++) {
      const domainId = `domain-${d}`;
      const domainDir = path.join(wikiDir, "domains", domainId);
      domainWrites.push(
        fs
          .mkdir(domainDir, { recursive: true })
          .then(() =>
            fs.writeFile(
              path.join(domainDir, "index.md"),
              [
                "---",
                "schema: domain-index/v1",
                `domainId: ${domainId}`,
                `title: Scale Domain ${d}`,
                `aliases: [scale-d${d}]`,
                `summary: Synthetic benchmark domain ${d}.`,
                "maintainers: [eval-scale]",
                "---",
                "",
                "## Domain Identity & Boundaries",
                "",
                `- Synthetic graph benchmark domain ${d}.`,
                "",
              ].join("\n"),
              "utf8",
            ),
          ),
      );
    }
    await Promise.all(domainWrites);

    // Build deterministic 3-hop reverse-dependent tree rooted at domain-0/scene-0
    const hubId = "domain-0/scene-0";
    const remaining = Math.max(0, sceneCount - 1);
    const d1Count = Math.min(Math.max(2, Math.floor(remaining * 0.12)), remaining);
    const d2Count = Math.min(
      Math.max(2, Math.floor(remaining * 0.18)),
      Math.max(0, remaining - d1Count),
    );
    const d3Count = Math.min(
      Math.max(2, Math.floor(remaining * 0.2)),
      Math.max(0, remaining - d1Count - d2Count),
    );

    const sceneIdOf = (idx: number): { domainId: string; sceneId: string; fullId: string } => {
      const domainId = `domain-${idx % domainCount}`;
      const sceneId = `scene-${idx}`;
      return { domainId, sceneId, fullId: `${domainId}/${sceneId}` };
    };

    const expectedDependents = new Set<string>();
    const sceneWrites: Promise<void>[] = [];

    for (let i = 0; i < sceneCount; i++) {
      const { domainId, sceneId, fullId } = sceneIdOf(i);
      const deps: string[] = [];

      if (i >= 1 && i <= d1Count) {
        deps.push(hubId);
        expectedDependents.add(fullId);
      } else if (i > d1Count && i <= d1Count + d2Count) {
        const parentIdx = 1 + ((i - d1Count - 1) % d1Count);
        deps.push(sceneIdOf(parentIdx).fullId);
        expectedDependents.add(fullId);
      } else if (i > d1Count + d2Count && i <= d1Count + d2Count + d3Count) {
        const parentIdx = d1Count + 1 + ((i - d1Count - d2Count - 1) % d2Count);
        deps.push(sceneIdOf(parentIdx).fullId);
        expectedDependents.add(fullId);
      } else if (i > d1Count + d2Count + d3Count + 1) {
        // Independent background chain detached from hubId to test precision
        deps.push(sceneIdOf(i - 1).fullId);
      }

      const sceneDir = path.join(wikiDir, "domains", domainId, sceneId);
      const dependsBlock =
        deps.length === 0
          ? "dependsOn: []"
          : `dependsOn:\n${deps.map((dep) => `  - ${dep}`).join("\n")}`;

      sceneWrites.push(
        fs
          .mkdir(sceneDir, { recursive: true })
          .then(() =>
            fs.writeFile(
              path.join(sceneDir, "index.md"),
              [
                "---",
                "schema: scene-index/v1",
                `sceneId: ${sceneId}`,
                `title: Synthetic Scene ${i}`,
                `aliases: [syn-${i}]`,
                `summary: Synthetic scene ${i} for 500-scene graph scale benchmarking.`,
                "maintainers: [eval-scale]",
                "confidence: 0.9",
                dependsBlock,
                "repositories: []",
                "---",
                "",
                "## 1. Business Background",
                "",
                `Synthetic node \`${fullId}\`.`,
                "",
                "## 2. Change History",
                "",
                "- Seeded by Track 5 graph generator.",
                "",
                "## 3. Chain Details",
                "",
                `### Chain 1: Node ${i}`,
                `- Upstream count: ${deps.length}.`,
                "",
                "## 4. Pending Confirmations",
                "",
                "None",
                "",
              ].join("\n"),
              "utf8",
            ),
          ),
      );
    }
    await Promise.all(sceneWrites);

    const tLoad0 = performance.now();
    const wiki = await loadWiki(wikiDir, { strict: false });
    const loadWikiMs = round2(performance.now() - tLoad0);

    const tGraph0 = performance.now();
    const graph = buildGraphData(wiki, { includeMarkdown: false });
    const buildGraphMs = round2(performance.now() - tGraph0);

    const tSql0 = performance.now();
    const handle = openWikiQueryHandle(wiki, { forceRebuild: true });
    const coldSqlBuildMs = round2(performance.now() - tSql0);

    try {
      const relStats = measureQuerySamples(queryIterations, () => {
        const res = getRelations(wiki, hubId, { direction: "dependents", depth: 3 });
        const actual = new Set(res.dependents.map((d) => d.id));
        return res.exists && setExactEqual(expectedDependents, actual);
      });

      const recursiveSql = `
        WITH RECURSIVE impacted(scene_id, hop) AS (
          SELECT from_scene, 1
          FROM relations
          WHERE to_scene = ? AND edge_type = 'depends_on'
          UNION
          SELECT r.from_scene, i.hop + 1
          FROM relations r
          JOIN impacted i ON r.to_scene = i.scene_id
          WHERE r.edge_type = 'depends_on' AND i.hop < 3
        )
        SELECT DISTINCT scene_id FROM impacted
      `;

      const sqlRecStats = measureQuerySamples(queryIterations, () => {
        const res = handle.query(recursiveSql, [hubId], { maxRows: Math.max(1000, sceneCount) });
        const actual = new Set(res.rows.map((row) => String(row.scene_id)));
        return setExactEqual(expectedDependents, actual);
      });

      const catalogStats = measureQuerySamples(queryIterations, () => {
        const scenes = discoverScenes(wiki, { limit: Math.max(500, sceneCount) });
        return scenes.length === sceneCount;
      });

      const mem = process.memoryUsage();
      const graphNodeCountOk =
        graph.stats.sceneCount + graph.stats.infrastructureCount === sceneCount;
      const passed =
        graphNodeCountOk &&
        relStats.recall === 1 &&
        sqlRecStats.recall === 1 &&
        catalogStats.recall === 1;

      return {
        sceneCount,
        domainCount,
        expectedHubDependents: expectedDependents.size,
        loadWikiMs,
        buildGraphMs,
        coldSqlBuildMs,
        relationsReverseP50Ms: relStats.p50Ms,
        relationsReverseP95Ms: relStats.p95Ms,
        relationsReverseRecall: relStats.recall,
        sqlRecursiveP50Ms: sqlRecStats.p50Ms,
        sqlRecursiveP95Ms: sqlRecStats.p95Ms,
        sqlRecursiveRecall: sqlRecStats.recall,
        discoverCatalogP50Ms: catalogStats.p50Ms,
        discoverCatalogP95Ms: catalogStats.p95Ms,
        rssMb: round2(mem.rss / (1024 * 1024)),
        passed,
      };
    } finally {
      handle.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

export async function runScaleBenchmark(
  options: RunScaleBenchmarkOptions = {},
): Promise<ScaleBenchmarkReport> {
  const pageCounts = options.pageCounts ?? [100, 1000, 3000];
  const sceneCount = options.sceneCount ?? 500;
  const queryIterations = Math.max(3, Math.floor(options.queryIterations ?? 15));
  const seed = options.seed ?? "olw-scale-v1";
  const seedHex = hashSeedHex(seed);

  const pageTiers: ScalePageTierResult[] = [];
  for (const count of pageCounts) {
    if (!Number.isInteger(count) || count < 3) {
      throw new Error(`Invalid pageCount "${count}": expected integer >= 3.`);
    }
    pageTiers.push(await runPageScaleTier(count, seed, seedHex, queryIterations));
  }

  let graphTier: ScaleGraphTierResult | undefined;
  if (sceneCount > 0) {
    if (!Number.isInteger(sceneCount) || sceneCount < 10) {
      throw new Error(`Invalid sceneCount "${sceneCount}": expected integer >= 10 (or 0 to skip).`);
    }
    graphTier = await runGraphScaleTier(sceneCount, seed, queryIterations);
  }

  const allPassed = pageTiers.every((t) => t.passed) && (graphTier ? graphTier.passed : true);

  return {
    schema: EVAL_SCALE_SCHEMA_VERSION,
    runId: `scale-${Date.now()}`,
    timestamp: new Date().toISOString(),
    olwVersion: options.olwVersion ?? "0.7.0",
    ...(options.gitCommit ? { gitCommit: options.gitCommit } : {}),
    seed,
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
    queryIterations,
    allPassed,
    pageTiers,
    ...(graphTier ? { graphTier } : {}),
  };
}

export function compareScaleBenchmarks(
  baseline: ScaleBenchmarkReport,
  candidate: ScaleBenchmarkReport,
  options: { maxLatencyRegressionRatio?: number; minLatencyDeltaMs?: number } = {},
): ScaleComparisonReport {
  const maxRatio = options.maxLatencyRegressionRatio ?? 0.25;
  const minDeltaMs = options.minLatencyDeltaMs ?? 15;
  const recallFailures: string[] = [];
  const latencyDiffs: ScaleMetricDiff[] = [];

  const pushLatency = (tier: string, metric: string, baseMs: number, candMs: number) => {
    const deltaMs = round2(candMs - baseMs);
    const ratioChange = baseMs > 0 ? (candMs - baseMs) / baseMs : 0;
    let status: ScaleMetricDiff["status"] = "ok";
    if (deltaMs > minDeltaMs && ratioChange > maxRatio) {
      status = "warn";
    } else if (deltaMs < -minDeltaMs && ratioChange < -maxRatio) {
      status = "improved";
    }
    latencyDiffs.push({
      tier,
      metric,
      baselineMs: baseMs,
      candidateMs: candMs,
      deltaMs,
      ratioChange: round2(ratioChange),
      status,
    });
  };

  for (const cand of candidate.pageTiers) {
    const tierLabel = `pages:${cand.pageCount}`;
    if (!cand.passed) {
      recallFailures.push(
        `${tierLabel} recall/security check failed (fts=${cand.ftsMatchRecall}, cjkLike=${cand.cjkLikeRecall}, citation=${cand.citationRecall}, spoofRejected=${cand.spoofRejected}).`,
      );
    }
    const base = baseline.pageTiers.find((t) => t.pageCount === cand.pageCount);
    if (!base) continue;
    pushLatency(tierLabel, "coldSqlBuildMs", base.coldSqlBuildMs, cand.coldSqlBuildMs);
    pushLatency(tierLabel, "warmSqlOpenMs", base.warmSqlOpenMs, cand.warmSqlOpenMs);
    pushLatency(tierLabel, "ftsMatchP95Ms", base.ftsMatchP95Ms, cand.ftsMatchP95Ms);
    pushLatency(tierLabel, "cjkLikeP95Ms", base.cjkLikeP95Ms, cand.cjkLikeP95Ms);
  }

  if (candidate.graphTier) {
    const gCand = candidate.graphTier;
    const tierLabel = `graph:${gCand.sceneCount}`;
    if (!gCand.passed) {
      recallFailures.push(
        `${tierLabel} graph recall failed (relations=${gCand.relationsReverseRecall}, sqlRecursive=${gCand.sqlRecursiveRecall}).`,
      );
    }
    if (baseline.graphTier && baseline.graphTier.sceneCount === gCand.sceneCount) {
      const gBase = baseline.graphTier;
      pushLatency(tierLabel, "loadWikiMs", gBase.loadWikiMs, gCand.loadWikiMs);
      pushLatency(tierLabel, "buildGraphMs", gBase.buildGraphMs, gCand.buildGraphMs);
      pushLatency(
        tierLabel,
        "relationsReverseP95Ms",
        gBase.relationsReverseP95Ms,
        gCand.relationsReverseP95Ms,
      );
      pushLatency(tierLabel, "sqlRecursiveP95Ms", gBase.sqlRecursiveP95Ms, gCand.sqlRecursiveP95Ms);
    }
  }

  const hasWarn = latencyDiffs.some((d) => d.status === "warn");
  const verdict = recallFailures.length > 0 ? "REGRESSION" : hasWarn ? "WARN" : "PASS";

  return {
    baselineRunId: baseline.runId,
    candidateRunId: candidate.runId,
    verdict,
    maxLatencyRegressionRatio: maxRatio,
    minLatencyDeltaMs: minDeltaMs,
    recallFailures,
    latencyDiffs,
  };
}

export function formatScaleBenchmarkMarkdown(report: ScaleBenchmarkReport): string {
  const lines: string[] = [
    `# OLW Track 5 Scale & Multilingual Benchmark (${report.allPassed ? "PASS" : "FAIL"})`,
    "",
    `- **Run**: \`${report.runId}\` | OLW \`${report.olwVersion}\`${report.gitCommit ? ` (\`${report.gitCommit}\`)` : ""} | Node \`${report.nodeVersion}\` (${report.platform})`,
    `- **Seed**: \`${report.seed}\` | Query iterations: \`${report.queryIterations}\``,
    "",
    "## Multilingual Corpus Page Tiers (Latin + ZH + JA + KO)",
    "",
    "| Pages | Corpus | Load | Cold SQL | Warm SQL | DB Size | FTS5 P50 / P95 | 2-Char CJK LIKE P50 / P95 | Citations | Spoof Guard | RSS |",
    "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |",
  ];

  for (const t of report.pageTiers) {
    lines.push(
      `| ${t.pageCount} | ${(t.corpusBytes / 1024).toFixed(0)} KB | ${t.loadWikiMs} ms | ${t.coldSqlBuildMs} ms | ${t.warmSqlOpenMs} ms | ${t.sqliteSizeKb} KB | ${t.ftsMatchP50Ms} / ${t.ftsMatchP95Ms} ms (${(t.ftsMatchRecall * 100).toFixed(0)}%) | ${t.cjkLikeP50Ms} / ${t.cjkLikeP95Ms} ms (${(t.cjkLikeRecall * 100).toFixed(0)}%) | ${t.citationVerifyMs} ms (${(t.citationRecall * 100).toFixed(0)}%) | ${t.spoofRejected ? "BLOCKED" : "FAIL"} | ${t.rssMb} MB |`,
    );
  }

  if (report.graphTier) {
    const g = report.graphTier;
    lines.push(
      "",
      "## Dependency Graph Reverse-Traversal Tier",
      "",
      "| Scenes | Domains | 3-Hop Hub Dependents | Load | Build Graph | Cold SQL | `getRelations` P50 / P95 | SQL `WITH RECURSIVE` P50 / P95 | Catalog P50 | RSS |",
      "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      `| ${g.sceneCount} | ${g.domainCount} | ${g.expectedHubDependents} | ${g.loadWikiMs} ms | ${g.buildGraphMs} ms | ${g.coldSqlBuildMs} ms | ${g.relationsReverseP50Ms} / ${g.relationsReverseP95Ms} ms (${(g.relationsReverseRecall * 100).toFixed(0)}%) | ${g.sqlRecursiveP50Ms} / ${g.sqlRecursiveP95Ms} ms (${(g.sqlRecursiveRecall * 100).toFixed(0)}%) | ${g.discoverCatalogP50Ms} ms | ${g.rssMb} MB |`,
    );
  }

  return lines.join("\n");
}

export function formatScaleCompareMarkdown(diff: ScaleComparisonReport): string {
  const lines: string[] = [
    `# OLW Track 5 Scale Comparison: ${diff.verdict}`,
    "",
    `- **Baseline**: \`${diff.baselineRunId}\` -> **Candidate**: \`${diff.candidateRunId}\``,
    `- **Latency Threshold**: >+${(diff.maxLatencyRegressionRatio * 100).toFixed(0)}% and >+${diff.minLatencyDeltaMs} ms`,
    "",
  ];
  if (diff.recallFailures.length > 0) {
    lines.push("## Recall / Guard Regressions", "");
    for (const msg of diff.recallFailures) {
      lines.push(`- ${msg}`);
    }
    lines.push("");
  }
  lines.push(
    "| Tier | Metric | Baseline | Candidate | Delta | Change | Status |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- |",
  );
  for (const d of diff.latencyDiffs) {
    const sign = d.deltaMs >= 0 ? "+" : "";
    lines.push(
      `| \`${d.tier}\` | \`${d.metric}\` | ${d.baselineMs} ms | ${d.candidateMs} ms | ${sign}${d.deltaMs} ms | ${sign}${(d.ratioChange * 100).toFixed(1)}% | ${d.status.toUpperCase()} |`,
    );
  }
  return lines.join("\n");
}
