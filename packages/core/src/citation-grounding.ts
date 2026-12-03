import { scanMarkdownDocument } from "./utils/markdown-scanner.js";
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

const markers = (text: string) => [...text.matchAll(/\(pp?\.([^)]+)\)/gi)].map((m) => m[1]!);
function singlePageTag(title: string) {
  const tags = markers(title);
  if (!tags.length || !tags.every((t) => /^\d+$/.test(t) && Number(t) === Number(tags[0])))
    return undefined;
  return Number(tags[0]);
}

function pageProse(markdown: string, page: number, chain: boolean, verbatimPage = false) {
  if (verbatimPage) return [markdown];
  const passages: string[] = [];
  let lines: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    // Ingested asset entries repeat anchor metadata and have their own page ranges.
    const assetEntry = chain && /^\s*- \*\*(?:Figure|Table)\*\*:/.test(line);
    if (!assetEntry && markers(line).every((tag) => /^\d+$/.test(tag) && Number(tag) === page))
      lines.push(line);
    else {
      passages.push(lines.join("\n"));
      lines = [];
    }
  }
  return [...passages, lines.join("\n")];
}

function framedPages(normalized: string): string[] | undefined {
  const manifest = /^# Source Pages\n<!-- olw-page-lengths: (\[[0-9,\s]*\]) -->\n\n/.exec(
    normalized,
  );
  if (!manifest) return;
  let lengths: number[];
  try {
    lengths = JSON.parse(manifest[1]!);
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  const pages: string[] = [];
  let cursor = manifest[0].length;
  for (const [i, length] of lengths.entries()) {
    const header = `## Page ${i + 1} (p.${i + 1})\n\n`;
    const bodyStart = cursor + header.length;
    const bodyEnd = bodyStart + length;
    if (!normalized.startsWith(header, cursor) || bodyEnd > normalized.length) return;
    if (i + 1 < lengths.length) {
      if (!normalized.startsWith("\n\n", bodyEnd)) return;
    } else if (bodyEnd !== normalized.length && normalized.slice(bodyEnd) !== "\n") return;
    pages.push(normalized.slice(bodyStart, bodyEnd));
    cursor = bodyEnd + 2;
  }
  if (pages.length) return pages;
}

