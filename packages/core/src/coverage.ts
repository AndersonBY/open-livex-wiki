import {
  discoverScenes,
  extractDesignatorMentions,
  extractDesignatorTokens,
  inspectSceneCoverageData,
} from "./discover.js";
import type {
  Anchor,
  EvidenceHandleItem,
  LoadedWiki,
  RouteCoverageOptions,
  RouteCoverageResult,
  RouteModality,
  SceneDiscoveryItem,
  SceneDoc,
} from "./types.js";

const FIGURE_MODALITY_EN_REGEX = /\b(?:figures?|charts?|bar\s+charts?|program\s+performance)\b/i;
const FIGURE_MODALITY_CJK_REGEX = /(?:原图|图题|配图|条形图|柱状图|折线图)/;

const TABLE_MODALITY_EN_REGEX = /\btables?\b/i;
const TABLE_MODALITY_CJK_REGEX = /数据表/;

const IMAGE_FILE_EXT_REGEX = /\.(?:png|jpg|jpeg|webp|svg|gif)$/i;
const MARKDOWN_IMAGE_REGEX = /!\[[^\]]*\]\([^)\s]+(?:\s+"[^"]*")?\)/;

const PENDING_HEADING_REGEX =
  /^ {0,3}#{1,6}\s+(?:4\s*[.、:：)\]]\s*)?(?:待确认项|Pending Confirmations)(?:$|\s|[:：(/（-])/i;
const ANY_HEADING_REGEX = /^ {0,3}#{1,6}\s+\S/;
const GFM_TABLE_SEP_REGEX = /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/;

interface ResolvedCoverageTarget {
  label: string;
  key: string;
  designatorVariants: string[];
  normalizedTerms: string[];
}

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

function sceneSatisfiesModality(scene: SceneDoc, modality: RouteModality): boolean {
  const anchors = scene.frontmatter.anchors ?? [];
  switch (modality) {
    case "figure": {
      if (
        anchors.some(
          (a) =>
            a.kind === "figure" ||
            IMAGE_FILE_EXT_REGEX.test(a.file) ||
            Boolean(a.handle && /^FIG(?:[-_]|$)/i.test(a.handle)),
        )
      ) {
        return true;
      }
      if (
        hasMarkdownImage(scene.content) ||
        scene.details.some((d) => hasMarkdownImage(d.content))
      ) {
        return true;
      }
      return false;
    }
    case "table": {
      if (anchors.some((a) => a.kind === "table" || a.kind === "dataset")) {
        return true;
      }
      if (
        hasProseMarkdownTable(scene.content) ||
        scene.details.some((d) => hasProseMarkdownTable(d.content))
      ) {
        return true;
      }
      return false;
    }
    case "section": {
      return anchors.some(
        (a) =>
          a.kind === "section" ||
          a.kind === "document" ||
          a.pageRange !== undefined ||
          Boolean(a.sectionTitle),
      );
    }
    case "code": {
      return (
        scene.frontmatter.repositories.length > 0 ||
        anchors.some(
          (a) =>
            Boolean(a.repo) ||
            a.kind === "interface" ||
            a.kind === "class" ||
            a.kind === "function" ||
            a.kind === "config",
        )
      );
    }
  }
}

function detectRequiredModalities(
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
    if (FIGURE_MODALITY_EN_REGEX.test(text) || FIGURE_MODALITY_CJK_REGEX.test(text)) {
      add("figure");
    }
    if (TABLE_MODALITY_EN_REGEX.test(text) || TABLE_MODALITY_CJK_REGEX.test(text)) {
      add("table");
    }
  }

  return ordered;
}

