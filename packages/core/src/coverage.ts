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
import { buildEvidenceHandles } from "./coverage/handles.js";
import { prepareVisualQuery, missingVisualRequirements, visualAnchor } from "./coverage/visuals.js";
import type {
  Anchor,
  LoadedWiki,
  RouteCoverageOptions,
  RouteCoverageResult,
  RouteModality,
  SceneDoc,
} from "./types.js";

const FIGURE_MODALITY_EN_REGEX = /\b(?:figures?|fig\.?|charts?|graphs?)\b/i;
const FIGURE_MODALITY_CJK_REGEX = /(?:原图|图题|图表|配图|条形图|柱状图|折线图)/;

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
    if (FIGURE_MODALITY_EN_REGEX.test(text) || FIGURE_MODALITY_CJK_REGEX.test(text)) {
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

  const resolvedTargets = extractResolvedTargets(wiki, queryTexts, options.targets);
  const visualQuery = prepareVisualQuery(queryTexts);
  const requiredModalities = detectRequiredModalities(queryTexts, options.requireModality);

  for (const spec of visualQuery.names)
    if (!requiredModalities.includes(spec.kind)) requiredModalities.push(spec.kind);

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
    expandRelations: options.expandRelations,
  });

  const coveredTargets: string[] = [];
  const missingTargets: string[] = [];
  const coveringSceneIds = new Set<string>();
  const sourceScenes = new Set<SceneDoc>();
  const covering = new Map<ResolvedCoverageTarget, SceneDoc[]>();
  const scopes = new Map<string, SectionScope[]>();
  const targetsWithOnlyUnverifiedScenes: string[] = [];
  const needsVisual = requiredModalities.includes("figure") || requiredModalities.includes("table");

  for (const target of resolvedTargets) {
    const matchingDocs: SceneDoc[] = [];
    const locatedDocs: SceneDoc[] = [];
    for (const item of matchedScenes) {
      const scene = wiki.scenes.get(item.id)!;
      const meta = scene.frontmatter;
      const anchors = meta.anchors ?? [];
      const sourceMatch = matchesTarget(sourceIdentity(scene), target);
      const data = inspectSceneCoverageData(wiki, item.id)!;
      if (!sourceMatch && !matchesTarget(data.allTextLower, target, data.designators)) continue;
      if (sourceMatch) sourceScenes.add(scene);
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
      if (sections.length) {
        const existing = scopes.get(scene.id) ?? [];
        existing.push({ target, sections });
        scopes.set(scene.id, existing);
      }
      if (sourceMatch || sections.length) locatedDocs.push(scene);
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
  for (const mod of requiredModalities) {
    let satisfied = modalityCandidateScenes.some((s) => sceneSatisfiesModality(s, mod));
    if (mod === "figure" || mod === "table") {
      const gaps: string[] = [];
      const visualsFor = (scene: SceneDoc) =>
        (scene.frontmatter.anchors ?? []).filter((anchor) => visualAnchor(anchor, mod));
      const addVisualGaps = (label: string, visuals: Anchor[], aligned = visuals) => {
        for (const name of missingVisualRequirements(visualQuery, mod, visuals, aligned))
          gaps.push(`${label} (${name})`);
      };
      for (const scene of sourceScenes)
        if (!sceneSatisfiesModality(scene, mod)) gaps.push(scene.id);
      if (!sourceScenes.size)
        for (const [target, scenes] of covering)
          if (!scenes.some((scene) => sceneSatisfiesModality(scene, mod))) gaps.push(target.label);

      for (const [sceneId, sceneScopes] of scopes) {
        const visuals = visualsFor(wiki.scenes.get(sceneId)!);
        for (const scope of sceneScopes) {
          const label = `${sceneId}: ${scope.target.label}`;
          const aligned = visuals.filter((anchor) => aligns(anchor, scope));
          if (!aligned.length) gaps.push(label);
          else addVisualGaps(label, visuals, aligned);
        }
      }
      if (
        visualQuery.names.length ||
        visualQuery.requiredUnits.length ||
        visualQuery.excludedUnits.length ||
        visualQuery.metricConcepts.length
      ) {
        if (covering.size) {
          for (const scene of sourceScenes.size ? sourceScenes : modalityCandidateScenes)
            if (!scopes.has(scene.id)) addVisualGaps(scene.id, visualsFor(scene));
        } else {
          addVisualGaps(
            modalityCandidateScenes.map((scene) => scene.id).join(", "),
            modalityCandidateScenes.flatMap(visualsFor),
          );
        }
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

  const evidenceHandles = buildEvidenceHandles(
    wiki,
    matchedScenes,
    scopes,
    requiredModalities,
    visualQuery,
    coveringSceneIds,
  );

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
