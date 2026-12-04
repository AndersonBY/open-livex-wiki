import { ambiguousVisualCandidates } from "./coverage/ambiguity.js";
import { escapeRegExp } from "./utils/regexp.js";
import { discoverScenes, inspectSceneCoverageData, sceneItem } from "./discover.js";
import {
  aligns,
  anchorMatches,
  matchesTarget,
  matchesSceneSourceFile,
  matchesAnchorSourceFile,
  sourceIdentity,
  extractResolvedTargets,
  type SectionScope,
  type ResolvedCoverageTarget,
} from "./coverage/targets.js";
import { resolveTargetVisualQueries, visualSentences } from "./coverage/subqueries.js";
import {
  anchorMatchesPages,
  extractQueriedPageSpec,
  formatPageIntervals,
  mergePageSpecs,
  normalizePageIntervals,
  type PageIntervals,
  scenePageCount,
  subtractIntervals,
  type QueriedPageSpec,
  resolveTargetQueriedPages,
  isRenderedPageAnchor,
  isHybridPageAnchor,
  hybridPageNeedsPixelInspection,
  matchesRenderedPage,
  matchesScanPage,
} from "./coverage/pages.js";
import {
  detectRequiredModalities,
  isPageScopedVisualScene,
  requestsPixelInspection,
  sceneSatisfiesModality,
  visualsFor,
} from "./coverage/modalities.js";
import { buildEvidenceHandles } from "./coverage/handles.js";
import {
  identifies,
  prepareVisualQuery,
  anchorSatisfiesVisualQuery,
  missingVisualRequirements,
  type VisualQuery,
} from "./coverage/visuals.js";
import type {
  Anchor,
  LoadedWiki,
  RouteCoverageOptions,
  RouteCoverageResult,
  SceneDoc,
} from "./types.js";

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
  let requiresLivePixelInspection = queryTexts.some(requestsPixelInspection);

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
  const rankedScenes = discoverScenes(wiki, { ...discoveryBase, limit: effectiveTopK });

  const files = resolvedTargets.filter((target) => target.sourceFile);
  const allFiles = files.length > 0 && files.length === resolvedTargets.length;
  const matchesFile = (scene: SceneDoc) =>
    files.some((target) => matchesSceneSourceFile(scene, target));
  const withinFiles = (items: typeof rankedScenes) =>
    allFiles ? items.filter((item) => matchesFile(wiki.scenes.get(item.id)!)) : items;
  const evidenceScenes = withinFiles(rankedScenes).slice();
  if (files.length) {
    const rankedIds = new Set(rankedScenes.map((item) => item.id));
    for (const scene of wiki.scenes.values())
      if (
        (!options.domainId || scene.domainId === options.domainId) &&
        !rankedIds.has(scene.id) &&
        matchesFile(scene)
      )
        evidenceScenes.push(sceneItem(scene));
  }
  const matchedScenes = allFiles
    ? [
        ...evidenceScenes,
        ...rankedScenes.filter((item) => !matchesFile(wiki.scenes.get(item.id)!)),
      ].slice(0, effectiveTopK)
    : rankedScenes;

  function targetMatch(scene: SceneDoc, target: ResolvedCoverageTarget) {
    if (target.sourceFile) return matchesSceneSourceFile(scene, target) ? "source" : undefined;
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
    for (const item of evidenceScenes) {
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

  const modalityCandidateScenes = evidenceScenes
    .filter((item) => !resolvedTargets.length || coveringSceneIds.has(item.id))
    .map((item) => wiki.scenes.get(item.id)!);

  const satisfiedModalities: string[] = [];
  const missingModalities: string[] = [];
  const modalityReasons: string[] = [];
  const covered = resolvedTargets.filter((target) => covering.get(target)?.length);
  const scoped = new Set([...scopes.values()].flatMap((list) => list.map((s) => s.target)));
  const scopeTargets = covered.filter((target) => scoped.has(target));
  const sourceTargets = covered.filter((target) => !scoped.has(target));

  const sourcesByScene = new Map<string, ResolvedCoverageTarget[]>();
  for (const source of sourceTargets)
    for (const scene of covering.get(source)!) {
      const list = sourcesByScene.get(scene.id) ?? [];
      list.push(source);
      sourcesByScene.set(scene.id, list);
    }

  const queriedSpec = extractQueriedPageSpec(queryTexts);
  const targetQueriedPages = resolveTargetQueriedPages(queryTexts, resolvedTargets, queriedSpec);
  const pageSpecForScene = (scene: SceneDoc, source?: ResolvedCoverageTarget): QueriedPageSpec => {
    const explicit = source && targetQueriedPages.get(source);
    if (explicit) return explicit;
    if (targetQueriedPages.size) {
      const specs = (sourcesByScene.get(scene.id) ?? []).flatMap(
        (target) => targetQueriedPages.get(target) ?? [],
      );
      if (specs.length) return mergePageSpecs(specs);
    }
    return queriedSpec;
  };
  const searchPages = (
    scene: SceneDoc,
    spec: QueriedPageSpec,
    source?: ResolvedCoverageTarget,
  ): PageIntervals => {
    if (!spec.allPagesRequired || spec.pages.length) return spec.pages;
    const count = scenePageCount(scene, source);
    return count ? [[1, count]] : spec.requiredPages;
  };
  const pagesForScene = (scene: SceneDoc) =>
    normalizePageIntervals(
      (sourcesByScene.get(scene.id) ?? [undefined]).flatMap((source) =>
        searchPages(scene, pageSpecForScene(scene, source), source),
      ),
    );
  const includesAnchor = (scene: SceneDoc, anchor: Anchor) =>
    !allFiles ||
    files.some(
      (file) =>
        matchesAnchorSourceFile(scene, anchor, file) &&
        (!anchor.pageRange || anchorMatchesPages(anchor, pageSpecForScene(scene, file).pages)),
    );

  for (const mod of requiredModalities) {
    let satisfied: boolean;
    if (mod === "figure" || mod === "table") {
      const gaps: string[] = [];
      const evaluateScene = (
        scene: SceneDoc,
        vq: VisualQuery,
        spec: QueriedPageSpec,
        target?: ResolvedCoverageTarget,
        source?: ResolvedCoverageTarget,
      ) => {
        const label = target ? `${scene.id}: ${target.label}` : scene.id;
        const scope = target && scopes.get(scene.id)?.find((s) => s.target === target);
        if (target && !scope) return { ok: false, gaps: [label] };
        const visuals = visualsFor(scene, mod, spec.pages).filter(
          (anchor) => !source?.sourceFile || matchesAnchorSourceFile(scene, anchor, source),
        );
        const aligned = scope ? visuals.filter((anchor) => aligns(anchor, scope)) : visuals;
        const effectiveRequiredPages: PageIntervals = spec.allPagesRequired
          ? spec.pages.length
            ? normalizePageIntervals([...spec.requiredPages, ...spec.pages])
            : searchPages(scene, spec, source)
          : spec.requiredPages;
        if (effectiveRequiredPages.length && isPageScopedVisualScene(scene, mod)) {
          const coveredRanges = aligned.flatMap((anchor) =>
            anchor.pageRange &&
            (!vq.hasVisualIntent || anchorSatisfiesVisualQuery(anchor, mod, vq, visuals).ok)
              ? [anchor.pageRange]
              : [],
          );
          const missingRanges = subtractIntervals(
            effectiveRequiredPages,
            normalizePageIntervals(coveredRanges),
          );
          if (missingRanges.length)
            return {
              ok: false,
              gaps: [`${label} (missing ${mod} on page ${formatPageIntervals(missingRanges)})`],
            };
        }
        if (!aligned.length) {
          const ok =
            !scope &&
            !vq.hasVisualIntent &&
            !visualsFor(scene, mod, spec.pages).length &&
            sceneSatisfiesModality(scene, mod, spec.pages);
          return { ok, gaps: ok ? [] : [label] };
        }
        const missing = missingVisualRequirements(vq, mod, visuals, aligned);
        return { ok: !missing.length, gaps: missing.map((reason) => `${label} (${reason})`) };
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
          const spec = pageSpecForScene(scene, source ?? target);
          const result = evaluateScene(scene, vq, spec, target, source);
          if (result.ok) return;
          const visuals = visualsFor(scene, mod, spec.pages);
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
      }
      gaps.push(...missingTargets);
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

  const triggered = new Set<Anchor>();
  const reasons: string[] = [...modalityReasons];
  for (const scene of modalityCandidateScenes) {
    const scenePages = pagesForScene(scene);
    for (const anchor of scene.frontmatter.anchors ?? []) {
      if (!includesAnchor(scene, anchor)) continue;
      if (
        matchesScanPage(anchor, scenePages) ||
        (isHybridPageAnchor(anchor) &&
          matchesRenderedPage(anchor, scenePages) &&
          (requiredModalities.includes("figure") ||
            hybridPageNeedsPixelInspection(scene, anchor, queryTexts)))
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
      const figures = visualsFor(scene, "figure", scenePages).filter(
        (anchor) => anchor.kind === "figure" && includesAnchor(scene, anchor),
      );
      const sceneScopes = scopes.get(scene.id);
      for (const anchor of figures) {
        if (
          anchor.caption ||
          (scenePages.length && isRenderedPageAnchor(anchor) && !triggered.has(anchor))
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
    ? evidenceScenes.filter((item) => coveringSceneIds.has(item.id))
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
      resolvedTargets.length > 0,
      new Set(
        (sourceTargets.length ? sourceTargets : [...owners.keys()]).flatMap((t) =>
          owners.get(t)!.map((s) => s.id),
        ),
      ),
      targetVisualQueries,
      sourcesByScene,
      pagesForScene,
      includesAnchor,
      requiresLivePixelInspection,
      targetOrderMap,
      triggered,
    );

  const evidenceHandles = handlesFor(evidenceScenes, covering);
  let ambiguousVisualSceneIds: string[] | undefined;
  if (requiresLivePixelInspection || requiredModalities.includes("figure")) {
    const discoveredScenes =
      effectiveTopK < 6 ? discoverScenes(wiki, { ...discoveryBase, limit: 6 }) : matchedScenes;
    const evidenceIds = new Set(evidenceScenes.map((s) => s.id));
    const extra = withinFiles(discoveredScenes)
      .filter((s) => !evidenceIds.has(s.id))
      .map((s) => wiki.scenes.get(s.id)!);
    let probeCovering = covering,
      probeHandles = evidenceHandles;
    if (extra.length) {
      probeCovering = new Map();
      for (const [target, owners] of covering)
        probeCovering.set(target, [...owners, ...extra.filter((s) => targetMatch(s, target))]);
      probeHandles = handlesFor(withinFiles(discoveredScenes), probeCovering);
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
