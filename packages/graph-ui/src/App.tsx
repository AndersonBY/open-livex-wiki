import type { GraphData } from "@open-livex-wiki/core/browser";
import {
  AlertCircle,
  Command,
  Maximize2,
  Minus,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GraphCanvas, type GraphCanvasHandle } from "./components/GraphCanvas.js";
import { GuideModal } from "./components/GuideModal.js";
import { NodeDetailDrawer } from "./components/NodeDetailDrawer.js";
import { createDemoGraphData } from "./demo-data.js";
import {
  filterGraphElements,
  formatNodeCountIndicator,
  type HealthFilter,
  type LayoutMode,
  matchesSearchQuery,
  type NodeTypeFilter,
  parseGraphDataPayload,
  searchGraphNodes,
} from "./graph-logic.js";

declare global {
  interface Window {
    __LIVEX_GRAPH_DATA__?: unknown;
  }
}

export interface AppProps {
  initialData?: GraphData;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; data: GraphData; isDemo: boolean }
  | { status: "error"; message: string };

export function App({ initialData }: AppProps) {
  const [loadState, setLoadState] = useState<LoadState>(() => {
    if (initialData) {
      return { status: "ready", data: initialData, isDemo: false };
    }
    if (typeof window !== "undefined" && window.__LIVEX_GRAPH_DATA__ !== undefined) {
      const parsed = parseGraphDataPayload(window.__LIVEX_GRAPH_DATA__);
      if (parsed.success) {
        return { status: "ready", data: parsed.data, isDemo: false };
      }
      return {
        status: "error",
        message: `window.__LIVEX_GRAPH_DATA__ 格式不符合 livex-graph/v1 契约：${parsed.message}`,
      };
    }
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("demo") === "1") {
        return { status: "ready", data: createDemoGraphData(), isDemo: true };
      }
    }
    return { status: "loading" };
  });

  const [layoutMode, setLayoutMode] = useState<LayoutMode>("organic");
  const [showBelongsTo, setShowBelongsTo] = useState(true);
  const [domainFilter, setDomainFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<NodeTypeFilter>("all");
  const [healthFilter, setHealthFilter] = useState<HealthFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const canvasRef = useRef<GraphCanvasHandle | null>(null);

  const fetchGraphJson = useCallback((signal?: AbortSignal) => {
    setLoadState({ status: "loading" });

    fetch("./graph.json", { cache: "no-store", ...(signal ? { signal } : {}) })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} (${res.statusText || "无法读取 ./graph.json"})`);
        }
        const raw: unknown = await res.json();
        const parsed = parseGraphDataPayload(raw);
        if (!parsed.success) {
          throw new Error(`graph.json 数据契约校验失败：${parsed.message}`);
        }
        if (!signal?.aborted) {
          setLoadState({ status: "ready", data: parsed.data, isDemo: false });
        }
      })
      .catch((err: unknown) => {
        if (signal?.aborted) {
          return;
        }
        const detail = err instanceof Error ? err.message : String(err);
        setLoadState({
          status: "error",
          message: `未能加载 ./graph.json（${detail}）。请确认已通过 olw graph serve 启动服务，或已执行 olw graph build 生成图谱产物。`,
        });
      });
  }, []);

  // Fetch `./graph.json` when neither initialData, window.__LIVEX_GRAPH_DATA__, nor ?demo=1 was used
  useEffect(() => {
    if (initialData) {
      setLoadState({ status: "ready", data: initialData, isDemo: false });
      return;
    }
    if (typeof window === "undefined") {
      return;
    }
    if (window.__LIVEX_GRAPH_DATA__ !== undefined) {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("demo") === "1") {
      setLoadState({ status: "ready", data: createDemoGraphData(), isDemo: true });
      return;
    }

    const controller = new AbortController();
    fetchGraphJson(controller.signal);
    return () => {
      controller.abort();
    };
  }, [initialData, fetchGraphJson]);

  // Global Cmd+K / Ctrl+K shortcut for search bar
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const graphData = loadState.status === "ready" ? loadState.data : null;

  const domainOptions = useMemo(() => {
    if (!graphData) return [];
    return graphData.nodes
      .filter((n) => n.type === "domain")
      .slice()
      .sort((a, b) => a.domainId.localeCompare(b.domainId));
  }, [graphData]);

  // Decouple structural filter visibility (`domain`, `type`, `health`, `showBelongsTo`) from search keystrokes
  const visibilityState = useMemo(() => {
    if (!graphData) {
      return {
        nodes: [],
        edges: [],
        visibleNodeIds: new Set<string>(),
      };
    }
    const filtered = filterGraphElements(graphData, {
      domainId: domainFilter,
      nodeType: typeFilter,
      health: healthFilter,
      showBelongsTo,
    });
    return {
      nodes: filtered.nodes,
      edges: filtered.edges,
      visibleNodeIds: filtered.visibleNodeIds,
    };
  }, [graphData, domainFilter, typeFilter, healthFilter, showBelongsTo]);

  // Compute search match set independently in O(V) per keystroke without rebuilding Cytoscape or filter arrays
  const matchedNodeIds = useMemo(() => {
    const matched = new Set<string>();
    const trimmedSearch = searchQuery.trim();
    if (!trimmedSearch || visibilityState.nodes.length === 0) {
      return matched;
    }
    for (const node of visibilityState.nodes) {
      if (matchesSearchQuery(node, trimmedSearch)) {
        matched.add(node.id);
      }
    }
    return matched;
  }, [visibilityState.nodes, searchQuery]);

  const searchResults = useMemo(() => {
    if (!graphData || !searchQuery.trim()) {
      return [];
    }
    return searchGraphNodes(graphData, searchQuery, 10);
  }, [graphData, searchQuery]);

  const selectedNode = useMemo(() => {
    if (!graphData || !selectedNodeId) return null;
    return graphData.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [graphData, selectedNodeId]);

  const hasActiveFilters =
    domainFilter !== "all" ||
    typeFilter !== "all" ||
    healthFilter !== "all" ||
    searchQuery.trim().length > 0;

  const handleJumpToNode = (nodeId: string) => {
    if (!graphData) return;
    const target = graphData.nodes.find((n) => n.id === nodeId);
    if (!target) return;

    // Ensure target is not hidden by restrictive filters when explicitly jumped to
    if (domainFilter !== "all" && domainFilter !== target.domainId) {
      setDomainFilter("all");
    }
    if (typeFilter !== "all" && typeFilter !== target.type) {
      setTypeFilter("all");
    }
    if (healthFilter !== "all") {
      setHealthFilter("all");
    }

    setSelectedNodeId(nodeId);
    setSearchFocused(false);
    requestAnimationFrame(() => {
      canvasRef.current?.focusNode(nodeId);
    });
  };

  const activateDemoMode = () => {
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("demo", "1");
      window.history.replaceState({}, "", url.toString());
    }
    setLoadState({ status: "ready", data: createDemoGraphData(), isDemo: true });
  };

  const isMac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || "");

  if (loadState.status === "loading") {
    return (
      <div
        className="flex h-screen w-screen flex-col items-center justify-center bg-slate-50 text-slate-700"
        data-testid="graph-loading"
      >
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-slate-200 bg-white px-8 py-7 shadow-sm">
          <div className="flex h-11 w-11 animate-pulse items-center justify-center rounded-full bg-slate-900 text-white">
            <Network className="h-5 w-5" />
          </div>
          <div className="text-sm font-semibold text-slate-900">正在加载业务知识图谱…</div>
          <div className="text-xs text-slate-400">读取 ./graph.json（livex-graph/v1）</div>
        </div>
      </div>
    );
  }

  if (loadState.status === "error" || !graphData) {
    return (
      <div
        className="flex h-screen w-screen items-center justify-center bg-slate-50 p-6 text-slate-800"
        data-testid="graph-error"
      >
        <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-lg">
          <div className="flex items-start gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
              <AlertCircle className="h-5 w-5" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-base font-bold text-slate-900">无法加载知识图谱数据</h1>
              <p className="text-xs leading-relaxed text-slate-600">
                {loadState.status === "error" ? loadState.message : "未知数据异常"}
              </p>
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5 font-mono text-[11.5px] text-slate-700 space-y-1">
            <div className="font-sans text-[11px] font-semibold text-slate-500">推荐修复命令：</div>
            <div>$ olw graph serve --wiki ./path/to/wiki --port 4173</div>
            <div>$ olw graph build --wiki ./path/to/wiki --out ./dist-graph</div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={activateDemoMode}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
              预览内置示例图谱 (?demo=1)
            </button>
            <button
              type="button"
              onClick={() => fetchGraphJson()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新加载 ./graph.json
            </button>
          </div>
        </div>
      </div>
    );
  }

  const totalDataNodeCount = graphData.nodes.length;
  const visibleDataNodeCount = visibilityState.visibleNodeIds.size;
  const isNodeFiltered = visibleDataNodeCount < totalDataNodeCount;
  const nodeCountLabel = formatNodeCountIndicator(visibleDataNodeCount, totalDataNodeCount);
  const searchActive = searchQuery.trim().length > 0;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#fbfcfe] text-slate-900 select-none">
      {/* Top Header Bar (matching img-12.jpg & img-13.jpg) */}
      <header className="z-30 flex h-15 shrink-0 items-center justify-between gap-4 border-b border-slate-200/85 bg-white px-5">
        {/* Left: Graph Badge + Title + Subtitle */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white shadow-xs">
            <Network className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[15px] font-bold tracking-tight text-slate-900">
                业务知识图谱
              </h1>
              {loadState.isDemo && (
                <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-600">
                  DEMO
                </span>
              )}
            </div>
            <p className="truncate text-[11.5px] text-slate-500">
              {graphData.wikiName} · 领域、场景与共享知识
            </p>
          </div>
        </div>

        {/* Center: Pill Search Input + Shortcut Badge + Instant Dropdown */}
        <div className="relative w-full max-w-xl">
          <div className="flex items-center rounded-full border border-slate-200/95 bg-slate-50/80 px-3.5 py-1.5 transition-all focus-within:border-indigo-400 focus-within:bg-white focus-within:ring-2 focus-within:ring-indigo-100">
            <Search className="mr-2 h-3.5 w-3.5 shrink-0 text-slate-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 160)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setSearchQuery("");
                  setSearchFocused(false);
                  searchInputRef.current?.blur();
                } else if (e.key === "Enter" && searchResults.length > 0) {
                  handleJumpToNode(searchResults[0]!.id);
                }
              }}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索领域、场景、知识、别名或 Entry ID"
              className="w-full bg-transparent text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none"
              data-testid="graph-search-input"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="mr-1.5 rounded p-0.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700"
                aria-label="清空搜索"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <kbd className="inline-flex shrink-0 items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-slate-400">
              {isMac ? (
                <>
                  <Command className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>K</span>
                </>
              ) : (
                "Ctrl+K"
              )}
            </kbd>
          </div>

          {/* Typeahead Search Results Dropdown */}
          {searchFocused && searchActive && (
            <div
              className="absolute top-full right-0 left-0 z-50 mt-1.5 max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl"
              data-testid="search-dropdown"
            >
              {searchResults.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-slate-400">
                  未找到匹配「{searchQuery}」的领域、场景或共享知识
                </div>
              ) : (
                searchResults.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleJumpToNode(item.id);
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs transition-colors hover:bg-slate-50"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{
                          backgroundColor:
                            item.type === "domain"
                              ? "#f59e0b"
                              : item.type === "scene"
                                ? "#6096f6"
                                : "#94a3b8",
                        }}
                      />
                      <span className="truncate font-semibold text-slate-900">{item.title}</span>
                      {item.aliases.length > 0 && (
                        <span className="truncate text-[11px] text-slate-400">
                          ({item.aliases.slice(0, 2).join(" / ")})
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-[10.5px] text-slate-400">
                      {item.id}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Right: Clean Stat Counters Pill */}
        <div
          className="hidden shrink-0 items-center gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs shadow-2xs md:flex"
          data-testid="graph-stats-pill"
        >
          <span>
            <strong className="font-bold text-slate-900 tabular-nums">
              {graphData.stats.domainCount}
            </strong>{" "}
            <span className="text-slate-500">领域</span>
          </span>
          <span className="h-3 w-px bg-slate-200" />
          <span>
            <strong className="font-bold text-slate-900 tabular-nums">
              {graphData.stats.sceneCount}
            </strong>{" "}
            <span className="text-slate-500">场景</span>
          </span>
          <span className="h-3 w-px bg-slate-200" />
          <span>
            <strong className="font-bold text-slate-900 tabular-nums">
              {graphData.stats.infrastructureCount}
            </strong>{" "}
            <span className="text-slate-500">知识</span>
          </span>
          <span className="h-3 w-px bg-slate-200" />
          <span>
            <strong className="font-bold text-slate-900 tabular-nums">
              {graphData.stats.dependencyEdgeCount}
            </strong>{" "}
            <span className="text-slate-500">依赖</span>
          </span>
        </div>
      </header>

      {/* Main Workspace: Interactive Canvas + Overlays + Slide-Over Detail Drawer */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="relative flex min-w-0 flex-1 flex-col">
          {/* Floating Top-Left Legend & Filter Pills */}
          <div className="pointer-events-none absolute top-3.5 left-4 z-20 flex flex-col items-start gap-2">
            {/* Legend Pill */}
            <div className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-lg border border-slate-200/90 bg-white/95 px-3 py-1.5 text-[11.5px] text-slate-600 shadow-2xs backdrop-blur-xs">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#f59e0b]" />
                <span>领域</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#6096f6]" />
                <span>场景</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#94a3b8]" />
                <span>知识</span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-500">
                <span className="inline-block w-4 border-t border-dashed border-slate-400" />
                <span>领域归属</span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-600">
                <span className="inline-block w-4 border-t border-slate-500" />
                <span>直接依赖</span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-amber-800">
                <span className="h-2.5 w-2.5 rounded-full border-2 border-rose-500 bg-amber-200" />
                <span>待更新 / 待确认</span>
              </span>
            </div>

            {/* Compact Filter Selects */}
            <div className="pointer-events-auto flex flex-wrap items-center gap-2">
              <select
                value={domainFilter}
                onChange={(e) => setDomainFilter(e.target.value)}
                aria-label="按领域筛选"
                data-testid="filter-domain"
                className="rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-xs text-slate-700 shadow-2xs focus:border-indigo-400 focus:outline-none"
              >
                <option value="all">全部领域</option>
                {domainOptions.map((dom) => (
                  <option key={dom.domainId} value={dom.domainId}>
                    {dom.title} ({dom.domainId})
                  </option>
                ))}
              </select>

              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as NodeTypeFilter)}
                aria-label="按节点类型筛选"
                data-testid="filter-type"
                className="rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-xs text-slate-700 shadow-2xs focus:border-indigo-400 focus:outline-none"
              >
                <option value="all">全部类型</option>
                <option value="domain">领域</option>
                <option value="scene">场景</option>
                <option value="infrastructure">知识</option>
              </select>

              <select
                value={healthFilter}
                onChange={(e) => setHealthFilter(e.target.value as HealthFilter)}
                aria-label="按健康状态筛选"
                data-testid="filter-health"
                className="rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-xs text-slate-700 shadow-2xs focus:border-indigo-400 focus:outline-none"
              >
                <option value="all">全部状态</option>
                <option value="stale">待更新 · Stale</option>
                <option value="fresh">已回源核验 · Fresh</option>
                <option value="unverified">静态快照 · 未连仓核验</option>
                <option value="pending">含待确认项</option>
                <option value="low_confidence">低置信度 &lt;0.9</option>
              </select>

              {isNodeFiltered && (
                <span
                  data-testid="filter-node-count"
                  className="rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-xs font-medium text-slate-700 tabular-nums shadow-2xs"
                >
                  {nodeCountLabel}
                </span>
              )}

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setDomainFilter("all");
                    setTypeFilter("all");
                    setHealthFilter("all");
                    setSearchQuery("");
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  重置筛选
                </button>
              )}
            </div>
          </div>

          {/* Floating Top-Right Layout Controls & Guide Trigger */}
          <div className="pointer-events-none absolute top-3.5 right-4 z-20 flex flex-col items-end gap-2">
            <div className="pointer-events-auto flex items-center gap-2">
              {/* Layout Switcher */}
              <fieldset
                data-testid="layout-switcher"
                aria-label="布局模式切换"
                className="m-0 inline-flex items-center rounded-lg border border-slate-200 bg-white p-0.5 shadow-2xs"
              >
                <button
                  type="button"
                  onClick={() => setLayoutMode("organic")}
                  aria-pressed={layoutMode === "organic"}
                  data-testid="layout-organic"
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    layoutMode === "organic"
                      ? "bg-slate-900 text-white shadow-2xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  有机布局
                </button>
                <button
                  type="button"
                  onClick={() => setLayoutMode("hierarchy")}
                  aria-pressed={layoutMode === "hierarchy"}
                  data-testid="layout-hierarchy"
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    layoutMode === "hierarchy"
                      ? "bg-slate-900 text-white shadow-2xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  依赖层次
                </button>
              </fieldset>

              {/* Belongs-to Toggle Switch */}
              <button
                type="button"
                role="switch"
                aria-checked={showBelongsTo}
                data-testid="toggle-belongs-to"
                onClick={() => setShowBelongsTo((v) => !v)}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:bg-slate-50"
              >
                <span
                  className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                    showBelongsTo ? "bg-blue-600" : "bg-slate-300"
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                      showBelongsTo ? "translate-x-3.5" : "translate-x-0.5"
                    }`}
                  />
                </span>
                <span>领域归属</span>
              </button>
            </div>

            {/* Guide Modal Trigger */}
            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              data-testid="open-guide-button"
              className="pointer-events-auto inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-3 py-1.5 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 hover:text-slate-900"
            >
              <span>查看说明</span>
              <span aria-hidden="true">→</span>
            </button>
          </div>

          {/* Interactive Persistent Cytoscape Canvas */}
          <GraphCanvas
            ref={canvasRef}
            nodes={graphData.nodes}
            edges={graphData.edges}
            visibleNodeIds={visibilityState.visibleNodeIds}
            showBelongsTo={showBelongsTo}
            domainFilter={domainFilter}
            layoutMode={layoutMode}
            selectedNodeId={selectedNodeId}
            matchedNodeIds={matchedNodeIds}
            searchActive={searchActive}
            onSelectNode={setSelectedNodeId}
          />

          {/* Floating Bottom-Left Zoom Controls */}
          <div className="pointer-events-auto absolute bottom-3.5 left-4 z-20 inline-flex items-center divide-x divide-slate-100 rounded-lg border border-slate-200 bg-white shadow-2xs">
            <button
              type="button"
              onClick={() => canvasRef.current?.zoomIn()}
              className="p-2 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
              title="放大 (Zoom In)"
              aria-label="放大"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => canvasRef.current?.zoomOut()}
              className="p-2 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
              title="缩小 (Zoom Out)"
              aria-label="缩小"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => canvasRef.current?.fit()}
              className="p-2 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
              title="适配画布 (Fit to Screen)"
              aria-label="适配画布"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedNodeId(null);
                canvasRef.current?.resetLayout();
              }}
              className="p-2 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
              title="重排布局 (Reset Layout)"
              aria-label="重排布局"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Right-Side Node Detail Inspector Drawer */}
        <NodeDetailDrawer
          node={selectedNode}
          graphData={graphData}
          onClose={() => setSelectedNodeId(null)}
          onSelectNode={handleJumpToNode}
        />
      </div>

      {/* Bottom Status Bar (matching img-12.jpg & img-13.jpg + filtered node count indicator) */}
      <footer className="z-30 flex h-7 shrink-0 items-center justify-between border-t border-slate-200/80 bg-white px-4 text-[11px] text-slate-500">
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span>v0.2.0 · 保留节点类型、归属与直接依赖</span>
          <span className="text-slate-300">|</span>
          <span data-testid="footer-node-count" className="font-medium text-slate-700 tabular-nums">
            {nodeCountLabel}
          </span>
          {searchActive && (
            <span className="text-indigo-600 tabular-nums">· 搜索命中 {matchedNodeIds.size}</span>
          )}
        </div>
        <div className="font-mono text-slate-400">snapshot: {graphData.snapshot || "local"}</div>
      </footer>

      {/* Guide Modal */}
      <GuideModal open={guideOpen} onClose={() => setGuideOpen(false)} />
    </div>
  );
}
