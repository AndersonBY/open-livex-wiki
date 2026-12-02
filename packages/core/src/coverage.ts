import {
  discoverScenes,
  extractDesignatorMentions,
  extractDesignatorTokens,
  formatAnchorSummaryLabel,
  inspectSceneCoverageData,
  sourceYearMentions,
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
  literalDesignator?: RegExp;
  sourceYear?: { prefix: RegExp; year: RegExp; short: string };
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

function visualAnchor(anchor: Anchor, modality: "figure" | "table"): boolean {
  return modality === "table"
    ? anchor.kind === "table" || anchor.kind === "dataset"
    : anchor.kind === "figure" ||
        IMAGE_FILE_EXT_REGEX.test(anchor.file) ||
        /^FIG(?:[-_]|$)/i.test(anchor.handle ?? "");
}

function sceneSatisfiesModality(scene: SceneDoc, modality: RouteModality): boolean {
  const anchors = scene.frontmatter.anchors ?? [];
  switch (modality) {
    case "figure": {
      if (anchors.some((anchor) => visualAnchor(anchor, modality))) {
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
      if (anchors.some((anchor) => visualAnchor(anchor, modality))) {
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
  wiki: LoadedWiki,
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
      ...(designatorVariants.length
        ? {
            literalDesignator: new RegExp(
              `(?<![a-z0-9])(?:${normalizedTerms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![a-z0-9])`,
              "i",
            ),
          }
        : {}),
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

  const modelPrefixes = new Set(
    targets
      .filter((t) => t.designatorVariants.length && /^[a-z]+[- ]\d+[a-z]?$/i.test(t.label))
      .map((t) => /^[a-z]+/i.exec(t.label)?.[0]?.toLowerCase()),
  );
  for (const text of texts) {
    for (const match of sourceYearMentions(text)) {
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

function matchesTarget(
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
  const keys = designators ?? new Set(extractDesignatorTokens(text));
  return target.designatorVariants.some((key) => keys.has(key));
}

function sourceIdentity(scene: SceneDoc): string {
  const meta = scene.frontmatter;
  return [
    scene.id,
    scene.sceneId,
    meta.title,
    ...meta.repositories.flatMap((repo) => [repo.repo, repo.gitUrl]),
    ...(meta.sources ?? []).flatMap((source) => [source.source, source.path]),
    ...new Set(
      meta.anchors
        ?.filter((anchor) => anchor.kind === "document" || /\.(pdf|docx?)$/i.test(anchor.file))
        .map((anchor) => anchor.file),
    ),
  ].join("\n");
}

function anchorMatches(anchor: Anchor, target: ResolvedCoverageTarget): boolean {
  return matchesTarget([anchor.sectionTitle, anchor.scopeNote, anchor.symbol].join("\n"), target);
}

interface SectionScope {
  target: ResolvedCoverageTarget;
  sections: Anchor[];
}

function aligns(anchor: Anchor, scope: SectionScope): boolean {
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

function buildEvidenceHandles(
  wiki: LoadedWiki,
  matchedScenes: readonly SceneDiscoveryItem[],
  scopes: Map<string, SectionScope[]>,
  required: RouteModality[],
): EvidenceHandleItem[] {
  const items: EvidenceHandleItem[][] = [[], [], [], []];
  const visuals = (["figure", "table"] as const).filter((mod) => required.includes(mod));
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
    const matchedLabels = new Set(item.matchedAnchors?.map((anchor) => anchor.label));
    const represented = new Set<SectionScope>();

    for (const anchor of allAnchors) {
      const dedupeKey = [
        scene.id,
        anchor.repo ?? "",
        anchor.source ?? "",
        anchor.file,
        anchor.kind ?? "",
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
      const scope = scopes.get(scene.id)?.find((scope) => aligns(anchor, scope));
      let priority = matchedLabels.has(formatAnchorSummaryLabel(anchor)) || scope ? 2 : 3;
      if (
        scope &&
        (visuals.length
          ? visuals.some((mod) => visualAnchor(anchor, mod))
          : visualAnchor(anchor, "figure") || visualAnchor(anchor, "table"))
      ) {
        priority = represented.has(scope) ? 1 : 0;
        represented.add(scope);
      }
      items[priority]!.push({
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

  return items.flat();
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

  const resolvedTargets = extractResolvedTargets(wiki, queryTexts, options.targets);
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
  const sourceScenes = new Set<SceneDoc>();
  const covering = new Map<ResolvedCoverageTarget, SceneDoc[]>();
  const scopes = new Map<string, SectionScope[]>();
  const targetsWithOnlyUnverifiedScenes: string[] = [];

  for (const target of resolvedTargets) {
    const matchingForTarget = matchedScenes.filter((item) => {
      const scene = wiki.scenes.get(item.id)!;
      const meta = scene.frontmatter;
      const anchors = meta.anchors ?? [];
      const sourceMatch = matchesTarget(sourceIdentity(scene), target);
      const data = inspectSceneCoverageData(wiki, item.id)!;
      if (!sourceMatch && !matchesTarget(data.allTextLower, target, data.designators)) return false;
      if (sourceMatch) sourceScenes.add(scene);
      const sections = sourceMatch
        ? []
        : anchors.filter(
            (anchor) =>
              (anchor.kind === "section" || (anchor.sectionTitle && anchor.pageRange)) &&
              anchorMatches(anchor, target),
          );
      if (sections.length) {
        const existing = scopes.get(scene.id) ?? [];
        existing.push({ target, sections });
        scopes.set(scene.id, existing);
      }
      return true;
    });
    covering.set(
      target,
      matchingForTarget.map((item) => wiki.scenes.get(item.id)!),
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
  const modalityReasons: string[] = [];
  for (const mod of requiredModalities) {
    let satisfied = modalityCandidateScenes.some((s) => sceneSatisfiesModality(s, mod));
    if (mod === "figure" || mod === "table") {
      const gaps: string[] = [];
      for (const scene of sourceScenes)
        if (!sceneSatisfiesModality(scene, mod)) gaps.push(scene.id);
      if (!sourceScenes.size)
        for (const [target, scenes] of covering) {
          if (!scenes.some((scene) => sceneSatisfiesModality(scene, mod))) gaps.push(target.label);
        }
      for (const [sceneId, sceneScopes] of scopes) {
        const visuals =
          wiki.scenes
            .get(sceneId)!
            .frontmatter.anchors?.filter((anchor) => visualAnchor(anchor, mod)) ?? [];
        for (const scope of sceneScopes)
          if (!visuals.some((anchor) => aligns(anchor, scope)))
            gaps.push(`${sceneId}: ${scope.target.label}`);
      }
      if (gaps.length) {
        satisfied = false;
        modalityReasons.push(`Missing ${mod} evidence for ${gaps.join(", ")}`);
      }
    }
    if (satisfied) {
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

  const reasons: string[] = [...modalityReasons];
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

  const evidenceHandles = buildEvidenceHandles(wiki, matchedScenes, scopes, requiredModalities);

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
