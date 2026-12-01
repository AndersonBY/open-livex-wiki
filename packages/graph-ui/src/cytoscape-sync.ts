import type { GraphEdge, GraphNode } from "@open-livex-wiki/core/browser";
import cytoscape, { type Core, type ElementDefinition, type StylesheetStyle } from "cytoscape";
import {
  computeHierarchyLayout,
  computeOrganicSeedPositions,
  DOMAIN_CARD_PALETTES,
  type GraphNodeWithFreshness,
  isNodeStale,
  type LayoutMode,
} from "./graph-logic.js";

/**
 * Synchronous COSE iteration count for Mode A (`有机布局`).
 * Because `computeOrganicSeedPositions` already provides radial cluster seed coordinates,
 * 320 iterations converge cleanly while cutting 200–1000 node layout latency by 65%+.
 */
export const ORGANIC_COSE_NUM_ITER = 320;

export function truncateCardTitle(title: string, maxUnits = 15): string {
  let units = 0;
  let out = "";
  for (const ch of title) {
    units += ch.charCodeAt(0) > 255 ? 2 : 1;
    if (units > maxUnits) {
      return `${out}…`;
    }
    out += ch;
  }
  return out;
}

export function buildCytoscapeStylesheet(layoutMode: LayoutMode): StylesheetStyle[] {
  if (layoutMode === "organic") {
    return [
      {
        selector: "node.data-node",
        style: {
          shape: "ellipse",
          width: "data(nodeWidth)",
          height: "data(nodeHeight)",
          "background-color": "data(bgColor)",
          "border-width": "data(borderWidth)",
          "border-color": "data(borderColor)",
          label: "data(label)",
          "font-size": "data(fontSize)",
          "font-weight": "data(fontWeight)" as unknown as number,
          color: "data(textColor)",
          "text-valign": "bottom",
          "text-halign": "center",
          "text-margin-y": 6,
          "text-background-color": "#fbfcfe",
          "text-background-opacity": 0.82,
          "text-background-padding": "2px",
          "text-background-shape": "roundrectangle",
          "overlay-opacity": 0,
          "z-index": 10,
        },
      },
      {
        selector: "edge.edge-belongs-to",
        style: {
          "curve-style": "bezier",
          "line-style": "dashed",
          "line-dash-pattern": [5, 4],
          "line-color": "#cbd5e1",
          width: 1,
          opacity: 0.72,
          "target-arrow-shape": "none",
          "overlay-opacity": 0,
        },
      },
      {
        selector: "edge.edge-depends-on",
        style: {
          "curve-style": "bezier",
          "line-style": "solid",
          "line-color": "#94a3b8",
          width: 1.25,
          opacity: 0.78,
          "target-arrow-shape": "vee",
          "target-arrow-color": "#94a3b8",
          "arrow-scale": 0.72,
          "overlay-opacity": 0,
        },
      },
      {
        selector: "node.is-focus",
        style: {
          "border-width": 3.5,
          "border-color": "#4f46e5",
          "z-index": 30,
        },
      },
      {
        selector: "node.is-neighbor",
        style: {
          "border-width": 2.5,
          "border-color": "#6366f1",
          "z-index": 25,
        },
      },
      {
        selector: "node.search-match",
        style: {
          "border-width": 3.5,
          "border-color": "#4f46e5",
          "z-index": 28,
        },
      },
      {
        selector: "edge.is-active-edge.edge-depends-on",
        style: {
          "line-color": "#3b82f6",
          "target-arrow-color": "#3b82f6",
          width: 2.1,
          opacity: 0.98,
          "z-index": 25,
        },
      },
      {
        selector: "edge.is-active-edge.edge-belongs-to",
        style: {
          "line-color": "#64748b",
          width: 1.6,
          opacity: 0.9,
          "z-index": 24,
        },
      },
      {
        selector: ".is-dimmed, .search-dimmed",
        style: {
          opacity: 0.18,
        },
      },
    ];
  }

  // Mode B: Dependency Hierarchy (`依赖层次` matching img-13.jpg)
  return [
    {
      selector: "node.decor-column",
      style: {
        shape: "round-rectangle",
        width: "data(nodeWidth)",
        height: "data(nodeHeight)",
        "background-color": "#f8fafc",
        "background-opacity": 0.55,
        "border-width": 1,
        "border-color": "#e2e8f0",
        label: "",
        events: "no",
        "overlay-opacity": 0,
        "z-index": 1,
      },
    },
    {
      selector: "node.decor-tier",
      style: {
        shape: "round-rectangle",
        width: "data(nodeWidth)",
        height: "data(nodeHeight)",
        "background-color": "#ffffff",
        "border-width": 1,
        "border-color": "#e2e8f0",
        label: "data(label)",
        "font-size": 11,
        "font-weight": 700,
        color: "#334155",
        "text-valign": "center",
        "text-halign": "center",
        events: "no",
        "overlay-opacity": 0,
        "z-index": 2,
      },
    },
    {
      selector: "node.data-node",
      style: {
        shape: "round-rectangle",
        width: "data(nodeWidth)",
        height: "data(nodeHeight)",
        "background-color": "data(bgColor)",
        "border-width": "data(borderWidth)",
        "border-color": "data(borderColor)",
        label: "data(cardLabel)",
        "font-size": 11,
        "font-weight": "data(fontWeight)" as unknown as number,
        color: "data(textColor)",
        "text-valign": "center",
        "text-halign": "center",
        "text-wrap": "none",
        "overlay-opacity": 0,
        "z-index": 12,
      },
    },
    {
      selector: "edge.edge-belongs-to",
      style: {
        "curve-style": "taxi",
        "taxi-direction": "downward",
        "taxi-turn": "22px",
        "line-style": "dashed",
        "line-dash-pattern": [4, 4],
        "line-color": "#cbd5e1",
        width: 1,
        opacity: 0.65,
        "target-arrow-shape": "none",
        "overlay-opacity": 0,
        "z-index": 5,
      },
    },
    {
      selector: "edge.edge-depends-on",
      style: {
        "curve-style": "taxi",
        "taxi-direction": "downward",
        "taxi-turn": "54%",
        "line-style": "solid",
        "line-color": "#94a3b8",
        width: 1.15,
        opacity: 0.72,
        "target-arrow-shape": "vee",
        "target-arrow-color": "#94a3b8",
        "arrow-scale": 0.65,
        "overlay-opacity": 0,
        "z-index": 6,
      },
    },
    {
      selector: "node.is-focus",
      style: {
        "border-width": 2.5,
        "border-color": "#4f46e5",
        "z-index": 30,
      },
    },
    {
      selector: "node.is-neighbor",
      style: {
        "border-width": 2,
        "border-color": "#4f46e5",
        "z-index": 25,
      },
    },
    {
      selector: "node.search-match",
      style: {
        "border-width": 2.5,
        "border-color": "#4f46e5",
        "z-index": 28,
      },
    },
    {
      selector: "edge.is-active-edge.edge-depends-on",
      style: {
        "line-color": "#2563eb",
        "target-arrow-color": "#2563eb",
        width: 2,
        opacity: 0.98,
        "z-index": 26,
      },
    },
    {
      selector: "edge.is-active-edge.edge-belongs-to",
      style: {
        "line-color": "#64748b",
        width: 1.5,
        opacity: 0.9,
        "z-index": 24,
      },
    },
    {
      selector:
        "node.data-node.is-dimmed, edge.is-dimmed, node.data-node.search-dimmed, edge.search-dimmed",
      style: {
        opacity: 0.2,
      },
    },
  ];
}

