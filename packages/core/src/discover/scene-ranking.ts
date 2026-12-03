import type { SceneDiscoveryItem } from "../types.js";
import {
  continuationChain,
  fullContinuationChainRows,
  type PrecomputedWikiIndex,
} from "./index-builder.js";
import { fieldBounds, getSceneTermDf, termRows } from "./postings.js";
import { EMPTY_LIST } from "./scene-document.js";
import {
  VERBATIM_TECH_ID_COOCCURRENCE_BONUS,
  coordinationBonus,
  evaluatePreparedQuery,
  type PreparedQueryPlan,
} from "./scoring.js";

import { TECHNICAL_IDENTIFIER_BODY_SCORE, BODY_SCORE, MAX_BODY_TF_BONUS } from "./term-scoring.js";

export function filterWeakBodyOnlyHits<T extends { score?: number; matchedFields?: string[] }>(
  items: T[],
): T[] {
  if (items.length <= 1) {
    return items;
  }
  let topStructuredScore = 0;
  for (const item of items) {
    const hasStructuredField = item.matchedFields?.some((f) => f !== "body") ?? false;
    if (hasStructuredField && (item.score ?? 0) > topStructuredScore) {
      topStructuredScore = item.score ?? 0;
    }
  }
  if (topStructuredScore < 65) {
    return items;
  }
  const minBodyOnlyScore = Math.max(25, Math.round(topStructuredScore * 0.25));
  return items.filter((item) => {
    const isBodyOnly =
      item.matchedFields !== undefined &&
      item.matchedFields.length === 1 &&
      item.matchedFields[0] === "body";
    return !isBodyOnly || (item.score ?? 0) >= minBodyOnlyScore;
  });
}

function domainRoutingBonuses(plan: PreparedQueryPlan, index: PrecomputedWikiIndex) {
  const bonus = new Map<number, number>();
  const maxSize = Math.max(4, Math.floor(index.sceneCount * 0.12));
  for (const group of plan.tokenized.groups) {
    const keys = [group.primary, ...(group.subTokens ?? [])];
    if (group.primary.includes("-")) keys.push(group.primary.replace(/-/g, ""));
    const matches = new Map<string, number>();
    for (const key of keys) {
      const domains = index.domainIdentityMap.get(key);
      if (!domains || domains.length > 2) continue;
      for (const id of domains)
        matches.set(id, Math.max(matches.get(id) ?? 0, domains.length === 1 ? 40 : 22));
    }
    for (const [id, strength] of matches) {
      const rows = index.domainRows.get(id);
      if (rows && rows.length <= maxSize)
        for (const row of rows) bonus.set(row, Math.min(56, (bonus.get(row) ?? 0) + strength));
    }
  }
  return bonus;
}

