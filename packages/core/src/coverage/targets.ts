import {
  extractDesignatorMentions,
  extractDesignatorTokens,
  sourceYearMentions,
} from "../discover/designators.js";
import type { Anchor, LoadedWiki, SceneDoc } from "../types.js";
import { escapeRegExp } from "../utils/regexp.js";
import { percentilePattern } from "./qualifiers.js";
import { stripUnitTerms } from "./units.js";

const standalonePercentile = new RegExp(`(?<![-_/])(?:${percentilePattern.source})(?![-_/])`, "gi");

const filenameStart = String.raw`(?<![\p{L}\p{N}_./-])`;
const filenameEnd = String.raw`(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])`;
const extension = /\.(?:pdf|docx?|md|markdown|txt|csv|tsv)/i;
export const documentExtension = new RegExp(extension.source + "$", "i");
const stem = String.raw`[\p{L}\p{N}][\p{L}\p{N}_-]*`;
const group = String.raw`(?:\([\p{L}\p{N}. _+&,'-]+\)|\[[\p{L}\p{N}. _+&,'-]+\])`;
const directory = String.raw`(?:[\p{L}\p{N}][\p{L}\p{N}._-]*/)`;
const documentFilename = new RegExp(
  filenameStart + directory + "*" + stem + `(?:[ \\t]*${group})*` + extension.source + filenameEnd,
  "giu",
);

const clauseWord = /and|or|vs|versus|in|on|from|of|for|to|at|by|with|into|onto|per|via|the|a|an/;
const pathToken = String.raw`(?!(?:${clauseWord.source})\b)[\p{L}\p{N}][\p{L}\p{N}._'&+-]*`;
const pathAtom = `(?:${group}|${pathToken})`;
const subpathFilename = new RegExp(
  filenameStart +
    String.raw`(?:(?:\./)?${directory}+|\./)(?:${pathAtom}(?<!${extension.source})(?:[ \t]+|,[ \t]*))*${pathAtom}` +
    extension.source +
    filenameEnd,
  "giu",
);

const proseStart =
  /Inspect|Read|Verify|Check|Show|Examine|Compare|Find|List|Review|Open|See|Render|Please|Return|Cite|Give|Get|Locate|Extract|Confirm|Validate|In|On|Of|From|For|To|At|By|With|Into|Onto|Through|During|Before|After|Between|Within|Across|About|Under|Over|Using|Via|And|Or|Both|Each|Every|All|The|A|An|This|That|These|Those|I|We|You|He|She|It|They|Figure|Table|Section|Chapter|Appendix|Page|Exhibit|Chart|Plot|Graph|Diagram/;
const titleToken = String.raw`\p{Lu}[\p{L}\p{N}_'-]*`;
const titleAtom = `(?:${titleToken}|${group})`;
const bareMultiWordFilename = new RegExp(
  filenameStart +
    String.raw`(?!(?:${proseStart.source})\b)${titleAtom}(?:(?:[ \t]+|(?<=[)\]]),[ \t]+)${titleAtom})+\.[a-zA-Z]+` +
    filenameEnd,
  "gu",
);

const quotedFilename = new RegExp(
  String.raw`^[\p{L}\p{N}(\[][\p{L}\p{N}. _/()[\]&+,;'-]*` + extension.source + "$",
  "iu",
);
export const delimited =
  /《[^》\r\n]+》|«[^»\r\n]+»|"[^"\r\n]+"|(?<![\p{L}\p{N}])'(?:[^'\r\n]|(?<=[\p{L}\p{N}])'(?=[\p{L}\p{N}]))+'(?![\p{L}\p{N}])|“[^”\r\n]+”|‘[^’\r\n]+’|`[^`\r\n]+`/gu;
export const normalizeFile = (path: string) =>
  path.trim().replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function sceneSourceFiles(scene: SceneDoc): string[] {
  return [
    ...(scene.frontmatter.sources ?? []).flatMap((source) => (source.path ? [source.path] : [])),
    ...(scene.frontmatter.anchors ?? [])
      .filter((anchor) => anchor.kind === "document" || documentExtension.test(anchor.file))
      .map((anchor) => anchor.file),
  ].map(normalizeFile);
}

export function matchesSourcePath(candidate: string, target: ResolvedCoverageTarget): boolean {
  const file = normalizeFile(target.label);
  return file.includes("/")
    ? candidate === file || candidate.endsWith("/" + file)
    : basename(candidate) === file;
}

export function matchesSceneSourceFile(scene: SceneDoc, target: ResolvedCoverageTarget): boolean {
  return sceneSourceFiles(scene).some((path) => matchesSourcePath(path, target));
}

export function matchesAnchorSourceFile(
  scene: SceneDoc,
  anchor: Anchor,
  target: ResolvedCoverageTarget,
) {
  const file = normalizeFile(anchor.file);
  const document = anchor.kind === "document" || documentExtension.test(file);
  if (document && matchesSourcePath(file, target)) return true;
  const references = (scene.frontmatter.sources ?? [])
    .filter((ref) => !anchor.source || ref.source === anchor.source)
    .flatMap((ref) => (ref.path ? [normalizeFile(ref.path)] : []));
  if (document) {
    const owners = references.filter((path) => path.endsWith("/" + file));
    return owners.length > 0 && owners.every((path) => matchesSourcePath(path, target));
  }
  // An asset path has no document basename. Its source must identify the owner unambiguously.
  const paths = references.length && anchor.source ? references : sceneSourceFiles(scene);
  return paths.length > 0 && paths.every((path) => matchesSourcePath(path, target));
}

export function fileBoundaryPattern(filename: string, flags = "iu") {
  return new RegExp(
    filenameStart + "(?:\\./)?" + escapeRegExp(normalizeFile(filename)) + filenameEnd,
    flags,
  );
}

