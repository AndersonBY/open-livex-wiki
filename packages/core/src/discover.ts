import { getRelations } from "./relations.js";
import { escapeRegExp } from "./utils/regexp.js";
import type { IndexedDocument } from "./discover/document-types.js";
import {
  type PrecomputedWikiIndex,
  continuationChain,
  fullContinuationChainRows,
  getPrecomputedDomains,
  getPrecomputedWikiIndex,
} from "./discover/index-builder.js";
import { termRows } from "./discover/postings.js";
import {
  expandMultiEntitySingleQuery,
  stripTrailingOutputInstruction,
} from "./discover/query-expansion.js";
import { filterWeakBodyOnlyHits, rankSceneCandidates } from "./discover/scene-ranking.js";
import {
  buildPreparedQueryPlan,
  evaluatePreparedQuery,
  type PreparedQueryPlan,
} from "./discover/scoring.js";
import { extractMatchSnippet, pinpointSubSceneMatches } from "./discover/subscene.js";
import { FIELD_DISPLAY_ORDER } from "./discover/term-scoring.js";
import type {
  DiscoverDomainsOptions,
  DiscoverScenesOptions,
  DomainDiscoveryItem,
  LoadedWiki,
  RelationsDirection,
  SceneDoc,
  SceneDiscoveryItem,
} from "./types.js";

export {
  type DesignatorMention,
  extractDesignatorMentions,
  extractDesignatorTokens,
  normalizeDesignatorToken,
  sourceYearMentions,
} from "./discover/designators.js";
export { inspectSceneCoverageData } from "./discover/index-builder.js";
export { formatAnchorSummaryLabel, toMatchedAnchorSummary } from "./discover/scene-document.js";
export {
  type TokenizedDiscoveryQuery,
  type TokenizedQueryGroup,
  tokenizeDiscoveryQuery,
} from "./discover/tokenizer.js";

function collectActiveQueries(query?: string, queries?: string[]): string[] {
  const active: string[] = [];
  if (query?.trim()) {
    active.push(query.trim());
  }
  for (const q of queries ?? []) {
    const trimmed = q.trim();
    if (trimmed && !active.includes(trimmed)) {
      active.push(trimmed);
    }
  }
  return active;
}

function applyLimit<T>(items: T[], limit?: number): T[] {
  if (limit === undefined) {
    return items;
  }
  if (limit <= 0) {
    return [];
  }
  return items.slice(0, limit);
}

/**
 * Level-1 progressive discovery: returns compact 1-entry-per-domain summaries and aliases.
 */
