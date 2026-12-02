import { GraphDataSchema } from "./schemas.js";
import type {
  BuildGraphDataOptions,
  GraphData,
  GraphEdge,
  GraphNode,
  LoadedWiki,
} from "./types.js";
import { toPosixPath } from "./utils.js";

/**
 * Builds canonical `livex-graph/v1` graph payload (`graph.json`) for organic & hierarchical visualization,
 * validated against `GraphDataSchema`.
 */
export function buildGraphData(wiki: LoadedWiki, options: BuildGraphDataOptions = {}): GraphData {
  const includeMarkdown = options.includeMarkdown ?? true;
  const staleSet = new Set(Array.from(options.staleSceneIds ?? [], (id) => toPosixPath(id.trim())));
  const unverifiedSet = new Set(
    Array.from(options.unverifiedSceneIds ?? [], (id) => toPosixPath(id.trim())),
  );
  const staleReasons = options.staleReasons ?? {};

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  const sortedDomains = Array.from(wiki.domains.values()).sort((a, b) =>
    a.domainId.localeCompare(b.domainId),
  );

  for (const domain of sortedDomains) {
    nodes.push({
      id: domain.domainId,
      type: "domain",
      domainId: domain.domainId,
      title: domain.frontmatter.title,
      aliases: domain.frontmatter.aliases,
      summary: domain.frontmatter.summary,
      maintainers: domain.frontmatter.maintainers,
      path: toPosixPath(domain.relativePath),
      dependsOn: [],
      repositories: [],
      ...(includeMarkdown ? { markdown: domain.content.trim() } : {}),
    });
  }

  const sortedScenes = Array.from(wiki.scenes.values()).sort((a, b) => a.id.localeCompare(b.id));
  let sceneCount = 0;
  let infrastructureCount = 0;
  let dependencyEdgeCount = 0;

  for (const scene of sortedScenes) {
    if (scene.kind === "infrastructure") {
      infrastructureCount += 1;
    } else {
      sceneCount += 1;
    }

    const staleReason = staleReasons[scene.id];
    const isStale = staleSet.has(scene.id) || Boolean(staleReason);
    const freshnessStatus = isStale
      ? "stale"
      : options.verifiedAgainstRepos === true && !unverifiedSet.has(scene.id)
        ? "fresh"
        : "unverified";
    const uniqueDependsOn = Array.from(new Set(scene.frontmatter.dependsOn));
    const dependents = (wiki.reverseDependencies.get(scene.id) ?? []).filter(
      (id) => id !== scene.id && wiki.scenes.has(id),
    );

    nodes.push({
      id: scene.id,
      type: scene.kind,
      domainId: scene.domainId,
      sceneId: scene.sceneId,
      title: scene.frontmatter.title,
      aliases: scene.frontmatter.aliases,
      summary: scene.frontmatter.summary,
      maintainers: scene.frontmatter.maintainers,
      path: toPosixPath(scene.relativePath),
      ...(scene.frontmatter.confidence !== undefined
        ? { confidence: scene.frontmatter.confidence }
        : {}),
      ...(scene.frontmatter.confidenceBreakdown
        ? { confidenceBreakdown: scene.frontmatter.confidenceBreakdown }
        : {}),
      dependsOn: uniqueDependsOn,
      dependents,
      repositories: scene.frontmatter.repositories,
      ...(scene.frontmatter.sources && scene.frontmatter.sources.length > 0
        ? { sources: scene.frontmatter.sources }
        : {}),
      hasPendingConfirmations: scene.hasPendingConfirmations,
      stale: isStale,
      ...(staleReason ? { staleReason } : {}),
      freshnessStatus,
      ...(includeMarkdown ? { markdown: scene.content.trim() } : {}),
      ...(scene.details.length > 0
        ? { detailPaths: scene.details.map((d) => toPosixPath(d.relativePath)) }
        : {}),
    });

    if (wiki.domains.has(scene.domainId)) {
      edges.push({
        id: `belongs_to:${scene.domainId}->${scene.id}`,
        source: scene.domainId,
        target: scene.id,
        type: "belongs_to",
        crossDomain: false,
      });
    }

    for (const depId of uniqueDependsOn) {
      if (depId === scene.id) {
        continue;
      }
      const targetScene = wiki.scenes.get(depId);
      if (!targetScene) {
        continue;
      }
      dependencyEdgeCount += 1;
      edges.push({
        id: `depends_on:${scene.id}->${depId}`,
        source: scene.id,
        target: depId,
        type: "depends_on",
        crossDomain: scene.domainId !== targetScene.domainId,
      });
    }
  }

  const graphPayload: GraphData = {
    schema: "livex-graph/v1",
    generatedAt: new Date().toISOString(),
    ...(options.snapshot ? { snapshot: options.snapshot } : {}),
    wikiName: wiki.config.name,
    stats: {
      domainCount: sortedDomains.length,
      sceneCount,
      infrastructureCount,
      dependencyEdgeCount,
      totalNodes: nodes.length,
      totalEdges: edges.length,
    },
    nodes,
    edges,
  };

  return GraphDataSchema.parse(graphPayload);
}
