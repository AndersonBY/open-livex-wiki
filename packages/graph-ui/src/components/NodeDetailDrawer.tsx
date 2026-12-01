import type { GraphData, GraphNode } from "@open-livex-wiki/core/browser";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileCode2,
  FileText,
  FolderGit2,
  HelpCircle,
  Loader2,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchNodeMarkdownLazy,
  type FreshnessStatus,
  type GraphNodeWithFreshness,
  resolveNodeFreshness,
} from "../graph-logic.js";
import { MarkdownViewer } from "./MarkdownViewer.js";

export interface NodeDetailDrawerProps {
  node: GraphNode | null;
  graphData: GraphData;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
}

function getTypeBadgeMeta(type: GraphNode["type"]): {
  label: string;
  dotColor: string;
  pillClass: string;
} {
  switch (type) {
    case "domain":
      return {
        label: "领域 · Domain",
        dotColor: "#f59e0b",
        pillClass: "border-amber-200 bg-amber-50 text-amber-900",
      };
    case "scene":
      return {
        label: "场景 · Scene",
        dotColor: "#6096f6",
        pillClass: "border-blue-200 bg-blue-50 text-blue-900",
      };
    case "infrastructure":
      return {
        label: "共享知识 · Infra",
        dotColor: "#94a3b8",
        pillClass: "border-slate-200 bg-slate-100 text-slate-800",
      };
  }
}