function extractFiles(text: string, known: readonly string[], register: (name: string) => void) {
  const prose = text.replace(/\b[\w+.-]+:\/\/\S+/g, (url) => " ".repeat(url.length));
  const paths = prose.replaceAll("\\", "/");
  const consumed: [number, number][] = [];
  const hits: { start: number; label: string }[] = [];
  function consume(match: RegExpExecArray, label: string) {
    const start = match.index;
    const end = start + match[0].length;
    if (consumed.some(([s, e]) => start < e && s < end)) return;
    consumed.push([start, end]);
    hits.push({ start, label });
  }
  for (const match of paths.matchAll(delimited)) {
    const inner = text
      .slice(match.index + 1, match.index + match[0].length - 1)
      .replaceAll("\\", "/")
      .trim();
    if (!/(?:^|\/)\.\.(?:\/|$)|:\/\//.test(inner) && quotedFilename.test(inner))
      consume(match, inner);
  }
  const candidates = [
    ...paths.matchAll(subpathFilename),
    ...Array.from(paths.matchAll(bareMultiWordFilename)).filter((match) =>
      documentExtension.test(match[0]),
    ),
    ...known.flatMap((file) => [...paths.matchAll(fileBoundaryPattern(file, "giu"))]),
    ...paths.matchAll(documentFilename),
  ].sort((a, b) => b[0].length - a[0].length || a.index - b.index);
  for (const match of candidates) consume(match, match[0]);
  for (const hit of hits.sort((a, b) => a.start - b.start)) register(hit.label);
  let remaining = prose;
  for (const [s, e] of consumed)
    remaining = remaining.slice(0, s) + " ".repeat(e - s) + remaining.slice(e);
  return remaining;
}

export interface ResolvedCoverageTarget {
  label: string;
  literalDesignator?: RegExp;
  sourceFile?: boolean;
  sourceYear?: { prefix: RegExp; year: RegExp; short: string };
  designatorVariants: string[];
  normalizedTerms: string[];
}

export function extractResolvedTargets(
  wiki: LoadedWiki,
  texts: readonly string[],
  explicitTargets?: readonly string[],
  visual = false,
): ResolvedCoverageTarget[] {
  const targets: ResolvedCoverageTarget[] = [];
  const seenVariantKeys = new Set<string>();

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
  if (texts.some((text) => extension.test(text))) {
    for (const scene of wiki.scenes.values())
      for (const file of sceneSourceFiles(scene))
        if (documentExtension.test(file)) {
          known.add(file);
          known.add(basename(file));
        }
  }
  const remainder = texts.map((text) => extractFiles(text, [...known], registerFile));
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
        if (
          [...wiki.scenes.values()].some((s) =>
            sourceIdentity(s).toLowerCase().includes(m[0].toLowerCase()),
          )
        )
          editions.push(m);
      }
    for (const match of editions) {
      const prefix = match[1]!;
      if (modelPrefixes.has(prefix.toLowerCase())) continue;
      if (prefix === prefix.toLowerCase()) {
        const namedSeries = new RegExp(`(?:^|[^a-z0-9])${prefix}(?:[-_ ]|$)`, "i");
        if (
          !Array.from(wiki.scenes.values()).some((scene) => namedSeries.test(sourceIdentity(scene)))
        )
          continue;
      }
      registerTarget(match[0], [], [match[0].toLowerCase()]);
    }
  }
  return targets;
}

export function matchesTarget(
  text: string,
  target: ResolvedCoverageTarget,
  designators?: ReadonlySet<string>,
): boolean {
  const lower = designators ? text : text.toLowerCase();
  if (target.sourceFile) {
    const paths = text.replaceAll("\\", "/");
    return target.literalDesignator!.test(
      normalizeFile(target.label).includes("/") ? paths : paths.replaceAll("/", " "),
    );
  }
  const year = target.sourceYear;
  if (year) return year.prefix.test(lower) && (year.year.test(lower) || lower.includes(year.short));
  if (!target.literalDesignator)
    return target.normalizedTerms.some((term) => term.length >= 2 && lower.includes(term));
  if (target.literalDesignator.test(text)) return true;
  if (!target.designatorVariants.length) return false;
  const keys = designators ?? new Set(extractDesignatorTokens(text));
  return target.designatorVariants.some((key) => keys.has(key));
}

export function sourceIdentity(scene: SceneDoc): string {
  const meta = scene.frontmatter;
  return [
    scene.id,
    scene.sceneId,
    meta.title,
    ...meta.repositories.flatMap((repo) => [repo.repo, repo.gitUrl]),
    ...(meta.sources ?? []).flatMap((source) => [source.source, source.path]),
    ...new Set(
      meta.anchors
        ?.filter((anchor) => anchor.kind === "document" || documentExtension.test(anchor.file))
        .map((anchor) => anchor.file),
    ),
  ].join("\n");
}

export function anchorMatches(anchor: Anchor, target: ResolvedCoverageTarget): boolean {
  return matchesTarget([anchor.sectionTitle, anchor.scopeNote, anchor.symbol].join("\n"), target);
}

export interface SectionScope {
  target: ResolvedCoverageTarget;
  sections: Anchor[];
}

export function aligns(anchor: Anchor, scope: SectionScope): boolean {
  return (
    scope.sections.some(
      (section) =>
        section.pageRange &&
        anchor.pageRange &&
        section.source === anchor.source &&
        section.repo === anchor.repo &&
        (section.file === anchor.file || !/\.(pdf|docx?)$/i.test(anchor.file)) &&
        anchor.pageRange[0] <= section.pageRange[1] + 1 &&
        anchor.pageRange[1] >= section.pageRange[0],
    ) || anchorMatches(anchor, scope.target)
  );
}
