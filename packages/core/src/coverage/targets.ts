import {
  extension,
  documentExtension,
  basename,
  normalizeFile,
  sceneSourceFiles,
  unsafeSourcePath,
} from "./source-files.js";
import {
  extractDesignatorMentions,
  extractDesignatorTokens,
  sourceYearMentions,
} from "../discover/designators.js";
import type { LoadedWiki } from "../types.js";
import { sourceIdentity } from "./target-match.js";
export { matchesTarget } from "./target-match.js";
import { escapeRegExp } from "../utils/regexp.js";
import { percentilePattern } from "./qualifiers.js";
import { stripUnitTerms } from "./units.js";

const standalonePercentile = new RegExp(`(?<![-_/])(?:${percentilePattern.source})(?![-_/])`, "gi");

const wordStart = String.raw`(?<![\p{L}\p{N}_./-])`;
const filenameStart = String.raw`(?:${wordStart}|(?<=\p{Script=Han})(?=[A-Za-z0-9.(\[]))`;
const filenameEnd = String.raw`(?![A-Za-z0-9_-]|\.[A-Za-z0-9])`;
const fileEnding = `(?:${extension.source}|\\.[a-z]{3,5})${filenameEnd}`;
const nonFileSuffix =
  /^(?:com|org|net|edu|gov|mil|int|biz|info|app|dev|fig|sec|ch|vol|rev|etc|inc|ltd|corp|approx|bak)$/i;
function filenameCandidate(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot < 1) return false;
  if (documentExtension.test(name)) return true;
  const suffix = name.slice(dot + 1);
  return /^(?:[a-z]{3,5}|[A-Z]{3,5})$/.test(suffix) && !nonFileSuffix.test(suffix);
}

const simpleFile = new RegExp(
  filenameStart +
    String.raw`(?:\./)?(?:[\p{L}\p{N}._-]+/)*[\p{L}\p{N}][\p{L}\p{N}._-]*` +
    fileEnding,
  "giu",
);
export const delimited =
  /《[^》\r\n]+》|«[^»\r\n]+»|"[^"\r\n]+"|(?<![\p{L}\p{N}])'(?:[^'\r\n]|(?<=[\p{L}\p{N}])'(?=[\p{L}\p{N}]))+'(?![\p{L}\p{N}])|“[^”\r\n]+”|‘[^’\r\n]+’|`[^`\r\n]+`/gu;
export function fileBoundaryPattern(filename: string, flags = "iu") {
  const normalized = normalizeFile(filename);
  const start = /^\p{Script=Han}/u.test(normalized) ? wordStart : filenameStart;
  return new RegExp(start + "(?:\\./)?" + escapeRegExp(normalized) + filenameEnd, flags);
}