function getFreshnessPillClass(status: FreshnessStatus): string {
  switch (status) {
    case "stale":
      return "border-rose-200 bg-rose-50 text-rose-700";
    case "fresh":
      return "border-emerald-200 bg-emerald-50 text-emerald-700";
    case "unverified":
      return "border-slate-200 bg-slate-100 text-slate-600";
  }
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

type LazyMarkdownState =
  | { nodeId: string; status: "loading" }
  | { nodeId: string; status: "loaded"; markdown: string }
  | { nodeId: string; status: "unavailable" }
  | null;

export function NodeDetailDrawer({
  node,
  graphData,
  onClose,
  onSelectNode,
}: NodeDetailDrawerProps) {
  const [copiedId, setCopiedId] = useState(false);
  const [showRawMarkdown, setShowRawMarkdown] = useState(false);
  const [lazyMarkdownState, setLazyMarkdownState] = useState<LazyMarkdownState>(null);
  const markdownCacheRef = useRef<Map<string, string>>(new Map());

  const inlineMarkdown =
    node?.markdown !== undefined && node.markdown.trim().length > 0 ? node.markdown : null;

  // On-demand lazy fetch for large wikis built/served with `--no-markdown`
  useEffect(() => {
    if (!node || inlineMarkdown !== null) {
      setLazyMarkdownState(null);
      return;
    }

    const cached = markdownCacheRef.current.get(node.id);
    if (cached !== undefined) {
      setLazyMarkdownState({ nodeId: node.id, status: "loaded", markdown: cached });
      return;
    }

    const controller = new AbortController();
    setLazyMarkdownState({ nodeId: node.id, status: "loading" });

    void fetchNodeMarkdownLazy(node.id, {
      cache: markdownCacheRef.current,
      signal: controller.signal,
    }).then((result) => {
      if (result.status === "aborted") {
        return;
      }
      if (result.status === "loaded") {
        setLazyMarkdownState({
          nodeId: node.id,
          status: "loaded",
          markdown: result.markdown,
        });
      } else {
        setLazyMarkdownState({
          nodeId: node.id,
          status: "unavailable",
        });
      }
    });

    return () => {
      controller.abort();
    };
  }, [node, inlineMarkdown]);

  const nodeById = useMemo(
    () => new Map(graphData.nodes.map((item) => [item.id, item])),
    [graphData.nodes],
  );

  const derivedRelations = useMemo(() => {
    if (!node) {
      return {
        domainNode: undefined as GraphNode | undefined,
        ownedChildren: [] as GraphNode[],
        upstreamNodes: [] as Array<{ id: string; target?: GraphNode }>,
        downstreamNodes: [] as Array<{ id: string; target?: GraphNode }>,
      };
    }

    const domainNode = node.type !== "domain" ? nodeById.get(node.domainId) : undefined;
    const ownedChildren =
      node.type === "domain"
        ? graphData.nodes.filter(
            (item) => item.type !== "domain" && item.domainId === node.domainId,
          )
        : [];

    const upstreamIds = node.dependsOn ?? [];
    const upstreamNodes = upstreamIds.map((id) => ({ id, target: nodeById.get(id) }));

    // Use explicit `dependents` if present, otherwise derive from edges
    const explicitDependents = node.dependents;
    const downstreamIds =
      explicitDependents && explicitDependents.length > 0
        ? explicitDependents
        : graphData.edges
            .filter((e) => e.type === "depends_on" && e.target === node.id)
            .map((e) => e.source);

    const uniqueDownstreamIds = Array.from(new Set(downstreamIds)).sort();
    const downstreamNodes = uniqueDownstreamIds.map((id) => ({ id, target: nodeById.get(id) }));

    return {
      domainNode,
      ownedChildren,
      upstreamNodes,
      downstreamNodes,
    };
  }, [node, graphData.nodes, graphData.edges, nodeById]);

  if (!node) {
    return null;
  }

  const badge = getTypeBadgeMeta(node.type);
  const nodeWithFreshness = node as GraphNodeWithFreshness;
  const showFreshnessBadge =
    node.type !== "domain" ||
    node.stale === true ||
    nodeWithFreshness.freshnessStatus !== undefined;
  const freshness = resolveNodeFreshness(nodeWithFreshness);

  const resolvedMarkdown =
    inlineMarkdown ??
    (lazyMarkdownState?.nodeId === node.id && lazyMarkdownState.status === "loaded"
      ? lazyMarkdownState.markdown
      : null);
  const isMarkdownLoading =
    inlineMarkdown === null &&
    lazyMarkdownState?.nodeId === node.id &&
    lazyMarkdownState.status === "loading";
  const isMarkdownUnavailable =
    inlineMarkdown === null &&
    lazyMarkdownState?.nodeId === node.id &&
    lazyMarkdownState.status === "unavailable";

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(node.id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1500);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const breakdownEntries: Array<{ key: string; label: string; value: number }> =
    node.confidenceBreakdown
      ? [
          {
            key: "architecture",
            label: "架构完整性 Architecture",
            value: node.confidenceBreakdown.architecture,
          },
          { key: "chain", label: "链路覆盖度 Chain", value: node.confidenceBreakdown.chain },
          { key: "config", label: "动态配置 Config", value: node.confidenceBreakdown.config },
          {
            key: "experiment",
            label: "实验与灰度 Experiment",
            value: node.confidenceBreakdown.experiment,
          },
        ]
      : [];

  return (
    <aside
      className="flex h-full w-full max-w-[450px] shrink-0 flex-col border-l border-slate-200 bg-white shadow-xl z-30 select-text"
      data-testid="node-detail-drawer"
      aria-label="节点详情面板"
    >
      {/* Drawer Header */}
      <div className="border-b border-slate-200/90 bg-slate-50/60 px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badge.pillClass}`}
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: badge.dotColor }} />
              {badge.label}
            </span>

            {showFreshnessBadge && (
              <span
                data-testid="node-freshness-badge"
                data-freshness-status={freshness.status}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${getFreshnessPillClass(freshness.status)}`}
              >
                {freshness.status === "stale" ? (
                  <Clock className="h-3 w-3" />
                ) : freshness.status === "fresh" ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : (
                  <HelpCircle className="h-3 w-3" />
                )}
                {freshness.label}
              </span>
            )}

            {node.hasPendingConfirmations && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                <AlertTriangle className="h-3 w-3" />
                含待确认项
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-200/60 hover:text-slate-700"
            aria-label="关闭节点详情"
            data-testid="close-drawer-button"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <h2 className="mt-2.5 text-lg font-bold tracking-tight text-slate-900">{node.title}</h2>

        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <div className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700">
            <span>{node.id}</span>
            <button
              type="button"
              onClick={handleCopyId}
              className="ml-0.5 text-slate-400 hover:text-indigo-600"
              title="复制节点 ID"
            >
              {copiedId ? (
                <Check className="h-3 w-3 text-emerald-600" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </button>
          </div>
          <span className="truncate font-mono text-[11px] text-slate-400" title={node.path}>
            {node.path}
          </span>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {/* Summary & Metadata */}
        <section className="space-y-3">
          <p className="text-[13px] leading-relaxed text-slate-700">{node.summary}</p>

          {node.aliases.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                业务别名 · Aliases
              </div>
              <div className="flex flex-wrap gap-1.5">
                {node.aliases.map((alias) => (
                  <span
                    key={alias}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11.5px] text-slate-600"
                  >
                    {alias}
                  </span>
                ))}
              </div>
            </div>
          )}

          {node.maintainers.length > 0 && (
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <Users className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="text-slate-400">维护人：</span>
              <div className="flex flex-wrap gap-1.5">
                {node.maintainers.map((m) => (
                  <span
                    key={m}
                    className="rounded bg-indigo-50/70 px-1.5 py-0.5 font-mono text-[11px] text-indigo-700"
                  >
                    {m}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Health Warnings, Freshness Semantics & Confidence Meter */}
        {(node.confidence !== undefined || showFreshnessBadge || node.hasPendingConfirmations) && (
          <section className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <ShieldCheck className="h-3.5 w-3.5 text-indigo-600" />
                质量门禁与置信度
              </span>
              {node.confidence !== undefined && (
                <span
                  className={`rounded-md px-2 py-0.5 font-mono text-xs font-bold ${
                    node.confidence >= 0.9
                      ? "bg-emerald-100 text-emerald-800"
                      : node.confidence >= 0.8
                        ? "bg-amber-100 text-amber-800"
                        : "bg-rose-100 text-rose-800"
                  }`}
                >
                  {formatPercent(node.confidence)}
                </span>
              )}
            </div>

            {node.confidence !== undefined && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200/80">
                <div
                  className={`h-full rounded-full transition-all ${
                    node.confidence >= 0.9
                      ? "bg-emerald-500"
                      : node.confidence >= 0.8
                        ? "bg-amber-500"
                        : "bg-rose-500"
                  }`}
                  style={{ width: `${Math.max(4, Math.min(100, node.confidence * 100))}%` }}
                />
              </div>
            )}

            {breakdownEntries.length > 0 && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                {breakdownEntries.map((entry) => (
                  <div
                    key={entry.key}
                    className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-500">{entry.label.split(" ")[0]}</span>
                      <span className="font-mono font-semibold text-slate-800">
                        {formatPercent(entry.value)}
                      </span>
                    </div>
                    <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full rounded-full ${
                          entry.value >= 0.9 ? "bg-indigo-500" : "bg-amber-500"
                        }`}
                        style={{ width: `${Math.max(4, Math.min(100, entry.value * 100))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {showFreshnessBadge && freshness.status === "stale" && (
              <div className="rounded-lg border border-rose-200 bg-rose-50/80 px-3 py-2 text-[11.5px] text-rose-800">
                <strong className="font-semibold">{freshness.label}：</strong>
                {freshness.description}
              </div>
            )}

            {showFreshnessBadge && freshness.status === "fresh" && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/75 px-3 py-2 text-[11.5px] text-emerald-800">
                <strong className="font-semibold">{freshness.label}：</strong>
                {freshness.description}
              </div>
            )}

            {showFreshnessBadge && freshness.status === "unverified" && (
              <div className="rounded-lg border border-slate-200 bg-white/90 px-3 py-2 text-[11.5px] text-slate-600">
                <strong className="font-semibold text-slate-700">{freshness.label}：</strong>
                {freshness.description}
              </div>
            )}

            {node.hasPendingConfirmations && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11.5px] text-amber-900">
                <strong className="font-semibold">包含待确认项：</strong>第 4
                节存在未核实条目，自动合并已拦截（需 Maintainer 审批），Agent
                消费时请勿视为已验证事实。
              </div>
            )}
          </section>
        )}

        {/* Interactive Graph Relations */}
        <section className="space-y-3">
          {derivedRelations.domainNode && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                所属业务域 · Belongs To
              </div>
              <button
                type="button"
                onClick={() => onSelectNode(derivedRelations.domainNode!.id)}
                className="inline-flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-1.5 text-left text-xs font-medium text-amber-950 transition-colors hover:bg-amber-100/70"
              >
                <span className="h-2 w-2 rounded-full bg-[#f59e0b]" />
                <span>{derivedRelations.domainNode.title}</span>
                <span className="font-mono text-[10.5px] text-amber-700/80">
                  {derivedRelations.domainNode.id}
                </span>
              </button>
            </div>
          )}

          {node.type === "domain" && derivedRelations.ownedChildren.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                域内条目（{derivedRelations.ownedChildren.length}）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {derivedRelations.ownedChildren.map((child) => (
                  <button
                    key={child.id}
                    type="button"
                    onClick={() => onSelectNode(child.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50/50"
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: child.type === "scene" ? "#6096f6" : "#94a3b8",
                      }}
                    />
                    <span className="font-medium">{child.title}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {node.type !== "domain" && (
            <div className="grid gap-3">
              {/* Upstream dependsOn */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
                  <span>直接依赖 · Depends On（{derivedRelations.upstreamNodes.length}）</span>
                </div>
                {derivedRelations.upstreamNodes.length === 0 ? (
                  <div className="text-xs text-slate-400">无上游直接依赖</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {derivedRelations.upstreamNodes.map(({ id, target }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onSelectNode(id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50/60"
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{
                            backgroundColor:
                              target?.type === "infrastructure" ? "#94a3b8" : "#6096f6",
                          }}
                        />
                        <span className="font-medium">{target?.title ?? id}</span>
                        <span className="font-mono text-[10px] text-slate-400">{id}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Downstream dependents */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <ArrowDownRight className="h-3.5 w-3.5 text-slate-400" />
                  <span>被依赖方 · Dependents（{derivedRelations.downstreamNodes.length}）</span>
                </div>
                {derivedRelations.downstreamNodes.length === 0 ? (
                  <div className="text-xs text-slate-400">当前无下游场景直接依赖</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {derivedRelations.downstreamNodes.map(({ id, target }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onSelectNode(id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50/60"
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{
                            backgroundColor:
                              target?.type === "infrastructure" ? "#94a3b8" : "#6096f6",
                          }}
                        />
                        <span className="font-medium">{target?.title ?? id}</span>
                        <span className="font-mono text-[10px] text-slate-400">{id}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Pinned Repositories & Detail Docs */}
        {(node.repositories.length > 0 || (node.detailPaths && node.detailPaths.length > 0)) && (
          <section className="space-y-2.5">
            {node.repositories.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <FolderGit2 className="h-3.5 w-3.5" />
                  <span>锚定代码仓库 · Repositories（{node.repositories.length}）</span>
                </div>
                <div className="space-y-2">
                  {node.repositories.map((repo) => (
                    <div
                      key={`${repo.repo}-${repo.commitId}`}
                      className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-800">{repo.repo}</span>
                        <div className="flex items-center gap-1.5">
                          {repo.branch && (
                            <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-slate-500">
                              {repo.branch}
                            </span>
                          )}
                          <span
                            className="rounded bg-indigo-100/80 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-800"
                            title={repo.commitId}
                          >
                            @{repo.commitId.slice(0, 8)}
                          </span>
                        </div>
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-slate-400">
                        {repo.gitUrl}
                      </div>
                      {repo.paths && repo.paths.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {repo.paths.map((p) => (
                            <span
                              key={p}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600"
                            >
                              <FileCode2 className="h-3 w-3 text-slate-400" />
                              {p}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {node.detailPaths && node.detailPaths.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <FileText className="h-3.5 w-3.5" />
                  <span>附属详情子文档 · Detail Docs</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {node.detailPaths.map((detailPath) => (
                    <span
                      key={detailPath}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-600"
                    >
                      {detailPath}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Markdown Body (Inline or Lazy-Fetched on `--no-markdown`) */}
        {(resolvedMarkdown !== null || isMarkdownLoading || isMarkdownUnavailable) && (
          <section className="space-y-2.5 border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                知识文档正文 · Markdown
              </span>
              {resolvedMarkdown !== null && resolvedMarkdown.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowRawMarkdown((prev) => !prev)}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
                >
                  {showRawMarkdown ? "富文本视图" : "原始 Markdown"}
                </button>
              )}
            </div>

            {isMarkdownLoading && (
              <div
                className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-3 text-xs text-slate-500"
                data-testid="markdown-lazy-loading"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                <span>正在按需加载节点 Markdown 正文…</span>
              </div>
            )}

            {isMarkdownUnavailable && (
              <div
                className="rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-3 text-xs leading-relaxed text-slate-600"
                data-testid="markdown-unavailable-notice"
              >
                当前静态图谱使用{" "}
                <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px] text-slate-700">
                  --no-markdown
                </code>{" "}
                精简构建，未内嵌文档正文。如需按需加载完整 Markdown，请在本地运行{" "}
                <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px] text-indigo-700">
                  olw graph serve
                </code>
                。
              </div>
            )}

            {resolvedMarkdown !== null &&
              resolvedMarkdown.trim().length > 0 &&
              (showRawMarkdown ? (
                <pre className="max-h-96 overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-slate-700">
                  {resolvedMarkdown}
                </pre>
              ) : (
                <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
                  <MarkdownViewer markdown={resolvedMarkdown} />
                </div>
              ))}
          </section>
        )}
      </div>
    </aside>
  );
}