export function discoverDomains(
  wiki: LoadedWiki,
  options: DiscoverDomainsOptions = {},
): DomainDiscoveryItem[] {
  const includeInfra = options.includeInfrastructure ?? true;
  const activeQueries = collectActiveQueries(options.query, options.queries);

  if (activeQueries.length === 0) {
    const out: DomainDiscoveryItem[] = [];
    for (const domain of wiki.domains.values()) {
      if (!includeInfra && domain.isInfrastructureDomain) {
        continue;
      }
      out.push({
        domainId: domain.domainId,
        title: domain.frontmatter.title,
        aliases: domain.frontmatter.aliases,
        summary: domain.frontmatter.summary,
        maintainers: domain.frontmatter.maintainers,
        isInfrastructureDomain: domain.isInfrastructureDomain,
        sceneCount: domain.sceneIds.length,
        relativePath: domain.relativePath,
      });
    }
    out.sort((a, b) => a.domainId.localeCompare(b.domainId));
    return applyLimit(out, options.limit);
  }

  const index = getPrecomputedWikiIndex(wiki);
  const allDomains = getPrecomputedDomains(wiki, index);
  const candidateDomains = allDomains.filter(
    (entry) => includeInfra || !entry.domain.isInfrastructureDomain,
  );
  const domainDocById = new Map<string, IndexedDocument>(
    candidateDomains.map((d) => [d.domain.domainId, d.doc]),
  );

  function runSingleDomainQuery(q: string): Array<{
    item: DomainDiscoveryItem;
    snippetTerms?: string[];
  }> {
    const plan = buildPreparedQueryPlan(q, index);
    const hits: Array<{
      item: DomainDiscoveryItem;
      score: number;
      matchedFields?: string[];
      snippetTerms?: string[];
    }> = [];
    for (const { domain, doc } of candidateDomains) {
      const evalRes = evaluatePreparedQuery(plan, doc, false);
      if (evalRes.score <= 0) {
        continue;
      }
      const item: DomainDiscoveryItem = {
        domainId: domain.domainId,
        title: domain.frontmatter.title,
        aliases: domain.frontmatter.aliases,
        summary: domain.frontmatter.summary,
        maintainers: domain.frontmatter.maintainers,
        isInfrastructureDomain: domain.isInfrastructureDomain,
        sceneCount: domain.sceneIds.length,
        relativePath: domain.relativePath,
        score: evalRes.score,
        ...(evalRes.matchedFields.length > 0 ? { matchedFields: evalRes.matchedFields } : {}),
      };
      hits.push({
        item,
        score: evalRes.score,
        matchedFields: item.matchedFields,
        snippetTerms: evalRes.bodySnippetTerms,
      });
    }
    const filtered = filterWeakBodyOnlyHits(hits);
    filtered.sort((a, b) => b.score - a.score || a.item.domainId.localeCompare(b.item.domainId));
    return filtered;
  }

  if (activeQueries.length === 1) {
    const limited = applyLimit(runSingleDomainQuery(activeQueries[0]!), options.limit);
    return limited.map(({ item, snippetTerms }) => {
      if (!snippetTerms || snippetTerms.length === 0) {
        return item;
      }
      const doc = domainDocById.get(item.domainId);
      const snippet = doc
        ? extractMatchSnippet(doc.rawSnippetSources, snippetTerms, 80)
        : undefined;
      return snippet ? { ...item, matchSnippet: snippet } : item;
    });
  }

  // Multi-query Reciprocal Rank Fusion (RRF) across sub-queries
  const fusedById = new Map<
    string,
    {
      base: DomainDiscoveryItem;
      rrfSum: number;
      maxRawScore: number;
      bestRank: number;
      fields: Set<string>;
      bestSnippetTerms?: string[];
    }
  >();

  for (const q of activeQueries) {
    const subResults = runSingleDomainQuery(q);
    const topScore = Math.max(1, subResults[0]?.item.score ?? 1);
    const rrfWindow = Math.min(subResults.length, 30);
    for (let idx = 0; idx < rrfWindow; idx++) {
      const { item, snippetTerms } = subResults[idx]!;
      const rank = idx + 1;
      const rawScore = item.score ?? 0;
      const rrfContribution = 1200 / (1 + rank) + 40 * (rawScore / topScore);
      const existing = fusedById.get(item.domainId);
      if (!existing) {
        fusedById.set(item.domainId, {
          base: item,
          rrfSum: rrfContribution,
          maxRawScore: rawScore,
          bestRank: rank,
          fields: new Set(item.matchedFields ?? []),
          bestSnippetTerms: snippetTerms,
        });
      } else {
        existing.rrfSum += rrfContribution;
        existing.maxRawScore = Math.max(existing.maxRawScore, rawScore);
        for (const f of item.matchedFields ?? []) {
          existing.fields.add(f);
        }
        if (rank < existing.bestRank && snippetTerms?.length) {
          existing.bestRank = rank;
          existing.bestSnippetTerms = snippetTerms;
        } else if (!existing.bestSnippetTerms && snippetTerms?.length) {
          existing.bestSnippetTerms = snippetTerms;
        }
      }
    }
  }

  const sortedEntries = Array.from(fusedById.values())
    .map((entry) => ({
      entry,
      fusedScore: Math.round(entry.rrfSum + 0.15 * entry.maxRawScore),
    }))
    .sort(
      (a, b) =>
        b.fusedScore - a.fusedScore || a.entry.base.domainId.localeCompare(b.entry.base.domainId),
    );

  return applyLimit(sortedEntries, options.limit).map(({ entry, fusedScore }) => {
    const orderedFields = FIELD_DISPLAY_ORDER.filter((f) => entry.fields.has(f));
    const doc = domainDocById.get(entry.base.domainId);
    const snippet =
      doc && entry.bestSnippetTerms?.length
        ? extractMatchSnippet(doc.rawSnippetSources, entry.bestSnippetTerms, 80)
        : undefined;
    return {
      ...entry.base,
      score: fusedScore,
      ...(orderedFields.length > 0 ? { matchedFields: orderedFields } : {}),
      ...(snippet ? { matchSnippet: snippet } : {}),
    };
  });
}

