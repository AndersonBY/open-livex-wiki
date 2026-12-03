import type { IndexedDocument } from "./document-types.js";
import type { PrecomputedWikiIndex } from "./index-builder.js";
import { collectQueryPostings, designatorRows, getSceneTermDf, termRows } from "./postings.js";
import {
  EMPTY_HIT,
  FIELD_DISPLAY_ORDER,
  mergeTermHits,
  scoreDesignatorsAgainstDoc,
  scoreTermAgainstDoc,
  type TermHit,
} from "./term-scoring.js";
import {
  GENERIC_CJK_SUFFIX_BIGRAMS,
  isPureCjk,
  type TokenizedDiscoveryQuery,
  type TokenizedQueryGroup,
  tokenizeDiscoveryQuery,
  WHOLE_LABEL,
} from "./tokenizer.js";

export const VERBATIM_TECH_ID_COOCCURRENCE_BONUS = 30;
const strongFields = new Set(["id", "title", "alias", "chain", "anchor", "code"]);
const IDF_SCALING_MIN_SCENES = 8;

interface GroupIdfProfile {
  multiplier: number;
  docRatio: number;
  rareAnchorBonus: number;
}

function computeIdfProfileForGroup(
  index: PrecomputedWikiIndex,
  group: TokenizedQueryGroup,
  scope: Set<number> | undefined,
  activeSize: number,
): GroupIdfProfile {
  const totalScenes = scope?.size ?? index.sceneCount;

  const count = (rows: readonly number[]) =>
    scope ? rows.filter((row) => scope.has(row)).length : rows.length;
  const primaryRows = termRows(index, group.primary);
  let effectiveDf = count(primaryRows);
  if (group.canonicalInstant)
    effectiveDf = Math.max(effectiveDf, count(termRows(index, group.canonicalInstant)));
  if (group.designators && group.designators.length > 0) {
    let minDesigDf = Number.POSITIVE_INFINITY;
    for (const d of group.designators) {
      const posting = designatorRows(index, d);
      const dDf = scope ? count([...posting.keys()]) : posting.size;
      if (dDf > 0 && dDf < minDesigDf) {
        minDesigDf = dDf;
      }
    }
    if (Number.isFinite(minDesigDf)) {
      effectiveDf = scope
        ? Math.max(effectiveDf, minDesigDf)
        : effectiveDf > 0
          ? Math.min(effectiveDf, minDesigDf)
          : minDesigDf;
    }
  } else if (effectiveDf === 0 && group.subTokens && group.subTokens.length >= 2) {
    // Upper-bound co-occurrence DF by the rarest required sub-token
    let minSubDf = Number.POSITIVE_INFINITY;
    for (const st of group.subTokens) {
      const sDf = count(termRows(index, st));
      if (sDf < minSubDf) {
        minSubDf = sDf;
      }
    }
    if (Number.isFinite(minSubDf)) {
      effectiveDf = minSubDf;
    }
  }

  const clampedDf = Math.max(1, effectiveDf);
  const docRatio = clampedDf / totalScenes;
  const rawDf = primaryRows.length;
  const rareAnchorBonus =
    !scope &&
    activeSize >= 16 &&
    !group.isStrippedStem &&
    group.primary.length >= 4 &&
    rawDf >= 1 &&
    rawDf <= 2
      ? rawDf === 1
        ? 300
        : 150
      : 0;
  if (!scope && totalScenes < IDF_SCALING_MIN_SCENES)
    return { docRatio, multiplier: 1, rareAnchorBonus };
  if (scope && (docRatio > 0.55 || docRatio <= 0.2))
    return { docRatio, multiplier: docRatio > 0.55 ? 0.24 : 2.0, rareAnchorBonus };
  const normIdf = Math.log((totalScenes + 1) / (clampedDf + 0.5)) / Math.log(totalScenes + 1);

  let mult: number;
  if (docRatio > 0.4) {
    const t = Math.min(1, (docRatio - 0.4) / 0.6);
    mult = 0.62 - t * 0.27;
  } else {
    const scarcity = 1 - docRatio / 0.4;
    mult = 0.62 + 0.58 * scarcity + 1.0 * normIdf ** 1.35;
  }

  if (group.designators && group.designators.length > 0 && docRatio <= 0.25) {
    mult = Math.max(mult, 1.45);
  }

  return {
    multiplier: Math.max(0.35, Math.min(2.2, mult)),
    docRatio,
    rareAnchorBonus,
  };
}

