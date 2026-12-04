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

const wordStart = String.raw`(?<![\p{L}\p{N}_./-])`;
const filenameStart = String.raw`(?:${wordStart}|(?<=\p{Script=Han})(?=[A-Za-z0-9.(\[]))`;
const filenameEnd = String.raw`(?![A-Za-z0-9_-]|\.[A-Za-z0-9])`;
const extension = /\.(?:pdf|docx?|md|markdown|txt|csv|tsv)/i;
export const documentExtension = new RegExp(extension.source + "$", "i");
const fileEnding = extension.source + filenameEnd;

// An adjacent ASCII name can follow Chinese prose without intervening whitespace.
function scriptToken(punctuation: string) {
  const nonHan = String.raw`(?!\p{Script=Han})`;
  return String.raw`(?:${nonHan}[\p{L}\p{N}](?:${nonHan}[\p{L}\p{N}${punctuation}])*|\p{Script=Han}[\p{Script=Han}\p{N}${punctuation}]*)`;
}
const stem = scriptToken("_-");
const group = String.raw`(?:\([\p{L}\p{N}. _+&,'-]+\)|\[[\p{L}\p{N}. _+&,'-]+\])`;

const container = /in|of|from|within|inside|into|under|against/;
const clauseWord =
  /and|or|vs|versus|in|on|from|of|for|to|at|by|with|into|onto|within|inside|under|against|across|between|through|during|per|via|the|a|an|this|that|these|those|both|each|every|all|any|either|neither|only/;
const metaNoun =
  /pages?|pp|sections?|chapters?|parts?|items?|rows?|columns?|lines?|figures?|figs?|plots?|charts?|graphs?|diagrams?|images?|photos?|scans?|tables?|files?|documents?|docs?|sources?|appendix|exhibit/;
const imperativeVerb =
  /use|using|consult|collate|collating|cross-check|peruse|apply|load|take|grab|pull|fetch|scan|parse|query|search|analyze|analyse|evaluate|assess|audit|study|inspect|read|verify|check|show|examine|compare|find|list|review|open|see|render|display|view|plot|print|include|exclude|skip|ignore|select|choose|pick|prefer|keep|drop|match|summarize|summarise|count|compute|calculate|test|run|pass|provide|consider|assume|ensure|confirm|validate|look|refer|please|return|cite|give|get|locate|extract/;
const fileIntro = String.raw`(?<=(?:^|[\s([{"'《«“‘,;:])(?:${container.source})[ \t]+|(?:(?!第)\p{Script=Han})[ \t]*)`;
const clausePrefix = String.raw`(?:(?:^|[.!?;:。！？；：,\r\n])[ \t]*|\b(?:and|or|please)[ \t]+)`;
const commandIntro = String.raw`(?<=${clausePrefix}(?:${imperativeVerb.source})[ \t]+)`;
const word = String.raw`${scriptToken("._'&+-")}(?<!\.)`;
const pathToken = String.raw`(?!(?:${clauseWord.source})\b)${word}`;
const documentFilename = new RegExp(
  filenameStart + String.raw`(?:${pathToken}/)*${stem}(?:[ \t]*${group})*` + fileEnding,
  "giu",
);
const pathAtom = `(?:${group}|${pathToken})`;
const nonHanWord = String.raw`(?:(?!\p{Script=Han})[\p{L}\p{N}](?:(?!\p{Script=Han})[\p{L}\p{N}._'&+-])*(?<!\.))`;
const nonHanPathToken = String.raw`(?!(?:${clauseWord.source})\b)${nonHanWord}`;
const nonHanAtom = `(?:${group}|${nonHanPathToken})`;
const pathSegment = String.raw`${pathAtom}(?:(?<!${extension.source})(?:[ \t]+|,[ \t]*)${nonHanAtom})*`;
const commandExclusions = `${metaNoun.source}|${imperativeVerb.source}`;
const directoryLead = String.raw`(?!(?:${commandExclusions})\b)`;
const subpathFilename = new RegExp(
  filenameStart +
    String.raw`(?:\./|(?:${fileIntro}|${commandIntro})${directoryLead}${pathSegment}/|${pathToken}/)` +
    `(?:${pathSegment}/)*${pathSegment}` +
    fileEnding,
  "giu",
);

