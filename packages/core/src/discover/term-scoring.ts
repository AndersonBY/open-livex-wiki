import { escapeRegExp } from "../utils/regexp.js";
import { asciiAlnum } from "./designators.js";
import type { IndexedDocument, PrecomputedDesignatorTiers } from "./document-types.js";

export interface TermHit {
  bestScore: number;
  fields: Set<string>;
  matchedHigherThanBody: boolean;
  matchedCodeOrDetail: boolean;
  matchedBodyText: boolean;
}

export const FIELD_DISPLAY_ORDER = [
  "id",
  "title",
  "alias",
  "chain",
  "anchor",
  "repo",
  "source",
  "summary",
  "heading",
  "detail",
  "scene",
  "code",
  "body",
];

const EMPTY_FIELD_SET: Set<string> = new Set<string>();

export const EMPTY_HIT = {
  bestScore: 0,
  fields: EMPTY_FIELD_SET,
  matchedHigherThanBody: false,
  matchedCodeOrDetail: false,
  matchedBodyText: false,
};

export const TECHNICAL_IDENTIFIER_BODY_SCORE = 56;
export const BODY_SCORE = 16;
export const MAX_BODY_TF_BONUS = 12;

function shortWordEnd(text: string, end: number): boolean {
  const next = text.charCodeAt(end);
  return !asciiAlnum(next) || (next === 115 && !asciiAlnum(text.charCodeAt(end + 1)));
}

function nextShortAsciiWord(haystack: string, term: string, start: number): number {
  for (let at = haystack.indexOf(term, start); at >= 0; at = haystack.indexOf(term, at + 1)) {
    if (!asciiAlnum(haystack.charCodeAt(at - 1)) && shortWordEnd(haystack, at + term.length))
      return at;
  }
  return -1;
}

export const isShortAsciiTerm = (term: string) => term.length <= 3 && /^[a-z0-9]{2,3}$/.test(term);

export function containsShortAsciiWord(haystack: string, term: string): boolean {
  return nextShortAsciiWord(haystack, term, 0) >= 0;
}

function hasSubstring(haystack: string, term: string, shortAscii: boolean): boolean {
  return shortAscii ? containsShortAsciiWord(haystack, term) : haystack.includes(term);
}

