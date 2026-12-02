import { formatAnchorSummaryLabel } from "../discover/scene-document.js";
import type {
  Anchor,
  EvidenceHandleItem,
  LoadedWiki,
  RouteModality,
  SceneDiscoveryItem,
} from "../types.js";
import { aligns, type SectionScope } from "./targets.js";
import { visualAnchor, visualRelevance, type VisualQuery } from "./visuals.js";

export function buildEvidenceHandles(
  wiki: LoadedWiki,
  matchedScenes: readonly SceneDiscoveryItem[],
  scopes: Map<string, SectionScope[]>,
  required: RouteModality[],
  query: VisualQuery,
): EvidenceHandleItem[] {
  const items: { item: EvidenceHandleItem; score: number; priority: number }[] = [];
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

    if (visualAnchor(anchor, "figure")) {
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
    const representatives = new Map<SectionScope | string, (typeof items)[number]>();

    for (const anchor of allAnchors) {
      const dedupeKey = [
        scene.id,
        anchor.repo ?? "",
        anchor.source ?? "",
        anchor.file,
        anchor.kind ?? "",
        anchor.symbol ?? "",
        anchor.assetId ?? "",
        anchor.caption ?? "",
        anchor.sectionTitle ?? "",
        anchor.pageRange ? `${anchor.pageRange[0]}-${anchor.pageRange[1]}` : "",
      ].join("|");
      if (seenSceneAnchorKeys.has(dedupeKey)) {
        continue;
      }
      seenSceneAnchorKeys.add(dedupeKey);

      const handle = allocateHandle(anchor);
      const aligned = scopes.get(scene.id)?.filter((scope) => aligns(anchor, scope)) ?? [];
      const isVisual = (visuals.length ? visuals : (["figure", "table"] as const)).some((mod) =>
        visualAnchor(anchor, mod),
      );
      const score = visualRelevance(query, anchor);
      const groups = isVisual && !scopes.size && visuals.length ? [scene.id] : aligned;
      const priority =
        isVisual && aligned.length
          ? 1
          : matchedLabels.has(formatAnchorSummaryLabel(anchor)) || aligned.length
            ? 2
            : 3;
      const item: EvidenceHandleItem = {
        handle,
        sceneId: scene.id,
        ...(anchor.kind ? { kind: anchor.kind } : {}),
        ...(anchor.repo ? { repo: anchor.repo } : {}),
        ...(anchor.source ? { source: anchor.source } : {}),
        file: anchor.file,
        ...(anchor.pageRange
          ? { pageRange: [anchor.pageRange[0], anchor.pageRange[1]] as [number, number] }
          : {}),
        ...(anchor.caption ? { caption: anchor.caption } : {}),
        ...(anchor.sectionTitle ? { sectionTitle: anchor.sectionTitle } : {}),
        ...(anchor.assetId ? { assetId: anchor.assetId } : {}),
        ...(anchor.scopeNote ? { scopeNote: anchor.scopeNote } : {}),
      };
      const candidate = { item, score, priority };
      items.push(candidate);
      if (isVisual)
        for (const group of groups) {
          const prior = representatives.get(group);
          if (!prior || score > prior.score) representatives.set(group, candidate);
        }
    }
    for (const best of representatives.values()) best.priority = 0;
  }

  return items
    .sort((a, b) => a.priority - b.priority || b.score - a.score)
    .map((entry) => entry.item);
}