function legacyFramedPages(text: string, expectedCount?: number): string[] | undefined {
  const rest = text.replace(/^# Source Pages\n(?:<!-- olw-page-lengths:[^\n]*-->\n)?\n/, "");
  const first = /^## Page 1 \(p\.1\)(?:\n\n|\n?$)/.exec(rest);
  if (!first) return;
  const heading = /## Page (\d+) \(p\.\1\)(?:\n\n|\n?$)/y;
  const candidates: { page: number; divider: number; body: number }[] = [];
  const earliest = [{ page: 1, divider: 0, body: first[0].length }];
  for (let offset = first[0].length; ; ) {
    const divider = rest.indexOf("\n\n## Page ", offset);
    if (divider < 0) break;
    offset = divider + 2;
    heading.lastIndex = offset;
    const match = heading.exec(rest);
    if (!match) continue;
    const candidate = { page: Number(match[1]), divider, body: heading.lastIndex };
    candidates.push(candidate);
    if (candidate.page === earliest.length + 1 && divider >= earliest.at(-1)!.body)
      earliest.push(candidate);
  }
  const count =
    expectedCount !== undefined && earliest.length >= expectedCount
      ? expectedCount
      : candidates.length && earliest.length === candidates.length + 1
        ? earliest.length
        : !candidates.length && (expectedCount === undefined || expectedCount === 1)
          ? 1
          : 0;
  if (!count) return;
  let next = rest.length;
  let page = count;
  for (let index = candidates.length - 1; index >= 0 && page > 1; index--) {
    const candidate = candidates[index]!;
    if (candidate.page !== page || candidate.body > next) continue;
    if (candidate !== earliest[page - 1]) return;
    next = candidate.divider;
    page--;
  }
  return earliest
    .slice(0, count)
    .map(({ body }, index) =>
      index + 1 < count
        ? rest.slice(body, earliest[index + 1]!.divider)
        : rest.slice(body).replace(/\n$/, ""),
    );
}

function* attributedPassages(scene: SceneDoc) {
  const hasSourcePages = scene.details.some(
    (detail) => detail.name === "pages" && /^# Source Pages\r?\n/.test(detail.content),
  );
  for (const chain of scene.chains) {
    if (hasSourcePages && /^Section \d+:/.test(chain.title)) continue;
    const page = singlePageTag(chain.title);
    if (page !== undefined) yield { page, markdown: chain.markdown, chain: true };
  }
  for (const detail of scene.details) {
    // Each generated page contains verbatim source Markdown, including its own headings.
    if (detail.name === "pages" && /^# Source Pages\r?\n/.test(detail.content)) {
      const normalized = detail.content.replace(/\r\n/g, "\n");
      const expectedCount =
        scene.frontmatter.sources?.[0]?.pageCount ??
        scene.frontmatter.anchors?.find((a) => a.kind === "document")?.pageRange?.[1];
      const pages = framedPages(normalized) ?? legacyFramedPages(normalized, expectedCount);
      if (pages) {
        for (const [i, markdown] of pages.entries())
          yield { page: i + 1, markdown, verbatimPage: true };
        continue;
      }
      continue;
    }
    const rootPage = singlePageTag(detail.title);
    const stack: { level: number; page?: number }[] = [{ level: 0, page: rootPage }];
    let page = rootPage;
    let lines: string[] = [];
    for (const { rawLine, heading } of scanMarkdownDocument(detail.content)) {
      if (heading && heading.level >= 2 && heading.level <= 4) {
        if (page !== undefined) yield { page, markdown: lines.join("\n") };
        lines = [];
        const { level, text: title } = heading;
        while (stack.at(-1)!.level >= level) stack.pop();
        page = markers(title).length ? singlePageTag(title) : stack.at(-1)!.page;
        stack.push({ level, page });
      }
      lines.push(rawLine);
    }
    if (page !== undefined) yield { page, markdown: lines.join("\n") };
  }
}

export function verifyScopedQuote(
  scene: SceneDoc,
  item: CitationVerificationItem,
  anchor: Anchor | undefined,
  match: QuoteMatch,
) {
  const multi = isMultiPageScene(scene);
  const page = item.normalizedPageRef ? Number(item.normalizedPageRef.split(":")[1]) : undefined;
  const documentLike = anchor?.kind === "document" || anchor?.kind === "section";
  const range = anchor?.pageRange;
  const preciseAnchor = range && range[0] === range[1];
  let verified: boolean;
  if (multi && page !== undefined && !preciseAnchor) {
    const local: (string | undefined)[] = [];
    const disjoint: (string | undefined)[] = [];
    for (const passage of attributedPassages(scene))
      (passage.page === page ? local : disjoint).push(
        ...pageProse(passage.markdown, passage.page, !!passage.chain, !!passage.verbatimPage),
      );
    const fields = anchor ? anchorText(anchor) : [];
    if (anchor && !documentLike && fields.some(Boolean) && !match(fields)) {
      item.sceneVerified = false;
      item.pageVerified = false;
      item.issues.push("unverified_quote");
      return;
    }
    for (const a of scene.frontmatter.anchors ?? []) {
      if (!a.pageRange) continue;
      const [first, last] = a.pageRange;
      if (page < first || page > last) disjoint.push(...anchorText(a));
      else if ((!anchor || documentLike) && a.kind !== "document" && first === last)
        local.push(...anchorText(a));
    }
    verified = match(local);
    if (!verified) {
      const elsewhere = match(disjoint);
      item.sceneVerified = elsewhere || match(fields) || matchesWholeScene(scene, match);
      item.pageVerified = false;
      item.issues.push(item.sceneVerified && !elsewhere ? "page_unverified" : "unverified_quote");
      return;
    }
  } else if (anchor) {
    const fields = anchorText(anchor);
    if (documentLike) {
      if (!multi) fields.push(...prose(scene));
      else if (preciseAnchor && page !== undefined) {
        for (const passage of attributedPassages(scene))
          if (passage.page === page)
            fields.push(
              ...pageProse(passage.markdown, page, !!passage.chain, !!passage.verbatimPage),
            );
      }
    } else if (!fields.some(Boolean) && !range) {
      fields.push(scene.frontmatter.title, scene.frontmatter.summary);
      if (!multi && !match((scene.frontmatter.anchors ?? []).flatMap(anchorText)))
        fields.push(...prose(scene));
    }
    verified = match(fields);
  } else verified = matchesWholeScene(scene, match);
  item.sceneVerified = verified;
  item.pageVerified = verified && page !== undefined;
  if (!verified) item.issues.push("unverified_quote");
}
