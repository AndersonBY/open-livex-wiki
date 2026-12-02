import type { MatchedAnchorSummary } from "../types.js";
import type { IndexedDocument } from "./document-types.js";

function sanitizeMarkdownForSnippet(markdown: string): string {
  const withoutComments = markdown.replace(/<!--[\s\S]*?-->/g, " ");
  let out = "";
  for (let i = 0; i < withoutComments.length; i++) {
    const code = withoutComments.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? " " : withoutComments[i];
  }
  return out.replace(/\s+/g, " ").trim();
}

export function extractMatchSnippet(
  sources: string[],
  matchedTerms: string[],
  targetLength = 80,
): string | undefined {
  if (matchedTerms.length === 0 || sources.length === 0) {
    return undefined;
  }

  // Sort matched terms longest first so snippet centers on the most specific term
  const sortedTerms = Array.from(new Set(matchedTerms))
    .filter((t) => t.length > 0)
    .sort((a, b) => b.length - a.length);

  for (const rawSource of sources) {
    const clean = sanitizeMarkdownForSnippet(rawSource);
    if (!clean) {
      continue;
    }
    const cleanLower = clean.toLowerCase();
    for (const term of sortedTerms) {
      const idx = cleanLower.indexOf(term.toLowerCase());
      if (idx === -1) {
        continue;
      }
      if (clean.length <= targetLength) {
        return clean;
      }
      const half = Math.max(10, Math.floor((targetLength - term.length) / 2));
      let start = Math.max(0, idx - half);
      const end = Math.min(clean.length, start + targetLength);
      if (end - start < targetLength) {
        start = Math.max(0, end - targetLength);
      }
      const slice = clean.slice(start, end).trim();
      const prefix = start > 0 ? "..." : "";
      const suffix = end < clean.length ? "..." : "";
      return `${prefix}${slice}${suffix}`;
    }
  }

  return undefined;
}

interface MatchedSubScenePinpoint {
  matchedChains: string[];
  matchedDetails: string[];
  matchedAnchors: MatchedAnchorSummary[];
}

export function pinpointSubSceneMatches(
  doc: IndexedDocument,
  pinpointTerms: readonly string[],
  pinpointDesignators: ReadonlySet<string>,
): MatchedSubScenePinpoint {
  const matchedChains: string[] = [];
  const matchedDetails: string[] = [];
  const matchedAnchors: MatchedAnchorSummary[] = [];

  if (pinpointTerms.length === 0 && pinpointDesignators.size === 0) {
    return { matchedChains, matchedDetails, matchedAnchors };
  }

  const usableTerms = pinpointTerms.filter((t) => t.length >= 2);

  for (const chain of doc.chainEntries ?? []) {
    let hit = false;
    for (const d of pinpointDesignators) {
      if (chain.designators.has(d)) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      for (const term of usableTerms) {
        if (
          chain.termsLower.some(
            (ct) => ct.includes(term) || (ct.length >= 3 && term.includes(ct)),
          ) ||
          chain.bodyLower.includes(term)
        ) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      matchedChains.push(chain.title);
    }
  }

  for (const detail of doc.detailEntries ?? []) {
    let hit = false;
    for (const d of pinpointDesignators) {
      if (detail.designators.has(d)) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      for (const term of usableTerms) {
        if (
          detail.nameLower.includes(term) ||
          detail.titleLower.includes(term) ||
          detail.contentLower.includes(term)
        ) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      matchedDetails.push(detail.name);
    }
  }

  for (const ae of doc.anchorEntries ?? []) {
    let hit = false;
    for (const d of pinpointDesignators) {
      if (ae.designators.has(d)) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      for (const term of usableTerms) {
        if (
          ae.terms.some(
            (at) =>
              at.lower.includes(term) ||
              at.base === term ||
              (at.base.length >= 3 && term.includes(at.base)),
          )
        ) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      matchedAnchors.push(ae.summary);
    }
  }

  return { matchedChains, matchedDetails, matchedAnchors };
}