export function rankSceneCandidates(
  q: string,
  plan: PreparedQueryPlan,
  index: PrecomputedWikiIndex,
  scope: ReadonlySet<number> | undefined,
  window: number | undefined,
): Array<{
  row: number;
  item: SceneDiscoveryItem;
  snippetTerms?: string[];
  pinpointTerms?: string[];
  pinpointDesignators?: ReadonlySet<string>;
}> {
  const ordered: number[] = [];
  const groupCounts = new Uint32Array(index.sceneCount);
  const groupRows: Set<number>[] = [];
  const reverse = new Set<number>();
  const collect = (term: string, rows: Set<number>, trackReverse = true) => {
    for (const row of termRows(index, term)) rows.add(row);
    const exact = index.collapsedPostings.get(term);
    if (exact)
      for (const row of exact) {
        rows.add(row);
        if (trackReverse) reverse.add(row);
      }
    for (let start = 0; start + 1 < term.length; start++) {
      const lengths = index.reverseLengths.get(term.slice(start, start + 2));
      if (!lengths) continue;
      for (const length of lengths)
        if (length < term.length && start + length <= term.length) {
          const posting = index.reversePostings.get(term.slice(start, start + length));
          if (posting)
            for (const row of posting) {
              rows.add(row);
              if (trackReverse) reverse.add(row);
            }
        }
    }
  };
  const phraseRows = new Set<number>();
  collect(plan.tokenized.normalizedPhrase, phraseRows);
  const phraseForward = new Set([
    ...termRows(index, plan.tokenized.normalizedPhrase),
    ...(index.collapsedPostings.get(plan.tokenized.normalizedPhrase) ?? EMPTY_LIST),
  ]);

  const effectiveWindow =
    index.hasPageContinuations && window !== undefined ? Math.max(window, 12) : window;
  const prune =
    effectiveWindow !== undefined &&
    effectiveWindow > 0 &&
    effectiveWindow < (scope?.size ?? index.sceneCount);
  const ceilings = new Float64Array(prune ? index.sceneCount : 0);
  const techIdMatches = new Uint32Array(ceilings.length);
  const bestGroups = new Float64Array(ceilings.length * 4);
  const specific = new Uint32Array(ceilings.length);
  for (const [groupIndex, group] of plan.tokenized.groups.entries()) {
    reverse.clear();
    const rows = new Set<number>();
    groupRows.push(rows);
    collect(group.primary, rows);
    if (group.canonicalInstant) collect(group.canonicalInstant, rows, false);
    if (prune && group.isTechnicalIdentifier) for (const row of rows) techIdMatches[row]!++;
    for (const term of [group.rawToken, ...group.threeGrams, ...group.twoGrams])
      if (term) collect(term, rows);
    if (/^[a-z]-[a-z]{4,}$/.test(group.primary)) collect(group.primary.replace("-", " "), rows);
    const canonicalHits = plan.designatorMatches[groupIndex];
    if (canonicalHits) for (const row of canonicalHits.keys()) rows.add(row);
    const cooccurring = new Set<number>();
    if (group.subTokens && group.subTokens.length >= 2) {
      const seen = new Set<number>();
      for (const part of group.subTokens) {
        const partRows = new Set<number>();
        collect(part, partRows, false);
        for (const row of partRows) {
          if (seen.has(row)) {
            rows.add(row);
            cooccurring.add(row);
          } else seen.add(row);
        }
      }
    }
    const gramFallback =
      group.twoGrams.length ||
      group.threeGrams.length ||
      group.isStrippedStem ||
      /^[a-z]-[a-z]{4,}$/.test(group.primary);
    const bounds =
      prune && rows.size && !gramFallback ? fieldBounds(index, group.primary) : undefined;
    const instantBounds =
      bounds && group.canonicalInstant ? fieldBounds(index, group.canonicalInstant) : undefined;
    const collapsed = index.collapsedPostings.get(group.primary);
    for (const row of rows)
      if (!scope || scope.has(row)) {
        if (prune) {
          if ((bounds?.[row] ?? 0) >= 80)
            ceilings[row]! += plan.groupIdf[groupIndex]!.rareAnchorBonus;
          const canonicalScore = canonicalHits?.get(row) ?? 0;
          const fieldBound = Math.max(bounds?.[row] ?? 0, instantBounds?.[row] ?? 0);
          const base = Math.max(
            group.isTechnicalIdentifier && fieldBound > 0
              ? TECHNICAL_IDENTIFIER_BODY_SCORE + MAX_BODY_TF_BONUS
              : 0,
            fieldBound === BODY_SCORE && plan.groupIdf[groupIndex]!.docRatio <= 0.35
              ? BODY_SCORE + MAX_BODY_TF_BONUS
              : fieldBound,
            canonicalScore,
            reverse.has(row) ? (collapsed?.includes(row) ? 120 : 58) : 0,
          );
          const maximum = gramFallback
            ? Number.POSITIVE_INFINITY
            : !canonicalScore && cooccurring.has(row)
              ? Math.max(88, base)
              : base;
          const multiplier = cooccurring.has(row)
            ? Math.max(
                plan.groupIdf[groupIndex]!.multiplier,
                plan.subTokenIdfMultipliers[groupIndex]!,
              )
            : plan.groupIdf[groupIndex]!.multiplier;
          let value = Math.max(1, Math.round(maximum * multiplier));
          const offset = row * 4;
          for (let slot = offset; slot < offset + 4 && value; slot++) {
            const prior = bestGroups[slot]!;
            if (value > prior) {
              bestGroups[slot] = value;
              value = prior;
            }
          }
          if (!plan.useCorpusIdf || plan.groupIdf[groupIndex]!.docRatio <= 0.35) specific[row]!++;
        }
        if (groupCounts[row]!++ === 0) ordered.push(row);
      }
  }
  const hits: Array<{
    row: number;
    item: SceneDiscoveryItem;
    score: number;
    matchedFields?: string[];
    snippetTerms?: string[];
    pinpointTerms?: string[];
    pinpointDesignators?: ReadonlySet<string>;
  }> = [];

  const wantsChart = /\b(?:performance|charts?|figures?)\b|原图|图表/i.test(q);
  for (const row of phraseRows)
    if (!groupCounts[row] && (!scope || scope.has(row))) ordered.push(row);
  const routing = !scope && index.domainCount >= 3 ? domainRoutingBonuses(plan, index) : undefined;
  for (const row of routing?.keys() ?? [])
    if (!groupCounts[row] && !phraseRows.has(row)) ordered.push(row);
  if (prune) {
    for (const row of ordered) {
      const matched = groupCounts[row]!,
        count = specific[row]!;
      const offset = row * 4;
      ceilings[row]! +=
        bestGroups[offset]! +
        bestGroups[offset + 1]! +
        bestGroups[offset + 2]! +
        bestGroups[offset + 3]!;
      ceilings[row]! += coordinationBonus(
        matched,
        count,
        plan.tokenized.groups.length,
        plan.useCorpusIdf,
      );
      ceilings[row]! += Math.max(0, techIdMatches[row]! - 1) * VERBATIM_TECH_ID_COOCCURRENCE_BONUS;
      if (phraseRows.has(row))
        ceilings[row]! += Math.round(
          (phraseForward.has(row) ? 120 : 58) * plan.phraseIdfMultiplier,
        );
      ceilings[row]! += routing?.get(row) ?? 0;
      if (wantsChart) ceilings[row]! += 24;
      for (const phrase of plan.selectiveBigrams)
        if (phrase.rows.has(row)) ceilings[row]! += phrase.highBoost;
    }
    ordered.sort((left, right) => ceilings[right]! - ceilings[left]!);
  }
  const leaders: number[] = [];
  const evaluatedRows = new Int32Array(index.sceneCount);
  function evaluateCandidateRow(row: number) {
    const prior = evaluatedRows[row]!;
    if (prior !== 0) return prior > 0 ? hits[prior - 1] : undefined;
    const { scene, repoNames, sourceNames, chainNames, doc } = index.scenes[row]!.entry;
    const groups: number[] = [];
    for (let idx = 0; idx < groupRows.length; idx++) if (groupRows[idx]!.has(row)) groups.push(idx);
    const evalRes = evaluatePreparedQuery(plan, doc, true, groups, phraseRows.has(row), row);
    const bonus = routing?.get(row);
    if (bonus) {
      evalRes.score += bonus;
      if (!evalRes.matchedFields.includes("source")) evalRes.matchedFields.push("source");
    }
    if (evalRes.score <= 0) {
      evaluatedRows[row] = -1;
      return undefined;
    }
    if (wantsChart && index.scenes[row]!.hasChartEvidence) evalRes.score += 24;

    if (
      prune &&
      evalRes.matchedFields.some((field) => field !== "body") &&
      (leaders.length < effectiveWindow! || evalRes.score > leaders[0]!)
    ) {
      if (leaders.length === effectiveWindow) leaders.shift();
      let at = leaders.length;
      while (at && leaders[at - 1]! > evalRes.score) at--;
      leaders.splice(at, 0, evalRes.score);
    }
    const item: SceneDiscoveryItem = {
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
      ...(sourceNames.length > 0 ? { sources: sourceNames } : {}),
      chainNames,
      hasPendingConfirmations: scene.hasPendingConfirmations,
      detailCount: scene.details.length,
      relativePath: scene.relativePath,
      score: evalRes.score,
      ...(evalRes.matchedFields.length > 0 ? { matchedFields: evalRes.matchedFields } : {}),
    };
    const hit = {
      row,
      item,
      score: evalRes.score,
      matchedFields: item.matchedFields,
      snippetTerms: evalRes.bodySnippetTerms,
      pinpointTerms: evalRes.pinpointTerms,
      pinpointDesignators: evalRes.pinpointDesignators,
    };
    evaluatedRows[row] = hits.push(hit);
    return hit;
  }
  for (const row of ordered) {
    if (prune && leaders.length === effectiveWindow && ceilings[row]! < leaders[0]!) break;
    evaluateCandidateRow(row);
  }

  const byScore = (left: (typeof hits)[number], right: (typeof hits)[number]) =>
    right.score - left.score || left.item.id.localeCompare(right.item.id);
  if (index.hasPageContinuations && hits.length) {
    const anchors = hits.slice().sort(byScore).slice(0, 6);
    const boostedScores = new Map<number, number>();
    const first = anchors[0]!;
    const firstChain = new Set(fullContinuationChainRows(index, first.row));
    const rival = anchors.slice(1).find((anchor) => !firstChain.has(anchor.row));
    const hasChain = (row: number) =>
      index.continuationNextRow[row]! >= 0 || index.continuationPrevRow[row]! >= 0;
    const clearLeader =
      first.score >= 80 &&
      (!rival ||
        first.score >= rival.score * 1.15 ||
        first.item.domainId !== rival.item.domainId ||
        plan.tokenized.groups.some(
          (group, idx) =>
            groupRows[idx]!.has(first.row) &&
            !groupRows[idx]!.has(rival.row) &&
            getSceneTermDf(index, group.primary) <=
              Math.max(2, Math.floor(index.sceneCount * 0.16)),
        ));
    for (const [idx, anchor] of anchors.entries()) {
      const promoteChain =
        (idx === 0 && clearLeader && hasChain(anchor.row)) ||
        (idx === 1 &&
          !hasChain(first.row) &&
          hasChain(anchor.row) &&
          anchor.item.domainId !== first.item.domainId &&
          anchor.score >= 80 &&
          (!anchors[2] || anchor.score >= anchors[2].score * 1.15));
      for (const { row, hop } of continuationChain(
        index,
        anchor.row,
        promoteChain ? 4 : 2,
        promoteChain,
      )) {
        if ((scope && !scope.has(row)) || !(groupCounts[row] || phraseRows.has(row))) continue;
        const hit = evaluateCandidateRow(row);
        if (!hit || hit.score <= 0 || hit.score >= anchor.score) continue;
        const score = promoteChain
          ? Math.max(
              hit.score + Math.min(72, Math.round(0.32 * anchor.score)),
              Math.round(anchor.score * (0.93 - 0.03 * hop)),
            )
          : hit.score + Math.min(72, Math.round(0.3 * anchor.score));
        boostedScores.set(
          row,
          Math.max(boostedScores.get(row) ?? 0, Math.min(anchor.score - hop, score)),
        );
      }
    }
    for (const [row, score] of boostedScores) {
      const hit = hits[evaluatedRows[row]! - 1]!;
      hit.score = hit.item.score = score;
    }
  }
  const filtered = filterWeakBodyOnlyHits(hits);
  filtered.sort(byScore);
  return filtered;
}
