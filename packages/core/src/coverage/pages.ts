import type { Anchor, SceneDoc } from "../types.js";
import { sourcePages } from "../source-pages.js";
import { sentences, targetClauses } from "./subqueries.js";
import {
  matchesAnchorSourceFile,
  matchesSourcePath,
  normalizeFile,
  sceneSourceFiles,
} from "./source-files.js";
import type { ResolvedCoverageTarget } from "./targets.js";

export type PageInterval = readonly [number, number];
export type PageIntervals = readonly PageInterval[];

export function normalizePageIntervals(raw: PageIntervals): PageIntervals {
  const sorted = raw
    .filter(
      ([a, b]) =>
        Number.isSafeInteger(a) && Number.isSafeInteger(b) && a >= 1 && a <= b && b <= 1_000_000,
    )
    .sort(([a, b], [c, d]) => a - c || b - d);
  const result: [number, number][] = [];
  for (const [a, b] of sorted) {
    const tail = result.at(-1);
    if (tail && a <= tail[1] + 1) tail[1] = Math.max(tail[1], b);
    else result.push([a, b]);
  }
  return result;
}

// Both inputs are normalized. A covering interval can span several required intervals.
export function subtractIntervals(required: PageIntervals, covered: PageIntervals): PageIntervals {
  const gaps: PageInterval[] = [];
  let i = 0;
  for (const [first, last] of required) {
    let cursor = first;
    while (i < covered.length) {
      const [a, b] = covered[i]!;
      if (a > last) break;
      if (a > cursor) gaps.push([cursor, a - 1]);
      cursor = Math.max(cursor, b + 1);
      if (b >= last) break;
      i++;
    }
    if (cursor <= last) gaps.push([cursor, last]);
  }
  return gaps;
}

export function formatPageIntervals(intervals: PageIntervals): string {
  return intervals.map(([a, b]) => (a === b ? String(a) : a + "-" + b)).join(", ");
}

export function anchorMatchesPages(anchor: Anchor, pages: PageIntervals): boolean {
  if (!pages.length) return true;
  if (!anchor.pageRange) return false;
  const [first, last] = anchor.pageRange;
  return pages.some(([a, b]) => a <= last && first <= b);
}

export function isScannedPageAnchor(anchor: Anchor) {
  return (
    anchor.kind === "figure" &&
    !anchor.caption &&
    anchor.scopeNote === "scanned_page_without_text_layer"
  );
}

export interface QueriedPageSpec {
  pages: PageIntervals;
  requiredPages: PageIntervals;
  allPagesRequired?: boolean;
}

export function mergePageSpecs(specs: readonly QueriedPageSpec[]): QueriedPageSpec {
  return {
    pages: normalizePageIntervals(specs.flatMap((spec) => spec.pages)),
    requiredPages: normalizePageIntervals(specs.flatMap((spec) => spec.requiredPages)),
    ...(specs.some((spec) => spec.allPagesRequired) ? { allPagesRequired: true } : {}),
  };
}

const endpoint = (text: string) =>
  Number(
    text
      .trim()
      .replace(/^(?:pages?|pp?\.)\s*/i, "")
      .replace(/[第页]/g, ""),
  );

const explicitPageQuantifier =
  /\b(?:each|every(?:\s+single)?)\s+page\b|\ball\s+pages\b|\bpage\s+by\s+page\b|\bper\s+page\b|各页|每(?:一|个|张)?页(?:面)?|逐(?:一)?页|(?:所有|全部)页(?:面)?/i;
const distributiveCue = new RegExp(explicitPageQuantifier.source + "|分别", "i");

export function extractQueriedPageSpec(texts: readonly string[]): QueriedPageSpec {
  const pages: PageInterval[] = [];
  const requiredPages: PageInterval[] = [];
  let allPagesRequired = false;
  for (const text of texts.flatMap((raw) => sentences(raw.replace(/\b[\w+.-]+:\/\/\S+/g, " ")))) {
    let sentenceHadPageHit = false;
    for (const pattern of [
      /\b(?:pages?|pp?\.)\s*(?:from\s+)?(\d+(?:\s*(?:,\s*(?:and\s+)?|\band\b|&|-|–|—|\b(?:to|through|thru)\b)\s*(?:(?:pages?|pp?\.)\s*)?\d+)*)\b/gi,
      /第\s*(\d+(?:\s*页?\s*(?:[、,，]|和|及|与|-|–|—|至|到)\s*(?:第\s*)?\d+)*)\s*页/g,
      /(?<![\w/-])[a-zA-Z][\w-]*:(\d+)(?![\w/-])/g,
    ]) {
      for (const hit of text.matchAll(pattern)) {
        sentenceHadPageHit = true;
        const items = hit[1]!.split(/,\s*(?:and\s+)?|[、，&和及与]|\band\b/i);
        const before = text.slice(0, hit.index);
        const distributive =
          /\b(?:each(?:\s+of)?|every(?:\s+(?:single\s+)?page\s+(?:from|in|of))?|both|all(?:\s+of)?)\s+(?:the\s+)?$/i.test(
            before,
          ) || distributiveCue.test(text);
        for (const item of items) {
          const [start, end] = item.split(/\s*(?:[-–—至到]|\b(?:to|through|thru)\b)\s*/i);
          const first = endpoint(start!);
          const interval: PageInterval = [first, end ? endpoint(end) : first];
          pages.push(interval);
          if (!end || distributive || items.length > 1) requiredPages.push(interval);
        }
      }
    }
    if (!sentenceHadPageHit && explicitPageQuantifier.test(text)) allPagesRequired = true;
  }
  return {
    pages: normalizePageIntervals(pages),
    requiredPages: normalizePageIntervals(requiredPages),
    ...(allPagesRequired ? { allPagesRequired: true } : {}),
  };
}

