import type { Anchor } from "../types.js";
import { escapeRegExp } from "../utils/regexp.js";

import {
  extractCanonicalUnits,
  extractMetricConcepts,
  parseUnitConstraints,
  stripUnitTerms,
} from "./units.js";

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
  requiredUnits: string[];
  excludedUnits: string[];
  metricConcepts: string[];
  chart: boolean;
}

const markers =
  /\b(?:figures?|fig\b\.?|charts?|graphs?|tables?)\b\.?|原图|图题|图表|配图|条形图|柱状图|折线图|图(?=\s*\d)|表(?=\s*\d)/gi;
const numberedLabel =
  /(?:\b(?:figures?|fig\.?|tables?|charts?|graphs?)|[图表])\s*\d+[a-z]?(?![a-z0-9])/i;
const chartWords = /\b(?:charts?|graphs?|plots?|bars?|histograms?)\b|条形图|柱状图|折线图/i;
const photoWords = /\b(?:photographs?|photos?|renderings?|portraits?)\b|照片|效果图/i;
const quotedBefore = /["“«‘]([^"“”«»‘’\n]+)["”»’](?:[ \t]+[\p{L}\p{N}-]+){0,4}[ \t]*$/u;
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
  // A separate request to audit a number does not specify the units of a named illustration.
  // Keep standalone qualifiers ("Use MWh, not MW") and claim-decomposed queries intact.
  const visualTexts = texts.map((text) => {
    if (text.search(markers) < 0) return text;
    return text
      .split(/(?<=[。！？!?；;])|(?<=\.)\s+/u)
      .filter(
        (clause) =>
          clause.search(markers) >= 0 ||
          /\b(?:it|its|their|units?)\b|单位|该图|该表/i.test(clause) ||
          !/(?:\b(?:audit|verify|compare|summarize|explain|calculate|list)\b|审计|核查|核验|列示|解释|计算|比较)/i.test(
            clause,
          ),
      )
      .join(" ");
  });
  const { requiredUnits, excludedUnits, cleanedTexts } = parseUnitConstraints(visualTexts);
  const text = cleanedTexts.join("\n");
  return {
    names: [...names.values()],
    requiredUnits,
    excludedUnits,
    metricConcepts: extractMetricConcepts(text),
    terms: [
      ...new Set(
        stripUnitTerms(text)
          .toLowerCase()
          .match(/[\p{L}\p{N}]{2,}/gu) ?? [],
      ),
    ],
    chart: chartWords.test(text),
  };
}

function identifies(anchor: Anchor, name: VisualName): boolean {
  return [anchor.caption, anchor.sectionTitle, anchor.scopeNote].some(
    (field) => field && name.pattern.test(field),
  );
}

function metricText(anchor: Anchor): string {
  return [anchor.caption, anchor.scopeNote, anchor.sectionTitle].filter(Boolean).join(" ");
}

function enforceName(name: VisualName, visuals: readonly Anchor[]): boolean {
  return visuals.some(
    (anchor) => anchor.caption || (name.numbered && numberedLabel.test(anchor.sectionTitle ?? "")),
  );
}

export function anchorSatisfiesVisualQuery(
  anchor: Anchor,
  kind: VisualKind,
  query: VisualQuery,
  sceneVisuals: readonly Anchor[],
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!visualAnchor(anchor, kind)) return { ok: false, reasons: [`missing ${kind}`] };
  const text = metricText(anchor);
  const units = extractCanonicalUnits(text);
  for (const unit of query.excludedUnits)
    if (units.includes(unit)) reasons.push(`excluded unit ${unit.toUpperCase()}`);
  if (sceneVisuals.some((a) => a.caption)) {
    for (const unit of query.requiredUnits)
      if (!units.includes(unit)) reasons.push(`missing unit ${unit.toUpperCase()}`);
    const concepts = extractMetricConcepts(text);
    const hasRequestedMetric = query.metricConcepts.some((concept) => concepts.includes(concept));
    for (const concept of query.metricConcepts) {
      if (concepts.includes(concept)) continue;
      // When several metrics are named, the ones identified by peer captions distinguish assets.
      if (
        !hasRequestedMetric ||
        sceneVisuals.some(
          (peer) => peer.caption && extractMetricConcepts(metricText(peer)).includes(concept),
        )
      )
        reasons.push(`missing metric ${concept.replaceAll("_", " ")}`);
    }
  }
  const names = query.names.filter((name) => name.kind === kind && enforceName(name, sceneVisuals));
  if (names.length && !names.some((name) => identifies(anchor, name)))
    reasons.push(`missing ${names.map((n) => n.label).join(" or ")}`);
  return { ok: !reasons.length, reasons };
}

export function missingVisualRequirements(
  query: VisualQuery,
  kind: VisualKind,
  visuals: readonly Anchor[],
  aligned: readonly Anchor[],
): string[] {
  const names = query.names.filter((name) => name.kind === kind && enforceName(name, visuals));
  const eligible = aligned.filter(
    (anchor) => anchorSatisfiesVisualQuery(anchor, kind, query, visuals).ok,
  );
  const constraints = [
    ...query.requiredUnits.map((unit) => `unit ${unit.toUpperCase()}`),
    ...query.excludedUnits.map((unit) => `excluding ${unit.toUpperCase()}`),
    ...query.metricConcepts.map((concept) => concept.replaceAll("_", " ")),
  ].join(", ");
  const qualifier = constraints ? ` matching ${constraints}` : "";
  if (names.length)
    return names
      .filter((name) => !eligible.some((anchor) => identifies(anchor, name)))
      .map(
        (name) =>
          `missing "${name.label}"${aligned.some((anchor) => identifies(anchor, name)) ? qualifier : ""}`,
      );
  return constraints && !eligible.length ? [`missing ${kind}${qualifier}`] : [];
}

export function visualRelevance(query: VisualQuery, anchor: Anchor): number {
  const caption = anchor.caption?.toLowerCase() ?? "";
  const section = anchor.sectionTitle?.toLowerCase() ?? "";
  const details = [anchor.file, anchor.assetId, anchor.scopeNote].join(" ").toLowerCase();
  let score = 0;
  for (const term of query.terms) {
    const pattern = /^[a-z0-9]+$/.test(term)
      ? new RegExp(`(?<![a-z0-9])${escapeRegExp(term)}(?![a-z0-9])`)
      : new RegExp(escapeRegExp(term));
    if (pattern.test(caption)) score += 6;
    if (pattern.test(section)) score += 4;
    if (pattern.test(details)) score++;
  }
  const text = metricText(anchor);
  const units = extractCanonicalUnits(text);
  for (const unit of query.requiredUnits)
    score += units.includes(unit) ? 80 : units.length ? -80 : 0;
  for (const unit of query.excludedUnits) if (units.includes(unit)) score -= 100;
  const concepts = extractMetricConcepts(text);
  for (const concept of query.metricConcepts)
    score += concepts.includes(concept) ? 60 : concepts.length ? -25 : 0;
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