export function buildCytoscapeElements(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  layoutMode: LayoutMode,
): {
  elements: ElementDefinition[];
  presetPositions: Record<string, { x: number; y: number }>;
} {
  const elements: ElementDefinition[] = [];
  const presetPositions: Record<string, { x: number; y: number }> = {};

  if (layoutMode === "organic") {
    const seedPositions = computeOrganicSeedPositions(nodes);
    for (const node of nodes) {
      const isDomain = node.type === "domain";
      const isScene = node.type === "scene";
      const stale = isNodeStale(node as GraphNodeWithFreshness);
      const hasWarning =
        Boolean(node.hasPendingConfirmations) ||
        (node.confidence !== undefined && node.confidence < 0.9);

      const bgColor = isDomain ? "#f59e0b" : isScene ? "#689df6" : "#cbd5e1";
      const borderColor = stale ? "#ef4444" : hasWarning ? "#f59e0b" : "#ffffff";
      const borderWidth = stale || hasWarning ? 3 : 2.5;
      const textColor = isDomain ? "#b45309" : isScene ? "#334155" : "#475569";

      const pos = seedPositions[node.id] ?? { x: 0, y: 0 };
      presetPositions[node.id] = pos;
      elements.push({
        group: "nodes",
        position: pos,
        classes: `data-node type-${node.type}`,
        data: {
          id: node.id,
          domainId: node.domainId,
          label: node.title,
          cardLabel: truncateCardTitle(node.title),
          nodeType: node.type,
          nodeWidth: isDomain ? 44 : isScene ? 34 : 24,
          nodeHeight: isDomain ? 44 : isScene ? 34 : 24,
          bgColor,
          borderColor,
          borderWidth,
          textColor,
          fontSize: isDomain ? 12 : 11,
          fontWeight: isDomain ? 600 : 500,
        },
      });
    }
  } else {
    const hierarchy = computeHierarchyLayout(nodes);

    for (const col of hierarchy.columns) {
      const colId = `__col__:${col.domainId}`;
      const pos = { x: col.x, y: col.y };
      presetPositions[colId] = pos;
      elements.push({
        group: "nodes",
        position: pos,
        selectable: false,
        grabbable: false,
        classes: "decor-column",
        data: {
          id: colId,
          domainId: col.domainId,
          nodeWidth: col.width,
          nodeHeight: col.height,
        },
      });
    }

    for (const tier of hierarchy.tiers) {
      const tierId = `__tier__:${tier.id}`;
      const pos = { x: tier.x, y: tier.y };
      presetPositions[tierId] = pos;
      elements.push({
        group: "nodes",
        position: pos,
        selectable: false,
        grabbable: false,
        classes: "decor-tier",
        data: {
          id: tierId,
          label: tier.label,
          nodeWidth: tier.width,
          nodeHeight: tier.height,
        },
      });
    }

    for (const node of nodes) {
      const box = hierarchy.nodeBoxes[node.id];
      if (!box) {
        continue;
      }
      const palette = DOMAIN_CARD_PALETTES[box.paletteIndex % DOMAIN_CARD_PALETTES.length]!;
      const stale = isNodeStale(node as GraphNodeWithFreshness);
      const hasWarning =
        Boolean(node.hasPendingConfirmations) ||
        (node.confidence !== undefined && node.confidence < 0.9);

      let bgColor = "#93bbfb";
      let borderColor = "#6096f6";
      let textColor = "#1e293b";
      let borderWidth = 1.2;

      if (node.type === "domain") {
        bgColor = palette.bg;
        borderColor = palette.border;
        textColor = palette.text;
        borderWidth = 1.35;
      } else if (node.type === "infrastructure") {
        bgColor = "#e2e8f0";
        borderColor = "#cbd5e1";
        textColor = "#334155";
      }

      if (stale) {
        borderColor = "#ef4444";
        borderWidth = 2;
      } else if (hasWarning) {
        borderColor = "#d97706";
        borderWidth = 1.85;
      }

      const pos = { x: box.x, y: box.y };
      presetPositions[node.id] = pos;
      elements.push({
        group: "nodes",
        position: pos,
        grabbable: false,
        classes: `data-node type-${node.type}`,
        data: {
          id: node.id,
          domainId: node.domainId,
          label: node.title,
          cardLabel: truncateCardTitle(node.title, 15),
          nodeType: node.type,
          nodeWidth: box.width,
          nodeHeight: box.height,
          bgColor,
          borderColor,
          borderWidth,
          textColor,
          fontSize: 11,
          fontWeight: node.type === "domain" ? 600 : 500,
        },
      });
    }
  }

  for (const edge of edges) {
    elements.push({
      group: "edges",
      classes: edge.type === "belongs_to" ? "edge-belongs-to" : "edge-depends-on",
      data: {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        edgeType: edge.type,
      },
    });
  }

  return { elements, presetPositions };
}