export function extractQueriedPages(texts: readonly string[]) {
  return extractQueriedPageSpec(texts).pages;
}

export function resolveTargetQueriedPages(
  texts: readonly string[],
  targets: readonly ResolvedCoverageTarget[],
  fallbackSpec: QueriedPageSpec,
) {
  const result = new Map<ResolvedCoverageTarget, QueriedPageSpec>();
  if (targets.length <= 1 || (!fallbackSpec.pages.length && !fallbackSpec.allPagesRequired))
    return result;
  const clauses = targetClauses(texts, targets).map(({ text, owners }) => ({
    owners,
    spec: extractQueriedPageSpec([text]),
  }));
  for (const target of targets) {
    const own = clauses.filter(
      (clause) =>
        (clause.spec.pages.length || clause.spec.allPagesRequired) &&
        clause.owners.includes(target),
    );
    const exclusive = own.filter((clause) => clause.owners.length === 1);
    if (own.length)
      result.set(target, mergePageSpecs((exclusive.length ? exclusive : own).map((c) => c.spec)));
  }
  return result;
}

export function matchesScanPage(anchor: Anchor, pages: PageIntervals) {
  return isScannedPageAnchor(anchor) && matchesRenderedPage(anchor, pages);
}

export function scenePageCount(
  scene: SceneDoc,
  source?: ResolvedCoverageTarget,
): number | undefined {
  let declared = 0;
  for (const ref of scene.frontmatter.sources ?? []) {
    if (source?.sourceFile && (!ref.path || !matchesSourcePath(normalizeFile(ref.path), source)))
      continue;
    if (ref.pageCount !== undefined && Number.isSafeInteger(ref.pageCount))
      declared = Math.max(declared, ref.pageCount);
  }
  if (declared) return declared;
  let documentEnd = 0;
  let anchorEnd = 0;
  for (const anchor of scene.frontmatter.anchors ?? []) {
    if (
      !anchor.pageRange ||
      (source?.sourceFile && !matchesAnchorSourceFile(scene, anchor, source))
    )
      continue;
    anchorEnd = Math.max(anchorEnd, anchor.pageRange[1]);
    if (anchor.kind === "document") documentEnd = Math.max(documentEnd, anchor.pageRange[1]);
  }
  if (documentEnd) return documentEnd;
  if (!source?.sourceFile || new Set(sceneSourceFiles(scene)).size <= 1) {
    const count = sourcePages(scene)?.length;
    if (count) return count;
  }
  return anchorEnd || undefined;
}

export function isHybridPageAnchor(anchor: Anchor) {
  return (
    anchor.kind === "figure" &&
    !anchor.caption &&
    anchor.scopeNote === "hybrid_page_with_unindexed_raster"
  );
}
export function isRenderedPageAnchor(anchor: Anchor) {
  return isScannedPageAnchor(anchor) || isHybridPageAnchor(anchor);
}

const stop = new Set(
  "what which who where when why how many much does do did is are was were be been appear appears appearing shown show shows listed list given give say says state states value values record records return cite on in at of the a an this that these those and or for from with to by as per pdf docx doc md txt csv tsv".split(
    " ",
  ),
);
function terms(text: string) {
  const lower = text.toLowerCase();
  const result: string[] = lower.match(/[a-z0-9]{2,}/g) ?? [];
  for (const [span] of lower.matchAll(/[\u3400-\u9fff]+/g))
    for (let i = 1; i < span.length; i++) result.push(span.slice(i - 1, i + 1));
  return result;
}

export function hybridPageNeedsPixelInspection(
  scene: SceneDoc,
  anchor: Anchor,
  queryTexts: readonly string[],
) {
  if (!anchor.pageRange) return true;
  const [first, last] = anchor.pageRange;
  const identity = new Set(
    terms(
      [
        scene.domainId,
        scene.sceneId,
        scene.frontmatter.title,
        ...(scene.frontmatter.sources ?? []).map((s) => s.path),
      ].join(" "),
    ),
  );
  const query = queryTexts
    .join(" ")
    .replace(
      /https?:\/\/\S+|\bpages?\s+\d+(?:\s*(?:-|–|to)\s*\d+)?\b|\bpp?\.\s*\d+\b|第\s*\d+\s*页|\b[a-z][\w-]*:\d+\b/gi,
      " ",
    );
  const wanted = terms(query).filter((t) => !stop.has(t) && !identity.has(t));
  const pages = sourcePages(scene);
  const text = (
    pages
      ? pages.slice(first - 1, last)
      : scene.chains
          .filter((c) => {
            const page = Number(/\(p\.(\d+)\)/i.exec(c.title)?.[1]);
            return page >= first && page <= last;
          })
          .map((c) => c.markdown)
  )
    .join("\n")
    .toLowerCase();
  return (
    !wanted.length ||
    !wanted.every((t) =>
      [t, t.replace(/ies$/, "y"), t.replace(/es$/, ""), t.replace(/s$/, "")].some(
        (form) => form.length >= 2 && text.includes(form),
      ),
    )
  );
}

export function matchesRenderedPage(anchor: Anchor, pages: PageIntervals) {
  return pages.length > 0 && isRenderedPageAnchor(anchor) && anchorMatchesPages(anchor, pages);
}
