import { isMultiPageScene } from "../source-pages.js";
import type { Anchor, RouteModality, SceneDoc } from "../types.js";
import { anchorMatchesPages, type PageIntervals } from "./pages.js";
import { visualAnchor } from "./visuals.js";

const FIGURE_MODALITY_EN_REGEX =
  /\b(?:figures?|fig\.?|charts?|graphs?|plots?|scatter(?:\s+plots?)?|histograms?|diagrams?)\b/i;
const PIXEL_INSPECTION_EN_REGEX =
  /\b(?:inspect|verify|check|examine|read)\s+(?:against\s+)?(?:(?:the|an?)\s+)?(?:original|raw)\s+(?:[a-z0-9_-]+\s+){0,2}(?:images?|figures?|fig\.?|charts?|graphs?|plots?|scatter(?:\s+plots?)?|histograms?|diagrams?|photos?|scans?|pixels?)\b|\bread\s+(?:the\s+)?raw\s+(?:images?|pixels?)\b|\bwhat\b[^.!?\n]{0,80}\bin\s+(?:the\s+)?(?:original|raw)\s+(?:[a-z0-9_-]+\s+){0,2}(?:images?|figures?|fig\.?|charts?|graphs?|plots?|scatter(?:\s+plots?)?|histograms?|diagrams?|photos?|scans?)\b/i;
const ORIGINAL_FIGURE_EN_REGEX =
  /\b(?:original|raw)\s+(?:[a-z0-9_-]+\s+){0,2}(?:images?|figures?|fig\.?|charts?|graphs?|plots?|scatter(?:\s+plots?)?|histograms?|diagrams?|photos?|scans?)\b/i;
const ORIGINAL_VISUAL_CJK_REGEX =
  /(?:原图|原始(?:(?:散点|走势|柱状|条形|折线)?图[像片表]?)|本页原图)/;
const PIXEL_INSPECTION_CJK_REGEX =
  /(?:检查|核对|核查|查看|实读|读取|读|看|查)\s*(?:本页)?(?:原图|原始(?:(?:散点|走势|柱状|条形|折线)?图[像片表]?)|像素)/;
const FIGURE_MODALITY_CJK_REGEX = /(?:原图|图题|图表|配图|条形图|柱状图|折线图|散点图|走势图)/;

const TABLE_MODALITY_EN_REGEX = /\btables?\b/i;
const TABLE_MODALITY_CJK_REGEX = /数据表/;

const MARKDOWN_IMAGE_REGEX = /!\[[^\]]*\]\([^)\s]+(?:\s+"[^"]*")?\)/;

const PENDING_HEADING_REGEX =
  /^ {0,3}#{1,6}\s+(?:4\s*[.、:：)\]]\s*)?(?:待确认项|Pending Confirmations)(?:$|\s|[:：(/（-])/i;
const ANY_HEADING_REGEX = /^ {0,3}#{1,6}\s+\S/;
const GFM_TABLE_SEP_REGEX = /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/;

function stripFencedCodeBlocks(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (const rawLine of lines) {
    if (!inFence) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(rawLine);
      if (open?.[1] && !(open[1][0] === "`" && (open[2] ?? "").includes("`"))) {
        inFence = true;
        fenceChar = open[1][0] ?? "`";
        fenceLen = open[1].length;
        continue;
      }
      out.push(rawLine);
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(rawLine);
      if (close?.[1] && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        inFence = false;
      }
    }
  }

  return out.join("\n");
}

function hasProseMarkdownTable(markdown: string): boolean {
  const withoutCode = stripFencedCodeBlocks(markdown);
  const lines = withoutCode.split(/\r?\n/);
  let inPendingSection = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (ANY_HEADING_REGEX.test(line)) {
      inPendingSection = PENDING_HEADING_REGEX.test(line.trim());
      continue;
    }
    if (inPendingSection) {
      continue;
    }
    const trimmed = line.trim();
    if (GFM_TABLE_SEP_REGEX.test(trimmed)) {
      const prev = (lines[i - 1] ?? "").trim();
      const next = (lines[i + 1] ?? "").trim();
      if (prev.includes("|") && next.includes("|")) {
        return true;
      }
    }
  }
  return false;
}

