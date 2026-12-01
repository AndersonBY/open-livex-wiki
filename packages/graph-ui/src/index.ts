import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Resolves the absolute directory path containing built static assets (`index.html`, `assets/*`)
 * for `@open-livex-wiki/graph-ui`.
 */
export function getGraphUiDistDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../dist");
}

export {
  buildCytoscapeElements,
  buildCytoscapeStylesheet,
  type CreatePersistentCytoscapeOptions,
  createPersistentCytoscape,
  ORGANIC_COSE_NUM_ITER,
  runOrganicCoseLayout,
  type SyncCytoscapeHighlightsOptions,
  type SyncCytoscapeVisibilityOptions,
  syncCytoscapeHighlights,
  syncCytoscapeVisibility,
  truncateCardTitle,
} from "./cytoscape-sync.js";
export { createDemoGraphData } from "./demo-data.js";
export {
  buildNodeMarkdownEndpoint,
  computeHierarchyLayout,
  computeNeighborhood,
  computeOrganicSeedPositions,
  DOMAIN_CARD_PALETTES,
  fetchNodeMarkdownLazy,
  filterGraphElements,
  formatNodeCountIndicator,
  isNodeStale,
  matchesHealthFilter,
  matchesSearchQuery,
  parseGraphDataPayload,
  resolveNodeFreshness,
  searchGraphNodes,
} from "./graph-logic.js";
export type {
  DomainPalette,
  FilteredGraphResult,
  FreshnessStatus,
  GraphFilterCriteria,
  GraphNodeWithFreshness,
  HealthFilter,
  HierarchyColumnBox,
  HierarchyLayoutOptions,
  HierarchyLayoutResult,
  HierarchyNodeBox,
  HierarchyTierLabel,
  LayoutMode,
  LazyMarkdownResult,
  NodeFreshnessBadgeMeta,
  NodeTypeFilter,
} from "./graph-logic.js";
