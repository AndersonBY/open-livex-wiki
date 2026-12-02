import type { Anchor } from "../types.js";
import { escapeRegExp } from "../utils/regexp.js";

const IMAGE_FILE_EXT_REGEX = /\.(?:png|jpg|jpeg|webp|svg|gif)$/i;
export function visualAnchor(anchor: Anchor, modality: "figure" | "table"): boolean {
  return modality === "table"
    ? anchor.kind === "table" || anchor.kind === "dataset"
    : anchor.kind === "figure" ||
        IMAGE_FILE_EXT_REGEX.test(anchor.file) ||
        /^FIG(?:[-_]|$)/i.test(anchor.handle ?? "");
}

type VisualKind = "figure" | "table";

interface VisualName {
  kind: VisualKind;
  label: string;
  pattern: RegExp;
  numbered: boolean;
}

export interface VisualQuery {
  names: VisualName[];
  terms: string[];
  chart: boolean;
}

const markers =
  /\b(?:figures?|fig\b\.?|charts?|graphs?|tables?)\b\.?|原图|图题|图表|配图|条形图|柱状图|折线图|图(?=\s*\d)|表(?=\s*\d)/gi;
const numberedLabel =
  /(?:\b(?:figures?|fig\.?|tables?|charts?|graphs?)|[图表])\s*\d+[a-z]?(?![a-z0-9])/i;
const chartWords = /\b(?:charts?|graphs?|plots?|bars?|histograms?)\b|条形图|柱状图|折线图/i;
const photoWords = /\b(?:photographs?|photos?|renderings?|portraits?)\b|照片|效果图/i;
const quotedBefore = /["“«‘]([^"“”«»‘’\n]+)["”»’]\s*$/u;
const quotedAfter = /^\s*[:：]?\s*["“«‘]([^"“”«»‘’\n]+)["”»’]/u;
// A title-case run stops at prose, uppercase issuer codes and alphanumeric identifiers.
const titleBefore =
  /(?:^|[^A-Za-z0-9_-])([A-Z][a-z]+(?:[ \t]+(?:(?:of|and|in|by|for|the)[ \t]+)?[A-Z][a-z]+)*)[ \t]*$/;
const genericTitle =
  /^(?:(?:the|show|find|compare|original|bar|line|pie|scatter|figure|chart|table|graph)\s+)+|^(?:the|show|find|compare|original|bar|line|pie|scatter|figure|chart|table|graph)$/i;

export function prepareVisualQuery(texts: readonly string[]): VisualQuery {
  const names = new Map<string, VisualName>();
  for (const text of texts) {
    for (const match of text.matchAll(markers)) {
      const marker = match[0].toLowerCase();
      const kind = /^(?:table|表)/.test(marker) ? "table" : "figure";
      const after = text.slice(match.index + marker.length);
      const number = /^\s*(\d+[a-z]?)(?![a-z0-9])/i.exec(after)?.[1];
      let label: string;
      let pattern: RegExp;
      if (number) {
        const family =
          kind === "table"
            ? "(?:\\btables?|表)"
            : /^(chart|graph)/.test(marker)
              ? "(?:\\bcharts?|\\bgraphs?|图)"
              : "(?:\\bfigures?|\\bfig\\.?|图)";
        pattern = new RegExp(`${family}\\s*${number}(?![a-z0-9])`, "i");
        label = `${match[0]} ${number}`;
      } else {
        const before = text.slice(0, match.index);
        const title =
          quotedBefore.exec(before)?.[1] ??
          quotedAfter.exec(after)?.[1] ??
          titleBefore.exec(before)?.[1]?.replace(genericTitle, "");
        if (!title?.trim()) continue;
        label = title.trim();
        const words = label.split(/\s+/).map(escapeRegExp).join("\\s+");
        pattern = new RegExp(`(?<![a-z0-9])${words}(?![a-z0-9])`, "i");
      }
      names.set(kind + pattern.source.toLowerCase(), { kind, label, pattern, numbered: !!number });
    }
  }
  const text = texts.join("\n");
  return {
    names: [...names.values()],
    terms: [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])],
    chart: chartWords.test(text),
  };
}

function identifies(anchor: Anchor, name: VisualName): boolean {
  return [anchor.caption, anchor.sectionTitle, anchor.scopeNote].some(
    (field) => field && name.pattern.test(field),
  );
}

export function missingVisualNames(
  names: VisualName[],
  kind: VisualKind,
  visuals: Anchor[],
  aligned: Anchor[],
): string[] {
  const captioned = visuals.some((anchor) => anchor.caption);
  return names
    .filter(
      (name) =>
        name.kind === kind &&
        (captioned ||
          (name.numbered &&
            visuals.some((anchor) => numberedLabel.test(anchor.sectionTitle ?? "")))) &&
        !aligned.some((anchor) => identifies(anchor, name)),
    )
    .map((name) => name.label);
}

export function visualRelevance(query: VisualQuery, anchor: Anchor): number {
  const caption = anchor.caption?.toLowerCase() ?? "";
  const section = anchor.sectionTitle?.toLowerCase() ?? "";
  const details = [anchor.file, anchor.assetId, anchor.scopeNote].join(" ").toLowerCase();
  let score = 0;
  for (const term of query.terms) {
    if (caption.includes(term)) score += 6;
    if (section.includes(term)) score += 4;
    if (details.includes(term)) score++;
  }
  if (query.chart) {
    if (chartWords.test(caption)) score += 8;
    if (photoWords.test(caption)) score -= 8;
  }
  for (const name of query.names) {
    if (!visualAnchor(anchor, name.kind)) continue;
    if (name.pattern.test(caption)) score += 100;
    else if (name.pattern.test(section)) score += 60;
    else if (name.pattern.test(anchor.scopeNote ?? "")) score += 20;
  }
  return score;
}
