import { type GraphData, GraphDataSchema, type GraphNode } from "@open-livex-wiki/core/browser";

export type FreshnessStatus = "fresh" | "stale" | "unverified";

export type GraphNodeWithFreshness = GraphNode & {
  freshnessStatus?: FreshnessStatus;
};

export interface NodeFreshnessBadgeMeta {
  status: FreshnessStatus;
  label: string;
  description: string;
}

const VALID_FRESHNESS_VALUES = new Set<string>(["fresh", "stale", "unverified"]);

/**
 * Parses and validates a `livex-graph/v1` payload while preserving optional `freshnessStatus`
 * metadata across schema versions.
 */
export function parseGraphDataPayload(
  raw: unknown,
): { success: true; data: GraphData } | { success: false; message: string } {
  const parsed = GraphDataSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      message: parsed.error.issues[0]?.message ?? "schema mismatch",
    };
  }

  const rawNodes =
    typeof raw === "object" && raw !== null && Array.isArray((raw as { nodes?: unknown }).nodes)
      ? ((raw as { nodes: unknown[] }).nodes ?? [])
      : [];

  const nodesWithFreshness: GraphNode[] = [];
  for (let i = 0; i < parsed.data.nodes.length; i += 1) {
    const validNode = parsed.data.nodes[i]!;
    const rawNode = rawNodes[i];
    if (
      typeof rawNode === "object" &&
      rawNode !== null &&
      "freshnessStatus" in rawNode &&
      (rawNode as { freshnessStatus?: unknown }).freshnessStatus !== undefined
    ) {
      const candidate = (rawNode as { freshnessStatus?: unknown }).freshnessStatus;
      if (typeof candidate !== "string" || !VALID_FRESHNESS_VALUES.has(candidate)) {
        return {
          success: false,
          message: `Invalid freshnessStatus "${String(candidate)}" on node "${validNode.id}"`,
        };
      }
      nodesWithFreshness.push({
        ...validNode,
        freshnessStatus: candidate as FreshnessStatus,
      } as GraphNode);
    } else {
      nodesWithFreshness.push(validNode);
    }
  }

  return {
    success: true,
    data: {
      ...parsed.data,
      nodes: nodesWithFreshness,
    },
  };
}

/**
 * Returns true if the node is marked stale either via `stale: true` or `freshnessStatus: "stale"`.
 */
export function isNodeStale(node: GraphNodeWithFreshness): boolean {
  return node.stale === true || node.freshnessStatus === "stale";
}

/**
 * Resolves explicit, honest freshness badge semantics (`stale` vs `fresh` vs `unverified`) so
 * static snapshots built without `--repos-dir` never falsely claim live source verification.
 */
export function resolveNodeFreshness(node: GraphNodeWithFreshness): NodeFreshnessBadgeMeta {
  if (isNodeStale(node)) {
    return {
      status: "stale",
      label: "待更新 · Stale",
      description: node.staleReason ?? "关联代码仓 HEAD 已领先当前锚定 Commit，建议执行增量更新。",
    };
  }
  if (node.freshnessStatus === "fresh") {
    return {
      status: "fresh",
      label: "已回源核验 · Fresh",
      description: "已与本地代码仓当前 HEAD 比对，锚定路径与符号未发生滞后变更。",
    };
  }
  return {
    status: "unverified",
    label: "静态快照 · 未连仓核验",
    description: "当前图谱未提供 --repos-dir 实时比对源码仓，仅展示知识库静态锚定快照。",
  };
}

/**
 * Builds the relative API endpoint URL used by `olw graph serve --no-markdown` to lazily fetch a
 * node's full Markdown body on demand.
 */
export function buildNodeMarkdownEndpoint(nodeId: string): string {
  return `./api/nodes/${encodeURIComponent(nodeId)}/markdown`;
}

export type LazyMarkdownResult =
  | { status: "loaded"; markdown: string }
  | { status: "unavailable" }
  | { status: "aborted" };

/**
 * Lazily fetches a node's Markdown body from `./api/nodes/<encodedId>/markdown` with in-memory
 * caching and graceful static-hosting fallback when built with `--no-markdown`.
 */
export async function fetchNodeMarkdownLazy(
  nodeId: string,
  options: {
    cache?: Map<string, string>;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  } = {},
): Promise<LazyMarkdownResult> {
  const cached = options.cache?.get(nodeId);
  if (cached !== undefined) {
    return { status: "loaded", markdown: cached };
  }

  const fetchFn = options.fetchImpl ?? (typeof fetch !== "undefined" ? fetch : undefined);
  if (!fetchFn) {
    return { status: "unavailable" };
  }

  try {
    const res = await fetchFn(buildNodeMarkdownEndpoint(nodeId), {
      cache: "no-store",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (options.signal?.aborted) {
      return { status: "aborted" };
    }
    if (!res.ok) {
      return { status: "unavailable" };
    }
    const payload: unknown = await res.json();
    if (
      typeof payload === "object" &&
      payload !== null &&
      typeof (payload as { markdown?: unknown }).markdown === "string"
    ) {
      const markdown = (payload as { markdown: string }).markdown;
      options.cache?.set(nodeId, markdown);
      return { status: "loaded", markdown };
    }
    return { status: "unavailable" };
  } catch {
    if (options.signal?.aborted) {
      return { status: "aborted" };
    }
    return { status: "unavailable" };
  }
}
