import { z } from "zod";
import type { SceneDoc, SourcePageRawMapEntry } from "./types.js";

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

const offset = z.number().int().nonnegative();
const pageMapSchema = z.array(
  z.object({
    rawStart: offset,
    leadTrim: offset,
    cr: z.array(offset),
    lead: z.string().optional(),
    trail: z.string().optional(),
  }),
);

function parseRawMap(json: string, pages: string[]): SourcePageRawMapEntry[] | undefined {
  let entries: unknown;
  try {
    entries = JSON.parse(json);
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  const parsed = pageMapSchema.safeParse(entries);
  if (!parsed.success || parsed.data.length !== pages.length) return;
  let nextStart = 0;
  for (const [i, { rawStart, leadTrim, cr, lead, trail }] of parsed.data.entries()) {
    const page = pages[i]!;
    if (
      rawStart < nextStart ||
      (lead !== undefined && (lead.length !== leadTrim || lead.trim() !== "")) ||
      (trail !== undefined && trail.trim() !== "") ||
      (i === 0 && rawStart !== 0) ||
      !cr.every((c, j) => page[c] === "\n" && (j === 0 || c > cr[j - 1]!))
    )
      return;
    nextStart = rawStart + leadTrim + page.length + cr.length + (trail?.length ?? 0) + 1;
    if (!Number.isSafeInteger(nextStart)) return;
  }
  return parsed.data;
}

function framedPages(normalized: string) {
  const manifest =
    /^# Source Pages\n<!-- olw-page-lengths: (\[[0-9,\s]*\]) -->\n(?:<!-- olw-page-raw-map: ([^\n]*) -->\n)?\n/.exec(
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
  if (pages.length) {
    const rawMap = manifest[2] && parseRawMap(manifest[2], pages);
    return rawMap ? { pages, rawMap } : { pages };
  }
}

function legacyFramedPages(text: string, expectedCount?: number): string[] | undefined {
  const rest = text.replace(/^# Source Pages\n(?:<!-- olw-page-[^\n]*-->\n)*\n/, "");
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

export function sourcePagesWithRawMap(
  scene: SceneDoc,
): { pages: string[]; rawMap?: SourcePageRawMapEntry[] } | undefined {
  const detail = scene.details.find(
    (d) => d.name === "pages" && /^# Source Pages\r?\n/.test(d.content),
  );
  if (!detail) return;
  // Normalize the checkout's framing once. An LF-framed page may itself contain
  // a literal CR immediately before a mapped newline.
  const original = framedPages(detail.content);
  if (original) return original;
  const text = detail.content.replace(/\r\n/g, "\n");
  if (text !== detail.content) {
    const framed = framedPages(text);
    if (framed) return framed;
  }
  const count =
    scene.frontmatter.sources?.[0]?.pageCount ??
    scene.frontmatter.anchors?.find((a) => a.kind === "document")?.pageRange?.[1];
  const pages = legacyFramedPages(text, count);
  return pages && { pages };
}

export function sourcePages(scene: SceneDoc): string[] | undefined {
  return sourcePagesWithRawMap(scene)?.pages;
}
