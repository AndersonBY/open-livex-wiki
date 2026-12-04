import type { RouteCoverageOptions, RouteModality } from "../types.js";
import { escapeRegExp } from "../utils/regexp.js";
import {
  delimited as quotes,
  fileBoundaryPattern,
  matchesTarget,
  type ResolvedCoverageTarget,
} from "./targets.js";
import { prepareVisualQuery, type VisualQuery } from "./visuals.js";

const abbreviations = /\b(?:figs?|secs?|tabs?|nos?|pp?|vol|ch|chap|vs|ca|approx|pct|pts|cu|sq)\./gi;
const coordination = /[,，、]|\b(?:and|versus|vs)\b\.?|以及|[与和及]/gi;
const glue =
  /\b(?:show|find|compare|give|in|for|across|between|the|a|an|original|figures?|charts?|tables?|and|versus|both|reports?)\b|原图|图表|[图表年的与和及取]/gi;
const marker =
  /\b(?:figures?|fig|charts?|graphs?|tables?)\b|原图|图题|图表|配图|条形图|柱状图|折线图|数据表|[图表]\s*\d/i;
const qualifier = /\b(?:it|its|their|units?)\b|单位|该图|该表|\bnot\b|而不是|而非/i;
const audit =
  /\b(?:audit|verify|compare|summarize|explain|calculate|list)\b|审计|核查|核验|列示|解释|计算|比较/i;

function segments(
  text: string,
  divider: RegExp,
  sentence = false,
  targets: readonly ResolvedCoverageTarget[] = [],
) {
  let masked = text.replace(quotes, (s) => "_".repeat(s.length));
  for (const target of targets)
    if (target.sourceFile)
      masked = masked.replace(fileBoundaryPattern(target.label, "giu"), (s) =>
        "_".repeat(s.length),
      );
  if (sentence)
    masked = masked
      .replace(abbreviations, (s) => `${s.slice(0, -1)}_`)
      .replace(/(?<=[\p{L}\p{N}_-])\.(?=[\p{L}\p{N}])/gu, "_");
  let offset = 0;
  let separator = "";
  const parts: { text: string; separator: string }[] = [];
  for (const m of masked.matchAll(divider)) {
    parts.push({ text: text.slice(offset, m.index), separator });
    separator = m[0];
    offset = m.index + m[0].length;
  }
  return [...parts, { text: text.slice(offset), separator }];
}

const yearIn = (target: ResolvedCoverageTarget) =>
  target.label.match(/\b(?:19[7-9]\d|20[0-4]\d)\b/)?.[0];
export function clauseMatchesTarget(
  clause: string,
  target: ResolvedCoverageTarget,
  allTargets: readonly ResolvedCoverageTarget[],
) {
  if (target.sourceFile) {
    let prose = clause.replaceAll("\\", "/");
    for (const longer of allTargets)
      if (longer.sourceFile && longer.label.length > target.label.length)
        prose = prose.replace(fileBoundaryPattern(longer.label, "giu"), " ");
    return target.literalDesignator!.test(prose);
  }
  if (matchesTarget(clause, target)) return true;
  const year = target.sourceYear && yearIn(target);
  return (
    !!year &&
    !allTargets.some((t) => t !== target && yearIn(t) === year) &&
    new RegExp(`(?<!\\d)${year}(?!\\d)`).test(clause)
  );
}

export const sentences = (s: string) =>
  segments(s, /[.!?;。！？；\n]+/g, true)
    .map((part) => part.text.trim())
    .filter(Boolean);

function targetBranches(
  body: string,
  mentions: (text: string) => ResolvedCoverageTarget[],
  sentenceOwners: readonly ResolvedCoverageTarget[],
) {
  const branches: { target: ResolvedCoverageTarget; text: string }[] = [];
  let prefix = "";
  const longestFirst = [...sentenceOwners].sort((a, b) => b.label.length - a.label.length);
  for (const { text: part, separator } of segments(body, coordination, false, longestFirst)) {
    const owners = mentions(part);
    if (owners.length > 1) return;
    const last = branches.at(-1);
    if (!owners.length || last?.target === owners[0]) {
      if (last) last.text += separator + part;
      else prefix += separator + part;
    } else {
      branches.push({ target: owners[0]!, text: prefix ? prefix + separator + part : part });
      prefix = "";
    }
  }
  if (new Set(branches.map((b) => b.target)).size === sentenceOwners.length) return branches;
}

export function targetClauses(
  texts: readonly string[],
  targets: readonly ResolvedCoverageTarget[],
) {
  const mentions = (text: string) => targets.filter((t) => clauseMatchesTarget(text, t, targets));
  return texts.flatMap(sentences).flatMap((text) => {
    const owners = mentions(text);
    const branches = owners.length > 1 && targetBranches(text, mentions, owners);
    return branches
      ? branches.map((branch) => ({ text: branch.text, owners: [branch.target] }))
      : [{ text, owners }];
  });
}

export function visualSentences(texts: readonly string[]) {
  const all = texts.flatMap(sentences);
  return all.some((s) => marker.test(s))
    ? all.filter((s) => marker.test(s) || (qualifier.test(s) && !audit.test(s)))
    : all;
}

