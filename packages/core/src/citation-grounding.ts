import type { Anchor, CitationVerificationItem, SceneDoc } from "./types.js";

export function singlePage(scene: SceneDoc) {
  const page = /^p-0*(\d+)$/i.exec(scene.sceneId)?.[1];
  return page === undefined ? undefined : `${scene.domainId}:${Number(page)}`;
}

export function isMultiPageScene(scene: SceneDoc) {
  if (scene.frontmatter.sources?.some((source) => (source.pageCount ?? 0) > 1)) return true;
  let first: number | undefined;
  for (const { pageRange } of scene.frontmatter.anchors ?? []) {
    if (!pageRange) continue;
    if (pageRange[0] !== pageRange[1] || (first !== undefined && first !== pageRange[0]))
      return true;
    first = pageRange[0];
  }
  return false;
}

export function soleScenePageRef(scene: SceneDoc) {
  const canonical = singlePage(scene);
  if (canonical || isMultiPageScene(scene)) return canonical;
  const page = scene.frontmatter.anchors?.find((a) => a.pageRange)?.pageRange?.[0];
  return page === undefined ? undefined : `${scene.domainId}:${page}`;
}

const anchorText = (a: Anchor) => [a.caption, a.scopeNote, a.sectionTitle, a.symbol];
const prose = (s: SceneDoc) => [s.content, ...s.details.map((d) => d.content)];
type QuoteMatch = (fields: (string | undefined)[]) => boolean;
export const matchesWholeScene = (scene: SceneDoc, match: QuoteMatch) =>
  match([
    scene.frontmatter.title,
    scene.frontmatter.summary,
    ...prose(scene),
    ...(scene.frontmatter.anchors ?? []).flatMap(anchorText),
  ]);

function pageProse(title: string, markdown: string, page: number) {
  const markers = (s: string) => [...s.matchAll(/\(pp?\.([^)]+)\)/gi)].map((m) => m[1]);
  const tags = markers(title);
  const onPage = (tag: string | undefined) => !!tag && /^\d+$/.test(tag) && Number(tag) === page;
  if (!tags.length || !tags.every(onPage)) return [];
  // Keep contiguous passages separate across an excluded line.
  const passages: string[] = [];
  let lines: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (markers(line).every(onPage)) lines.push(line);
    else {
      passages.push(lines.join("\n"));
      lines = [];
    }
  }
  return [...passages, lines.join("\n")];
}

export function verifyScopedQuote(
  scene: SceneDoc,
  item: CitationVerificationItem,
  anchor: Anchor | undefined,
  match: QuoteMatch,
) {
  const multi = isMultiPageScene(scene);
  const page = item.normalizedPageRef ? Number(item.normalizedPageRef.split(":")[1]) : undefined;
  let verified: boolean;
  if (anchor) {
    const fields = anchorText(anchor);
    if (anchor.kind === "document" || anchor.kind === "section") {
      if (!multi) fields.push(...prose(scene));
      else if (
        page !== undefined &&
        anchor.pageRange?.[0] === page &&
        anchor.pageRange[1] === page
      ) {
        for (const chain of scene.chains)
          fields.push(...pageProse(chain.title, chain.markdown, page));
        for (const detail of scene.details)
          fields.push(...pageProse(detail.title, detail.content, page));
      }
    } else if (!fields.some(Boolean) && !anchor.pageRange) {
      fields.push(scene.frontmatter.title, scene.frontmatter.summary);
      // Ingested scene prose can repeat the descriptions of other assets.
      if (!multi && !match((scene.frontmatter.anchors ?? []).flatMap(anchorText)))
        fields.push(...prose(scene));
    }
    verified = match(fields);
  } else if (multi && page !== undefined) {
    const local: (string | undefined)[] = [],
      disjoint: (string | undefined)[] = [];
    for (const a of scene.frontmatter.anchors ?? []) {
      if (a.kind === "document" || !a.pageRange) continue;
      (a.pageRange[0] <= page && page <= a.pageRange[1] ? local : disjoint).push(...anchorText(a));
    }
    for (const chain of scene.chains) local.push(...pageProse(chain.title, chain.markdown, page));
    verified = match(local);
    if (!verified) {
      const elsewhere = match(disjoint);
      item.sceneVerified = elsewhere || matchesWholeScene(scene, match);
      item.pageVerified = false;
      item.issues.push(item.sceneVerified && !elsewhere ? "page_unverified" : "unverified_quote");
      return;
    }
  } else verified = matchesWholeScene(scene, match);
  item.sceneVerified = verified;
  item.pageVerified = verified && page !== undefined;
  if (!verified) item.issues.push("unverified_quote");
}