export function scoreTermAgainstDoc(
  term: string,
  doc: IndexedDocument,
  label?: RegExp,
  countBodyTf = false,
  isTechnicalIdentifier = false,
): TermHit {
  if (
    (label && !label.test(doc.allTextLower)) ||
    (isTechnicalIdentifier &&
      term.includes(":") &&
      !new RegExp(`(?<![a-z0-9_])${escapeRegExp(term)}(?![a-z0-9_])`).test(doc.allTextLower)) ||
    (doc.shortIdCollapsed !== term &&
      doc.titleCollapsed !== term &&
      !doc.allTextLower.includes(term) &&
      !doc.reverseCandidatesLower.some((rc) => term.length > rc.length && term.includes(rc)))
  ) {
    return {
      bestScore: 0,
      fields: EMPTY_FIELD_SET,
      matchedHigherThanBody: false,
      matchedCodeOrDetail: false,
      matchedBodyText: false,
    };
  }

  const shortAscii = isShortAsciiTerm(term);
  let best = 0;
  const fields = new Set<string>();
  let matchedHigherThanBody = false;
  let matchedCodeOrDetail = false;
  let matchedBodyText = false;

  function record(score: number, field: string, tier: "high" | "code" | "body"): void {
    if (score <= 0) {
      return;
    }
    best = Math.max(best, score);
    fields.add(field);
    if (tier === "high") {
      matchedHigherThanBody = true;
    } else if (tier === "code") {
      matchedCodeOrDetail = true;
    } else {
      matchedBodyText = true;
    }
  }

  // Tier 1: id / shortId, title, aliases
  const idLower = doc.idLower;
  const shortIdLower = doc.shortIdLower;
  if (idLower === term || shortIdLower === term || doc.shortIdCollapsed === term) {
    record(120, "id", "high");
  } else if (idLower.startsWith(term) || shortIdLower?.startsWith(term)) {
    record(86, "id", "high");
  } else if (hasSubstring(idLower, term, shortAscii)) {
    record(66, "id", "high");
  } else if (shortIdLower && shortIdLower.length >= 3 && term.includes(shortIdLower)) {
    record(58, "id", "high");
  }

  const titleLower = doc.titleLower;
  if (titleLower === term || doc.titleCollapsed === term) {
    record(115, "title", "high");
  } else if (
    titleLower.startsWith(term) &&
    (!shortAscii || shortWordEnd(titleLower, term.length))
  ) {
    record(84, "title", "high");
  } else if (hasSubstring(titleLower, term, shortAscii)) {
    record(64, "title", "high");
  } else if (titleLower.length >= 2 && term.length >= 2 && term.includes(titleLower)) {
    record(58, "title", "high");
  }

  for (const aliasLower of doc.aliasesLower) {
    if (aliasLower === term) {
      record(110, "alias", "high");
    } else if (
      aliasLower.startsWith(term) &&
      (!shortAscii || shortWordEnd(aliasLower, term.length))
    ) {
      record(80, "alias", "high");
    } else if (hasSubstring(aliasLower, term, shortAscii)) {
      record(60, "alias", "high");
    } else if (aliasLower.length >= 2 && term.length >= 2 && term.includes(aliasLower)) {
      record(56, "alias", "high");
    }
  }

  // Tier 2: chainNames, anchors, repositories, sources
  for (const cLower of doc.chainTermsLower) {
    if (cLower === term) {
      record(95, "chain", "high");
    } else if (cLower.startsWith(term) && (!shortAscii || shortWordEnd(cLower, term.length))) {
      record(72, "chain", "high");
    } else if (hasSubstring(cLower, term, shortAscii)) {
      record(52, "chain", "high");
    } else if (cLower.length >= 3 && term.length >= 3 && term.includes(cLower)) {
      record(46, "chain", "high");
    }
  }

  for (const anchorTerm of doc.anchorTerms) {
    const aLower = anchorTerm.lower;
    const baseName = anchorTerm.base;
    if (aLower === term || baseName === term) {
      record(92, "anchor", "high");
    } else if (baseName.startsWith(term) || aLower.startsWith(term)) {
      record(68, "anchor", "high");
    } else if (hasSubstring(aLower, term, shortAscii)) {
      record(50, "anchor", "high");
    } else if (baseName.length >= 3 && term.includes(baseName)) {
      record(44, "anchor", "high");
    }
  }

  for (const repoTerm of doc.repoTerms) {
    const rLower = repoTerm.lower;
    const repoBase = repoTerm.base;
    if (rLower === term || repoBase === term) {
      record(82, "repo", "high");
    } else if (hasSubstring(rLower, term, shortAscii)) {
      record(44, "repo", "high");
    } else if (repoBase.length >= 3 && term.includes(repoBase)) {
      record(38, "repo", "high");
    }
  }

  for (const srcTerm of doc.sourceTerms) {
    const sLower = srcTerm.lower;
    const srcBase = srcTerm.base;
    if (sLower === term || srcBase === term) {
      record(82, "source", "high");
    } else if (hasSubstring(sLower, term, shortAscii)) {
      record(44, "source", "high");
    } else if (srcBase.length >= 3 && term.includes(srcBase)) {
      record(38, "source", "high");
    }
  }

  // Domain child high-tier terms (include reverse substring check)
  for (const chLower of doc.childHighTermsLower) {
    if (chLower === term) {
      record(72, "scene", "high");
    } else if (chLower.startsWith(term) && (!shortAscii || shortWordEnd(chLower, term.length))) {
      record(52, "scene", "high");
    } else if (hasSubstring(chLower, term, shortAscii)) {
      record(40, "scene", "high");
    } else if (chLower.length >= 2 && term.length >= 2 && term.includes(chLower)) {
      record(38, "scene", "high");
    }
  }

  for (const chAnchor of doc.childAnchorTerms) {
    if (chAnchor.lower === term || chAnchor.base === term) {
      record(64, "anchor", "high");
    } else if (hasSubstring(chAnchor.lower, term, shortAscii)) {
      record(38, "anchor", "high");
    }
  }

  for (const chRepo of doc.childRepoTerms) {
    if (chRepo.lower === term || chRepo.base === term) {
      record(58, "repo", "high");
    } else if (hasSubstring(chRepo.lower, term, shortAscii)) {
      record(34, "repo", "high");
    }
  }

  for (const chSrc of doc.childSourceTerms) {
    if (chSrc.lower === term || chSrc.base === term) {
      record(58, "source", "high");
    } else if (hasSubstring(chSrc.lower, term, shortAscii)) {
      record(34, "source", "high");
    }
  }

  // Tier 3 & Tier 4: gated by single O(1) pre-concatenated lowercase check
  if (doc.tier34GateLower.includes(term)) {
    const summaryLower = doc.summaryLower;
    if (summaryLower === term) {
      record(60, "summary", "high");
    } else if (hasSubstring(summaryLower, term, shortAscii)) {
      record(36, "summary", "high");
    }

    for (const hLower of doc.headingsLower) {
      if (hLower === term) {
        record(56, "heading", "high");
      } else if (hasSubstring(hLower, term, shortAscii)) {
        record(34, "heading", "high");
      }
    }

    for (const dLower of doc.detailTitlesLower) {
      if (dLower === term) {
        record(62, "detail", "high");
      } else if (hasSubstring(dLower, term, shortAscii)) {
        record(38, "detail", "high");
      }
    }

    if (term.length >= 2) {
      for (const span of doc.codeSpans) {
        if (span.lower === term || span.parts.includes(term)) {
          record(isTechnicalIdentifier ? TECHNICAL_IDENTIFIER_BODY_SCORE : 28, "code", "code");
        } else if (hasSubstring(span.lower, term, shortAscii)) {
          record(22, "code", "code");
        }
      }

      const identifier = isTechnicalIdentifier
        ? new RegExp(`(?<![a-z0-9_])${escapeRegExp(term)}(?![a-z0-9_])`)
        : undefined;
      for (const bodyLower of doc.bodySourcesLower) {
        let at = shortAscii ? nextShortAsciiWord(bodyLower, term, 0) : bodyLower.indexOf(term);
        if (at < 0) continue;
        let tf = 1;
        const verbatim = identifier?.test(bodyLower);
        const base = verbatim ? TECHNICAL_IDENTIFIER_BODY_SCORE : BODY_SCORE;
        if (countBodyTf && best < base + MAX_BODY_TF_BONUS) {
          while (tf < 16) {
            at = shortAscii
              ? nextShortAsciiWord(bodyLower, term, at + term.length)
              : bodyLower.indexOf(term, at + term.length);
            if (at < 0) break;
            tf++;
          }
        }
        const bonus = tf > 1 ? Math.min(MAX_BODY_TF_BONUS, Math.round(Math.log2(tf) * 5)) : 0;
        if (verbatim) record(base + bonus, "code", "code");
        else record(base + bonus, "body", "body");
        if (!identifier || best >= TECHNICAL_IDENTIFIER_BODY_SCORE + MAX_BODY_TF_BONUS) break;
      }

      for (const dBodyLower of doc.detailBodySourcesLower) {
        if (hasSubstring(dBodyLower, term, shortAscii)) {
          record(14, "detail", "code");
          break;
        }
      }

      for (const cBodyLower of doc.childBodySourcesLower) {
        if (hasSubstring(cBodyLower, term, shortAscii)) {
          record(12, "body", "body");
          break;
        }
      }
    }
  }

  return {
    bestScore: best,
    fields,
    matchedHigherThanBody,
    matchedCodeOrDetail,
    matchedBodyText,
  };
}

