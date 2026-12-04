import type { Anchor, SceneDoc } from "../types.js";
import { sourcePages } from "../source-pages.js";
import { targetClauses } from "./subqueries.js";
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

export function extractQueriedPages(
  texts: readonly string[],
  scanRanges?: readonly [number, number][],
): Set<number> {
  const pages = new Set<number>();
  for (const raw of texts) {
    const text = raw.replace(/\b[\w+.-]+:\/\/\S+/g, " ");
    for (const pattern of [
      /\bpages?\s+(\d+)(?:\s*(?:-|–|to)\s*(\d+))?\b/gi,
      /\bpp?\.\s*(\d+)\b/gi,
      /第\s*(\d+)\s*页/g,
      /(?<![\w/-])[a-zA-Z][\w-]*:(\d+)(?![\w/-])/g,
    ]) {
      for (const hit of text.matchAll(pattern)) {
        const first = Number(hit[1]),
          last = Number(hit[2] ?? hit[1]);
        if (first < 1 || last < first || !Number.isSafeInteger(last)) continue;
        pages.add(first);
        if (first === last) continue;
        if (last - first <= 500) {
          for (let page = first + 1; page <= last; page++) pages.add(page);
        } else if (scanRanges) {
          for (const [a, b] of scanRanges)
            if (a <= last && first <= b) pages.add(Math.max(a, first));
        }
      }
    }
  }
  return pages;
}

export function resolveTargetQueriedPages(
  texts: readonly string[],
  targets: readonly ResolvedCoverageTarget[],
  fallbackPages: ReadonlySet<number>,
  scanRanges?: readonly [number, number][],
) {
  const result = new Map<ResolvedCoverageTarget, Set<number>>();
  if (targets.length <= 1 || !fallbackPages.size) return result;
  const clauses = targetClauses(texts, targets).map(({ text, owners }) => ({
    owners,
    pages: extractQueriedPages([text], scanRanges),
  }));
  for (const target of targets) {
    const own = clauses.filter((clause) => clause.pages.size && clause.owners.includes(target));
    const exclusive = own.filter((clause) => clause.owners.length === 1);
    const pages = new Set(
      (exclusive.length ? exclusive : own).flatMap((clause) => [...clause.pages]),
    );
    if (pages.size) result.set(target, pages);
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
