import fs from "node:fs/promises";
import path from "node:path";
import { toPosixPath } from "@open-livex-wiki/core";
import {
  CONSUMPTION_MISMATCH_KINDS,
  type ConsumptionLogEntry,
  type ConsumptionMismatchKind,
  parseConsumptionLogs,
} from "./schemas.js";

export interface MismatchedSceneSummary {
  sceneId: string;
  count: number;
  kinds: Record<ConsumptionMismatchKind, number>;
}

export interface ConsumptionTelemetrySummary {
  generatedAt: string;
  totalTasks: number;
  totalSelectedScenes: number;
  totalRelevantScenes: number;
  totalAdoptedScenes: number;
  totalWikiSupportedNeeds: number;
  totalNeeds: number;
  relevanceRate: number;
  adoptionRate: number;
  adoptionAmongRelevantRate: number;
  wikiSupportRate: number;
  totalMismatches: number;
  mismatchCounts: Record<ConsumptionMismatchKind, number>;
  topMismatchedScenes: MismatchedSceneSummary[];
  domainQueryCounts: Record<string, number>;
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

function normalizeUnique(values: string[]): string[] {
  const set = new Set<string>();
  for (const v of values) {
    const norm = toPosixPath(v.trim());
    if (norm.length > 0) {
      set.add(norm);
    }
  }
  return Array.from(set);
}

/**
 * Analyzes offline or online consumption telemetry logs to measure relevance rate,
 * adoption rate, wiki need-support rate, and mismatch breakdown by root cause.
 */
export function analyzeConsumptionLogs(
  entries: ConsumptionLogEntry[],
): ConsumptionTelemetrySummary {
  let totalSelectedScenes = 0;
  let totalRelevantScenes = 0;
  let totalAdoptedScenes = 0;
  let totalAdoptedRelevantScenes = 0;
  let totalWikiSupportedNeeds = 0;
  let totalNeeds = 0;
  let totalMismatches = 0;

  const mismatchCounts: Record<ConsumptionMismatchKind, number> = {
    stale_code: 0,
    missing_chain: 0,
    broken_anchor: 0,
    uncovered_scene: 0,
  };

  const sceneMismatchMap = new Map<
    string,
    { count: number; kinds: Record<ConsumptionMismatchKind, number> }
  >();
  const domainQueryCounts: Record<string, number> = {};

  for (const entry of entries) {
    const selected = normalizeUnique(entry.selectedScenes);
    const relevantSet = new Set(normalizeUnique(entry.relevantScenes));
    const adoptedSet = new Set(normalizeUnique(entry.adoptedScenes));
    const domains = normalizeUnique(entry.queriedDomains);

    const relevantSelected = selected.filter((s) => relevantSet.has(s));
    const adoptedSelected = selected.filter((s) => adoptedSet.has(s));
    const adoptedRelevantSelected = relevantSelected.filter((s) => adoptedSet.has(s));

    totalSelectedScenes += selected.length;
    totalRelevantScenes += relevantSelected.length;
    totalAdoptedScenes += adoptedSelected.length;
    totalAdoptedRelevantScenes += adoptedRelevantSelected.length;
    totalWikiSupportedNeeds += Math.min(entry.wikiSupportedNeeds, entry.totalNeeds);
    totalNeeds += entry.totalNeeds;

    for (const domainId of domains) {
      domainQueryCounts[domainId] = (domainQueryCounts[domainId] ?? 0) + 1;
    }

    for (const mismatch of entry.mismatches ?? []) {
      totalMismatches += 1;
      mismatchCounts[mismatch.kind] += 1;

      const sceneId = toPosixPath(mismatch.sceneId.trim());
      let sceneRecord = sceneMismatchMap.get(sceneId);
      if (!sceneRecord) {
        sceneRecord = {
          count: 0,
          kinds: {
            stale_code: 0,
            missing_chain: 0,
            broken_anchor: 0,
            uncovered_scene: 0,
          },
        };
        sceneMismatchMap.set(sceneId, sceneRecord);
      }
      sceneRecord.count += 1;
      sceneRecord.kinds[mismatch.kind] += 1;
    }
  }

  const relevanceRate =
    totalSelectedScenes > 0 ? round4(Math.min(1, totalRelevantScenes / totalSelectedScenes)) : 0;
  const adoptionRate =
    totalSelectedScenes > 0 ? round4(Math.min(1, totalAdoptedScenes / totalSelectedScenes)) : 0;
  const adoptionAmongRelevantRate =
    totalRelevantScenes > 0
      ? round4(Math.min(1, totalAdoptedRelevantScenes / totalRelevantScenes))
      : 0;
  const wikiSupportRate =
    totalNeeds > 0 ? round4(Math.min(1, totalWikiSupportedNeeds / totalNeeds)) : 0;

  const topMismatchedScenes: MismatchedSceneSummary[] = Array.from(sceneMismatchMap.entries())
    .map(([sceneId, info]) => ({
      sceneId,
      count: info.count,
      kinds: info.kinds,
    }))
    .sort((a, b) => b.count - a.count || a.sceneId.localeCompare(b.sceneId));

  return {
    generatedAt: new Date().toISOString(),
    totalTasks: entries.length,
    totalSelectedScenes,
    totalRelevantScenes,
    totalAdoptedScenes,
    totalWikiSupportedNeeds,
    totalNeeds,
    relevanceRate,
    adoptionRate,
    adoptionAmongRelevantRate,
    wikiSupportRate,
    totalMismatches,
    mismatchCounts,
    topMismatchedScenes,
    domainQueryCounts,
  };
}

/**
 * Loads a consumption log JSON file from disk and analyzes it.
 */
export async function analyzeConsumptionLogFile(
  logPath: string,
): Promise<ConsumptionTelemetrySummary> {
  const rawText = await fs.readFile(path.resolve(logPath), "utf8");
  const entries = parseConsumptionLogs(JSON.parse(rawText) as unknown);
  return analyzeConsumptionLogs(entries);
}

function fmtPct(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

const MISMATCH_LABELS: Record<ConsumptionMismatchKind, string> = {
  stale_code: "Stale Code (代码基线过期)",
  missing_chain: "Missing Chain (核心链路遗漏)",
  broken_anchor: "Broken Anchor (定位锚点失效)",
  uncovered_scene: "Uncovered Scene (场景未覆盖)",
};

/**
 * Formats a `ConsumptionTelemetrySummary` as a GitHub-flavored Markdown report.
 */
export function formatConsumptionSummaryMarkdown(summary: ConsumptionTelemetrySummary): string {
  const lines: string[] = [];

  lines.push("# Wiki Consumption Telemetry Report");
  lines.push("");
  lines.push(`- **Tasks Observed**: ${summary.totalTasks}`);
  lines.push(`- **Selected Scenes**: ${summary.totalSelectedScenes}`);
  lines.push(
    `- **Total Knowledge Needs**: ${summary.totalNeeds} (${summary.totalWikiSupportedNeeds} supported by Wiki)`,
  );
  lines.push("");

  lines.push("## 1. Core Consumption Metrics");
  lines.push("");
  lines.push("| Metric | Rate | Counts |");
  lines.push("| --- | ---: | --- |");
  lines.push(
    `| Relevance Rate (知识相关率) | **${fmtPct(summary.relevanceRate)}** | ${summary.totalRelevantScenes} / ${summary.totalSelectedScenes} selected |`,
  );
  lines.push(
    `| Adoption Rate (知识采纳率) | **${fmtPct(summary.adoptionRate)}** | ${summary.totalAdoptedScenes} / ${summary.totalSelectedScenes} selected |`,
  );
  lines.push(
    `| Adoption Among Relevant | ${fmtPct(summary.adoptionAmongRelevantRate)} | ${summary.totalAdoptedScenes} / ${summary.totalRelevantScenes} relevant |`,
  );
  lines.push(
    `| Wiki Support Rate (知识库支撑占比) | **${fmtPct(summary.wikiSupportRate)}** | ${summary.totalWikiSupportedNeeds} / ${summary.totalNeeds} needs |`,
  );
  lines.push("");

  lines.push("## 2. Mismatch Breakdown");
  lines.push("");
  lines.push("| Mismatch Category | Count |");
  lines.push("| --- | ---: |");
  for (const kind of CONSUMPTION_MISMATCH_KINDS) {
    lines.push(`| ${MISMATCH_LABELS[kind]} | ${summary.mismatchCounts[kind]} |`);
  }
  lines.push(`| **Total Mismatches** | **${summary.totalMismatches}** |`);
  lines.push("");

  if (summary.topMismatchedScenes.length > 0) {
    lines.push("## 3. Top Mismatched Scenes");
    lines.push("");
    lines.push("| Scene ID | Total | Stale Code | Missing Chain | Broken Anchor | Uncovered |");
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
    for (const item of summary.topMismatchedScenes) {
      lines.push(
        `| \`${item.sceneId}\` | ${item.count} | ${item.kinds.stale_code} | ${item.kinds.missing_chain} | ${item.kinds.broken_anchor} | ${item.kinds.uncovered_scene} |`,
      );
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}