export function scoreDesignatorsAgainstDoc(
  designators: readonly string[],
  doc: IndexedDocument,
): { hit: TermHit; matchedSnippetTerm?: string } {
  let best = 0;
  const fields = new Set<string>();
  let matchedHigherThanBody = false;
  let matchedCodeOrDetail = false;
  let matchedBodyText = false;
  let matchedSnippetTerm: string | undefined;

  let tiers: PrecomputedDesignatorTiers;
  function record(score: number, field: string, tier: "high" | "code" | "body", d: string): void {
    best = Math.max(best, score);
    fields.add(field);
    if (tier === "high") {
      matchedHigherThanBody = true;
    } else if (tier === "code") {
      matchedCodeOrDetail = true;
      matchedSnippetTerm ??= tiers.rawByDesignator.get(d);
    } else {
      matchedBodyText = true;
      matchedSnippetTerm ??= tiers.rawByDesignator.get(d);
    }
  }

  for (let idx = 0; idx < designators.length; idx++) {
    const d = designators[idx]!;
    tiers = doc.designatorsFor?.(d) ?? doc.designators;
    if (!tiers.all.has(d)) {
      continue;
    }
    // Slight discount only when matching a stripped sub-designator (e.g. `r12345` from `ORG-R12345`)
    const weight = idx === 0 ? 1 : 0.92;

    if (tiers.id.has(d)) {
      const idExact = doc.idCollapsed === d || doc.shortIdCollapsed === d;
      record(Math.round((idExact ? 115 : 66) * weight), "id", "high", d);
    }
    if (tiers.title.has(d)) {
      // A title designator confirmed by a registered alias identifies the page's subject.
      const titleIdentity = doc.titleCollapsed === d || tiers.alias.has(d);
      record(Math.round((titleIdentity ? 112 : 78) * weight), "title", "high", d);
    }
    if (tiers.alias.has(d)) {
      record(Math.round(108 * weight), "alias", "high", d);
    }
    if (tiers.chain.has(d)) {
      record(Math.round(94 * weight), "chain", "high", d);
    }
    if (tiers.anchor.has(d)) {
      record(Math.round(92 * weight), "anchor", "high", d);
    }
    if (tiers.repo.has(d)) {
      record(Math.round(80 * weight), "repo", "high", d);
    }
    if (tiers.source.has(d)) {
      record(Math.round(80 * weight), "source", "high", d);
    }
    if (tiers.scene.has(d)) {
      record(Math.round(70 * weight), "scene", "high", d);
    }
    if (tiers.detail.has(d)) {
      record(Math.round(60 * weight), "detail", "high", d);
    }
    if (tiers.summary.has(d)) {
      record(Math.round(56 * weight), "summary", "high", d);
    }
    if (tiers.heading.has(d)) {
      record(Math.round(52 * weight), "heading", "high", d);
    }
    if (tiers.code.has(d)) {
      record(Math.round(48 * weight), "code", "code", d);
    }
    if (tiers.body.has(d)) {
      // Formal model/report designators in body tables/prose carry much stronger identity signal than casual words
      record(Math.round(46 * weight), "body", "body", d);
    }
  }

  return {
    hit: {
      bestScore: best,
      fields,
      matchedHigherThanBody,
      matchedCodeOrDetail,
      matchedBodyText,
    },
    ...(matchedSnippetTerm ? { matchedSnippetTerm } : {}),
  };
}

export function mergeTermHits(a: TermHit, b: TermHit): TermHit {
  if (b.bestScore === 0) {
    return a;
  }
  if (a.bestScore === 0) {
    return b;
  }
  const mergedFields = new Set<string>([...a.fields, ...b.fields]);
  return {
    bestScore: Math.max(a.bestScore, b.bestScore),
    fields: mergedFields,
    matchedHigherThanBody: a.matchedHigherThanBody || b.matchedHigherThanBody,
    matchedCodeOrDetail: a.matchedCodeOrDetail || b.matchedCodeOrDetail,
    matchedBodyText: a.matchedBodyText || b.matchedBodyText,
  };
}
