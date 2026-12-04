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

const filenameStart = String.raw`(?<![\p{L}\p{N}_.-])`;
const filenameEnd = String.raw`(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])`;
const extension = /\.(?:pdf|docx?|md|markdown|txt|csv|tsv)/i;
const documentExtension = new RegExp(extension.source + "$", "i");
const documentFilename = new RegExp(
  filenameStart + String.raw`[\p{L}\p{N}][\p{L}\p{N}_-]*` + extension.source + filenameEnd,
  "giu",
);

function fileBoundaryPattern(filename: string) {
  return new RegExp(filenameStart + escapeRegExp(filename) + filenameEnd, "iu");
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
    const primaryKey = designatorVariants[0] ?? trimmedLabel.toLowerCase().replace(/[\s_-]+/g, " ");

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

  // 1. Explicit caller targets preserve caller-chosen display label
  for (const rawTarget of explicitTargets ?? []) {
    const trimmed = rawTarget.trim();
    if (!trimmed) {
      continue;
    }
    const desigs = extractDesignatorTokens(trimmed);
    const lower = trimmed.toLowerCase();
    const spaced = lower.replace(/[-_/]+/g, " ").trim();
    const terms = Array.from(new Set([lower, ...(spaced !== lower ? [spaced] : [])])).filter(
      (t) => t.length > 0,
    );
    registerTarget(
      trimmed,
      desigs,
      terms,
      documentExtension.test(trimmed) ? fileBoundaryPattern(trimmed) : undefined,
    );
  }

  // 2. Auto-extracted designators from query + queries
  for (const text of texts) {
    if (!text) {
      continue;
    }
    // Percentiles and compound units can have the same alphanumeric shape as report IDs.
    const prose = visual ? text.replace(standalonePercentile, " ") : text;
    for (const mention of extractDesignatorMentions(prose)) {
      if (visual && !stripUnitTerms(mention.raw).trim()) continue;
      const lower = mention.raw.toLowerCase();
      registerTarget(
        mention.raw,
        mention.variants,
        [lower],
        documentExtension.test(mention.raw) ? fileBoundaryPattern(mention.raw) : undefined,
      );
    }
  }

  const modelPrefixes = new Set(
    targets
      .filter((t) => t.designatorVariants.length && /^[a-z]+[- ]\d+[a-z]?$/i.test(t.label))
      .map((t) => /^[a-z]+/i.exec(t.label)?.[0]?.toLowerCase()),
  );
  for (const text of texts) {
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
  for (const text of texts) {
    const prose = text.replace(/\b[\w+.-]+:\/\/\S+/g, " ");
    for (const [filename] of prose.matchAll(documentFilename)) {
      const pattern = fileBoundaryPattern(filename);
      if ([...wiki.scenes.values()].some((scene) => pattern.test(sourceIdentity(scene))))
        registerTarget(
          filename,
          extractDesignatorTokens(filename),
          [filename.toLowerCase()],
          pattern,
        );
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
