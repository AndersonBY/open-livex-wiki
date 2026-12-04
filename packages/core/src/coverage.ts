import { ambiguousVisualCandidates } from "./coverage/ambiguity.js";
import { escapeRegExp } from "./utils/regexp.js";
import { discoverScenes, inspectSceneCoverageData } from "./discover.js";
import {
  aligns,
  anchorMatches,
  matchesTarget,
  sourceIdentity,
  extractResolvedTargets,
  type SectionScope,
  type ResolvedCoverageTarget,
} from "./coverage/targets.js";
import { resolveTargetVisualQueries, visualSentences } from "./coverage/subqueries.js";
import {
  extractQueriedPages,
  isRenderedPageAnchor,
  isHybridPageAnchor,
  hybridPageNeedsPixelInspection,
  matchesRenderedPage,
  matchesScanPage,
} from "./coverage/pages.js";
import { buildEvidenceHandles } from "./coverage/handles.js";
import {
  identifies,
  prepareVisualQuery,
  anchorSatisfiesVisualQuery,
  missingVisualRequirements,
  visualAnchor,
  type VisualQuery,
} from "./coverage/visuals.js";
import type {
  Anchor,
  LoadedWiki,
  RouteCoverageOptions,
  RouteCoverageResult,
  RouteModality,
  SceneDoc,
} from "./types.js";

const FIGURE_MODALITY_EN_REGEX =
  /\b(?:figures?|fig\.?|charts?|graphs?|plots?|scatter(?:\s+plots?)?|histograms?|diagrams?)\b/i;
const PIXEL_INSPECTION_EN_REGEX =
  /\b(?:inspect|verify|check|examine|read)\s+(?:against\s+)?(?:the\s+)?(?:original|raw)\s+(?:[a-z0-9_-]+\s+){0,2}(?:images?|figures?|fig\.?|charts?|graphs?|plots?|scatter(?:\s+plots?)?|histograms?|diagrams?|photos?|scans?|pixels?)\b|\bread\s+(?:the\s+)?raw\s+(?:images?|pixels?)\b|\bwhat\b[^.!?\n]{0,80}\bin\s+(?:the\s+)?(?:original|raw)\s+(?:[a-z0-9_-]+\s+){0,2}(?:images?|figures?|fig\.?|charts?|graphs?|plots?|scatter(?:\s+plots?)?|histograms?|diagrams?|photos?|scans?)\b/i;
const ORIGINAL_FIGURE_EN_REGEX =
  /\b(?:original|raw)\s+(?:[a-z0-9_-]+\s+){0,2}(?:images?|figures?|fig\.?|charts?|graphs?|plots?|scatter(?:\s+plots?)?|histograms?|diagrams?|photos?|scans?)\b/i;
const ORIGINAL_VISUAL_CJK_REGEX =
  /(?:原图|原始(?:图[像片表]?|散点图|走势图|柱状图|条形图|折线图)|本页原图)/;