function hasMarkdownImage(markdown: string): boolean {
  const withoutCode = stripFencedCodeBlocks(markdown);
  return MARKDOWN_IMAGE_REGEX.test(withoutCode);
}

export function requestsPixelInspection(text: string) {
  return PIXEL_INSPECTION_EN_REGEX.test(text) || PIXEL_INSPECTION_CJK_REGEX.test(text);
}

type VisualModality = "figure" | "table";

export function isPageScopedVisualScene(scene: SceneDoc, modality: VisualModality): boolean {
  return (
    isMultiPageScene(scene) ||
    (scene.frontmatter.anchors ?? []).some(
      (anchor) => visualAnchor(anchor, modality) && anchor.pageRange !== undefined,
    )
  );
}

export function isTamperedMediaAnchor(scene: SceneDoc, anchorOrIndex: Anchor | number): boolean {
  return (
    scene.tamperedMediaAnchorIndices?.includes(
      typeof anchorOrIndex === "number"
        ? anchorOrIndex
        : (scene.frontmatter.anchors ?? []).indexOf(anchorOrIndex),
    ) ?? false
  );
}

export function visualsFor(scene: SceneDoc, modality: VisualModality, pages?: PageIntervals) {
  const anchors = (scene.frontmatter.anchors ?? []).filter(
    (anchor, index) => visualAnchor(anchor, modality) && !isTamperedMediaAnchor(scene, index),
  );
  return pages?.length && isPageScopedVisualScene(scene, modality)
    ? anchors.filter((anchor) => anchorMatchesPages(anchor, pages))
    : anchors;
}

export function sceneSatisfiesModality(
  scene: SceneDoc,
  modality: RouteModality,
  pages?: PageIntervals,
): boolean {
  const anchors = scene.frontmatter.anchors ?? [];
  switch (modality) {
    case "figure":
    case "table": {
      if (visualsFor(scene, modality, pages).length) return true;
      if (pages?.length && isPageScopedVisualScene(scene, modality)) return false;
      if (
        scene.tamperedMediaAnchorIndices?.some((index) => {
          const anchor = anchors[index]!;
          return visualAnchor(anchor, modality) && anchorMatchesPages(anchor, pages ?? []);
        })
      )
        return false;
      const matches = modality === "figure" ? hasMarkdownImage : hasProseMarkdownTable;
      return matches(scene.content) || scene.details.some((d) => matches(d.content));
    }
    case "section":
    case "code":
      return (
        (modality === "code" && scene.frontmatter.repositories.length > 0) ||
        anchors.some((a) => anchorSatisfiesModality(a, modality))
      );
  }
}

export function anchorSatisfiesModality(a: Anchor, modality: "section" | "code"): boolean {
  if (modality === "section")
    return (
      a.kind === "section" ||
      a.kind === "document" ||
      a.pageRange !== undefined ||
      Boolean(a.sectionTitle)
    );
  return (
    Boolean(a.repo) ||
    a.kind === "interface" ||
    a.kind === "class" ||
    a.kind === "function" ||
    a.kind === "config"
  );
}

export function detectRequiredModalities(
  texts: readonly string[],
  explicitModalities?: ReadonlyArray<RouteModality>,
): RouteModality[] {
  const ordered: RouteModality[] = [];
  const add = (m: RouteModality): void => {
    if (!ordered.includes(m)) {
      ordered.push(m);
    }
  };

  for (const m of explicitModalities ?? []) {
    add(m);
  }

  for (const text of texts) {
    if (!text) {
      continue;
    }
    if (
      FIGURE_MODALITY_EN_REGEX.test(text) ||
      FIGURE_MODALITY_CJK_REGEX.test(text) ||
      ORIGINAL_VISUAL_CJK_REGEX.test(text) ||
      ORIGINAL_FIGURE_EN_REGEX.test(text)
    ) {
      add("figure");
    }
    if (TABLE_MODALITY_EN_REGEX.test(text) || TABLE_MODALITY_CJK_REGEX.test(text)) {
      add("table");
    }
  }

  return ordered;
}