interface EvaluationResult {
  score: number;
  matchedFields: string[];
  bodySnippetTerms?: string[];
  pinpointTerms?: string[];
  pinpointDesignators?: ReadonlySet<string>;
}

interface SelectiveBigramPhrase {
  phrase: string;
  rows: Set<number>;
  bodyBoost: number;
  highBoost: number;
}

export interface PreparedQueryPlan {
  tokenized: TokenizedDiscoveryQuery;
  groupIdf: GroupIdfProfile[];
  subTokenProfiles: Map<string, GroupIdfProfile>;
  subTokenIdfMultipliers: number[];
  phraseIdfMultiplier: number;
  useCorpusIdf: boolean;
  selectiveBigrams: SelectiveBigramPhrase[];
  labels: Map<string, RegExp>;
  designatorMatches: (Map<number, number> | undefined)[];
}

export function buildPreparedQueryPlan(
  query: string,
  index: PrecomputedWikiIndex,
  scope?: Set<number>,
  activeSize = scope?.size ?? index.sceneCount,
): PreparedQueryPlan {
  const tokenized = tokenizeDiscoveryQuery(query);
  collectQueryPostings(index, tokenized.groups);
  const corpusSize = scope?.size ?? index.sceneCount;
  const useCorpusIdf = !!scope || corpusSize >= IDF_SCALING_MIN_SCENES;
  const df = (term: string) =>
    scope
      ? termRows(index, term).filter((row) => scope.has(row)).length
      : getSceneTermDf(index, term);
  const groupIdf = tokenized.groups.map((g) =>
    computeIdfProfileForGroup(index, g, scope, activeSize),
  );

  const subTokenProfiles = new Map<string, GroupIdfProfile>();
  const subTokenIdfMultipliers = tokenized.groups.map((group) => {
    if (!group.subTokens?.length) return 1;
    let sum = 0;
    for (const primary of group.subTokens) {
      if (!subTokenProfiles.has(primary))
        subTokenProfiles.set(
          primary,
          computeIdfProfileForGroup(
            index,
            { primary, twoGrams: [], threeGrams: [] },
            scope,
            activeSize,
          ),
        );
      sum += subTokenProfiles.get(primary)!.multiplier;
    }
    return sum / group.subTokens.length;
  });

  let phraseIdfMultiplier = 1;
  const selectiveBigrams: SelectiveBigramPhrase[] = [];

  if (useCorpusIdf && tokenized.normalizedPhrase) {
    const phraseDf = Math.max(1, df(tokenized.normalizedPhrase));
    const phraseRatio = phraseDf / corpusSize;
    if (phraseRatio > 0.4) {
      phraseIdfMultiplier =
        scope && phraseRatio > 0.55
          ? 0.24
          : Math.max(0.35, 0.62 - ((phraseRatio - 0.4) / 0.6) * 0.27);
    } else if (tokenized.groups.length === 1 && groupIdf[0]) {
      phraseIdfMultiplier = groupIdf[0].multiplier;
    } else {
      const avgMult =
        groupIdf.reduce((acc, g) => acc + g.multiplier, 0) / Math.max(1, groupIdf.length);
      phraseIdfMultiplier = Math.max(0.6, Math.min(2.2, avgMult));
    }

    // Extract selective adjacent non-designator 2-word concept phrases (e.g. "annual revenue", "bar charts")
    const seenPhrases = new Set<string>();
    for (let i = 0; i < tokenized.groups.length - 1; i++) {
      const g1 = tokenized.groups[i]!;
      const g2 = tokenized.groups[i + 1]!;
      if (scope && groupIdf[i]!.docRatio > 0.55 && groupIdf[i + 1]!.docRatio > 0.55) continue;
      if (g1.designators?.length || g2.designators?.length) {
        continue;
      }
      const w1 = g1.primary;
      const w2 = g2.primary;
      if (w1.length < 2 || w2.length < 2 || isPureCjk(w1) || isPureCjk(w2)) {
        continue;
      }
      const phrase = `${w1} ${w2}`;
      if (seenPhrases.has(phrase)) {
        continue;
      }
      seenPhrases.add(phrase);
      const biDf = df(phrase);
      if (biDf > 0 && biDf / corpusSize <= 0.25) {
        const biScarcity = 1 - biDf / (corpusSize * 0.3);
        const bodyBoost = Math.max(32, Math.round(78 * biScarcity));
        selectiveBigrams.push({
          phrase,
          rows: new Set(termRows(index, phrase)),
          bodyBoost,
          highBoost: bodyBoost + 26,
        });
      }
    }
  }

  return {
    designatorMatches: tokenized.groups.map(({ designators }) => {
      if (!designators?.length) return undefined;
      const first = designatorRows(index, designators[0]!);
      if (designators.length === 1) return first;
      const union = new Map(first);
      for (const key of designators.slice(1))
        for (const [row, score] of designatorRows(index, key))
          union.set(row, Math.max(union.get(row) ?? 0, score));
      return union;
    }),
    labels: new Map(
      [tokenized.normalizedPhrase, ...tokenized.groups.map((group) => group.primary)]
        .filter((term) => WHOLE_LABEL.test(term))
        .map((term) => [term, new RegExp(`\\b${term}\\b`)]),
    ),
    tokenized,
    subTokenProfiles,
    subTokenIdfMultipliers,
    groupIdf,
    phraseIdfMultiplier,
    useCorpusIdf,
    selectiveBigrams,
  };
}