function extractFiles(text: string, known: ReadonlySet<string>, register: (name: string) => void) {
  const prose = text.replace(
    /\b(?:[\w+.-]+:\/\/|(?:[\w-]+\.)+(?:com|org|net|edu|gov|mil|int|biz|info|app|dev|[a-z]{2})\/)[^\s"'`《》“”‘’«»]+/gi,
    (url) => " ".repeat(url.length),
  );
  const paths = prose.replaceAll("\\", "/");
  const consumed: [number, number][] = [];
  const hits: { start: number; label: string }[] = [];
  function consume(match: { index: number; 0: string }, label: string) {
    const start = match.index;
    const end = start + match[0].length;
    if (consumed.some(([s, e]) => start < e && s < end)) return;
    consumed.push([start, end]);
    hits.push({ start, label });
  }
  for (const match of paths.matchAll(delimited)) {
    const inner = match[0].slice(1, -1).trim();
    if (!filenameCandidate(inner)) continue;
    if (unsafeSourcePath.test(inner)) consumed.push([match.index, match.index + match[0].length]);
    else consume(match, inner);
  }
  for (const file of [...known].sort((a, b) => b.length - a.length))
    for (const match of paths.matchAll(fileBoundaryPattern(file, "giu"))) consume(match, match[0]);
  for (const match of paths.matchAll(simpleFile))
    if (!unsafeSourcePath.test(match[0]) && filenameCandidate(match[0])) consume(match, match[0]);
  for (const hit of hits.sort((a, b) => a.start - b.start)) register(hit.label);
  let remaining = prose;
  for (const [s, e] of consumed)
    remaining = remaining.slice(0, s) + " ".repeat(e - s) + remaining.slice(e);
  return remaining.replace(/\b(?:p|pp|fig|rev)\.\d+\b/gi, " ");
}

export interface ResolvedCoverageTarget {
  label: string;
  literalDesignator?: RegExp;
  sourceFile?: boolean;
  exactSourcePath?: boolean;
  resolvedSourcePath?: string;
  sourceYear?: { prefix: RegExp; year: RegExp; short: string };
  designatorVariants: string[];
  normalizedTerms: string[];
}

export function extractResolvedTargets(
  wiki: LoadedWiki,
  texts: readonly string[],
  explicitTargets?: readonly string[],
  visual = false,
  domainId?: string,
): ResolvedCoverageTarget[] {
  const targets: ResolvedCoverageTarget[] = [];
  const seenVariantKeys = new Set<string>();
  const scenes = [...wiki.scenes.values()].filter(
    (scene) => !domainId || scene.domainId === domainId,
  );
  const allExactPaths = new Set<string>();
  if (
    texts.some((text) => extension.test(text)) ||
    explicitTargets?.some((t) => documentExtension.test(t.trim()))
  ) {
    for (const scene of scenes)
      for (const file of sceneSourceFiles(scene))
        if (documentExtension.test(file)) allExactPaths.add(file);
  }

  function registerTarget(
    label: string,
    designatorVariants: string[],
    normalizedTerms: string[],
    literalPattern?: RegExp,
  ): void {
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      return;
    }
    const primaryKey = literalPattern
      ? normalizeFile(trimmedLabel)
      : (designatorVariants[0] ?? trimmedLabel.toLowerCase().replace(/[\s_-]+/g, " "));

    // Deduplicate if any canonical designator variant or key already belongs to an existing target
    if (seenVariantKeys.has(primaryKey) || designatorVariants.some((v) => seenVariantKeys.has(v))) {
      return;
    }

    seenVariantKeys.add(primaryKey);
    for (const v of designatorVariants) {
      seenVariantKeys.add(v);
    }

    const year = /^([a-z]+)\s+(19[7-9]\d|20[0-4]\d)$/.exec(trimmedLabel.toLowerCase());
    targets.push({
      ...(year
        ? {
            sourceYear: {
              prefix: new RegExp(`(?:^|[^a-z0-9])${year[1]}(?![a-z])`),
              year: new RegExp(`(?:^|[^a-z0-9])(?:fy)?${year[2]}(?![0-9])`),
              short: `${year[1]}-${year[2]!.slice(-2)}-`,
            },
          }
        : {}),
      label: trimmedLabel,
      ...(literalPattern && { sourceFile: true }),
      ...(literalPattern && allExactPaths.has(primaryKey) && { exactSourcePath: true }),
      literalDesignator:
        literalPattern ??
        (designatorVariants.length
          ? new RegExp(
              `(?<![a-z0-9])(?:${normalizedTerms.map(escapeRegExp).join("|")})(?![a-z0-9])`,
              "i",
            )
          : undefined),
      designatorVariants,
      normalizedTerms,
    });
  }

  const registerFile = (label: string) =>
    registerTarget(label, [], [normalizeFile(label)], fileBoundaryPattern(label));

  // Explicit targets preserve caller-chosen display labels.
  for (const rawTarget of explicitTargets ?? []) {
    const trimmed = rawTarget.trim();
    if (!trimmed) {
      continue;
    }
    if (documentExtension.test(trimmed)) {
      registerFile(trimmed);
      continue;
    }
    const desigs = extractDesignatorTokens(trimmed);
    const lower = trimmed.toLowerCase();
    const spaced = lower.replace(/[-_/]+/g, " ").trim();
    const terms = Array.from(new Set([lower, ...(spaced !== lower ? [spaced] : [])])).filter(
      (t) => t.length > 0,
    );
    registerTarget(trimmed, desigs, terms);
  }

  const known = new Set(
    targets.filter((target) => target.sourceFile).map((target) => normalizeFile(target.label)),
  );
  for (const file of allExactPaths) {
    known.add(file);
    known.add(basename(file));
  }
  const remainder = texts.map((text) => extractFiles(text, known, registerFile));
  for (const text of remainder) {
    if (!text) {
      continue;
    }
    // Percentiles and compound units can have the same alphanumeric shape as report IDs.
    const prose = visual ? text.replace(standalonePercentile, " ") : text;
    for (const mention of extractDesignatorMentions(prose)) {
      if (visual && !stripUnitTerms(mention.raw).trim()) continue;
      const lower = mention.raw.toLowerCase();
      registerTarget(mention.raw, mention.variants, [lower]);
    }
  }

  const modelPrefixes = new Set(
    targets
      .filter((t) => t.designatorVariants.length && /^[a-z]+[- ]\d+[a-z]?$/i.test(t.label))
      .map((t) => /^[a-z]+/i.exec(t.label)?.[0]?.toLowerCase()),
  );
  for (const text of remainder) {
    const editions = sourceYearMentions(text);
    if (visual)
      for (const m of text.matchAll(/\b(report)\s+(?:19[7-9]\d|20[0-4]\d)\b/gi)) {
        if (scenes.some((s) => sourceIdentity(s).toLowerCase().includes(m[0].toLowerCase())))
          editions.push(m);
      }
    for (const match of editions) {
      const prefix = match[1]!;
      if (modelPrefixes.has(prefix.toLowerCase())) continue;
      if (prefix === prefix.toLowerCase()) {
        const namedSeries = new RegExp(`(?:^|[^a-z0-9])${prefix}(?:[-_ ]|$)`, "i");
        if (!scenes.some((scene) => namedSeries.test(sourceIdentity(scene)))) continue;
      }
      registerTarget(match[0], [], [match[0].toLowerCase()]);
    }
  }
  return targets;
}
