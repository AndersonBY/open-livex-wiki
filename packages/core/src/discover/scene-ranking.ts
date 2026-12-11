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

interface TermMatchHints {
  forward: readonly number[];
  collapsed?: readonly number[];
  reversed?: number[];
}

interface SingleTermUpper {
  bounds?: Uint8Array;
  collapsed?: ReadonlySet<number>;
  reversed?: ReadonlySet<number>;
}

function collectTermMatches(
  index: PrecomputedWikiIndex,
  term: string,
  rows: Set<number>,
  trackReverse = true,
): TermMatchHints {
  const forward = termRows(index, term);
  for (const row of forward) rows.add(row);
  const collapsed = index.collapsedPostings.get(term);
  if (collapsed) {
    for (const row of collapsed) rows.add(row);
  }
  let reversed: number[] | undefined;
  for (let start = 0; start + 1 < term.length; start++) {
    const lengths = index.reverseLengths.get(term.slice(start, start + 2));
    if (!lengths) continue;
    for (const length of lengths) {
      if (length < term.length && start + length <= term.length) {
        const posting = index.reversePostings.get(term.slice(start, start + length));
        if (posting) {
          for (const row of posting) {
            rows.add(row);
            if (trackReverse) {
              reversed ??= [];
              reversed.push(row);
            }
          }
        }
      }
    }
  }
  return {
    forward,
    ...(trackReverse && collapsed ? { collapsed } : {}),
    ...(reversed ? { reversed } : {}),
  };
}

function prepareSingleTermUpper(
  index: PrecomputedWikiIndex,
  term: string,
  hints: TermMatchHints,
): SingleTermUpper {
  return {
    ...(hints.forward.length > 0 ? { bounds: fieldBounds(index, term) } : {}),
    ...(hints.collapsed?.length ? { collapsed: new Set(hints.collapsed) } : {}),
    ...(hints.reversed?.length ? { reversed: new Set(hints.reversed) } : {}),
  };
}

function evalSingleTermUpper(
  upper: SingleTermUpper | undefined,
  row: number,
  countBodyTf: boolean,
  isTechnicalIdentifier: boolean,
  nonBodyCandidate: Uint8Array,
): number {
  if (!upper) return 0;
  const fb = upper.bounds?.[row] ?? 0;
  const hasCollapsed = upper.collapsed?.has(row) ?? false;
  const hasReversed = upper.reversed?.has(row) ?? false;
  if (fb === 0 && !hasCollapsed && !hasReversed) return 0;
  let score = fb;
  if (isTechnicalIdentifier && fb > 0) {
    score = Math.max(
      score,
      TECHNICAL_IDENTIFIER_BODY_SCORE + (countBodyTf ? MAX_BODY_TF_BONUS : 0),
    );
  } else if (countBodyTf && fb === BODY_SCORE) {
    score = BODY_SCORE + MAX_BODY_TF_BONUS;
  }
  if (hasCollapsed) score = Math.max(score, 120);
  else if (hasReversed) score = Math.max(score, 58);
  if (hasCollapsed || hasReversed || fb > BODY_SCORE || (isTechnicalIdentifier && fb > 0)) {
    nonBodyCandidate[row] = 1;
  }
  return score;
}

