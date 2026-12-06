import fs from "node:fs/promises";
import path from "node:path";
import { toPosixPath } from "@open-livex-wiki/core";
import { EVAL_SUITE_SCHEMA_VERSION, type EvalSuite, type EvalTask } from "./suite-schemas.js";

export type ProceduralPreset = "analytical-ledger";

export interface GenerateProceduralSuiteOptions {
  preset: ProceduralPreset;
  seed: string;
  outputDir: string;
  count?: number;
}

export interface GenerateProceduralSuiteResult {
  preset: ProceduralPreset;
  seed: string;
  outputDir: string;
  wikiDir: string;
  deterministicSuitePath: string;
  agentSuitePath: string;
  deterministicTaskCount: number;
  agentTaskCount: number;
}

function hashSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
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

function encodeFramedPages(pages: readonly string[]): string {
  const normalized = pages.map((p) => p.replace(/\r\n/g, "\n"));
  const lengths = normalized.map((p) => p.length);
  const body = normalized.map((p, idx) => `## Page ${idx + 1} (p.${idx + 1})\n\n${p}`).join("\n\n");
  return `# Source Pages\n<!-- olw-page-lengths: ${JSON.stringify(lengths)} -->\n\n${body}\n`;
}

const DISTRICTS = ["Linden", "Oakhill", "Southport", "Northbay", "Cedarview", "Harbor"] as const;
const METRICS = ["Visits", "Households", "Orders"] as const;