const atomSeparator = String.raw`(?:[ \t]+|(?<=[)\]]),[ \t]+)`;
const cjkCommandPrefix = /请?(?:分别|逐页|各自|再|先|一并|同时){0,2}/;
const cjkVerbs =
  /检查|核查|核对|查看|查阅|审阅|审查|对比|比较|使用|采用|选用|读取|调取|打开|加载|参考|依据|详见|参见|关于|针对|对于|按照|根据/;
const cjkIntroBoundary = `${cjkCommandPrefix.source}(?:${cjkVerbs.source}|以及|或者|[读看查用见在从和与及或跟同对按的])(?:一下)?`;
const cjkIntro = String.raw`${cjkIntroBoundary}[ \t]*`;
const cjkNonModifiers =
  /以及|或者|各自|分别|逐页|每页|各页|所有页|全部页|文件|文档|资料|原图|图片|图像|图表|插图|表格|章节/;
const hanTokenChar = /[\p{Script=Han}\p{N}_'-]/u.source;
const hanTokenEnd = `(?!${hanTokenChar})`;
const excludedHanToken = `(?:第|${cjkCommandPrefix.source}(?:${cjkVerbs.source}|[读看查用见按])|${cjkNonModifiers.source})${hanTokenEnd}`;
const hanModifierToken = String.raw`(?!${excludedHanToken})(?!${hanTokenChar}*[和与及或跟同对在从把将于的之页到至])\p{N}*\p{Script=Han}${hanTokenChar}*${hanTokenEnd}`;
// Spaced page ordinals leave the number at an otherwise valid filename boundary.
const guardedNonHanAtom = String.raw`(?:(?<!第[ \t]*)|(?![0-9]+(?![\p{L}\p{N}_.'&+-])))${nonHanPathToken}`;
const modifierAtom = `(?:${group}|${guardedNonHanAtom}|${hanModifierToken})`;
function modifiedFileBody(excluded: string, minimum: 0 | 1) {
  const modifier = String.raw`(?!(?:${excluded})\b)${modifierAtom}(?<!${extension.source})`;
  return `(?:${modifier}${atomSeparator}){${minimum},6}(?:${word}|${group})${fileEnding}`;
}
function modifiedFilename(intro: string, excluded: string) {
  return new RegExp(filenameStart + intro + modifiedFileBody(excluded, 1), "giu");
}
const introducedFilename = modifiedFilename(fileIntro, metaNoun.source);
const subpathBody = `${directoryLead}${pathSegment}/(?:${pathSegment}/)*${pathSegment}${fileEnding}`;
const cjkIntroducedFilename = new RegExp(
  // Consume the full introducer even on a miss so a shorter verb cannot expose a false title.
  `(${cjkIntro})(${subpathBody}|${modifiedFileBody(metaNoun.source, 1)})?`,
  "giu",
);
function* cjkIntroducedFilenames(text: string) {
  for (const match of text.matchAll(cjkIntroducedFilename)) {
    const body = match[2];
    if (body) yield { 0: body, index: match.index + match[1]!.length };
  }
}
const commandIntroducedFilename = modifiedFilename(commandIntro, commandExclusions);
const coordinatedFilename = modifiedFilename(
  String.raw`(?<=\b(?:and|or)[ \t]+)`,
  commandExclusions,
);
const sentenceBreak = /[!?;。！？；\r\n]|\.(?![\p{L}\p{N}])/u;
const earlierFile = new RegExp(fileEnding, "iu");

const nonFilenameLead = new RegExp(
  String.raw`^(?:${clauseWord.source}|${metaNoun.source}|before|after|about|over|i|we|you|he|she|it|they)\b`,
  "i",
);
const commandLead = new RegExp(String.raw`^(?:${imperativeVerb.source})\b`, "i");
const clauseStart = new RegExp(`${clausePrefix}$`, "i");
const sentenceStart = /(?:^|[.!?;。！？；\r\n])[ \t]*$/;
const titleToken = String.raw`\p{Lu}(?:(?!\p{Script=Han})[\p{L}\p{N}_'-])*`;
const titleAtom = `(?:${titleToken}|${group})`;
const bareMultiWordFilename = new RegExp(
  filenameStart + `(${titleAtom})(?:${atomSeparator}${titleAtom})+\\.[a-zA-Z]+` + filenameEnd,
  "gu",
);
const listSeparator = String.raw`[ \t]*(?:,[ \t]*(?:(?:and|or)[ \t]+)?|\b(?:and|or)\b|&)[ \t]*`;
const fileListTail = new RegExp(
  `^(?:${listSeparator}${modifiedFileBody(commandExclusions, 0)})+[ \\t]*(?=$|${sentenceBreak.source})`,
  "iu",
);
const endOfSentence = new RegExp(`^[ \\t]*(?=$|${sentenceBreak.source})`, "u");

function* setupVerbFilenames(text: string, known: ReadonlySet<string>) {
  const pattern = new RegExp(modifiedFileBody(commandExclusions, 1), "iyu");
  for (const match of text.matchAll(/(\p{Lu}[a-z]+)[ \t]+(?=[a-z\p{Script=Han}])/gu)) {
    const lead = match[1]!;
    if (
      !sentenceStart.test(text.slice(0, match.index)) ||
      nonFilenameLead.test(lead) ||
      commandLead.test(lead) ||
      /ed$/i.test(lead) ||
      /^(?:while|when|if|since|until|unless|although|though|because|whether)$/i.test(lead)
    )
      continue;
    pattern.lastIndex = match.index + match[0].length;
    const rest = pattern.exec(text);
    if (!rest || known.has(normalizeFile(match[0] + rest[0]))) continue;
    const tail = text.slice(pattern.lastIndex);
    if (endOfSentence.test(tail) || fileListTail.test(tail)) yield rest;
  }
}

function* bareFilenames(text: string, known: ReadonlySet<string>) {
  const pattern = new RegExp(bareMultiWordFilename);
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const lead = match[1]!;
    const before = text.slice(0, match.index);
    if (nonFilenameLead.test(lead) || (commandLead.test(lead) && clauseStart.test(before))) {
      // Retry at the next word so a command can introduce a multi-word title.
      pattern.lastIndex = match.index + lead.length;
      continue;
    }
    if (!documentExtension.test(match[0])) continue;
    if (
      sentenceStart.test(before) &&
      /^\p{Lu}\p{L}*$/u.test(lead) &&
      !/ed$/i.test(lead) &&
      !/\s/.test(match[0].slice(lead.length).trimStart()) &&
      !known.has(normalizeFile(match[0])) &&
      fileListTail.test(text.slice(pattern.lastIndex))
    )
      continue;
    yield match;
  }
}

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
  const normalized = normalizeFile(filename);
  const start = /^\p{Script=Han}/u.test(normalized)
    ? `(?:${wordStart}|(?<=${cjkIntroBoundary}))`
    : filenameStart;
  return new RegExp(start + "(?:\\./)?" + escapeRegExp(normalized) + filenameEnd, flags);
}

function extractFiles(text: string, known: ReadonlySet<string>, register: (name: string) => void) {
  const prose = text.replace(/\b[\w+.-]+:\/\/\S+/g, (url) => " ".repeat(url.length));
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
    const inner = text
      .slice(match.index + 1, match.index + match[0].length - 1)
      .replaceAll("\\", "/")
      .trim();
    if (!/(?:^|\/)\.\.(?:\/|$)|:\/\//.test(inner) && quotedFilename.test(inner))
      consume(match, inner);
  }
  const candidates = [
    ...paths.matchAll(subpathFilename),
    ...cjkIntroducedFilenames(paths),
    ...paths.matchAll(introducedFilename),
    ...paths.matchAll(commandIntroducedFilename),
    ...setupVerbFilenames(paths, known),
    ...Array.from(paths.matchAll(coordinatedFilename)).filter((match) =>
      earlierFile.test(paths.slice(0, match.index).split(sentenceBreak).at(-1)!),
    ),
    ...bareFilenames(paths, known),
    ...[...known].flatMap((file) => [...paths.matchAll(fileBoundaryPattern(file, "giu"))]),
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
