import { maskRemotes } from "./designators.js";
import type { PrecomputedWikiIndex } from "./index-builder.js";
import { EMPTY_LIST } from "./scene-document.js";
import { BODY_SCORE, scoreDesignatorsAgainstDoc } from "./term-scoring.js";
import { CJK_CHAR_REGEX, type TokenizedQueryGroup } from "./tokenizer.js";

function cacheTermRows(index: PrecomputedWikiIndex, term: string, rows: number[]): void {
  if (index.termPostings.size >= 8192)
    index.termPostings.delete(index.termPostings.keys().next().value!);
  index.termPostings.set(term, rows);
}

function numericProbes(canonical: string): string[] {
  const pair = /\d[a-z0-9]/.exec(canonical)?.[0];
  return pair ? [pair, ...["-", ".", "/"].map((sep) => pair[0] + sep + pair[1])] : [];
}

export function collectQueryPostings(
  index: PrecomputedWikiIndex,
  groups: TokenizedQueryGroup[],
): void {
  const missing = new Set<string>();
  for (const group of groups) {
    for (const term of [
      group.primary,
      group.rawToken,
      group.canonicalInstant,
      ...(group.subTokens ?? EMPTY_LIST),
    ])
      if (
        term &&
        term.length >= 2 &&
        term.length <= 128 &&
        !term.includes("\n") &&
        !CJK_CHAR_REGEX.test(term) &&
        !index.termPostings.has(term)
      )
        missing.add(term);
    for (const canonical of group.designators ?? EMPTY_LIST)
      if (!index.designatorPostings.has(canonical))
        for (const probe of numericProbes(canonical))
          if (!index.termPostings.has(probe)) missing.add(probe);
  }
  if (missing.size < 4 || missing.size > 32) return;
  const terms = [...missing];
  const postings = terms.map(() => [] as number[]);
  const frequencies = new Uint16Array(128 * 128);
  const pairAt = (text: string, at: number) =>
    ((text.charCodeAt(at) & 127) << 7) | (text.charCodeAt(at + 1) & 127);
  const step = Math.max(1, Math.ceil(index.sceneCount / 16));
  for (let row = 0; row < index.sceneCount; row += step) {
    const text = index.scenes[row]!.body;
    const end = Math.min(1024, text.length - 1);
    for (let at = 0; at < end; at++) frequencies[pairAt(text, at)]!++;
  }
  const masks = new Int32Array(frequencies.length);
  const offsets = terms.map((term, idx) => {
    let rarest = 0;
    for (let at = 1; at < term.length - 1; at++) {
      if (frequencies[pairAt(term, at)]! < frequencies[pairAt(term, rarest)]!) rarest = at;
    }
    masks[pairAt(term, rarest)]! |= 1 << idx;
    return rarest;
  });
  function scan(text: string, found: number): number {
    let previous = text.charCodeAt(0) & 127;
    for (let at = 1; at < text.length; at++) {
      const current = text.charCodeAt(at) & 127;
      let candidates = masks[(previous << 7) | current]! & ~found;
      previous = current;
      while (candidates) {
        const bit = candidates & -candidates;
        const idx = 31 - Math.clz32(bit);
        const start = at - 1 - offsets[idx]!;
        if (start >= 0 && text.startsWith(terms[idx]!, start)) found |= bit;
        candidates ^= bit;
      }
    }
    return found;
  }
  for (let row = 0; row < index.sceneCount; row++) {
    const scene = index.scenes[row]!;
    let found = scan(scene.body, scan(scene.structured, 0));
    for (const text of scene.details) found = scan(text, found);
    if (scene.hasCode) for (const span of scene.codeSpans) found = scan(span.lower, found);
    while (found) {
      const bit = found & -found;
      postings[31 - Math.clz32(bit)]!.push(row);
      found ^= bit;
    }
  }
  for (const [idx, term] of terms.entries()) cacheTermRows(index, term, postings[idx]!);
}

export function termRows(index: PrecomputedWikiIndex, term: string): number[] {
  const cached = index.termPostings.get(term);
  if (cached) return cached;
  let candidates: number[] | undefined;
  for (const [run] of term.matchAll(/[\u3400-\u9fff\uf900-\ufaff]+/g)) {
    const chars = index.cjkCharacters.get(run[0]!);
    if (!chars) return [];
    if (term.length === 1) return chars;
    if (!candidates || chars.length < candidates.length) candidates = chars;
    for (let offset = 1; offset < run.length; offset++) {
      const rows = index.cjkBigramPostings.get(run.slice(offset - 1, offset + 1));
      if (!rows) return [];
      if (term.length === 2) return rows;
      if (!candidates || rows.length < candidates.length) candidates = rows;
    }
  }
  for (const [part] of term.matchAll(/[a-z0-9]{2,}/g)) {
    const rows = index.termPostings.get(part);
    if (rows && (!candidates || rows.length < candidates.length)) candidates = rows;
  }
  const matches: number[] = [];
  if (candidates) {
    for (const row of candidates) if (index.scenes[row]!.contains(term)) matches.push(row);
  } else {
    for (let row = 0; row < index.scenes.length; row++)
      if (index.scenes[row]!.contains(term)) matches.push(row);
  }
  cacheTermRows(index, term, matches);
  return matches;
}

export function fieldBounds(index: PrecomputedWikiIndex, term: string): Uint8Array {
  const prior = index.fieldBounds.get(term);
  if (prior) return prior;
  const bounds = new Uint8Array(index.sceneCount);
  for (const row of termRows(index, term)) {
    const doc = index.scenes[row]!;
    bounds[row] =
      doc.id === term || doc.shortId === term || doc.title === term || doc.aliases.includes(term)
        ? 120
        : doc.identity.includes(term)
          ? 95
          : doc.structured.includes(term) || doc.codeSpans.some((span) => span.lower.includes(term))
            ? 62
            : BODY_SCORE;
  }
  if (index.fieldBounds.size >= 128)
    index.fieldBounds.delete(index.fieldBounds.keys().next().value!);
  index.fieldBounds.set(term, bounds);
  return bounds;
}

export function getSceneTermDf(index: PrecomputedWikiIndex, term: string): number {
  return termRows(index, term).length;
}

export function designatorRows(
  index: PrecomputedWikiIndex,
  canonical: string,
): Map<number, number> {
  const cached = index.designatorPostings.get(canonical);
  if (cached) return cached;
  const possible = new RegExp([...canonical].join("[ \\t./_-]*"));
  const rows = new Map<number, number>();
  const probes = numericProbes(canonical).map((probe) => index.termPostings.get(probe));
  const candidates =
    probes.length && probes.every((posting) => posting !== undefined)
      ? new Set(probes.flat())
      : index.scenes.keys();
  for (const row of candidates) {
    const doc = index.scenes[row]!;
    if (!possible.test(doc.text)) {
      const masked = maskRemotes(doc.text);
      if (masked === doc.text || !possible.test(masked)) continue;
    }
    const score = scoreDesignatorsAgainstDoc([canonical], doc.entry.doc).hit.bestScore;
    if (score) rows.set(row, score);
  }
  if (index.designatorPostings.size >= 8192)
    index.designatorPostings.delete(index.designatorPostings.keys().next().value!);
  index.designatorPostings.set(canonical, rows);
  return rows;
}

export function getSceneDesignatorDf(index: PrecomputedWikiIndex, designator: string): number {
  return designatorRows(index, designator).size;
}