function accumulateGramTerm(
  index: PrecomputedWikiIndex,
  term: string,
  hints: TermMatchHints,
  scope: ReadonlySet<number> | undefined,
  nonBodyCandidate: Uint8Array,
  record: (row: number, score: number) => void,
): void {
  const bounds = hints.forward.length > 0 ? fieldBounds(index, term) : undefined;
  const hasExtras = Boolean(hints.collapsed?.length || hints.reversed?.length);
  if (!hasExtras) {
    if (!bounds) return;
    for (const row of hints.forward) {
      if (scope && !scope.has(row)) continue;
      const score = bounds[row]!;
      if (score > BODY_SCORE) nonBodyCandidate[row] = 1;
      record(row, score);
    }
    return;
  }
  const perRow = new Map<number, number>();
  if (bounds) {
    for (const row of hints.forward) {
      if (scope && !scope.has(row)) continue;
      const score = bounds[row]!;
      perRow.set(row, score);
      if (score > BODY_SCORE) nonBodyCandidate[row] = 1;
    }
  }
  if (hints.reversed) {
    for (const row of hints.reversed) {
      if (scope && !scope.has(row)) continue;
      if ((perRow.get(row) ?? 0) < 58) perRow.set(row, 58);
      nonBodyCandidate[row] = 1;
    }
  }
  if (hints.collapsed) {
    for (const row of hints.collapsed) {
      if (scope && !scope.has(row)) continue;
      perRow.set(row, 120);
      nonBodyCandidate[row] = 1;
    }
  }
  for (const [row, score] of perRow) {
    record(row, score);
  }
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
  const phraseRows = new Set<number>();
  collectTermMatches(index, plan.tokenized.normalizedPhrase, phraseRows, false);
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
  const nonBodyCandidate = new Uint8Array(ceilings.length);
  let triTop1: Uint8Array | undefined;
  let triTop2: Uint8Array | undefined;
  let biTop1: Uint8Array | undefined;
  let biTop2: Uint8Array | undefined;
  let biTop3: Uint8Array | undefined;
  let biCount: Uint16Array | undefined;

  for (const [groupIndex, group] of plan.tokenized.groups.entries()) {
    const rows = new Set<number>();
    groupRows.push(rows);
    const primaryHints = collectTermMatches(index, group.primary, rows, true);
    const instantHints = group.canonicalInstant
      ? collectTermMatches(index, group.canonicalInstant, rows, true)
      : undefined;
    if (prune && group.isTechnicalIdentifier) for (const row of rows) techIdMatches[row]!++;
    const rawHints = group.rawToken
      ? collectTermMatches(index, group.rawToken, rows, true)
      : undefined;
    const triHints =
      group.threeGrams.length > 0
        ? group.threeGrams.map((tri) => ({
            term: tri,
            hints: collectTermMatches(index, tri, rows, true),
          }))
        : EMPTY_LIST;
    const biHints =
      group.twoGrams.length > 0
        ? group.twoGrams.map((bi) => ({
            term: bi,
            hints: collectTermMatches(index, bi, rows, true),
          }))
        : EMPTY_LIST;
    const spacedTerm = /^[a-z]-[a-z]{4,}$/.test(group.primary)
      ? group.primary.replace(/-/g, " ")
      : undefined;
    const spacedHints = spacedTerm ? collectTermMatches(index, spacedTerm, rows, true) : undefined;
    const canonicalHits = plan.designatorMatches[groupIndex];
    if (canonicalHits) for (const row of canonicalHits.keys()) rows.add(row);
    const cooccurring = new Set<number>();
    if (group.subTokens && group.subTokens.length >= 2) {
      const seen = new Set<number>();
      for (const part of group.subTokens) {
        const partRows = new Set<number>();
        collectTermMatches(index, part, partRows, false);
        for (const row of partRows) {
          if (seen.has(row)) {
            rows.add(row);
            cooccurring.add(row);
          } else seen.add(row);
        }
      }
    }

    const idfProfile = plan.groupIdf[groupIndex]!;
    const countBodyTf = idfProfile.docRatio <= 0.35;
    const stemDiscount = group.isStrippedStem ? 0.45 : 1;
    const hasTri = prune && triHints.length > 0;
    const hasBi = prune && biHints.length > 0;
    let primaryUpperInfo: SingleTermUpper | undefined;
    let rawUpperInfo: SingleTermUpper | undefined;
    let instantUpperInfo: SingleTermUpper | undefined;
    let spacedUpperInfo: SingleTermUpper | undefined;

    if (prune && rows.size > 0) {
      primaryUpperInfo = prepareSingleTermUpper(index, group.primary, primaryHints);
      if (group.isStrippedStem && group.rawToken && rawHints) {
        rawUpperInfo = prepareSingleTermUpper(index, group.rawToken, rawHints);
      }
      if (group.canonicalInstant && instantHints) {
        instantUpperInfo = prepareSingleTermUpper(index, group.canonicalInstant, instantHints);
      }
      if (spacedTerm && spacedHints) {
        spacedUpperInfo = prepareSingleTermUpper(index, spacedTerm, spacedHints);
      }
      if (hasTri) {
        triTop1 ??= new Uint8Array(index.sceneCount);
        triTop2 ??= new Uint8Array(index.sceneCount);
        const top1 = triTop1;
        const top2 = triTop2;
        for (const { term, hints } of triHints) {
          accumulateGramTerm(index, term, hints, scope, nonBodyCandidate, (row, score) => {
            if (score >= top1[row]!) {
              top2[row] = top1[row]!;
              top1[row] = score;
            } else if (score > top2[row]!) {
              top2[row] = score;
            }
          });
        }
      }
      if (hasBi) {
        biTop1 ??= new Uint8Array(index.sceneCount);
        biTop2 ??= new Uint8Array(index.sceneCount);
        biTop3 ??= new Uint8Array(index.sceneCount);
        biCount ??= new Uint16Array(index.sceneCount);
        const top1 = biTop1;
        const top2 = biTop2;
        const top3 = biTop3;
        const counts = biCount;
        for (const { term, hints } of biHints) {
          accumulateGramTerm(index, term, hints, scope, nonBodyCandidate, (row, score) => {
            counts[row]!++;
            if (score >= top1[row]!) {
              top3[row] = top2[row]!;
              top2[row] = top1[row]!;
              top1[row] = score;
            } else if (score >= top2[row]!) {
              top3[row] = top2[row]!;
              top2[row] = score;
            } else if (score > top3[row]!) {
              top3[row] = score;
            }
          });
        }
      }
    }

    for (const row of rows)
      if (!scope || scope.has(row)) {
        if (prune) {
          let primaryUpper: number;
          if (group.isStrippedStem && group.rawToken) {
            const rawBound = evalSingleTermUpper(
              rawUpperInfo,
              row,
              countBodyTf,
              false,
              nonBodyCandidate,
            );
            const stemBound = evalSingleTermUpper(
              primaryUpperInfo,
              row,
              countBodyTf,
              false,
              nonBodyCandidate,
            );
            const discountedStem = stemBound > 0 ? Math.max(1, Math.round(stemBound * 0.45)) : 0;
            primaryUpper = Math.max(rawBound, discountedStem);
          } else {
            primaryUpper = evalSingleTermUpper(
              primaryUpperInfo,
              row,
              countBodyTf,
              Boolean(group.isTechnicalIdentifier),
              nonBodyCandidate,
            );
            if (instantUpperInfo) {
              primaryUpper = Math.max(
                primaryUpper,
                evalSingleTermUpper(instantUpperInfo, row, countBodyTf, true, nonBodyCandidate),
              );
            }
          }
          const canonicalScore = canonicalHits?.get(row) ?? 0;
          if (canonicalScore > 0) {
            primaryUpper = Math.max(primaryUpper, canonicalScore);
            nonBodyCandidate[row] = 1;
          }
          if (spacedUpperInfo) {
            primaryUpper = Math.max(
              primaryUpper,
              evalSingleTermUpper(spacedUpperInfo, row, false, false, nonBodyCandidate),
            );
          }
          if (idfProfile.rareAnchorBonus > 0 && primaryUpper >= 70) {
            ceilings[row]! += idfProfile.rareAnchorBonus;
          }

          let triUpper = 0;
          if (hasTri) {
            const t1 = triTop1![row]!;
            const t2 = triTop2![row]!;
            if (t1 > 0) {
              triUpper = Math.round((t1 * 0.6 + t2 * 0.2) * stemDiscount);
              triTop1![row] = 0;
              triTop2![row] = 0;
            }
          }
          let biUpper = 0;
          if (hasBi) {
            const bc = biCount![row]!;
            if (bc > 0) {
              const rawBi = Math.round(
                ((biTop1![row]! + biTop2![row]! + biTop3![row]!) * 0.38 +
                  (bc >= 2 ? (bc - 1) * 12 : 0)) *
                  stemDiscount,
              );
              biUpper = bc === 1 ? Math.min(rawBi, 28) : rawBi;
              biTop1![row] = 0;
              biTop2![row] = 0;
              biTop3![row] = 0;
              biCount![row] = 0;
            }
          }
          const hasCooccurring = cooccurring.has(row);
          if (hasCooccurring) nonBodyCandidate[row] = 1;
          const subTokUpper = !canonicalScore && hasCooccurring ? 88 : 0;
          const subGramUpper = Math.max(triUpper, biUpper, subTokUpper);
          // Exact tight upper bound over p in [0, primaryUpper], s in [0, subGramUpper]
          // for scoring.ts: p > 0 ? p + (s > p ? 8 : 0) : s.
          const maximum = Math.max(
            primaryUpper,
            subGramUpper,
            primaryUpper > 0 && subGramUpper >= 2
              ? Math.min(primaryUpper, subGramUpper - 1) + 8
              : 0,
          );
          const multiplier = hasCooccurring
            ? Math.max(idfProfile.multiplier, plan.subTokenIdfMultipliers[groupIndex]!)
            : idfProfile.multiplier;
          let value = maximum > 0 ? Math.max(1, Math.round(maximum * multiplier)) : 0;
          const offset = row * 4;
          for (let slot = offset; slot < offset + 4 && value; slot++) {
            const prior = bestGroups[slot]!;
            if (value > prior) {
              bestGroups[slot] = value;
              value = prior;
            }
          }
          if (!plan.useCorpusIdf || idfProfile.docRatio <= 0.35) specific[row]!++;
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
  for (const row of phraseRows) {
    if (prune) nonBodyCandidate[row] = 1;
    if (!groupCounts[row] && (!scope || scope.has(row))) ordered.push(row);
  }
  const routing = !scope && index.domainCount >= 3 ? domainRoutingBonuses(plan, index) : undefined;
  for (const row of routing?.keys() ?? []) {
    if (prune) nonBodyCandidate[row] = 1;
    if (!groupCounts[row] && !phraseRows.has(row)) ordered.push(row);
  }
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
    const idRank = index.idRank;
    ordered.sort(
      (left, right) => ceilings[right]! - ceilings[left]! || idRank[left]! - idRank[right]!,
    );
  }
  const idRank = index.idRank;
  const leaderScores: number[] = [];
  const leaderRanks: number[] = [];
  let topStructuredScore = 0;
  let thresholdLocked = false;
  let lockedMinBodyOnly = 0;
  const isBetterLeader = (scoreA: number, rankA: number, scoreB: number, rankB: number): boolean =>
    scoreA > scoreB || (scoreA === scoreB && rankA < rankB);
  function recordLeader(score: number, rank: number): void {
    if (
      leaderScores.length < effectiveWindow! ||
      isBetterLeader(score, rank, leaderScores[0]!, leaderRanks[0]!)
    ) {
      if (leaderScores.length === effectiveWindow) {
        leaderScores.shift();
        leaderRanks.shift();
      }
      let at = leaderScores.length;
      while (at && isBetterLeader(leaderScores[at - 1]!, leaderRanks[at - 1]!, score, rank)) at--;
      leaderScores.splice(at, 0, score);
      leaderRanks.splice(at, 0, rank);
    }
  }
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

    if (prune) {
      const hasStructured = evalRes.matchedFields.some((field) => field !== "body");
      if (hasStructured) {
        if (evalRes.score > topStructuredScore) topStructuredScore = evalRes.score;
        recordLeader(evalRes.score, idRank[row]!);
      } else if (thresholdLocked && evalRes.score >= lockedMinBodyOnly) {
        recordLeader(evalRes.score, idRank[row]!);
      }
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
    if (prune) {
      if (
        !thresholdLocked &&
        !index.hasPageContinuations &&
        (topStructuredScore >= 65 ? ceilings[row]! <= topStructuredScore : ceilings[row]! < 65)
      ) {
        thresholdLocked = true;
        lockedMinBodyOnly =
          topStructuredScore >= 65 ? Math.max(25, Math.round(topStructuredScore * 0.25)) : 0;
        for (const hit of hits) {
          const hasStructured = hit.matchedFields?.some((field) => field !== "body") ?? false;
          if (!hasStructured && hit.score >= lockedMinBodyOnly) {
            recordLeader(hit.score, idRank[hit.row]!);
          }
        }
      }
      if (leaderScores.length === effectiveWindow) {
        const floorScore = leaderScores[0]!;
        const ceiling = ceilings[row]!;
        if (ceiling < floorScore || (ceiling === floorScore && idRank[row]! > leaderRanks[0]!)) {
          break;
        }
      }
      if (
        !index.hasPageContinuations &&
        topStructuredScore >= 65 &&
        nonBodyCandidate[row] === 0 &&
        index.scenes[row]!.details.length === 0 &&
        ceilings[row]! < Math.max(25, Math.round(topStructuredScore * 0.25))
      ) {
        continue;
      }
    }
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
