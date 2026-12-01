import type { GraphEdge, GraphNode } from "@open-livex-wiki/core/browser";
import type { Core } from "cytoscape";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  createPersistentCytoscape,
  ORGANIC_COSE_NUM_ITER,
  runOrganicCoseLayout,
  syncCytoscapeHighlights,
  syncCytoscapeVisibility,
} from "../cytoscape-sync.js";
import { computeOrganicSeedPositions, type LayoutMode } from "../graph-logic.js";

export interface GraphCanvasHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
  resetLayout: () => void;
  focusNode: (nodeId: string) => void;
}

export interface GraphCanvasProps {
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
  visibleNodeIds: ReadonlySet<string>;
  showBelongsTo: boolean;
  domainFilter: string;
  layoutMode: LayoutMode;
  selectedNodeId: string | null;
  matchedNodeIds: ReadonlySet<string>;
  searchActive: boolean;
  onSelectNode: (nodeId: string | null) => void;
}

export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas(
  {
    nodes,
    edges,
    visibleNodeIds,
    showBelongsTo,
    domainFilter,
    layoutMode,
    selectedNodeId,
    matchedNodeIds,
    searchActive,
    onSelectNode,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const onSelectRef = useRef(onSelectNode);
  onSelectRef.current = onSelectNode;

  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const hoveredNode =
    hoveredNodeId && visibleNodeIds.has(hoveredNodeId)
      ? (nodeMap.get(hoveredNodeId) ?? null)
      : null;

  // Keep latest filter & highlight snapshots in refs so initial mount / layoutMode switch
  // applies active filters & search classes before first paint without triggering rebuilds.
  const latestVisibilityRef = useRef({ visibleNodeIds, showBelongsTo, domainFilter });
  latestVisibilityRef.current = { visibleNodeIds, showBelongsTo, domainFilter };

  const latestHighlightRef = useRef({
    hoveredNodeId,
    selectedNodeId,
    matchedNodeIds,
    searchActive,
    visibleNodeIds,
    showBelongsTo,
  });
  latestHighlightRef.current = {
    hoveredNodeId,
    selectedNodeId,
    matchedNodeIds,
    searchActive,
    visibleNodeIds,
    showBelongsTo,
  };

  // Build Cytoscape instance & run layout ONLY when `nodes`/`edges` (graphData) or `layoutMode` change!
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const cy = createPersistentCytoscape({
      container,
      nodes,
      edges,
      layoutMode,
    });

    cyRef.current = cy;

    // Immediately sync current visibility & highlight state onto the freshly created instance
    const vis = latestVisibilityRef.current;
    syncCytoscapeVisibility(cy, {
      visibleNodeIds: vis.visibleNodeIds,
      showBelongsTo: vis.showBelongsTo,
      domainFilter: vis.domainFilter,
    });

    const hl = latestHighlightRef.current;
    const activeFocusId =
      hl.hoveredNodeId && hl.visibleNodeIds.has(hl.hoveredNodeId)
        ? hl.hoveredNodeId
        : hl.selectedNodeId && hl.visibleNodeIds.has(hl.selectedNodeId)
          ? hl.selectedNodeId
          : null;
    syncCytoscapeHighlights(cy, {
      activeFocusId,
      matchedNodeIds: hl.matchedNodeIds,
      searchActive: hl.searchActive,
      visibleNodeIds: hl.visibleNodeIds,
      showBelongsTo: hl.showBelongsTo,
    });

    cy.on("tap", "node.data-node", (evt) => {
      const clickedId = evt.target.id() as string;
      onSelectRef.current(clickedId);
    });

    cy.on("tap", (evt) => {
      if (evt.target === cy) {
        onSelectRef.current(null);
      }
    });

    cy.on("mouseover", "node.data-node", (evt) => {
      container.style.cursor = "pointer";
      setHoveredNodeId(evt.target.id() as string);
    });

    cy.on("mouseout", "node.data-node", () => {
      container.style.cursor = "default";
      setHoveredNodeId(null);
    });

    const resizeObserver = new ResizeObserver(() => {
      if (cyRef.current && !cyRef.current.destroyed()) {
        cyRef.current.resize();
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      setHoveredNodeId(null);
      cy.destroy();
      cyRef.current = null;
    };
  }, [nodes, edges, layoutMode]);

  // Apply Domain / Type / Health filters & `showBelongsTo` toggle dynamically in O(V+E) without layout rebuild
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || cy.destroyed()) {
      return;
    }
    syncCytoscapeVisibility(cy, {
      visibleNodeIds,
      showBelongsTo,
      domainFilter,
    });
  }, [visibleNodeIds, showBelongsTo, domainFilter]);

  // Apply 1-hop neighborhood & instant keystroke search highlighting (`search-match` / `search-dimmed`)
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || cy.destroyed()) {
      return;
    }

    const activeFocusId =
      hoveredNodeId && visibleNodeIds.has(hoveredNodeId)
        ? hoveredNodeId
        : selectedNodeId && visibleNodeIds.has(selectedNodeId)
          ? selectedNodeId
          : null;

    syncCytoscapeHighlights(cy, {
      activeFocusId,
      matchedNodeIds,
      searchActive,
      visibleNodeIds,
      showBelongsTo,
    });
  }, [hoveredNodeId, selectedNodeId, matchedNodeIds, searchActive, visibleNodeIds, showBelongsTo]);

  useImperativeHandle(
    ref,
    () => ({
      zoomIn: () => {
        const cy = cyRef.current;
        if (!cy) return;
        const center = { x: cy.width() / 2, y: cy.height() / 2 };
        cy.zoom({ level: Math.min(cy.maxZoom(), cy.zoom() * 1.24), renderedPosition: center });
      },
      zoomOut: () => {
        const cy = cyRef.current;
        if (!cy) return;
        const center = { x: cy.width() / 2, y: cy.height() / 2 };
        cy.zoom({ level: Math.max(cy.minZoom(), cy.zoom() / 1.24), renderedPosition: center });
      },
      fit: () => {
        const cy = cyRef.current;
        if (!cy) return;
        const visibleEles = cy.elements(":visible");
        if (visibleEles.length === 0) return;
        cy.fit(visibleEles, layoutMode === "organic" ? 60 : 48);
      },
      resetLayout: () => {
        const cy = cyRef.current;
        if (!cy || cy.nodes().length === 0) return;
        if (layoutMode === "organic") {
          const seedPositions = computeOrganicSeedPositions(nodes);
          cy.batch(() => {
            cy.nodes(".data-node").forEach((ele) => {
              const pt = seedPositions[ele.id()];
              if (pt) {
                ele.position(pt);
              }
            });
          });
          runOrganicCoseLayout(cy, {
            fit: true,
            includeLabels: true,
            numIter: ORGANIC_COSE_NUM_ITER,
          });
        } else {
          const visibleEles = cy.elements(":visible");
          if (visibleEles.length > 0) {
            cy.fit(visibleEles, 48);
          }
        }
      },
      focusNode: (nodeId: string) => {
        const cy = cyRef.current;
        if (!cy) return;
        const target = cy.getElementById(nodeId);
        if (target && target.length > 0) {
          cy.animate(
            {
              center: { eles: target },
              zoom: Math.max(cy.zoom(), 1.05),
            },
            { duration: 220 },
          );
        }
      },
    }),
    [layoutMode, nodes],
  );

  return (
    <div className="relative h-full w-full flex-1 overflow-hidden livex-canvas-bg">
      <div
        ref={containerRef}
        className="h-full w-full"
        data-testid="graph-canvas"
        data-layout-mode={layoutMode}
      />

      {visibleNodeIds.size === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="rounded-xl border border-slate-200 bg-white/95 px-5 py-4 text-center shadow-sm">
            <p className="text-sm font-medium text-slate-700">当前筛选条件下无匹配节点</p>
            <p className="mt-1 text-xs text-slate-400">可调整左上角领域、类型或健康状态筛选条件</p>
          </div>
        </div>
      )}

      {/* Lightweight Hover Tooltip */}
      {hoveredNode && (
        <div className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-xl border border-slate-200/90 bg-white/95 px-3.5 py-2 shadow-md backdrop-blur-xs max-w-md">
          <div className="flex items-center gap-2 text-xs">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{
                backgroundColor:
                  hoveredNode.type === "domain"
                    ? "#f59e0b"
                    : hoveredNode.type === "scene"
                      ? "#6096f6"
                      : "#94a3b8",
              }}
            />
            <span className="font-semibold text-slate-900">{hoveredNode.title}</span>
            <span className="font-mono text-[10.5px] text-slate-400">{hoveredNode.id}</span>
          </div>
          {hoveredNode.summary && (
            <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-500">{hoveredNode.summary}</p>
          )}
        </div>
      )}
    </div>
  );
});