/** Weight only the terms that actually occur inside the active search scope. */
function realizedSpecificity(
  plan: PreparedQueryPlan,
  index: PrecomputedWikiIndex,
  scope?: Set<number>,
): number {
  const size = scope?.size ?? index.sceneCount;
  let rarest = 1;
  let found = 0;
  for (const [i, group] of plan.tokenized.groups.entries()) {
    const surface = termRows(index, group.primary);
    const literal = group.canonicalInstant
      ? [...new Set([...surface, ...termRows(index, group.canonicalInstant)])]
      : surface;
    const canonical = plan.designatorMatches[i];
    const rows = canonical ? new Set([...canonical.keys(), ...literal]) : literal;
    let hits = 0;
    let canonicalHit = false;
    for (const row of rows) {
      if (scope && !scope.has(row)) continue;
      hits++;
      if (canonical?.has(row)) canonicalHit = true;
    }
    if (canonical && !canonicalHit) {
      const exact = new RegExp(`(?<![a-z0-9])${escapeRegExp(group.primary)}(?![a-z0-9])`);
      if (!literal.some((row) => (!scope || scope.has(row)) && exact.test(index.scenes[row]!.text)))
        return 0.15;
    }
    if (hits) {
      found++;
      rarest = Math.min(rarest, hits / size);
    }
  }
  if (rarest > 0.5) return 0.2;
  const specificity = Math.min(1, (1 - rarest) / 0.8);
  return specificity * (0.5 + (0.5 * found) / plan.tokenized.groups.length);
}

export function sceneItem(scene: SceneDoc): SceneDiscoveryItem {
  const repoNames = scene.frontmatter.repositories.map((r) => r.repo);
  const sourceNames = scene.frontmatter.sources?.map((s) => s.source);
  const chainNames = scene.chains.map((c) => c.title);
  return {
    id: scene.id,
    domainId: scene.domainId,
    sceneId: scene.sceneId,
    kind: scene.kind,
    title: scene.frontmatter.title,
    aliases: scene.frontmatter.aliases,
    summary: scene.frontmatter.summary,
    maintainers: scene.frontmatter.maintainers,
    ...(scene.frontmatter.confidence !== undefined
      ? { confidence: scene.frontmatter.confidence }
      : {}),
    dependsOn: scene.frontmatter.dependsOn,
    repositories: repoNames,
    ...(sourceNames && sourceNames.length > 0 ? { sources: sourceNames } : {}),
    chainNames,
    hasPendingConfirmations: scene.hasPendingConfirmations,
    detailCount: scene.details.length,
    relativePath: scene.relativePath,
  };
}

function withMissingSegments(
  items: SceneDiscoveryItem[],
  index: PrecomputedWikiIndex,
  options: DiscoverScenesOptions,
) {
  if (!index.hasPageContinuations) return items;
  const returned = new Set(items.map((item) => item.id));
  return items.map((item) => {
    const row = index.sceneById.get(item.id)!.row;
    const missing = fullContinuationChainRows(index, row)
      .map((r) => index.scenes[r]!.scene)
      .filter(
        (scene) =>
          !returned.has(scene.id) &&
          (!options.domainId || options.domainId === scene.domainId) &&
          (!options.kind || options.kind === "all" || options.kind === scene.kind),
      )
      .map((scene) => scene.id);
    if (missing.length) return { ...item, missingContinuationSceneIds: missing };
    if (item.missingContinuationSceneIds) {
      const { missingContinuationSceneIds: _, ...complete } = item;
      return complete;
    }
    return item;
  });
}

