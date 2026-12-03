import type { PrecomputedWikiIndex } from "./index-builder.js";
import { designatorRows, getSceneDesignatorDf, getSceneTermDf, termRows } from "./postings.js";
import type { PreparedQueryPlan } from "./scoring.js";

import { tokenizeDiscoveryQuery, type TokenizedQueryGroup } from "./tokenizer.js";

const queryText = (g: TokenizedQueryGroup) =>
  g.canonicalInstant && !/(?:z|[+-]\d{2}:?\d{2})$/.test(g.primary) ? `UTC ${g.primary}` : g.primary;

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

const trailingInstruction =
  /([.?!。？！])\s*(?:(?:if (?:unknowable|none exists|cannot be determined)|use null if none exists)[^.?!。？！]*|无依据返回\s*\[null\]|(?:return|give|output|依次输出|依次给|按|请?给)\s*\[([^\]]+)\][^.?!。？！[\]]*)[.?!。？！]?\s*$/i;
const unitPattern = /\b[A-Z]{2,4}h?\b/g;
const formatWords = new Set(["YYYY", "MM", "DD", "NULL", "YES", "NO", "ID"]);

export function stripTrailingOutputInstruction(query: string): string {
  let prefix = query;
  const units = new Set<string>();
  for (;;) {
    const directive = trailingInstruction.exec(prefix);
    if (!directive || prefix.slice(0, directive.index).trim().length < 12) break;
    for (const unit of directive[2]?.match(unitPattern) ?? [])
      if (!formatWords.has(unit)) units.add(unit);
    prefix = prefix.slice(0, directive.index + 1);
  }
  for (const present of prefix.match(unitPattern) ?? []) units.delete(present);
  return [prefix, ...units].join(" ");
}

function questionClauses(query: string, index: PrecomputedWikiIndex, scope?: Set<number>) {
  if (scope || index.sceneCount < 8 || !/[?？]/.test(query)) return [query];
  let clauses = query
    .split(/(?<=[?？])\s*/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  if (clauses.length === 1 && query.match(/[?？]/g)?.length === 1)
    clauses = query
      .split(/,\s+and\s+|;\s+|，以及|；/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6);
  if (clauses.length < 2 || clauses.length > 4) return [query];
  const terms = clauses.map(
    (clause) =>
      new Set(
        tokenizeDiscoveryQuery(clause).groups.flatMap((g) => [g.primary, ...(g.subTokens ?? [])]),
      ),
  );
  const specific = (term: string) => {
    if ((index.domainIdentityMap.get(term)?.length ?? Infinity) <= 2) return true;
    const df = getSceneTermDf(index, term);
    return df > 0 && df <= index.sceneCount * 0.25;
  };
  const distinct = terms.filter((set) =>
    [...set].some((t) => !terms.every((other) => other.has(t)) && specific(t)),
  );
  return distinct.length >= 2 ? [query, ...clauses] : [query];
}

export function expandMultiEntitySingleQuery(
  rawQuery: string,
  plan: PreparedQueryPlan,
  index: PrecomputedWikiIndex,
  scope?: Set<number>,
): string[] {
  const entities = expandEntities(rawQuery, plan, index, scope);
  return entities.length === 1 ? questionClauses(rawQuery, index, scope) : entities;
}

function expandEntities(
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

  let entityClusters: Array<{
    text: string;
    groupIndices: number[];
    designators: string[];
    primaryLower: string;
    canonicalInstant?: string;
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
    const slashKey = /^[a-z][a-z0-9_-]*(?:\/[a-z0-9_-]+)+$/.test(g.primary);
    const threshold = g.isCompoundTimestamp
      ? 0.15
      : slashKey
        ? 0.3
        : isModelOrDesignator
          ? 0.08
          : 0;
    if (!threshold || idf.docRatio > threshold) {
      continue;
    }

    const hasCorpusPresence =
      getSceneTermDf(index, g.primary) > 0 ||
      (!!g.canonicalInstant && getSceneTermDf(index, g.canonicalInstant) > 0) ||
      (slashKey && getSceneTermDf(index, g.primary.replace(/[/_]+/g, "-")) > 0) ||
      (g.designators?.some((d) => getSceneDesignatorDf(index, d) > 0) ?? false);
    if (!hasCorpusPresence) {
      continue;
    }

    // Coalesce an immediately following rare model-variant token (e.g. "b-52" + "rmp" -> "b-52 rmp")
    const nextGroup = tokenized.groups[i + 1];
    const nextIdf = groupIdf[i + 1];
    if (
      isModelOrDesignator &&
      !slashKey &&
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
      text: queryText(g),
      canonicalInstant: g.canonicalInstant,
      groupIndices: [i],
      designators: g.designators ?? [],
      primaryLower: g.primary,
    });
  }

  if (entityClusters.length < 2) {
    return [rawQuery];
  }

  // Only decompose into per-entity RRF sub-queries when NO single scene contains all entities together
  const clusters = entityClusters
    .map((entity) => {
      const rows = new Set(termRows(index, entity.primaryLower));
      if (entity.canonicalInstant)
        for (const row of termRows(index, entity.canonicalInstant)) rows.add(row);
      if (entity.primaryLower.includes("/"))
        for (const row of termRows(index, entity.primaryLower.replace(/[/_]+/g, "-")))
          rows.add(row);
      for (const key of entity.designators)
        for (const row of designatorRows(index, key).keys()) rows.add(row);
      if (scope) for (const row of rows) if (!scope.has(row)) rows.delete(row);
      return { entity, rows };
    })
    .filter((c) => c.rows.size);
  const intersects = (a: Set<number>, b: Set<number>) => {
    for (const row of a) if (b.has(row)) return true;
    return false;
  };
  const shared = new Set<(typeof clusters)[number]>();
  for (const [i, a] of clusters.entries())
    for (const b of clusters.slice(i + 1)) {
      if (intersects(a.rows, b.rows)) continue;
      for (const c of clusters)
        if (intersects(a.rows, c.rows) && intersects(b.rows, c.rows)) shared.add(c);
    }
  const peers = clusters.filter((c) => !shared.has(c));
  if (peers.length < 2 || [...peers[0]!.rows].some((row) => peers.every((c) => c.rows.has(row))))
    return [rawQuery];
  entityClusters = peers.map((c) => c.entity);
  entityGroupIndices.clear();
  for (const ent of entityClusters) for (const i of ent.groupIndices) entityGroupIndices.add(i);

  const sharedContextTokens: string[] = [];
  for (let i = 0; i < tokenized.groups.length; i++) {
    if (entityGroupIndices.has(i)) {
      continue;
    }
    const tok = queryText(tokenized.groups[i]!);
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