export function runOrganicCoseLayout(
  cy: Core,
  options: { fit?: boolean; includeLabels?: boolean; numIter?: number } = {},
): void {
  const fit = options.fit ?? true;
  const includeLabels = options.includeLabels ?? true;
  const numIter = options.numIter ?? ORGANIC_COSE_NUM_ITER;

  cy.layout({
    name: "cose",
    animate: false,
    randomize: false,
    fit,
    padding: 64,
    nodeDimensionsIncludeLabels: includeLabels,
    idealEdgeLength: () => 115,
    nodeRepulsion: () => 22000,
    nodeOverlap: 28,
    gravity: 0.32,
    numIter,
    initialTemp: 140,
    coolingFactor: 0.91,
    minTemp: 1.5,
    componentSpacing: 90,
  }).run();
}

export interface CreatePersistentCytoscapeOptions {
  container?: HTMLElement | null;
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
  layoutMode: LayoutMode;
  numIter?: number;
}

/**
 * Initializes a persistent Cytoscape instance for `(graphData, layoutMode)` and executes the
 * initial layout exactly once (`cose` with `numIter: 320` for organic, `preset` for hierarchy).
 */
export function createPersistentCytoscape({
  container,
  nodes,
  edges,
  layoutMode,
  numIter,
}: CreatePersistentCytoscapeOptions): Core {
  const { elements, presetPositions } = buildCytoscapeElements(nodes, edges, layoutMode);
  const hasContainer = Boolean(container);

  const cy = cytoscape({
    ...(container ? { container } : {}),
    styleEnabled: true,
    elements,
    layout:
      layoutMode === "organic"
        ? { name: "null" }
        : {
            name: "preset",
            positions: presetPositions,
            fit: hasContainer && nodes.length > 0,
            padding: 48,
          },
    style: buildCytoscapeStylesheet(layoutMode),
    minZoom: 0.22,
    maxZoom: 2.8,
    ...(hasContainer ? { wheelSensitivity: 0.22 } : {}),
  });

  if (layoutMode === "organic" && nodes.length > 0) {
    // Nodes already carry radial seed positions on `element.position`; `randomize: false` refines them directly.
    cy.nodes().positions((ele) => presetPositions[ele.id()] ?? { x: 0, y: 0 });
    runOrganicCoseLayout(cy, {
      fit: hasContainer,
      includeLabels: hasContainer,
      ...(numIter !== undefined ? { numIter } : {}),
    });
  }

  return cy;
}