/** Level-2 progressive discovery, with optional domain and query filters. */
export function discoverScenes(
  wiki: LoadedWiki,
  options: DiscoverScenesOptions = {},
): SceneDiscoveryItem[] {
  const kindFilter = options.kind ?? "all";
  const rawActiveQueries = collectActiveQueries(options.query, options.queries);

  if (rawActiveQueries.length && options.expandRelations) {
    const expansion = options.expandRelations === true ? {} : options.expandRelations;
    return discoverScenesWithRelations(wiki, {
      ...options,
      seedTopK: expansion.seedTopK,
      relationDepth: expansion.depth,
      direction: expansion.direction,
    });
  }
  if (rawActiveQueries.length === 0) {
    const out: SceneDiscoveryItem[] = [];
    for (const scene of wiki.scenes.values()) {
      if (options.domainId && scene.domainId !== options.domainId) {
        continue;
      }
      if (kindFilter !== "all" && scene.kind !== kindFilter) {
        continue;
      }
      out.push(sceneItem(scene));
    }
    out.sort((a, b) => a.id.localeCompare(b.id));
    return applyLimit(out, options.limit);
  }

  const index = getPrecomputedWikiIndex(wiki);
  const scope = options.domainId || kindFilter !== "all" ? new Set<number>() : undefined;
  if (scope)
    index.scenes.forEach(({ scene }, row) => {
      if (
        (!options.domainId || scene.domainId === options.domainId) &&
        (kindFilter === "all" || scene.kind === kindFilter)
      )
        scope.add(row);
    });
  const localScope = options.domainId && scope && scope.size >= 6 ? scope : undefined;
  const firstQuery =
    rawActiveQueries.length === 1
      ? stripTrailingOutputInstruction(rawActiveQueries[0]!)
      : rawActiveQueries[0]!;
  const firstPlan = buildPreparedQueryPlan(firstQuery, index, localScope, scope?.size);
  const activeQueries =
    rawActiveQueries.length === 1
      ? expandMultiEntitySingleQuery(firstQuery, firstPlan, index, scope)
      : rawActiveQueries;

  // A fixed fusion window keeps the ordering independent of the requested output limit.
  const rrfPerQueryCap = 60;
  function runSingleSceneQuery(q: string, plan: PreparedQueryPlan) {
    return rankSceneCandidates(
      q,
      plan,
      index,
      scope,
      activeQueries.length === 1 ? options.limit : rrfPerQueryCap,
    );
  }

  function enrichSceneItem(
    base: SceneDiscoveryItem,
    snippetTerms: readonly string[] | undefined,
    pTerms: readonly string[],
    pDesigs: ReadonlySet<string>,
  ): SceneDiscoveryItem {
    const doc = index.sceneById.get(base.id)?.entry.doc;
    if (!doc) {
      return base;
    }
    const snippet =
      snippetTerms && snippetTerms.length > 0
        ? extractMatchSnippet(doc.rawSnippetSources, [...snippetTerms], 80)
        : undefined;
    const pinpoint = pinpointSubSceneMatches(doc, pTerms, pDesigs);
    return {
      ...base,
      ...(snippet ? { matchSnippet: snippet } : {}),
      ...(pinpoint.matchedChains.length > 0 ? { matchedChains: pinpoint.matchedChains } : {}),
      ...(pinpoint.matchedDetails.length > 0 ? { matchedDetails: pinpoint.matchedDetails } : {}),
      ...(pinpoint.matchedAnchors.length > 0 ? { matchedAnchors: pinpoint.matchedAnchors } : {}),
    };
  }

  if (activeQueries.length === 1) {
    const emptyDesigs = new Set<string>();
    const limited = applyLimit(runSingleSceneQuery(activeQueries[0]!, firstPlan), options.limit);
    return withMissingSegments(
      limited.map(({ item, snippetTerms, pinpointTerms, pinpointDesignators }) =>
        enrichSceneItem(
          item,
          snippetTerms,
          pinpointTerms ?? [],
          pinpointDesignators ?? emptyDesigs,
        ),
      ),
      index,
      options,
    );
  }

  // Multi-query Reciprocal Rank Fusion (RRF) so every queried entity/report gets top-K representation without cannibalization
  const fusedById = new Map<
    string,
    {
      base: SceneDiscoveryItem;
      row: number;
      rrfSum: number;
      maxRawScore: number;
      bestRank: number;
      fields: Set<string>;
      pinpointTerms: Set<string>;
      pinpointDesignators: Set<string>;
      bestSnippetTerms?: string[];
    }
  >();

  for (const q of activeQueries) {
    const plan =
      q === firstQuery ? firstPlan : buildPreparedQueryPlan(q, index, localScope, scope?.size);
    const subResults = runSingleSceneQuery(q, plan);
    const weight = realizedSpecificity(plan, index, scope);
    const topScore = Math.max(1, subResults[0]?.item.score ?? 1);
    const distinctWinner = subResults[1]?.item.score !== topScore;
    const windowLen = Math.min(subResults.length, rrfPerQueryCap);

    let rank = 1;
    for (let idx = 0; idx < windowLen; idx++) {
      const { row, item, snippetTerms, pinpointTerms, pinpointDesignators } = subResults[idx]!;
      const rawScore = item.score ?? 0;
      if (idx > 0 && rawScore !== (subResults[idx - 1]?.item.score ?? -1)) rank = idx + 1;
      const rrfContribution =
        weight *
        (1200 / (1 + rank) +
          40 * (rawScore / topScore) +
          (weight > 0.2 && rank === 1 && rawScore >= 55 && distinctWinner
            ? 650 * activeQueries.length
            : 0));
      const existing = fusedById.get(item.id);

      if (!existing) {
        fusedById.set(item.id, {
          row,
          base: item,
          rrfSum: rrfContribution,
          maxRawScore: weight * rawScore,
          bestRank: rank,
          fields: new Set(item.matchedFields ?? []),
          pinpointTerms: new Set(pinpointTerms ?? []),
          pinpointDesignators: new Set(pinpointDesignators ?? []),
          bestSnippetTerms: snippetTerms,
        });
      } else {
        existing.rrfSum += rrfContribution;
        existing.maxRawScore = Math.max(existing.maxRawScore, weight * rawScore);
        for (const f of item.matchedFields ?? []) {
          existing.fields.add(f);
        }
        for (const pt of pinpointTerms ?? []) {
          existing.pinpointTerms.add(pt);
        }
        for (const pd of pinpointDesignators ?? []) {
          existing.pinpointDesignators.add(pd);
        }
        if (rank < existing.bestRank && snippetTerms?.length) {
          existing.bestRank = rank;
          existing.bestSnippetTerms = snippetTerms;
        } else if (!existing.bestSnippetTerms && snippetTerms?.length) {
          existing.bestSnippetTerms = snippetTerms;
        }
      }
    }
  }

  const sortedFused = Array.from(fusedById.values(), (entry) => ({
    entry,
    fusedScore: Math.round(entry.rrfSum + 0.15 * entry.maxRawScore),
  }));
  const byScore = (left: (typeof sortedFused)[number], right: (typeof sortedFused)[number]) =>
    right.fusedScore - left.fusedScore || left.entry.base.id.localeCompare(right.entry.base.id);
  sortedFused.sort(byScore);
  if (index.hasPageContinuations && sortedFused.length > 1) {
    const byRow = new Map(sortedFused.map((hit) => [hit.entry.row, hit]));
    const anchors = sortedFused
      .slice(0, 6)
      .map(({ entry, fusedScore }) => ({ row: entry.row, fusedScore }));
    const first = anchors[0]!;
    const firstChain = new Set(fullContinuationChainRows(index, first.row));
    const rival = anchors.slice(1).find((anchor) => !firstChain.has(anchor.row));
    const clearLeader = !rival || first.fusedScore >= rival.fusedScore * 1.25;
    for (const [idx, anchor] of anchors.entries()) {
      const promoteChain = idx === 0 && clearLeader;
      const { fusedScore } = anchor;
      for (const { row, hop } of continuationChain(
        index,
        anchor.row,
        promoteChain ? 4 : 2,
        promoteChain,
      )) {
        const hit = byRow.get(row);
        if (!hit || hit.fusedScore <= 0 || hit.fusedScore >= fusedScore) continue;
        const score = hit.fusedScore + Math.round(0.3 * fusedScore);
        hit.fusedScore = Math.min(
          fusedScore - hop,
          promoteChain ? Math.max(score, Math.round(fusedScore * (0.88 - 0.04 * hop))) : score,
        );
      }
    }
    sortedFused.sort(byScore);
  }

  if (!options.domainId && wiki.domains.size > 1) {
    const domainSeenCount = new Map<string, number>();
    for (const hit of sortedFused) {
      const domain = hit.entry.base.domainId;
      const seen = domainSeenCount.get(domain) ?? 0;
      hit.fusedScore = Math.round(hit.fusedScore / (1 + Math.min(seen, 4) * 0.12));
      domainSeenCount.set(domain, seen + 1);
    }
    sortedFused.sort(byScore);
  }
  return withMissingSegments(
    applyLimit(sortedFused, options.limit).map(({ entry, fusedScore }) => {
      const orderedFields = FIELD_DISPLAY_ORDER.filter((f) => entry.fields.has(f));
      const baseWithScore: SceneDiscoveryItem = {
        ...entry.base,
        score: fusedScore,
        ...(orderedFields.length > 0 ? { matchedFields: orderedFields } : {}),
      };
      return enrichSceneItem(
        baseWithScore,
        entry.bestSnippetTerms,
        Array.from(entry.pinpointTerms),
        entry.pinpointDesignators,
      );
    }),
    index,
    options,
  );
}

