import type { Anchor, SceneDoc } from "../types.js";
import { sourcePages } from "../source-pages.js";
import { sentences, targetClauses } from "./subqueries.js";
import type { ResolvedCoverageTarget } from "./targets.js";

export function anchorMatchesPages(anchor: Anchor, pages: ReadonlySet<number>) {
  if (!pages.size) return true;
  if (!anchor.pageRange) return false;
  const [first, last] = anchor.pageRange;
  for (const page of pages) if (page >= first && page <= last) return true;
  return false;
}

export function isScannedPageAnchor(anchor: Anchor) {
  return (
    anchor.kind === "figure" &&
    !anchor.caption &&
    anchor.scopeNote === "scanned_page_without_text_layer"
  );
}

export interface QueriedPageSpec {
  pages: Set<number>;
  requiredPages: Set<number>;
}

export function mergePageSpecs(specs: QueriedPageSpec[]): QueriedPageSpec {
  return {
    pages: new Set(specs.flatMap((spec) => [...spec.pages])),
    requiredPages: new Set(specs.flatMap((spec) => [...spec.requiredPages])),
  };
}

export function extractQueriedPageSpec(
  texts: readonly string[],
  scanRanges?: readonly [number, number][],
): QueriedPageSpec {
  const pages = new Set<number>();
  const requiredPages = new Set<number>();
  for (const text of texts.flatMap((raw) => sentences(raw.replace(/\b[\w+.-]+:\/\/\S+/g, " ")))) {
    for (const pattern of [
      /\b(?:pages?|pp?\.)\s*(\d+(?:\s*(?:,\s*(?:and\s+)?|\band\b|&|-|–|\bto\b)\s*\d+)*)\b/gi,
      /第\s*(\d+(?:\s*(?:[、,，]|和|及|与|-|–|至|到)\s*(?:第\s*)?\d+)*)\s*页/g,
      /(?<![\w/-])[a-zA-Z][\w-]*:(\d+)(?![\w/-])/g,
    ]) {
      for (const hit of text.matchAll(pattern)) {
        const items = hit[1]!.replaceAll("第", "").split(/,\s*(?:and\s+)?|[、，&和及与]|\band\b/i);
        const before = text.slice(0, hit.index);
        const distributive =
          /\b(?:each(?:\s+of)?|every|both|all(?:\s+of)?)\s+(?:the\s+)?$/i.test(before) ||
          /分别|各页|每页|逐页|\beach page\b/i.test(text);
        for (const item of items) {
          const [start, end] = item.trim().split(/\s*(?:[-–至到]|\bto\b)\s*/i);
          const first = Number(start),
            last = Number(end ?? start);
          if (first < 1 || last < first || !Number.isSafeInteger(last)) continue;
          if (last - first <= 500) {
            for (let p = first; p <= last; p++) {
              pages.add(p);
              if (!end || distributive || items.length > 1) requiredPages.add(p);
            }
          } else {
            pages.add(first);
            for (const [a, b] of scanRanges ?? [])
              if (a <= last && first <= b) pages.add(Math.max(a, first));
          }
        }
      }
    }
  }
  return { pages, requiredPages };
}

export function extractQueriedPages(
  texts: readonly string[],
  scanRanges?: readonly [number, number][],
) {
  return extractQueriedPageSpec(texts, scanRanges).pages;
}

export function resolveTargetQueriedPages(
  texts: readonly string[],
  targets: readonly ResolvedCoverageTarget[],
  fallbackPages: ReadonlySet<number>,
  scanRanges?: readonly [number, number][],
) {
  const result = new Map<ResolvedCoverageTarget, QueriedPageSpec>();
  if (targets.length <= 1 || !fallbackPages.size) return result;
  const clauses = targetClauses(texts, targets).map(({ text, owners }) => ({
    owners,
    spec: extractQueriedPageSpec([text], scanRanges),
  }));
  for (const target of targets) {
    const own = clauses.filter(
      (clause) => clause.spec.pages.size && clause.owners.includes(target),
    );
    const exclusive = own.filter((clause) => clause.owners.length === 1);
    if (own.length)
      result.set(target, mergePageSpecs((exclusive.length ? exclusive : own).map((c) => c.spec)));
  }
  return result;
}

export function matchesScanPage(anchor: Anchor, pages: ReadonlySet<number>) {
  return isScannedPageAnchor(anchor) && matchesRenderedPage(anchor, pages);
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

export function matchesRenderedPage(anchor: Anchor, pages: ReadonlySet<number>) {
  return pages.size > 0 && isRenderedPageAnchor(anchor) && anchorMatchesPages(anchor, pages);
}