function extractResolvedTargets(
  texts: readonly string[],
  explicitTargets?: readonly string[],
): ResolvedCoverageTarget[] {
  const targets: ResolvedCoverageTarget[] = [];
  const seenVariantKeys = new Set<string>();

  function registerTarget(
    label: string,
    designatorVariants: string[],
    normalizedTerms: string[],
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

    targets.push({
      label: trimmedLabel,
      key: primaryKey,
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
    registerTarget(trimmed, desigs, terms);
  }

  // 2. Auto-extracted designators from query + queries
  for (const text of texts) {
    if (!text) {
      continue;
    }
    for (const mention of extractDesignatorMentions(text)) {
      const lower = mention.raw.toLowerCase();
      registerTarget(mention.raw, mention.variants, [lower]);
    }
  }

  return targets;
}

function doesSceneCoverTarget(
  wiki: LoadedWiki,
  sceneId: string,
  target: ResolvedCoverageTarget,
): boolean {
  const cov = inspectSceneCoverageData(wiki, sceneId);
  if (!cov) {
    return false;
  }
  for (const d of target.designatorVariants) {
    if (cov.designators.has(d)) {
      return true;
    }
  }
  for (const term of target.normalizedTerms) {
    if (term.length >= 2 && cov.allTextLower.includes(term)) {
      return true;
    }
  }
  return false;
}

function buildEvidenceHandles(
  wiki: LoadedWiki,
  matchedScenes: readonly SceneDiscoveryItem[],
): EvidenceHandleItem[] {
  const items: EvidenceHandleItem[] = [];
  const usedHandles = new Set<string>();
  const seenSceneAnchorKeys = new Set<string>();

  let figSeq = 1;
  let secSeq = 1;
  let ancSeq = 1;

  function allocateHandle(anchor: Anchor): string {
    if (anchor.handle && !usedHandles.has(anchor.handle)) {
      usedHandles.add(anchor.handle);
      return anchor.handle;
    }

    if (anchor.kind === "figure" || IMAGE_FILE_EXT_REGEX.test(anchor.file)) {
      while (usedHandles.has(`FIG-${figSeq}`)) {
        figSeq += 1;
      }
      const h = `FIG-${figSeq}`;
      figSeq += 1;
      usedHandles.add(h);
      return h;
    }

    if (
      anchor.kind === "section" ||
      anchor.kind === "document" ||
      anchor.pageRange !== undefined ||
      anchor.sectionTitle
    ) {
      while (usedHandles.has(`SEC-${secSeq}`)) {
        secSeq += 1;
      }
      const h = `SEC-${secSeq}`;
      secSeq += 1;
      usedHandles.add(h);
      return h;
    }

    while (usedHandles.has(`ANC-${ancSeq}`)) {
      ancSeq += 1;
    }
    const h = `ANC-${ancSeq}`;
    ancSeq += 1;
    usedHandles.add(h);
    return h;
  }

  for (const item of matchedScenes) {
    const scene = wiki.scenes.get(item.id);
    if (!scene) {
      continue;
    }
    const allAnchors = scene.frontmatter.anchors ?? [];
    if (allAnchors.length === 0) {
      continue;
    }

    // Prioritize query-pinpointed anchors first, followed by remaining anchors on the matched scene
    const matchedLabels = new Set(
      (item.matchedAnchors ?? []).map((a) => a.file + (a.assetId ?? "")),
    );
    const orderedAnchors = [
      ...allAnchors.filter((a) => matchedLabels.has(a.file + (a.assetId ?? ""))),
      ...allAnchors.filter((a) => !matchedLabels.has(a.file + (a.assetId ?? ""))),
    ];

    for (const anchor of orderedAnchors) {
      const dedupeKey = [
        scene.id,
        anchor.repo ?? "",
        anchor.source ?? "",
        anchor.file,
        anchor.symbol ?? "",
        anchor.assetId ?? "",
        anchor.sectionTitle ?? "",
        anchor.pageRange ? `${anchor.pageRange[0]}-${anchor.pageRange[1]}` : "",
      ].join("|");
      if (seenSceneAnchorKeys.has(dedupeKey)) {
        continue;
      }
      seenSceneAnchorKeys.add(dedupeKey);

      const handle = allocateHandle(anchor);
      items.push({
        handle,
        sceneId: scene.id,
        ...(anchor.kind ? { kind: anchor.kind } : {}),
        ...(anchor.repo ? { repo: anchor.repo } : {}),
        ...(anchor.source ? { source: anchor.source } : {}),
        file: anchor.file,
        ...(anchor.pageRange
          ? { pageRange: [anchor.pageRange[0], anchor.pageRange[1]] as [number, number] }
          : {}),
        ...(anchor.sectionTitle ? { sectionTitle: anchor.sectionTitle } : {}),
        ...(anchor.assetId ? { assetId: anchor.assetId } : {}),
        ...(anchor.scopeNote ? { scopeNote: anchor.scopeNote } : {}),
      });
    }
  }

  return items;
}

/**
 * Deterministic Tier-0 Route Coverage & Escalation Gate (`fast_path` vs `escalate_to_agent`).
 * Evaluates entity/report designator completeness, required evidence modalities (`figure`, `table`, `section`, `code`),
 * scene confidence thresholds, and unresolved `Pending Confirmations` before answering.
 */
export function evaluateRouteCoverage(
  wiki: LoadedWiki,
  options: RouteCoverageOptions,
): RouteCoverageResult {
  const minConfidence = options.minConfidence ?? 0.7;
  const queryTexts = [options.query, ...(options.queries ?? [])];

  const resolvedTargets = extractResolvedTargets(queryTexts, options.targets);
  const requiredModalities = detectRequiredModalities(queryTexts, options.requireModality);

  const defaultTopK = Math.max(8, resolvedTargets.length * 2);
  const effectiveTopK = options.topK !== undefined && options.topK > 0 ? options.topK : defaultTopK;

  // Build sub-queries so multi-target queries never suffer single-query top-K cannibalization
  const discoverySubQueries: string[] = [];
  if (options.queries && options.queries.length > 0) {
    discoverySubQueries.push(...options.queries);
  } else if (resolvedTargets.length >= 2) {
    for (const t of resolvedTargets) {
      discoverySubQueries.push(t.label);
    }
  } else if (
    resolvedTargets.length === 1 &&
    options.targets &&
    options.targets.length > 0 &&
    !options.query.toLowerCase().includes(resolvedTargets[0]!.label.toLowerCase())
  ) {
    discoverySubQueries.push(resolvedTargets[0]!.label);
  }

  const matchedScenes = discoverScenes(wiki, {
    ...(options.domainId ? { domainId: options.domainId } : {}),
    query: options.query,
    ...(discoverySubQueries.length > 0 ? { queries: discoverySubQueries } : {}),
    limit: effectiveTopK,
  });

  const coveredTargets: string[] = [];
  const missingTargets: string[] = [];
  const coveringSceneIds = new Set<string>();
  const targetsWithOnlyUnverifiedScenes: string[] = [];

  for (const target of resolvedTargets) {
    const matchingForTarget = matchedScenes.filter((item) =>
      doesSceneCoverTarget(wiki, item.id, target),
    );
    if (matchingForTarget.length > 0) {
      coveredTargets.push(target.label);
      for (const m of matchingForTarget) {
        coveringSceneIds.add(m.id);
      }
      const hasTrustedScene = matchingForTarget.some(
        (m) =>
          (m.confidence === undefined || m.confidence >= minConfidence) &&
          !m.hasPendingConfirmations,
      );
      if (!hasTrustedScene) {
        targetsWithOnlyUnverifiedScenes.push(target.label);
      }
    } else {
      missingTargets.push(target.label);
    }
  }

  const coverageRatio =
    resolvedTargets.length === 0
      ? matchedScenes.length > 0
        ? 1
        : 0
      : Number((coveredTargets.length / resolvedTargets.length).toFixed(4));

  // Evaluate modalities across target-covering scenes when targets matched, otherwise across all matchedScenes
  const modalityCandidateScenes: SceneDoc[] = [];
  for (const item of matchedScenes) {
    if (coveringSceneIds.size > 0 && !coveringSceneIds.has(item.id)) {
      continue;
    }
    const scene = wiki.scenes.get(item.id);
    if (scene) {
      modalityCandidateScenes.push(scene);
    }
  }

  const satisfiedModalities: string[] = [];
  const missingModalities: string[] = [];
  for (const mod of requiredModalities) {
    if (modalityCandidateScenes.some((s) => sceneSatisfiesModality(s, mod))) {
      satisfiedModalities.push(mod);
    } else {
      missingModalities.push(mod);
    }
  }

  const lowConfidenceScenes: string[] = [];
  const pendingConfirmationScenes: string[] = [];
  let trustedHitCount = 0;

  for (const item of matchedScenes) {
    const isLowConf = item.confidence !== undefined && item.confidence < minConfidence;
    if (isLowConf) {
      lowConfidenceScenes.push(item.id);
    }
    if (item.hasPendingConfirmations) {
      pendingConfirmationScenes.push(item.id);
    }
    if (!isLowConf && !item.hasPendingConfirmations) {
      trustedHitCount += 1;
    }
  }

  const reasons: string[] = [];
  if (matchedScenes.length === 0) {
    reasons.push("Zero wiki scenes matched the query");
  }
  if (missingTargets.length > 0) {
    reasons.push(
      `Missing wiki coverage for ${missingTargets.length} target(s): ${missingTargets.join(", ")}`,
    );
  }
  if (missingModalities.length > 0) {
    reasons.push(
      `Missing required evidence modality in matched scenes: ${missingModalities.join(", ")}`,
    );
  }
  if (matchedScenes.length > 0 && trustedHitCount === 0) {
    if (lowConfidenceScenes.length > 0) {
      reasons.push(
        `All matched scenes have confidence below minConfidence (${minConfidence}): ${lowConfidenceScenes.join(", ")}`,
      );
    }
    if (pendingConfirmationScenes.length > 0) {
      reasons.push(
        `All matched scenes contain active unresolved Pending Confirmations: ${pendingConfirmationScenes.join(", ")}`,
      );
    }
  } else if (targetsWithOnlyUnverifiedScenes.length > 0) {
    reasons.push(
      `Covered target(s) rely solely on low-confidence or pending-confirmation scenes: ${targetsWithOnlyUnverifiedScenes.join(", ")}`,
    );
  }

  const decision = reasons.length > 0 ? "escalate_to_agent" : "fast_path";
  if (decision === "fast_path") {
    reasons.push(
      `Fast-path verified: ${matchedScenes.length} scene(s) matched${
        resolvedTargets.length > 0
          ? `, ${coveredTargets.length}/${resolvedTargets.length} target(s) covered`
          : ""
      }${
        requiredModalities.length > 0
          ? `, modalities satisfied (${satisfiedModalities.join(", ")})`
          : ""
      }`,
    );
  }

  const evidenceHandles = buildEvidenceHandles(wiki, matchedScenes);

  return {
    decision,
    reasons,
    coveredTargets,
    missingTargets,
    coverageRatio,
    requiredModalities,
    satisfiedModalities,
    missingModalities,
    lowConfidenceScenes,
    pendingConfirmationScenes,
    matchedScenes,
    evidenceHandles,
  };
}