export function discoverScenesWithRelations(
  wiki: LoadedWiki,
  options: DiscoverScenesOptions & {
    seedTopK?: number;
    relationDepth?: number;
    direction?: RelationsDirection;
    maxTotal?: number;
  } = {},
): SceneDiscoveryItem[] {
  const { seedTopK = 2, relationDepth = 2, direction = "both" } = options;
  const limit =
    options.maxTotal === undefined
      ? options.limit
      : Math.min(options.limit ?? Infinity, options.maxTotal);
  const base = discoverScenes(wiki, {
    ...options,
    expandRelations: false,
    // A related scene can lie below the output window and still have lexical match evidence.
    limit: limit !== undefined ? Math.max(limit, seedTopK, 32) : undefined,
  });
  if (!collectActiveQueries(options.query, options.queries).length) return applyLimit(base, limit);
  const byId = new Map(base.map((item) => [item.id, item]));
  const seeds = base.slice(0, seedTopK);
  const merged = new Map(seeds.map((item) => [item.id, item]));
  const index = getPrecomputedWikiIndex(wiki);
  const seededLeaves = new Map<string, number>();
  for (const seed of seeds) {
    const group = index.hubLeaves.get(seed.id);
    if (group) seededLeaves.set(group.parent, (seededLeaves.get(group.parent) ?? 0) + 1);
  }
  function hasSiblingLeaf(id: string) {
    const group = index.hubLeaves.get(id);
    return group !== undefined && group.leafCount - (seededLeaves.get(group.parent) ?? 0) >= 2;
  }
  const distances = new Map<string, { tier: number; depth: number }>();
  for (const [idx, seed] of seeds.entries()) {
    const tier = (seeds[0]?.score ?? 0) >= 1.3 * Math.max(1, seed.score ?? 0) ? idx : 0;
    for (const edge of getRelations(wiki, seed.id, { direction, depth: relationDepth }).edges) {
      if (edge.missingTarget) continue;
      const candidates =
        direction === "deps"
          ? [edge.to]
          : direction === "dependents"
            ? [edge.from]
            : [edge.from, edge.to];
      for (const id of candidates) {
        const prior = distances.get(id);
        if (
          !merged.has(id) &&
          (!prior || tier < prior.tier || (tier === prior.tier && edge.depth < prior.depth))
        )
          distances.set(id, { tier, depth: edge.depth });
      }
    }
  }
  for (const [id] of [...distances].sort(
    ([a, x], [b, y]) =>
      x.tier - y.tier ||
      Number(hasSiblingLeaf(a)) - Number(hasSiblingLeaf(b)) ||
      x.depth - y.depth ||
      (a < b ? -1 : a > b ? 1 : 0),
  )) {
    const scene = wiki.scenes.get(id);
    if (scene && (!options.kind || options.kind === "all" || options.kind === scene.kind))
      merged.set(id, byId.get(id) ?? { ...sceneItem(scene), matchedFields: ["relation"] });
  }
  for (const item of base) if (!merged.has(item.id)) merged.set(item.id, item);
  return withMissingSegments(applyLimit([...merged.values()], limit), index, options);
}