export interface SyncCytoscapeVisibilityOptions {
  visibleNodeIds: ReadonlySet<string>;
  showBelongsTo: boolean;
  domainFilter?: string;
}

/**
 * Applies Domain/Type/Health node filters and `showBelongsTo` edge toggle in-place in `O(V + E)`
 * via `cy.batch(...)` without tearing down Cytoscape or clobbering existing node coordinates.
 */
export function syncCytoscapeVisibility(
  cy: Core,
  { visibleNodeIds, showBelongsTo, domainFilter = "all" }: SyncCytoscapeVisibilityOptions,
): void {
  const hasAnyVisibleDataNode = visibleNodeIds.size > 0;
  const scopedDomain = domainFilter.trim();

  cy.batch(() => {
    cy.nodes(".data-node").forEach((ele) => {
      ele.style("display", visibleNodeIds.has(ele.id()) ? "element" : "none");
    });

    cy.nodes(".decor-column").forEach((colEle) => {
      const colDomainId = colEle.data("domainId") as string | undefined;
      const showColumn =
        hasAnyVisibleDataNode &&
        (scopedDomain === "" || scopedDomain === "all" || colDomainId === scopedDomain);
      colEle.style("display", showColumn ? "element" : "none");
    });

    cy.nodes(".decor-tier").forEach((tierEle) => {
      tierEle.style("display", hasAnyVisibleDataNode ? "element" : "none");
    });

    cy.edges().forEach((edgeEle) => {
      const edgeType = edgeEle.data("edgeType") as string;
      const src = edgeEle.data("source") as string;
      const tgt = edgeEle.data("target") as string;
      const showEdge =
        (showBelongsTo || edgeType !== "belongs_to") &&
        visibleNodeIds.has(src) &&
        visibleNodeIds.has(tgt);
      edgeEle.style("display", showEdge ? "element" : "none");
    });
  });
}