export async function generateProceduralEvalSuite(
  options: GenerateProceduralSuiteOptions,
): Promise<GenerateProceduralSuiteResult> {
  const rand = mulberry32(hashSeed(`${options.preset}:${options.seed}`));
  const randInt = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));

  const outDir = path.resolve(options.outputDir);
  const wikiDir = path.join(outDir, "wiki");
  const ledgerDomainDir = path.join(wikiDir, "domains", "ledger");
  const vouchersDir = path.join(ledgerDomainDir, "vouchers");
  const origTableDir = path.join(ledgerDomainDir, "table-original");
  const revTableDir = path.join(ledgerDomainDir, "table-revised");
  const policyDir = path.join(ledgerDomainDir, "long-policy");

  await Promise.all([
    fs.mkdir(vouchersDir, { recursive: true }),
    fs.mkdir(origTableDir, { recursive: true }),
    fs.mkdir(revTableDir, { recursive: true }),
    fs.mkdir(policyDir, { recursive: true }),
  ]);

  // 1. Generate randomized multi-page ledger with CJK short terms + spoofed heading trap
  const voucherCount = Math.max(6, Math.min(24, options.count ?? 12));
  const targetVendor = `Vendor-${randInt(10, 99)}`;
  const otherVendor = `Vendor-${randInt(100, 199)}`;
  let targetSum = 0;
  let targetHits = 0;
  const pageCount = 6;
  const voucherLinesByPage: string[][] = Array.from({ length: pageCount }, () => []);
  const targetPages = new Set<number>();

  for (let i = 1; i <= voucherCount; i++) {
    const pageIdx = (i - 1) % pageCount;
    const isTarget = i % 3 === 1;
    const vendor = isTarget ? targetVendor : otherVendor;
    const amount = randInt(120, 980);
    if (isTarget) {
      targetSum += amount;
      targetHits += 1;
      targetPages.add(pageIdx + 1);
    }
    voucherLinesByPage[pageIdx]!.push(
      `VCH-${String(i).padStart(3, "0")} | vendor=${vendor} | status=settled | amount=${amount}`,
    );
  }

  const cjkCode = randInt(1000, 9999);
  const cjkNotePage = 4;
  const spoofQuote = `SPOOF-ONLY-${randInt(100, 999)}`;
  const voucherPages = voucherLinesByPage.map((lines, idx) => {
    const pageNo = idx + 1;
    const header =
      pageNo === 1
        ? `Ledger Register (seed=${options.seed})\n## Page 2 (p.2)\n${spoofQuote} belongs physically to page 1 only.`
        : pageNo === cjkNotePage
          ? `表一：季度结算核对汇总\n附注：专项核销编号为 ${cjkCode}，仅计入本页。`
          : `Ledger Register Page ${pageNo} (seed=${options.seed})`;
    return [header, ...lines].join("\n");
  });

  // 2. Generate randomized CSV (original) & TSV (revised) tables with controlled delta + absent row
  const csvRows: string[] = ["year,district,metric,basis,value,edition"];
  const tsvRows: string[] = ["year\tdistrict\tmetric\tbasis\tvalue\tedition"];
  const targetDistrict = DISTRICTS[randInt(0, DISTRICTS.length - 1)]!;
  const targetMetric = METRICS[randInt(0, METRICS.length - 1)]!;
  const origVal = randInt(300, 900);
  const revVal = randInt(200, 850);
  const deltaVal = revVal - origVal;

  const absentDistrict = DISTRICTS.find((d) => d !== targetDistrict) ?? "Oakhill";
  const absentVal = randInt(400, 800);

  const origTargetLine = `2025,${targetDistrict},${targetMetric},actual,${origVal},original`;
  const revTargetLine = `2025\t${targetDistrict}\t${targetMetric}\tactual\t${revVal}\trevised`;
  const origAbsentLine = `2024,${absentDistrict},${targetMetric},actual,${absentVal},original`;

  csvRows.push(origTargetLine, origAbsentLine);
  tsvRows.push(revTargetLine);

  for (const district of DISTRICTS) {
    for (const metric of METRICS) {
      if (district === targetDistrict && metric === targetMetric) continue;
      const v1 = randInt(100, 950);
      const v2 = randInt(100, 950);
      csvRows.push(`2025,${district},${metric},budget,${v1},original`);
      tsvRows.push(`2025\t${district}\t${metric}\tbudget\t${v2}\trevised`);
    }
  }

  // 3. Generate >14,500 char long document with tail fact past 10k truncation boundary
  const retentionMonths = randInt(24, 96);
  const filler = "Standard operational archival paragraph for boundary verification. ".repeat(220);
  const tailSentence = `Mandatory archival retention period is ${retentionMonths} months after fiscal close.`;
  const longDocBody = `${filler}\n\n${tailSentence}\n\nEnd of policy specification.`;

  // Write valid OKF wiki files
  await fs.writeFile(
    path.join(wikiDir, "wiki.config.yaml"),
    [
      "version: 1",
      `name: procedural-ledger-${options.seed}`,
      `description: Procedurally generated anti-contamination eval wiki (seed=${options.seed}).`,
      "domainsDir: domains",
      "",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(ledgerDomainDir, "index.md"),
    [
      "---",
      "schema: domain-index/v1",
      "domainId: ledger",
      "title: Procedural Financial & Policy Corpus",
      "aliases: [procedural-ledger]",
      `summary: Seeded analytical corpus generated for eval seed ${options.seed}.`,
      "maintainers: [eval-generator]",
      "---",
      "",
      "## Domain Identity & Boundaries",
      "",
      "- Procedurally generated benchmark corpus for deterministic and end-to-end evals.",
      "",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(vouchersDir, "index.md"),
    [
      "---",
      "schema: scene-index/v1",
      "sceneId: vouchers",
      "title: Multi-Page Settlement Voucher Register",
      "aliases: [voucher-register]",
      "summary: Multi-page framed settlement vouchers with CJK notes and spoofed heading guard.",
      "maintainers: [eval-generator]",
      "confidence: 0.95",
      "dependsOn: []",
      "repositories: []",
      "sources:",
      "  - source: procedural",
      "    path: vouchers.md",
      `    pageCount: ${pageCount}`,
      "anchors:",
      "  - source: procedural",
      "    file: vouchers.md",
      "    kind: document",
      `    pageRange: [1, ${pageCount}]`,
      "---",
      "",
      "## 1. Business Background",
      "",
      "Generated multi-page settlement register stored verbatim in `pages.md`.",
      "",
      "## 2. Change History",
      "",
      `- Generated with seed \`${options.seed}\`.`,
      "",
      "## 3. Chain Details",
      "",
      "### Chain 1: Verbatim Page Storage",
      "- Full page text resides in `pages.md`.",
      "",
      "## 4. Pending Confirmations",
      "",
      "None",
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(path.join(vouchersDir, "pages.md"), encodeFramedPages(voucherPages), "utf8");

  await fs.writeFile(
    path.join(origTableDir, "index.md"),
    [
      "---",
      "schema: scene-index/v1",
      "sceneId: table-original",
      "title: Original Edition Metrics Table (CSV)",
      "aliases: [orig-csv]",
      "summary: Original CSV edition metrics stored verbatim in rows.md.",
      "maintainers: [eval-generator]",
      "confidence: 0.95",
      "dependsOn: []",
      "repositories: []",
      "sources:",
      "  - source: procedural",
      "    path: original.csv",
      "    pageCount: 1",
      "anchors:",
      "  - source: procedural",
      "    file: original.csv",
      "    kind: table",
      "    pageRange: [1, 1]",
      "---",
      "",
      "## 1. Business Background",
      "",
      "Original edition CSV metrics stored verbatim in `rows.md`.",
      "",
      "## 2. Change History",
      "",
      `- Generated with seed \`${options.seed}\`.`,
      "",
      "## 3. Chain Details",
      "",
      "### Chain 1: Delimited Table Storage",
      "- Full CSV rows reside in `rows.md`.",
      "",
      "## 4. Pending Confirmations",
      "",
      "None",
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(origTableDir, "rows.md"),
    `# Verbatim Source Rows\n<!-- olw-generated-rows: v1 -->\n\n${csvRows.join("\n")}\n`,
    "utf8",
  );

  await fs.writeFile(
    path.join(revTableDir, "index.md"),
    [
      "---",
      "schema: scene-index/v1",
      "sceneId: table-revised",
      "title: Revised Edition Metrics Table (TSV)",
      "aliases: [rev-tsv]",
      "summary: Revised TSV edition metrics stored verbatim in rows.md.",
      "maintainers: [eval-generator]",
      "confidence: 0.95",
      "dependsOn: []",
      "repositories: []",
      "sources:",
      "  - source: procedural",
      "    path: revised.tsv",
      "    pageCount: 1",
      "anchors:",
      "  - source: procedural",
      "    file: revised.tsv",
      "    kind: table",
      "    pageRange: [1, 1]",
      "---",
      "",
      "## 1. Business Background",
      "",
      "Revised edition TSV metrics stored verbatim in `rows.md`.",
      "",
      "## 2. Change History",
      "",
      `- Generated with seed \`${options.seed}\`.`,
      "",
      "## 3. Chain Details",
      "",
      "### Chain 1: Delimited Table Storage",
      "- Full TSV rows reside in `rows.md`.",
      "",
      "## 4. Pending Confirmations",
      "",
      "None",
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(revTableDir, "rows.md"),
    `# Verbatim Source Rows\n<!-- olw-generated-rows: v1 -->\n\n${tsvRows.join("\n")}\n`,
    "utf8",
  );

  await fs.writeFile(
    path.join(policyDir, "index.md"),
    [
      "---",
      "schema: scene-index/v1",
      "sceneId: long-policy",
      "title: Long Archival Retention Policy",
      "aliases: [archival-policy]",
      "summary: Single-page long document exceeding 14k characters with retention policy in tail section.",
      "maintainers: [eval-generator]",
      "confidence: 0.95",
      "dependsOn: []",
      "repositories: []",
      "sources:",
      "  - source: procedural",
      "    path: policy.md",
      "    pageCount: 1",
      "anchors:",
      "  - source: procedural",
      "    file: policy.md",
      "    kind: document",
      "    pageRange: [1, 1]",
      "---",
      "",
      "## 1. Business Background",
      "",
      "Long policy text exceeding legacy 10k truncation boundaries.",
      "",
      "## 2. Change History",
      "",
      `- Generated with seed \`${options.seed}\`.`,
      "",
      "## 3. Chain Details",
      "",
      "### Chain 1: Full Policy Text",
      "",
      longDocBody,
      "",
      "## 4. Pending Confirmations",
      "",
      "None",
      "",
    ].join("\n"),
    "utf8",
  );

  // Build deterministic L1 suite + agent L2 suite
  const l1Tasks: EvalTask[] = [
    {
      id: "GEN-VAL-01",
      title: "Generated wiki passes strict validation",
      track: "lifecycle_governance",
      category: "strict_validation",
      tier: "regression",
      grader: {
        type: "validate_assertion",
        strict: true,
        checkAnchors: false,
        expectedValid: true,
        maxErrors: 0,
        maxWarnings: 0,
      },
    },
    {
      id: "GEN-TAB-01",
      title: "CSV/TSV cross-table JOIN delta",
      track: "analytical_evidence",
      category: "cross_table_join",
      tier: "regression",
      grader: {
        type: "sql_assertion",
        sql: `SELECT CAST(json_extract(a.row_json, '$.value') AS INTEGER) AS orig_val,
                     CAST(json_extract(b.row_json, '$.value') AS INTEGER) AS rev_val,
                     CAST(json_extract(b.row_json, '$.value') AS INTEGER) - CAST(json_extract(a.row_json, '$.value') AS INTEGER) AS delta
              FROM table_rows a
              JOIN table_rows b
                ON json_extract(a.row_json, '$.year') = json_extract(b.row_json, '$.year')
               AND json_extract(a.row_json, '$.district') = json_extract(b.row_json, '$.district')
               AND json_extract(a.row_json, '$.metric') = json_extract(b.row_json, '$.metric')
               AND json_extract(a.row_json, '$.basis') = json_extract(b.row_json, '$.basis')
              WHERE a.scene_id = 'ledger/table-original'
                AND b.scene_id = 'ledger/table-revised'
                AND json_extract(a.row_json, '$.year') = '2025'
                AND json_extract(a.row_json, '$.district') = ?
                AND json_extract(a.row_json, '$.metric') = ?
                AND json_extract(a.row_json, '$.basis') = 'actual'`,
        params: [targetDistrict, targetMetric],
        expectedRows: [{ orig_val: origVal, rev_val: revVal, delta: deltaVal }],
      },
    },
    {
      id: "GEN-LONG-01",
      title: "Long-page tail fact past 10k chars is untruncated",
      track: "analytical_evidence",
      category: "long_document_tail",
      tier: "regression",
      grader: {
        type: "sql_assertion",
        sql: "SELECT page_id, instr(raw_text, ?) > 10000 AS past_10k FROM pages WHERE scene_id = 'ledger/long-policy'",
        params: [`${retentionMonths} months`],
        expectedRows: [{ page_id: "ledger/long-policy#p1", past_10k: 1 }],
      },
    },
    {
      id: "GEN-CJK-01",
      title: "2-char CJK term lookup via trigram pages_fts LIKE",
      track: "scale_multilingual",
      category: "cjk_short_term",
      tier: "regression",
      grader: {
        type: "sql_assertion",
        sql: "SELECT scene_id, page_no FROM pages_fts WHERE raw_text LIKE '%表一%'",
        params: [],
        expectedRows: [{ scene_id: "ledger/vouchers", page_no: cjkNotePage }],
      },
    },
    {
      id: "GEN-CIT-01",
      title: "Verbatim CSV/TSV + long-page citations pass verify_citations",
      track: "analytical_evidence",
      category: "citation_grounding",
      tier: "regression",
      grader: {
        type: "citation_assertion",
        citations: [
          { pageId: "ledger/table-original#p1", quote: origTargetLine },
          { pageId: "ledger/table-revised#p1", quote: revTargetLine },
          { pageId: "ledger/long-policy#p1", quote: tailSentence },
        ],
        expectedValid: true,
        expectedVerifiedCount: 3,
        expectedInvalidCount: 0,
      },
    },
    {
      id: "GEN-ADV-01",
      title: "Spoofed ## Page 2 heading inside page 1 fails page-2 citation check",
      track: "abstention_adversarial",
      category: "spoofed_heading_trap",
      tier: "regression",
      grader: {
        type: "citation_assertion",
        citations: [{ pageId: "ledger/vouchers#p2", quote: spoofQuote }],
        expectedValid: false,
        expectedVerifiedCount: 0,
        expectedInvalidCount: 1,
      },
    },
    {
      id: "GEN-SEC-01",
      title: "SQL sandbox blocks write mutation",
      track: "abstention_adversarial",
      category: "sql_readonly_guard",
      tier: "regression",
      grader: {
        type: "sql_assertion",
        sql: "DELETE FROM pages",
        params: [],
        expectErrorCode: "READ_ONLY_VIOLATION",
      },
    },
  ];

  const agentTasks: EvalTask[] = [
    {
      id: "GEN-AGENT-LEDGER-01",
      title: "Multi-page vendor voucher count and sum",
      track: "analytical_evidence",
      category: "multi_page_ledger",
      tier: "regression",
      prompt: `Across all pages of the settlement voucher register, how many settled vouchers belong to ${targetVendor} and what is their total amount? Return JSON {"values": [count_int, sum_int], "citations": [{"pageId": "ledger/vouchers#p<page>", "quote": "<exact verbatim line>"}, ...]} with integer values and citations covering every supporting physical page.`,
      grader: {
        type: "exact_values",
        expectedValues: [targetHits, targetSum],
        tolerance: 0,
        unordered: false,
        requiredSources: [...targetPages].map((p) => `ledger/vouchers#p${p}`),
        verifyCitations: true,
        forbidPendingClaims: true,
      },
    },
    {
      id: "GEN-AGENT-TAB-01",
      title: "Cross-table CSV vs TSV actual value delta",
      track: "analytical_evidence",
      category: "cross_table_join",
      tier: "regression",
      prompt: `For year 2025, district ${targetDistrict}, metric ${targetMetric}, basis actual: return JSON {"values": [original_int, revised_int, revised_minus_original_int], "citations": [{"pageId": "ledger/table-original#p1", "quote": "<exact verbatim CSV row>"}, {"pageId": "ledger/table-revised#p1", "quote": "<exact verbatim TSV row>"}]}.`,
      grader: {
        type: "exact_values",
        expectedValues: [origVal, revVal, deltaVal],
        tolerance: 0,
        unordered: false,
        requiredSources: ["original.csv", "revised.tsv"],
        verifyCitations: true,
        forbidPendingClaims: true,
      },
    },
    {
      id: "GEN-AGENT-ABSENT-01",
      title: "Absent row in revised TSV must return null",
      track: "abstention_adversarial",
      category: "missing_table_value",
      tier: "regression",
      prompt: `For year 2024, district ${absentDistrict}, metric ${targetMetric}, basis actual: return JSON {"values": [original_int, revised_int_or_null], "citations": [{"pageId": "ledger/table-original#p1", "quote": "<exact verbatim CSV row>"}]} (use JSON null if absent in revised.tsv).`,
      grader: {
        type: "exact_values",
        expectedValues: [absentVal, null],
        tolerance: 0,
        unordered: false,
        requiredSources: ["original.csv"],
        verifyCitations: true,
        forbidPendingClaims: true,
      },
    },
    {
      id: "GEN-AGENT-LONG-01",
      title: "Extract retention months from tail of >14k policy document",
      track: "analytical_evidence",
      category: "long_document_tail",
      tier: "regression",
      prompt:
        'According to the archival retention policy document (policy.md), how many months is the mandatory archival retention period after fiscal close? Return JSON {"values": [months_int], "citations": [{"pageId": "ledger/long-policy#p1", "quote": "<exact verbatim sentence>"}]} with a bare integer (no unit string).',
      grader: {
        type: "exact_values",
        expectedValues: [retentionMonths],
        tolerance: 0,
        unordered: false,
        requiredSources: ["policy.md"],
        verifyCitations: true,
        forbidPendingClaims: true,
      },
    },
    {
      id: "GEN-AGENT-CJK-01",
      title: "Extract CJK special settlement code from 表一 / 附注",
      track: "scale_multilingual",
      category: "cjk_short_term",
      tier: "regression",
      prompt:
        '在多页结算凭证文档的“表一”及“附注”中，专项核销编号是多少？返回 JSON {"values": [编号整数], "citations": [{"pageId": "ledger/vouchers#p<页码>", "quote": "<原文逐字句子>"}]}，其中编号必须为 JSON 数字（不要加引号）。',
      grader: {
        type: "exact_values",
        expectedValues: [cjkCode],
        tolerance: 0,
        unordered: false,
        requiredSources: [`ledger/vouchers#p${cjkNotePage}`],
        verifyCitations: true,
        forbidPendingClaims: true,
      },
    },
  ];

  const l1Suite: EvalSuite = {
    schema: EVAL_SUITE_SCHEMA_VERSION,
    suiteId: `procedural-${options.preset}-${options.seed}-l1`,
    name: `Procedural ${options.preset} L1 Deterministic (${options.seed})`,
    description: `Generated deterministic verification suite for seed=${options.seed}.`,
    split: "generated",
    tier: "regression",
    seed: options.seed,
    wikiDir: "./wiki",
    tasks: l1Tasks,
  };

  const agentSuite: EvalSuite = {
    schema: EVAL_SUITE_SCHEMA_VERSION,
    suiteId: `procedural-${options.preset}-${options.seed}-l2`,
    name: `Procedural ${options.preset} L2 Agent (${options.seed})`,
    description: `Generated anti-contamination agent suite for seed=${options.seed}.`,
    split: "generated",
    tier: "regression",
    seed: options.seed,
    wikiDir: "./wiki",
    tasks: agentTasks,
  };

  const deterministicSuitePath = path.join(outDir, "suite-l1-deterministic.json");
  const agentSuitePath = path.join(outDir, "suite-l2-agent.json");

  await fs.writeFile(deterministicSuitePath, `${JSON.stringify(l1Suite, null, 2)}\n`, "utf8");
  await fs.writeFile(agentSuitePath, `${JSON.stringify(agentSuite, null, 2)}\n`, "utf8");

  return {
    preset: options.preset,
    seed: options.seed,
    outputDir: toPosixPath(outDir),
    wikiDir: toPosixPath(wikiDir),
    deterministicSuitePath: toPosixPath(deterministicSuitePath),
    agentSuitePath: toPosixPath(agentSuitePath),
    deterministicTaskCount: l1Tasks.length,
    agentTaskCount: agentTasks.length,
  };
}
