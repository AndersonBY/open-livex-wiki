import { discoverScenes, sceneItem } from "../discover.js";
import type { LoadedWiki, RouteCoverageOptions, SceneDoc } from "../types.js";
import type { ResolvedCoverageTarget } from "./targets.js";
import type { PreparedRequest } from "./requests.js";
import { matchesSceneSourceFile } from "./source-files.js";

export function coverageCandidates(
  wiki: LoadedWiki,
  options: RouteCoverageOptions & { query: string },
  resolvedTargets: ResolvedCoverageTarget[],
  binding?: PreparedRequest,
) {
  const defaultTopK = Math.max(8, resolvedTargets.length * 2);
  const effectiveTopK = options.topK !== undefined && options.topK > 0 ? options.topK : defaultTopK;

  // Build sub-queries so multi-target queries never suffer single-query top-K cannibalization
  const discoverySubQueries: string[] = [];
  if (binding) {
    discoverySubQueries.push(binding.target.label, ...(options.queries ?? []));
  } else if (options.queries && options.queries.length > 0) {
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
  const rankedById = new Map(rankedScenes.map((item) => [item.id, item]));
  const evidenceScenes = binding?.scenes
    ? binding.scenes.map((scene) => rankedById.get(scene.id) ?? sceneItem(scene))
    : withinFiles(rankedScenes).slice();
  if (!binding?.scenes && files.length) {
    for (const scene of wiki.scenes.values())
      if (
        (!options.domainId || scene.domainId === options.domainId) &&
        !rankedById.has(scene.id) &&
        matchesFile(scene)
      )
        evidenceScenes.push(sceneItem(scene));
  }
  const matchedScenes = binding?.scenes
    ? evidenceScenes.slice(0, effectiveTopK)
    : allFiles
      ? [
          ...evidenceScenes,
          ...rankedScenes.filter((item) => !matchesFile(wiki.scenes.get(item.id)!)),
        ].slice(0, effectiveTopK)
      : rankedScenes;

  return {
    evidenceScenes,
    matchedScenes,
    withinFiles,
    discoveryBase,
    effectiveTopK,
    allFiles,
    files,
  };
}