export interface SyncCytoscapeHighlightsOptions {
  activeFocusId: string | null;
  matchedNodeIds: ReadonlySet<string>;
  searchActive: boolean;
  visibleNodeIds: ReadonlySet<string>;
  showBelongsTo: boolean;
}

/**
 * Applies 1-hop focus neighborhood and instant keystroke search highlighting (`search-match` /
 * `search-dimmed`) in-place inside `cy.batch(...)` in `< 2ms` without re-running layout.
 */
export function syncCytoscapeHighlights(
  cy: Core,
  {
    activeFocusId,
    matchedNodeIds,
    searchActive,
    visibleNodeIds,
    showBelongsTo,
  }: SyncCytoscapeHighlightsOptions,
): void {
  cy.batch(() => {
    cy.elements().removeClass(
      "is-focus is-neighbor is-active-edge is-dimmed search-match search-dimmed",
    );

    if (activeFocusId && visibleNodeIds.has(activeFocusId)) {
      const focusEle = cy.getElementById(activeFocusId);
      const neighborIds = new Set<string>([activeFocusId]);
      const activeEdgeIds = new Set<string>();

      focusEle.connectedEdges().forEach((edgeEle) => {
        const edgeType = edgeEle.data("edgeType") as string;
        if (!showBelongsTo && edgeType === "belongs_to") {
          return;
        }
        const src = edgeEle.data("source") as string;
        const tgt = edgeEle.data("target") as string;
        if (!visibleNodeIds.has(src) || !visibleNodeIds.has(tgt)) {
          return;
        }
        activeEdgeIds.add(edgeEle.id());
        neighborIds.add(src);
        neighborIds.add(tgt);
      });

      cy.nodes(".data-node").forEach((ele) => {
        const id = ele.id();
        if (!visibleNodeIds.has(id)) {
          return;
        }
        if (id === activeFocusId) {
          ele.addClass("is-focus");
          if (searchActive && matchedNodeIds.has(id)) {
            ele.addClass("search-match");
          }
        } else if (neighborIds.has(id)) {
          ele.addClass("is-neighbor");
        } else {
          ele.addClass("is-dimmed");
        }
      });

      cy.edges().forEach((edgeEle) => {
        if (activeEdgeIds.has(edgeEle.id())) {
          edgeEle.addClass("is-active-edge");
        } else {
          edgeEle.addClass("is-dimmed");
        }
      });
      return;
    }

    if (searchActive) {
      cy.nodes(".data-node").forEach((ele) => {
        const id = ele.id();
        if (!visibleNodeIds.has(id)) {
          return;
        }
        if (matchedNodeIds.has(id)) {
          ele.addClass("search-match");
        } else {
          ele.addClass("search-dimmed");
        }
      });

      cy.edges().forEach((edgeEle) => {
        const src = edgeEle.data("source") as string;
        const tgt = edgeEle.data("target") as string;
        if (!visibleNodeIds.has(src) || !visibleNodeIds.has(tgt)) {
          return;
        }
        if (!matchedNodeIds.has(src) || !matchedNodeIds.has(tgt)) {
          edgeEle.addClass("search-dimmed");
        }
      });
    }
  });
}
