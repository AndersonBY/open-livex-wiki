import type { Anchor } from "../types.js";

export function isScannedPageAnchor(anchor: Anchor) {
  return (
    anchor.kind === "figure" &&
    !anchor.caption &&
    anchor.scopeNote === "scanned_page_without_text_layer"
  );
}

// Only pages that distinguish an actual scan need materializing, even for a very long query range.
export function extractQueriedPages(
  texts: readonly string[],
  scanRanges?: readonly [number, number][],
): Set<number> {
  const pages = new Set<number>();
  for (const raw of texts) {
    const text = raw.replace(/\b[\w+.-]+:\/\/\S+/g, " ");
    for (const pattern of [
      /\bpages?\s+(\d+)(?:\s*(?:-|–|to)\s*(\d+))?\b/gi,
      /\bp\.\s*(\d+)\b/gi,
      /第\s*(\d+)\s*页/g,
      /(?<![\w/-])[a-zA-Z][\w-]*:(\d+)(?![\w/-])/g,
    ]) {
      for (const hit of text.matchAll(pattern)) {
        const first = Number(hit[1]),
          last = Number(hit[2] ?? hit[1]);
        if (first < 1 || last < first || !Number.isSafeInteger(last)) continue;
        pages.add(first);
        if (first === last) continue;
        if (scanRanges) {
          for (const [a, b] of scanRanges)
            if (a <= last && first <= b) pages.add(Math.max(a, first));
        } else for (let page = first + 1; page <= last; page++) pages.add(page);
      }
    }
  }
  return pages;
}

export function matchesScanPage(anchor: Anchor, pages: ReadonlySet<number>) {
  if (!isScannedPageAnchor(anchor) || !anchor.pageRange) return false;
  const [first, last] = anchor.pageRange;
  for (const page of pages) if (page >= first && page <= last) return true;
  return false;
}
