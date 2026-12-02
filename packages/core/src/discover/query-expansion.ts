import type { PrecomputedWikiIndex } from "./index-builder.js";
import { designatorRows, getSceneDesignatorDf, getSceneTermDf, termRows } from "./postings.js";
import type { PreparedQueryPlan } from "./scoring.js";

const COMPARISON_GLUE_WORDS = new Set([
  "compare",
  "comparing",
  "comparison",
  "between",
  "versus",
  "vs",
  "and",
  "or",
  "for",
  "with",
  "from",
  "into",
  "the",
  "of",
  "in",
  "on",
  "to",
  "by",
]);

export function expandMultiEntitySingleQuery(
  rawQuery: string,
  plan: PreparedQueryPlan,
  index: PrecomputedWikiIndex,
  scope?: Set<number>,
): string[] {
  if (!plan.useCorpusIdf) {
    return [rawQuery];
  }
  const { tokenized, groupIdf } = plan;
  if (tokenized.groups.length < 2) {
    return [rawQuery];
  }

  const entityClusters: Array<{
    text: string;
    groupIndices: number[];
    designators: string[];
    primaryLower: string;
  }> = [];
  const entityGroupIndices = new Set<number>();

  for (let i = 0; i < tokenized.groups.length; i++) {
    if (entityGroupIndices.has(i)) {
      continue;
    }
    const g = tokenized.groups[i]!;
    const idf = groupIdf[i]!;
    const isModelOrDesignator =
      Boolean(g.designators && g.designators.length > 0) ||
      /^[a-z]{1,6}-[a-z0-9]{2,}(?:-[a-z0-9]+)*$/.test(g.primary);
    if (!isModelOrDesignator || idf.docRatio > 0.08) {
      continue;
    }

    const hasCorpusPresence =
      getSceneTermDf(index, g.primary) > 0 ||
      (g.designators?.some((d) => getSceneDesignatorDf(index, d) > 0) ?? false);
    if (!hasCorpusPresence) {
      continue;
    }

    // Coalesce an immediately following rare model-variant token (e.g. "b-52" + "rmp" -> "b-52 rmp")
    const nextGroup = tokenized.groups[i + 1];
    const nextIdf = groupIdf[i + 1];
    if (
      nextGroup &&
      nextIdf &&
      !nextGroup.designators?.length &&
      /^[a-z0-9]{2,6}$/.test(nextGroup.primary) &&
      nextIdf.docRatio <= 0.08 &&
      getSceneTermDf(index, `${g.primary} ${nextGroup.primary}`) > 0
    ) {
      entityGroupIndices.add(i);
      entityGroupIndices.add(i + 1);
      entityClusters.push({
        text: `${g.primary} ${nextGroup.primary}`,
        groupIndices: [i, i + 1],
        designators: g.designators ?? [],
        primaryLower: `${g.primary} ${nextGroup.primary}`,
      });
      i += 1;
      continue;
    }

    entityGroupIndices.add(i);
    entityClusters.push({
      text: g.primary,
      groupIndices: [i],
      designators: g.designators ?? [],
      primaryLower: g.primary,
    });
  }

  if (entityClusters.length < 2) {
    return [rawQuery];
  }

  // Only decompose into per-entity RRF sub-queries when NO single scene contains all entities together
  const entityRows = entityClusters
    .map((ent) => {
      const rows = new Set(termRows(index, ent.primaryLower));
      for (const key of ent.designators)
        for (const row of designatorRows(index, key).keys()) rows.add(row);
      return rows;
    })
    .sort((left, right) => left.size - right.size);
  const singleSceneCoversAll = Array.from(entityRows[0]!).some(
    (row) => (!scope || scope.has(row)) && entityRows.every((rows) => rows.has(row)),
  );
  if (singleSceneCoversAll) {
    return [rawQuery];
  }

  const sharedContextTokens: string[] = [];
  for (let i = 0; i < tokenized.groups.length; i++) {
    if (entityGroupIndices.has(i)) {
      continue;
    }
    const tok = tokenized.groups[i]!.primary;
    if (!COMPARISON_GLUE_WORDS.has(tok)) {
      sharedContextTokens.push(tok);
    }
  }
  const sharedContext = sharedContextTokens.join(" ");

  return [
    rawQuery,
    ...entityClusters.map((ent) => (sharedContext ? `${ent.text} ${sharedContext}` : ent.text)),
  ];
}