export function coordinationBonus(
  matchedGroupCount: number,
  specificMatchedGroupCount: number,
  groupCount: number,
  useCorpusIdf: boolean,
): number {
  if (!useCorpusIdf) {
    return matchedGroupCount >= 2
      ? (matchedGroupCount - 1) * 25 + (matchedGroupCount === groupCount ? 15 : 0)
      : 0;
  } else {
    const specificBonus = specificMatchedGroupCount >= 2 ? (specificMatchedGroupCount - 1) * 25 : 0;
    const crossSupportBonus =
      specificMatchedGroupCount >= 1 && matchedGroupCount > specificMatchedGroupCount
        ? Math.min(18, (matchedGroupCount - specificMatchedGroupCount) * 6)
        : 0;
    const fullMatchBonus =
      specificMatchedGroupCount >= 1 && matchedGroupCount === groupCount ? 12 : 0;
    return specificBonus + crossSupportBonus + fullMatchBonus;
  }
}

export function evaluatePreparedQuery(
  plan: PreparedQueryPlan,
  doc: IndexedDocument,
  includePinpoint: boolean,
  relevantGroups?: readonly number[],
  phraseCandidate = true,
  row?: number,
): EvaluationResult {
  const { tokenized, groupIdf, phraseIdfMultiplier, useCorpusIdf } = plan;
  if (!tokenized.normalizedPhrase) {
    return { score: 1, matchedFields: [] };
  }

  const allMatchedFields = new Set<string>();
  const bodySnippetTerms: string[] = [];

  const specificPinpointTerms: string[] = [];
  const fallbackPinpointTerms: string[] = [];
  const specificPinpointDesignators = new Set<string>();
  const fallbackPinpointDesignators = new Set<string>();

  function scoreTerm(term: string, countBodyTf = false, isTechnicalIdentifier = false): TermHit {
    return scoreTermAgainstDoc(
      term,
      doc,
      plan.labels.get(term),
      countBodyTf,
      isTechnicalIdentifier,
    );
  }
  const rawPhraseHit = phraseCandidate
    ? scoreTerm(
        tokenized.normalizedPhrase,
        false,
        tokenized.groups.some((g) => g.isTechnicalIdentifier && g.primary.includes(":")),
      )
    : EMPTY_HIT;
  const weightedPhraseScore =
    rawPhraseHit.bestScore > 0
      ? Math.max(1, Math.round(rawPhraseHit.bestScore * phraseIdfMultiplier))
      : 0;
  if (rawPhraseHit.bestScore > 0) {
    for (const f of rawPhraseHit.fields) {
      allMatchedFields.add(f);
    }
    if (rawPhraseHit.matchedBodyText || rawPhraseHit.matchedCodeOrDetail) {
      bodySnippetTerms.push(tokenized.normalizedPhrase);
    }
  }

  const groupScores: number[] = [];
  let rareAnchorBonusSum = 0;
  let matchedGroupCount = 0;
  let verbatimTechIdCount = 0;
  let specificMatchedGroupCount = 0;

  for (const gIdx of relevantGroups ?? tokenized.groups.keys()) {
    const group = tokenized.groups[gIdx]!;
    const idfProfile = groupIdf[gIdx]!;
    let multiplier = idfProfile.multiplier;
    let isSpecificGroup = !useCorpusIdf || idfProfile.docRatio <= 0.35;

    let primaryHit: TermHit;
    let effectivePrimaryTerm = group.primary;
    if (group.isStrippedStem && group.rawToken) {
      const rawHit = scoreTerm(group.rawToken, idfProfile.docRatio <= 0.35);
      const stemHit = scoreTerm(group.primary, idfProfile.docRatio <= 0.35);
      const discountedStemScore =
        stemHit.bestScore > 0 ? Math.max(1, Math.round(stemHit.bestScore * 0.45)) : 0;
      if (rawHit.bestScore >= discountedStemScore && rawHit.bestScore > 0) {
        primaryHit = rawHit;
        effectivePrimaryTerm = group.rawToken;
      } else {
        primaryHit = {
          ...stemHit,
          bestScore: discountedStemScore,
        };
      }
    } else {
      primaryHit = scoreTerm(
        group.primary,
        idfProfile.docRatio <= 0.35,
        group.isTechnicalIdentifier,
      );
      if (group.canonicalInstant && primaryHit.bestScore === 0) {
        primaryHit = scoreTerm(group.canonicalInstant, idfProfile.docRatio <= 0.35, true);
      }
      if (group.isTechnicalIdentifier && primaryHit.bestScore > 0) verbatimTechIdCount++;
    }

    // Match canonical designator variants ("AX-12" <-> "AX 12" <-> "AX12", "ORG-R12345" <-> "R12345") at full tier strength
    if (
      group.designators?.length &&
      (row === undefined || plan.designatorMatches[gIdx]?.has(row))
    ) {
      const desigEval = scoreDesignatorsAgainstDoc(group.designators, doc);
      if (desigEval.hit.bestScore > 0) {
        primaryHit = mergeTermHits(primaryHit, desigEval.hit);
        if (desigEval.matchedSnippetTerm) {
          effectivePrimaryTerm = desigEval.matchedSnippetTerm;
        }
      }
    }

    // Accept a space in place of the hyphen after a single-letter prefix.
    if (primaryHit.bestScore === 0 && /^[a-z]-[a-z]{4,}$/.test(group.primary)) {
      const spacedAcronym = group.primary.replace(/-/g, " ");
      const spacedHit = scoreTerm(spacedAcronym);
      if (spacedHit.bestScore > 0) {
        primaryHit = spacedHit;
        effectivePrimaryTerm = spacedAcronym;
      }
    }

    const matchedLeadingSubject =
      primaryHit.bestScore > 0 &&
      (doc.titleLower === effectivePrimaryTerm ||
        doc.titleLower.startsWith(effectivePrimaryTerm) ||
        doc.idLower === effectivePrimaryTerm ||
        doc.shortIdLower === effectivePrimaryTerm ||
        doc.aliasesLower.includes(effectivePrimaryTerm));
    if (matchedLeadingSubject) rareAnchorBonusSum += idfProfile.rareAnchorBonus;
    let bestTriScore = 0;
    let secondTriScore = 0;
    const triFields = new Set<string>();
    const triBodyTerms: string[] = [];
    for (const tri of group.threeGrams) {
      const h = scoreTerm(tri);
      if (h.bestScore > 0) {
        for (const f of h.fields) {
          triFields.add(f);
        }
        if (h.matchedBodyText || h.matchedCodeOrDetail) {
          triBodyTerms.push(tri);
        }
        if (h.bestScore >= bestTriScore) {
          secondTriScore = bestTriScore;
          bestTriScore = h.bestScore;
        } else if (h.bestScore > secondTriScore) {
          secondTriScore = h.bestScore;
        }
      }
    }
    const stemDiscount = group.isStrippedStem ? 0.45 : 1;
    const weightedTri = Math.round((bestTriScore * 0.6 + secondTriScore * 0.2) * stemDiscount);

    const biHits: Array<{ term: string; hit: TermHit }> = [];
    for (const bi of group.twoGrams) {
      const h = scoreTerm(bi);
      if (h.bestScore > 0) {
        biHits.push({ term: bi, hit: h });
      }
    }

    // Precision guard on body-only 2-gram hits: require >= 2 distinct 2-grams if ONLY matching body prose
    const usableBiHits = biHits.filter(
      (item) =>
        item.hit.matchedHigherThanBody ||
        item.hit.matchedCodeOrDetail ||
        primaryHit.bestScore > 0 ||
        bestTriScore > 0 ||
        biHits.length >= 2,
    );

    const hasSpecificHeadBigram = group.twoGrams.some((bi) => !GENERIC_CJK_SUFFIX_BIGRAMS.has(bi));
    const matchedOnlyGenericSuffix =
      hasSpecificHeadBigram &&
      usableBiHits.length > 0 &&
      usableBiHits.every((item) => GENERIC_CJK_SUFFIX_BIGRAMS.has(item.term));

    usableBiHits.sort((a, b) => b.hit.bestScore - a.hit.bestScore);
    let weightedBi = 0;
    if (usableBiHits.length > 0 && !matchedOnlyGenericSuffix) {
      const topBiSum = usableBiHits.slice(0, 3).reduce((acc, cur) => acc + cur.hit.bestScore, 0);
      const coBiBonus = usableBiHits.length >= 2 ? (usableBiHits.length - 1) * 12 : 0;
      const rawBi = Math.round((topBiSum * 0.38 + coBiBonus) * stemDiscount);
      if (usableBiHits.length === 1) {
        weightedBi = Math.min(rawBi, 28);
      } else {
        weightedBi = rawBi;
      }
    }

    // Per-group identifier sub-token co-occurrence fallback whenever primaryHit.bestScore === 0
    const subTokHits: Array<{ term: string; hit: TermHit }> = [];
    if (primaryHit.bestScore === 0 && group.subTokens && group.subTokens.length >= 2) {
      for (const st of group.subTokens) {
        const h = scoreTerm(st, false, !!group.isCompoundTimestamp);
        if (h.bestScore > 0) {
          // Do not treat a parent domainId prefix match as an 86-pt sceneId prefix during subToken decomposition
          const onlyDomainPrefixId =
            Boolean(doc.shortIdLower) &&
            !st.includes("/") &&
            !doc.shortIdLower!.includes(st) &&
            h.fields.size === 1 &&
            h.fields.has("id");
          const adjustedHit = onlyDomainPrefixId
            ? { ...h, bestScore: Math.min(h.bestScore, 42) }
            : h;
          subTokHits.push({ term: st, hit: adjustedHit });
        }
      }
    }
    let weightedSubTok = 0;
    if (subTokHits.length >= 2) {
      subTokHits.sort((a, b) => b.hit.bestScore - a.hit.bestScore);
      const leadSub = subTokHits[0]?.hit.bestScore ?? 0;
      const restSubSum = subTokHits.slice(1, 3).reduce((acc, cur) => acc + cur.hit.bestScore, 0);
      const allPartsMatched = Boolean(
        group.subTokens && subTokHits.length === group.subTokens.length,
      );
      const coSubBonus = (subTokHits.length - 1) * 14 + (allPartsMatched ? 6 : 0);
      // Cap below verbatim anchor/chain/alias/title/id matches (>= 92) while beating single noisy words
      const strong = subTokHits.some(({ hit }) =>
        [...hit.fields].some((field) => strongFields.has(field)),
      );
      weightedSubTok = Math.min(
        strong ? 88 : 30,
        Math.round(leadSub * 0.62 + restSubSum * 0.45) + coSubBonus,
      );
      if (weightedSubTok > weightedTri && weightedSubTok > weightedBi) {
        const profiles = subTokHits.map(({ term }) => plan.subTokenProfiles.get(term)!);
        multiplier = Math.min(
          plan.subTokenIdfMultipliers[gIdx]!,
          profiles.reduce((n, p) => n + p.multiplier, 0) / profiles.length,
        );
        if (!strong && group.isTechnicalIdentifier && profiles.every((p) => p.docRatio > 0.35))
          isSpecificGroup = false;
      }
    }

    const subGramScore = Math.max(weightedTri, weightedBi, weightedSubTok);
    let rawGroupScore = 0;
    const matchedTermsForGroup: string[] = [];

    if (primaryHit.bestScore > 0) {
      rawGroupScore = primaryHit.bestScore + (subGramScore > primaryHit.bestScore ? 8 : 0);
      for (const f of primaryHit.fields) {
        allMatchedFields.add(f);
      }
      matchedTermsForGroup.push(effectivePrimaryTerm);
      if (primaryHit.matchedBodyText || primaryHit.matchedCodeOrDetail) {
        bodySnippetTerms.push(effectivePrimaryTerm);
      }
    } else if (subGramScore > 0) {
      rawGroupScore = subGramScore;
      if (weightedTri >= weightedBi && weightedTri >= weightedSubTok) {
        for (const f of triFields) {
          allMatchedFields.add(f);
        }
        matchedTermsForGroup.push(...triBodyTerms, ...group.threeGrams);
        bodySnippetTerms.push(...triBodyTerms);
      } else if (weightedSubTok > weightedBi) {
        for (const st of subTokHits) {
          for (const f of st.hit.fields) {
            allMatchedFields.add(f);
          }
          matchedTermsForGroup.push(st.term);
          if (st.hit.matchedBodyText || st.hit.matchedCodeOrDetail) {
            bodySnippetTerms.push(st.term);
          }
        }
      } else {
        for (const b of usableBiHits) {
          for (const f of b.hit.fields) {
            allMatchedFields.add(f);
          }
          matchedTermsForGroup.push(b.term);
          if (b.hit.matchedBodyText || b.hit.matchedCodeOrDetail) {
            bodySnippetTerms.push(b.term);
          }
        }
      }
    }

    if (rawGroupScore > 0) {
      matchedGroupCount += 1;
      if (isSpecificGroup) {
        specificMatchedGroupCount += 1;
        specificPinpointTerms.push(...matchedTermsForGroup);
        for (const d of group.designators ?? []) {
          specificPinpointDesignators.add(d);
        }
      } else {
        fallbackPinpointTerms.push(...matchedTermsForGroup);
        for (const d of group.designators ?? []) {
          fallbackPinpointDesignators.add(d);
        }
      }
      const scaledScore = Math.max(1, Math.round(rawGroupScore * multiplier));
      groupScores.push(scaledScore);
    }
  }

  if (matchedGroupCount === 0 && weightedPhraseScore === 0) {
    return { score: 0, matchedFields: [] };
  }

  groupScores.sort((a, b) => b - a);
  const topGroupSum = groupScores.slice(0, 4).reduce((sum, s) => sum + s, 0);

  // On >= 8 scene wikis, only specific (non-ubiquitous) matched groups earn full +25 coordination bonus
  const multiTokenBonus = coordinationBonus(
    matchedGroupCount,
    specificMatchedGroupCount,
    tokenized.groups.length,
    useCorpusIdf,
  );

  let selectivePhraseBonus = 0;
  for (const sb of plan.selectiveBigrams) {
    if (row === undefined ? !doc.allTextLower.includes(sb.phrase) : !sb.rows.has(row)) {
      continue;
    }
    const inHighField =
      doc.titleLower.includes(sb.phrase) ||
      doc.summaryLower.includes(sb.phrase) ||
      doc.headingsLower.some((h) => h.includes(sb.phrase)) ||
      doc.chainTermsLower.some((c) => c.includes(sb.phrase));
    selectivePhraseBonus += inHighField ? sb.highBoost : sb.bodyBoost;
    bodySnippetTerms.push(sb.phrase);
  }

  const combinedScore =
    rareAnchorBonusSum +
    Math.max(
      weightedPhraseScore,
      topGroupSum +
        multiTokenBonus +
        selectivePhraseBonus +
        (tokenized.groups.length > 1 ? Math.round(weightedPhraseScore * 0.35) : 0),
    );

  const orderedFields = FIELD_DISPLAY_ORDER.filter((f) => allMatchedFields.has(f));

  let activeTerms: string[] | undefined;
  let activeDesigs: ReadonlySet<string> | undefined;
  if (includePinpoint) {
    activeTerms =
      specificPinpointTerms.length > 0 || specificPinpointDesignators.size > 0
        ? specificPinpointTerms
        : fallbackPinpointTerms;
    activeDesigs =
      specificPinpointTerms.length > 0 || specificPinpointDesignators.size > 0
        ? specificPinpointDesignators
        : fallbackPinpointDesignators;
  }

  return {
    score:
      combinedScore + Math.max(0, verbatimTechIdCount - 1) * VERBATIM_TECH_ID_COOCCURRENCE_BONUS,
    matchedFields: orderedFields,
    ...(bodySnippetTerms.length > 0 ? { bodySnippetTerms } : {}),
    ...(activeTerms && activeTerms.length > 0 ? { pinpointTerms: activeTerms } : {}),
    ...(activeDesigs && activeDesigs.size > 0 ? { pinpointDesignators: activeDesigs } : {}),
  };
}