const PIXEL_INSPECTION_CJK_REGEX =
  /(?:检查|核对|查看|实读|读取|查)\s*(?:本页)?(?:原图|原始(?:图[像片表]?|散点图|走势图|柱状图|条形图|折线图)|像素)/;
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
  let requiresLivePixelInspection = queryTexts.some(
    (text) => PIXEL_INSPECTION_EN_REGEX.test(text) || PIXEL_INSPECTION_CJK_REGEX.test(text),
  );

  const requiredModalities = detectRequiredModalities(queryTexts, options.requireModality);
  const needsVisual = requiredModalities.includes("figure") || requiredModalities.includes("table");
  const resolvedTargets = extractResolvedTargets(wiki, queryTexts, options.targets, needsVisual);
  const visualQuery = prepareVisualQuery(
    resolvedTargets.length > 1 && needsVisual ? visualSentences(queryTexts) : queryTexts,
    resolvedTargets.map((target) => target.label),
  );

  for (const spec of visualQuery.names)
    if (!requiredModalities.includes(spec.kind)) requiredModalities.push(spec.kind);

  const targetVisualQueries = resolveTargetVisualQueries(
    options,
    resolvedTargets,
    visualQuery,
    requiredModalities,
  );
  const queryForTarget = (target?: ResolvedCoverageTarget, source?: ResolvedCoverageTarget) =>
    (target && targetVisualQueries.get(target)) ??
    (source && targetVisualQueries.get(source)) ??
    visualQuery;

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

  const discoveryBase = {
    ...(options.domainId ? { domainId: options.domainId } : {}),
    query: options.query,
    ...(discoverySubQueries.length > 0 ? { queries: discoverySubQueries } : {}),
    expandRelations: options.expandRelations,
  };
  const matchedScenes = discoverScenes(wiki, { ...discoveryBase, limit: effectiveTopK });

  function targetMatch(scene: SceneDoc, target: ResolvedCoverageTarget) {
    if (matchesTarget(sourceIdentity(scene), target)) return "source";
    const data = inspectSceneCoverageData(wiki, scene.id)!;
    if (matchesTarget(data.allTextLower, target, data.designators)) return "text";
  }

  const coveredTargets: string[] = [];
  const missingTargets: string[] = [];
  const coveringSceneIds = new Set<string>();
  const covering = new Map<ResolvedCoverageTarget, SceneDoc[]>();
  const scopes = new Map<string, SectionScope[]>();
  const targetsWithOnlyUnverifiedScenes: string[] = [];

  for (const target of resolvedTargets) {
    const matchingDocs: SceneDoc[] = [];
    const locatedDocs: SceneDoc[] = [];
    const sectionMatches = new Map<string, Anchor[]>();
    let matchedSource = false;
    for (const item of matchedScenes) {
      const scene = wiki.scenes.get(item.id)!;
      const meta = scene.frontmatter;
      const anchors = meta.anchors ?? [];
      const match = targetMatch(scene, target);
      if (!match) continue;
      const sourceMatch = match === "source";
      if (sourceMatch) matchedSource = true;
      const sections = sourceMatch
        ? []
        : anchors.filter(
            (anchor) =>
              (anchor.kind === "section" || (anchor.sectionTitle && anchor.pageRange)) &&
              anchorMatches(anchor, target),
          );
      // A multi-edition collection can identify the requested edition in a section.
      // A body citation alone cannot establish which edition supplied an illustration.
      if (needsVisual && target.sourceYear && !sourceMatch && !sections.length) continue;
      matchingDocs.push(scene);
      if (sections.length) sectionMatches.set(scene.id, sections);
      if (sourceMatch || sections.length) locatedDocs.push(scene);
    }
    // A source mentioned in another scene's section is still a source target.
    if (!matchedSource) {
      for (const [sceneId, sections] of sectionMatches) {
        const existing = scopes.get(sceneId) ?? [];
        existing.push({ target, sections });
        scopes.set(sceneId, existing);
      }
    }
    const evidenceDocs = locatedDocs.length ? locatedDocs : matchingDocs;
    covering.set(target, evidenceDocs);
    if (evidenceDocs.length > 0) {
      coveredTargets.push(target.label);
      for (const scene of evidenceDocs) {
        coveringSceneIds.add(scene.id);
      }
      const hasTrustedScene = evidenceDocs.some(
        (scene) =>
          (scene.frontmatter.confidence === undefined ||
            scene.frontmatter.confidence >= minConfidence) &&
          !scene.hasPendingConfirmations,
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
  const covered = resolvedTargets.filter((target) => covering.get(target)?.length);
  const scoped = new Set([...scopes.values()].flatMap((list) => list.map((s) => s.target)));
  const scopeTargets = covered.filter((target) => scoped.has(target));
  const sourceTargets = covered.filter((target) => !scoped.has(target));

  for (const mod of requiredModalities) {
    let satisfied: boolean;
    if (mod === "figure" || mod === "table") {
      const gaps: string[] = [];
      const visualsFor = (scene: SceneDoc) =>
        (scene.frontmatter.anchors ?? []).filter((anchor) => visualAnchor(anchor, mod));
      const evaluateVisuals = (
        label: string,
        visuals: Anchor[],
        aligned: Anchor[],
        vq: VisualQuery,
      ) => {
        const missing = missingVisualRequirements(vq, mod, visuals, aligned);
        return { ok: !missing.length, gaps: missing.map((reason) => `${label} (${reason})`) };
      };
      const sceneQualifiesUnscoped = (scene: SceneDoc, vq: VisualQuery) => {
        if (!sceneSatisfiesModality(scene, mod)) return { ok: false, gaps: [scene.id] };
        if (!vq.hasVisualIntent) return { ok: true, gaps: [] };
        const visuals = visualsFor(scene);
        if (!visuals.length) return { ok: false, gaps: [scene.id] };
        return evaluateVisuals(scene.id, visuals, visuals, vq);
      };
      const sceneQualifiesForScope = (
        scene: SceneDoc,
        target: ResolvedCoverageTarget,
        vq: VisualQuery,
      ) => {
        const label = `${scene.id}: ${target.label}`;
        const scope = scopes.get(scene.id)?.find((s) => s.target === target);
        if (!scope) return { ok: false, gaps: [label] };
        const visuals = visualsFor(scene);
        const aligned = visuals.filter((anchor) => aligns(anchor, scope));
        if (!aligned.length) return { ok: false, gaps: [label] };
        return evaluateVisuals(label, visuals, aligned, vq);
      };
      const requireWitness = (
        scenes: SceneDoc[],
        target?: ResolvedCoverageTarget,
        source?: ResolvedCoverageTarget,
      ) => {
        const vq = queryForTarget(target, source);
        let bestRank = -1;
        let bestGaps = source ? [source.label] : [];
        for (const scene of scenes) {
          const result = target
            ? sceneQualifiesForScope(scene, target, vq)
            : sceneQualifiesUnscoped(scene, vq);
          if (result.ok) return;
          const visuals = visualsFor(scene);
          const hasTitle = vq.names.some(
            (name) => name.kind === mod && visuals.some((anchor) => identifies(anchor, name)),
          );
          const hasScope = target && scopes.get(scene.id)?.some((s) => s.target === target);
          const rank = (hasScope ? 4 : 0) + (hasTitle ? 2 : 0) + (visuals.length ? 1 : 0);
          if (rank > bestRank && (scenes.length === 1 || target || !source || hasTitle)) {
            bestRank = rank;
            bestGaps = result.gaps;
          }
        }
        gaps.push(...bestGaps);
      };

      if (sourceTargets.length) {
        for (const source of sourceTargets) {
          const scenes = covering.get(source)!;
          if (scopeTargets.length) {
            for (const target of scopeTargets) requireWitness(scenes, target, source);
          } else requireWitness(scenes, undefined, source);
        }
      } else if (scopeTargets.length) {
        for (const target of scopeTargets) requireWitness(covering.get(target)!, target);
      } else if (!resolvedTargets.length) {
        requireWitness(modalityCandidateScenes);
      } else {
        gaps.push(...missingTargets);
      }
      satisfied = modalityCandidateScenes.length > 0 && gaps.length === 0;
      if (gaps.length) {
        modalityReasons.push(`Missing ${mod} evidence for ${gaps.join(", ")}`);
      }
    } else satisfied = modalityCandidateScenes.some((s) => sceneSatisfiesModality(s, mod));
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

  const queriedPages = extractQueriedPages(
    queryTexts,
    modalityCandidateScenes.flatMap((scene) =>
      (scene.frontmatter.anchors ?? []).flatMap((a) =>
        isRenderedPageAnchor(a) && a.pageRange ? [a.pageRange] : [],
      ),
    ),
  );
  const triggered = new Set<Anchor>();
  const reasons: string[] = [...modalityReasons];
  for (const scene of modalityCandidateScenes) {
    for (const anchor of scene.frontmatter.anchors ?? []) {
      if (
        matchesScanPage(anchor, queriedPages) ||
        (isHybridPageAnchor(anchor) &&
          matchesRenderedPage(anchor, queriedPages) &&
          hybridPageNeedsPixelInspection(scene, anchor, queryTexts))
      ) {
        requiresLivePixelInspection = true;
        triggered.add(anchor);
      }
    }
    if (
      scene.hasPendingConfirmations &&
      scene.pendingItems.some((item) =>
        /(?:scanned(?: or image-only)?|image-only) PDF\b|media (?:SHA-256|checksum) mismatch/i.test(
          item,
        ),
      )
    )
      requiresLivePixelInspection = true;
    if (requiredModalities.includes("figure")) {
      const figures = (scene.frontmatter.anchors ?? []).filter(
        (anchor) => anchor.kind === "figure",
      );
      const sceneScopes = scopes.get(scene.id);
      for (const anchor of figures) {
        if (
          anchor.caption ||
          (queriedPages.size && isRenderedPageAnchor(anchor) && !triggered.has(anchor))
        )
          continue;
        const legacyBookmark =
          !anchor.mediaPath &&
          !anchor.mediaSha256 &&
          anchor.pageRange &&
          anchor.sectionTitle &&
          !scene.frontmatter.sources?.some((ref) => ref.ingestDigest);
        if (legacyBookmark) continue;
        const targets = sceneScopes
          ?.filter((scope) => aligns(anchor, scope))
          .map((scope) => scope.target);
        if (
          (targets ?? [undefined]).some(
            (target) =>
              anchorSatisfiesVisualQuery(anchor, "figure", queryForTarget(target), figures).ok,
          )
        )
          requiresLivePixelInspection = true;
      }
    }
  }
  const continuationHits = coveringSceneIds.size
    ? matchedScenes.filter((item) => coveringSceneIds.has(item.id))
    : !resolvedTargets.length
      ? matchedScenes.slice(0, 1)
      : [];
  for (const item of continuationHits) {
    const scene = wiki.scenes.get(item.id)!;
    // Evidence from another search hit cannot certify rows omitted from the requested source.
    if (
      scene.hasPendingConfirmations &&
      scene.frontmatter.sources?.some((source) => /\.(csv|tsv)$/i.test(source.path ?? "")) &&
      !scene.details.some((detail) => detail.name === "rows")
    )
      reasons.push(`Row index unavailable for ${scene.id}: inspect the original tabular source.`);
    if (item.missingContinuationSceneIds?.length)
      reasons.push(
        `Incomplete multi-page continuation for ${item.id}: missing segment(s) ${item.missingContinuationSceneIds.join(", ")}`,
      );
  }
  if (requiresLivePixelInspection)
    reasons.push(
      "Live pixel inspection required: verify the original visual source before answering.",
    );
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

  const sourcesByScene = new Map<string, ResolvedCoverageTarget[]>();
  for (const source of sourceTargets)
    for (const scene of covering.get(source)!) {
      const list = sourcesByScene.get(scene.id) ?? [];
      list.push(source);
      sourcesByScene.set(scene.id, list);
    }

  const request = options.queries?.length ? options.queries.join("\n") : options.query;
  const lower = request.toLowerCase();
  const targetOrderMap = new Map(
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
  const handlesFor = (
    scenes: typeof matchedScenes,
    owners: Map<ResolvedCoverageTarget, SceneDoc[]>,
  ) =>
    buildEvidenceHandles(
      wiki,
      scenes,
      scopes,
      requiredModalities,
      visualQuery,
      new Set(
        (sourceTargets.length ? sourceTargets : [...owners.keys()]).flatMap((t) =>
          owners.get(t)!.map((s) => s.id),
        ),
      ),
      targetVisualQueries,
      sourcesByScene,
      queriedPages,
      requiresLivePixelInspection,
      targetOrderMap,
      triggered,
    );

  const evidenceHandles = handlesFor(matchedScenes, covering);
  let ambiguousVisualSceneIds: string[] | undefined;
  if (requiresLivePixelInspection || requiredModalities.includes("figure")) {
    const discoveredScenes =
      effectiveTopK < 6 ? discoverScenes(wiki, { ...discoveryBase, limit: 6 }) : matchedScenes;
    const extra = discoveredScenes.slice(matchedScenes.length).map((s) => wiki.scenes.get(s.id)!);
    let probeCovering = covering,
      probeHandles = evidenceHandles;
    if (extra.length) {
      probeCovering = new Map();
      for (const [target, owners] of covering)
        probeCovering.set(target, [...owners, ...extra.filter((s) => targetMatch(s, target))]);
      probeHandles = handlesFor(discoveredScenes, probeCovering);
    }
    ambiguousVisualSceneIds = ambiguousVisualCandidates(
      wiki,
      queryTexts,
      discoveredScenes,
      probeHandles,
      probeCovering.values(),
    );
  }
  if (ambiguousVisualSceneIds)
    reasons.push(
      "Ambiguous visual candidates (" +
        ambiguousVisualSceneIds.join(", ") +
        "): query terms do not distinguish the top visual scene. Compare the returned scene titles before selecting an image.",
    );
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

  return {
    decision,
    ...(ambiguousVisualSceneIds ? { ambiguousVisualSceneIds } : {}),
    ...(requiresLivePixelInspection ? { requiresLivePixelInspection: true } : {}),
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
