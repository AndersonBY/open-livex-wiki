import type { VerifyEvidenceCitationsOptions } from "./types.js";

const accents = /([´¨])\s*([A-Za-z])/g;
const accentText = (_: string, mark: string, letter: string) =>
  letter + (mark === "´" ? "\u0301" : "\u0308");

function bounded(field: string, start: number, end: number) {
  const word = /[\p{L}\p{N}_]/u;
  return (
    !(word.test(field[start]!) && word.test(field[start - 1] ?? "")) &&
    !(word.test(field[end]!) && word.test(field[end + 1] ?? ""))
  );
}
type Range = [number, number]; // Half-open UTF-16 offsets.

function findRange(field: string, quote: string, passage: boolean): Range | undefined {
  for (let i = field.indexOf(quote); i >= 0; i = field.indexOf(quote, i + 1)) {
    if (!passage || bounded(field, i, i + quote.length - 1)) return [i, i + quote.length];
  }
  if (!passage) return;
  const needle = quote.replace(/(?<=\d) (?=\d)/g, "");
  if (needle === quote && !/\d \d/.test(field)) return;
  let compact = "";
  const offsets: number[] = [];
  for (let i = 0; i < field.length; i++) {
    if (field[i] === " " && /\d/.test(field[i - 1] ?? "") && /\d/.test(field[i + 1] ?? ""))
      continue;
    compact += field[i];
    offsets.push(i);
  }
  for (let hit = compact.indexOf(needle); hit >= 0; hit = compact.indexOf(needle, hit + 1)) {
    const first = offsets[hit]!,
      last = offsets[hit + needle.length - 1]!;
    if (bounded(field, first, last) && bounded(compact, hit, hit + needle.length - 1))
      return [first, last + 1];
  }
}

// Invert replacements only up to the matched end. A partial ligature maps to its whole source glyph.
function undoEdits(
  range: Range,
  edits: Iterable<{ start: number; length: number; replacement: number }>,
): Range {
  let delta = 0,
    start: number | undefined;
  for (const edit of edits) {
    const left = edit.start + delta,
      right = left + edit.replacement;
    if (start === undefined && range[0] < right)
      start = range[0] < left ? range[0] - delta : edit.start;
    if (range[1] <= left) break;
    if (range[1] <= right) return [start!, edit.start + edit.length];
    delta += edit.replacement - edit.length;
  }
  return [start ?? range[0] - delta, range[1] - delta];
}

function* replacements(text: string, pattern: RegExp, length: number) {
  for (const m of text.matchAll(pattern))
    yield { start: m.index, length: m[0].length, replacement: length };
}
function* compatibilityEdits(text: string) {
  for (const { segment, index } of new Intl.Segmenter().segment(text)) {
    const normalized = segment.normalize("NFKC");
    if (normalized !== segment)
      yield { start: index, length: segment.length, replacement: normalized.length };
  }
}
export function rawSpan(raw: string, start: number, end: number) {
  let line = 1,
    startLine = 1;
  for (let i = 0; i < end; i++) {
    if (i === start) startLine = line;
    if (i + 1 < end && (raw[i] === "\n" || (raw[i] === "\r" && raw[i + 1] !== "\n"))) line++;
  }
  return {
    charOffset: start,
    length: end - start,
    lineRange: [startLine, line] as [number, number],
  };
}

function splitsCrlf(text: string, index: number): boolean {
  return text[index - 1] === "\r" && text[index] === "\n";
}

export function findQuoteSpan(
  rawField: string,
  rawQuote: string,
  options: Pick<VerifyEvidenceCitationsOptions, "normalizeWhitespace"> = {},
) {
  if (!rawQuote.trim()) return;
  const strict = options.normalizeWhitespace === false;
  const quote = strict
    ? rawQuote
    : rawQuote.replace(accents, accentText).normalize("NFKC").replace(/\s+/g, " ").trim();
  const passage = !strict && quote.length >= 30 && quote.split(" ").length >= 5;
  for (let i = rawField.indexOf(rawQuote); i >= 0; i = rawField.indexOf(rawQuote, i + 1)) {
    const end = i + rawQuote.length;
    if (
      !splitsCrlf(rawField, i) &&
      !splitsCrlf(rawField, end) &&
      (!passage || bounded(rawField, i, end - 1))
    )
      return rawSpan(rawField, i, end);
  }
  if (strict) return;
  const accentFixed = rawField.replace(accents, accentText);
  const compatible = accentFixed.normalize("NFKC");
  const spaced = compatible.replace(/\s+/g, " ");
  const field = spaced.trim();
  let range = findRange(field, quote, passage);
  if (!range) return;
  const leading = spaced.startsWith(" ") ? 1 : 0;
  range = [range[0] + leading, range[1] + leading];
  if (spaced !== compatible) range = undoEdits(range, replacements(compatible, /\s+/g, 1));
  if (compatible !== accentFixed) range = undoEdits(range, compatibilityEdits(accentFixed));
  if (accentFixed !== rawField) range = undoEdits(range, replacements(rawField, accents, 2));
  const leadWs = /^\s+/.exec(rawQuote)?.[0] ?? "";
  const trailWs = /\s+$/.exec(rawQuote)?.[0] ?? "";
  const tokens = /\r\n|\n|\r|[^\S\r\n]+/g;
  const horizontal = /[^\S\r\n]/;
  let [start, end] = range;
  for (const token of (leadWs.match(tokens) ?? []).reverse()) {
    if (horizontal.test(token)) {
      if (!horizontal.test(rawField[start - 1] ?? "")) break;
      do start--;
      while (horizontal.test(rawField[start - 1] ?? ""));
    } else if (rawField[start - 1] === "\n") start -= rawField[start - 2] === "\r" ? 2 : 1;
    else if (rawField[start - 1] === "\r") start--;
    else break;
  }
  for (const token of trailWs.match(tokens) ?? []) {
    if (horizontal.test(token)) {
      if (!horizontal.test(rawField[end] ?? "")) break;
      do end++;
      while (horizontal.test(rawField[end] ?? ""));
    } else if (rawField[end] === "\r") end += rawField[end + 1] === "\n" ? 2 : 1;
    else if (rawField[end] === "\n") end++;
    else break;
  }
  return rawSpan(rawField, start, end);
}
