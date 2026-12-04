import { formatAnchorSummaryLabel } from "../discover/scene-document.js";
import type {
  Anchor,
  EvidenceHandleItem,
  LoadedWiki,
  RouteModality,
  SceneDoc,
  SceneDiscoveryItem,
} from "../types.js";
import { aligns, type SectionScope } from "./target-match.js";
import type { ResolvedCoverageTarget } from "./targets.js";
import {
  anchorSatisfiesVisualQuery,
  visualAnchor,
  visualRelevance,
  type VisualQuery,
} from "./visuals.js";

import { isTamperedMediaAnchor, visualsFor } from "./modalities.js";
import { anchorMatchesPages, isRenderedPageAnchor, type PageIntervals } from "./pages.js";
import { indexAnchorHandles } from "./anchor-handles.js";

export function buildEvidenceHandles(
  wiki: LoadedWiki,
  matchedScenes: readonly SceneDiscoveryItem[],
  scopes: Map<string, SectionScope[]>,
  required: RouteModality[],
  query: VisualQuery,
  restrictToCoveringScenes: boolean,
  coveringSceneIds: ReadonlySet<string>,
  targetQueries: ReadonlyMap<ResolvedCoverageTarget, VisualQuery>,
  sourcesByScene: ReadonlyMap<string, ResolvedCoverageTarget[]>,
  pagesForScene: (scene: SceneDoc) => PageIntervals,
  includesAnchor: (scene: SceneDoc, anchor: Anchor) => boolean,
  requiresLivePixelInspection: boolean,
  targetOrderMap: ReadonlyMap<string, number>,
  triggered: ReadonlySet<Anchor>,
): EvidenceHandleItem[] {
  const items: {
    item: EvidenceHandleItem;
    score: number;
    priority: number;
    witnessOrder: number;
    sceneOrder: number;
  }[] = [];
  const kinds = ["figure", "table"] as const;
  const requested = kinds.filter((mod) => required.includes(mod));
  const visuals = requested.length ? requested : kinds;
  const handleIndex = indexAnchorHandles(wiki);
  const seenSceneAnchorKeys = new Set<string>();
  const representatives = new Map<
    string,
    { candidate: (typeof items)[number]; score: number; order: number }
  >();
  for (const [sceneOrder, item] of matchedScenes.entries()) {
    const scene = wiki.scenes.get(item.id);
    if (!scene || (restrictToCoveringScenes && !coveringSceneIds.has(scene.id))) {
      continue;
    }
    const sourceOrders = (sourcesByScene.get(scene.id) ?? []).map(
      (t) => targetOrderMap.get(t.label) ?? sceneOrder,
    );
    const sourceOrder = sourceOrders.length ? Math.min(...sourceOrders) : sceneOrder;
    const allAnchors = scene.frontmatter.anchors ?? [];
    if (allAnchors.length === 0) {
      continue;
    }

    // Prioritize query-pinpointed anchors first, followed by remaining anchors on the matched scene
    const matchedLabels = new Set(item.matchedAnchors?.map((anchor) => anchor.label));

    const scenePages = pagesForScene(scene);
    const byKind = {
      figure: visualsFor(scene, "figure", scenePages),
      table: visualsFor(scene, "table", scenePages),
    };
    const pageVisuals = new Set([...byKind.figure, ...byKind.table]);
    const sceneHandles = handleIndex.handles.get(scene.id)!;
    for (const [idx, anchor] of allAnchors.entries()) {
      if (isTamperedMediaAnchor(scene, idx) || !includesAnchor(scene, anchor)) continue;
      if (
        scenePages.length &&
        ((kinds.some((mod) => visualAnchor(anchor, mod)) && !pageVisuals.has(anchor)) ||
          (anchor.mediaPath && anchor.pageRange && !anchorMatchesPages(anchor, scenePages)))
      )
        continue;
      const targetedScan = requiresLivePixelInspection && triggered.has(anchor);
      if (
        isRenderedPageAnchor(anchor) &&
        !targetedScan &&
        (scenePages.length > 0 || (!scene.hasPendingConfirmations && !requested.includes("figure")))
      )
        continue;
      const dedupeKey = [
        scene.id,
        anchor.repo ?? "",
        anchor.source ?? "",
        anchor.file,
        anchor.kind ?? "",
        anchor.symbol ?? "",
        anchor.assetId ?? "",
        anchor.caption ?? "",
        anchor.mediaPath ?? "",
        anchor.mediaSha256 ?? "",
        anchor.sectionTitle ?? "",
        anchor.scopeNote ?? "",
        anchor.pageRange ? `${anchor.pageRange[0]}-${anchor.pageRange[1]}` : "",
      ].join("|");
      if (seenSceneAnchorKeys.has(dedupeKey)) {
        continue;
      }
      seenSceneAnchorKeys.add(dedupeKey);

      const handle = sceneHandles[idx]!;
      const aligned = scopes.get(scene.id)?.filter((scope) => aligns(anchor, scope)) ?? [];
      const visualKinds = visuals.filter((mod) => visualAnchor(anchor, mod));
      const targets = scopes.size
        ? aligned.map((s) => s.target)
        : (sourcesByScene.get(scene.id) ?? []);
      const evaluations = (targets.length ? targets : [undefined]).map((target) => {
        const vq = (target && targetQueries.get(target)) ?? query;
        return {
          key: scopes.size && target ? `${scene.id}\0${target.label}` : (target?.label ?? scene.id),
          order:
            (scopes.size ? sourceOrder * 10_000 : 0) +
            (targetOrderMap.get(target?.label ?? "") ?? sceneOrder),
          score: visualRelevance(vq, anchor),
          ok:
            (!scopes.size || !!target) &&
            visualKinds.some((mod) => anchorSatisfiesVisualQuery(anchor, mod, vq, byKind[mod]).ok),
        };
      });
      const qualifying = evaluations.filter((e) => e.ok);
      const score = Math.max(...(qualifying.length ? qualifying : evaluations).map((e) => e.score));
      const priority =
        qualifying.length && (requested.length || aligned.length)
          ? 1
          : visualKinds.length && requested.length && !qualifying.length
            ? 3
            : matchedLabels.has(formatAnchorSummaryLabel(anchor)) || aligned.length
              ? 2
              : 3;
      const item: EvidenceHandleItem = {
        handle,
        sceneId: scene.id,
        sceneTitle: scene.frontmatter.title,
        ...(anchor.kind ? { kind: anchor.kind } : {}),
        ...(anchor.repo ? { repo: anchor.repo } : {}),
        ...(anchor.source ? { source: anchor.source } : {}),
        file: anchor.file,
        ...(anchor.symbol ? { symbol: anchor.symbol } : {}),
        ...(anchor.pageRange
          ? { pageRange: [anchor.pageRange[0], anchor.pageRange[1]] as [number, number] }
          : {}),
        ...(anchor.caption ? { caption: anchor.caption } : {}),
        ...(anchor.mediaPath ? { mediaPath: anchor.mediaPath } : {}),
        ...(anchor.mediaSha256 ? { mediaSha256: anchor.mediaSha256 } : {}),
        ...(anchor.sectionTitle ? { sectionTitle: anchor.sectionTitle } : {}),
        ...(anchor.assetId ? { assetId: anchor.assetId } : {}),
        ...(anchor.scopeNote ? { scopeNote: anchor.scopeNote } : {}),
      };
      const candidate = {
        item,
        score: score + (targetedScan ? 500 : 0),
        priority: targetedScan ? 0 : priority,
        sceneOrder,
        witnessOrder: targetedScan ? -1 : Infinity,
      };
      items.push(candidate);
      if (requested.length || aligned.length)
        for (const e of qualifying) {
          const prior = representatives.get(e.key);
          if (!prior || e.score > prior.score)
            representatives.set(e.key, { candidate, score: e.score, order: e.order });
        }
    }
  }
  for (const { candidate, order } of representatives.values()) {
    candidate.priority = 0;
    candidate.witnessOrder = Math.min(candidate.witnessOrder, order);
  }

  return items
    .sort(
      (a, b) =>
        a.priority - b.priority ||
        (a.priority === 0 ? a.witnessOrder - b.witnessOrder : 0) ||
        b.score - a.score ||
        a.sceneOrder - b.sceneOrder,
    )
    .map((entry) => entry.item);
}