export function resolveTargetVisualQueries(
  options: RouteCoverageOptions & { query: string },
  targets: readonly ResolvedCoverageTarget[],
  global: VisualQuery,
  modalities: readonly RouteModality[],
) {
  const result = new Map<ResolvedCoverageTarget, VisualQuery>();
  if (targets.length <= 1) return result;
  const labels = targets.map((t) => t.label);
  const mentions = (clause: string) =>
    targets.filter((t) => clauseMatchesTarget(clause, t, targets));
  const labelPattern = new RegExp(
    labels
      .map(escapeRegExp)
      .sort((a, b) => b.length - a.length)
      .join("|"),
    "gi",
  );
  const stripLabels = (text: string) =>
    text.replace(labelPattern, " ").replace(/\b(?:19[7-9]\d|20[0-4]\d)\b/g, " ");
  const kind = modalities.includes("figure")
    ? "figure"
    : modalities.includes("table")
      ? "table"
      : "";
  const withMarker = (text: string) =>
    !kind || marker.test(text) ? text : `${kind} ${text.replace(quotes, (s) => `${s} ${kind}`)}`;

  function partition(sentence: string) {
    const matched = mentions(sentence);
    if (matched.length < 2) return [sentence];
    // A trailing list can repeat editions already identified in the qualified branches.
    let body = sentence;
    for (const m of sentence.matchAll(/\b(?:in|across|for)\b/gi)) {
      const suffix = sentence.slice(m.index);
      if (
        mentions(suffix).length === matched.length &&
        !stripLabels(suffix).replace(glue, "").trim() &&
        mentions(sentence.slice(0, m.index)).length === matched.length
      ) {
        body = sentence.slice(0, m.index);
        break;
      }
    }
    const branches = targetBranches(body, mentions, matched);
    if (!branches) return [sentence];
    for (const { text } of branches) {
      const bare = stripLabels(text);
      if (!prepareVisualQuery([bare, `figure ${bare.replace(glue, " ")}`]).hasVisualIntent)
        return [sentence];
    }
    // A single plural visual marker after the final target introduces a shared unit.
    const tail = branches.at(-1)!;
    const wrapper = /\b(?:figures|tables|charts)\s+(?:in|using|with units? of)\s+(.+)$/i.exec(
      tail.text,
    );
    if (
      wrapper &&
      !mentions(wrapper[1]!).length &&
      !branches.slice(0, -1).some((b) => marker.test(b.text)) &&
      prepareVisualQuery([wrapper[1]!]).requiredUnits.length
    ) {
      tail.text = tail.text.slice(0, wrapper.index) + wrapper[0].split(/\s/)[0];
      return [...branches.map((b) => withMarker(b.text)), wrapper[1]!];
    }
    return branches.map((b) => withMarker(b.text));
  }

  const explicit = options.queries?.flatMap(sentences) ?? [];
  const complete =
    (options.queries?.length ?? 0) >= 2 &&
    targets.every((t) => explicit.some((s) => clauseMatchesTarget(s, t, targets)));
  const raw = sentences(options.query).filter((s) => !complete || !mentions(s).length);
  const clauses = visualSentences([...explicit, ...raw]).flatMap((sentence) => {
    const visual = marker.test(sentence);
    return (visual ? partition(sentence) : [sentence]).map((text) => ({
      text,
      owners: mentions(text),
      visual,
    }));
  });
  if (!clauses.some((c) => c.visual && c.owners.length)) return result;
  const common = clauses.filter((c) => !c.owners.length).map((c) => c.text);
  const exclusiveUnits = new Set<ResolvedCoverageTarget>();
  for (const { text, owners } of clauses)
    if (owners.length === 1 && prepareVisualQuery([text], labels).requiredUnits.length)
      exclusiveUnits.add(owners[0]!);
  for (const target of targets) {
    const own = clauses.filter((c) => c.owners.includes(target));
    if (!own.length) continue;
    const vq = prepareVisualQuery([...own.map((c) => c.text), ...common], labels);
    if (!vq.names.length && global.names.length === 1) vq.names = global.names;
    if (
      !vq.requiredUnits.length &&
      global.requiredUnits.length === 1 &&
      ![...exclusiveUnits].some((t) => t !== target)
    )
      vq.requiredUnits = global.requiredUnits;
    vq.hasVisualIntent ||= !!(vq.names.length || vq.requiredUnits.length);
    result.set(target, vq);
  }
  return result;
}

export function targetMentionOrder(
  options: RouteCoverageOptions & { query: string },
  resolvedTargets: readonly ResolvedCoverageTarget[],
) {
  const request = options.queries?.length ? options.queries.join("\n") : options.query;
  const lower = request.toLowerCase();
  return new Map(
    resolvedTargets.map((target, idx) => {
      let positions: number[];
      if (target.sourceYear) {
        const [prefix, year] = target.label.split(/\s+/);
        const edition = new RegExp(
          `(?<![a-z0-9])${escapeRegExp(prefix!)}[ \\t_-]*(?:年[ \\t]*)?(?:fy)?${year}(?![0-9])`,
          "i",
        );
        const literal = new RegExp(`(?<![a-z0-9])${escapeRegExp(target.label)}(?![a-z0-9])`, "i");
        positions = [request.search(edition), request.search(literal)];
      } else if (target.literalDesignator) positions = [request.search(target.literalDesignator)];
      else positions = target.normalizedTerms.map((term) => lower.indexOf(term));
      const found = positions.filter((p) => p >= 0);
      return [target.label, found.length ? Math.min(...found) : 1_000_000 + idx];
    }),
  );
}
