import { wikiReferenceCandidates } from "./reference-groups.js";
import {
  connectReferenceGroups,
  linkableGroups,
  referencePairs,
  undirectedKey,
} from "./reference-linker.js";
import type { LoadedWiki, ReferenceLinkCandidateScene, ReferenceScopeMode } from "./types.js";

interface ProvenanceOptions {
  scopeMode?: ReferenceScopeMode;
  maxGroupSize?: number;
}
export interface PlanReferenceUpdatesOptions extends ProvenanceOptions {
  pruneUnattributed?: boolean;
  preserveUnmarkedDerived?: boolean;
  keepEdges?: ReadonlyArray<string | { from: string; to: string }>;
}

function isCanonicalAutoEdge(links: ReadonlyMap<string, string[]>, from: string, to: string) {
  return links.get(from)?.includes(to) ?? false;
}

export interface ReferenceProvenanceEdge {
  from: string;
  to: string;
  codes: string[];
  recordedInAutoDependsOn: boolean;
  status: "derived_active" | "attributed_manual" | "legacy_unattributed" | "derived_stale";
}

/** Reconcile the original frontmatter with both the old and replacement reference texts. */
export function planReferenceUpdates(
  wiki: LoadedWiki,
  options: PlanReferenceUpdatesOptions = {},
  replacements?: Map<string, ReferenceLinkCandidateScene>,
) {
  const original = wikiReferenceCandidates(wiki);
  const candidates = new Map(original.map((c) => [c.id, c]));
  for (const [id, c] of replacements ?? []) candidates.set(id, c);
  const current = linkableGroups(candidates.values(), options);
  const pairs = referencePairs(current.groups);
  const needOriginal =
    replacements?.size &&
    original.some(({ id }) => {
      const meta = wiki.scenes.get(id)!.frontmatter;
      return meta.autoDependsOn === undefined && meta.dependsOn.length > 0;
    });
  const cleanLinks = (
    items: Iterable<ReferenceLinkCandidateScene>,
    groups: ReturnType<typeof linkableGroups>,
  ) =>
    connectReferenceGroups(
      Array.from(items, (c) => ({ ...c, existingDependsOn: [] })),
      groups,
      options,
    ).dependsOnByScene;
  const canonical = cleanLinks(candidates.values(), current);
  const prior = needOriginal ? cleanLinks(original, linkableGroups(original, options)) : canonical;
  const kept = new Set(
    options.keepEdges?.map((edge) => {
      const parts = typeof edge === "string" ? edge.split("->") : [edge.from, edge.to];
      if (parts.length !== 2 || parts.some((p) => !p.trim()))
        throw new Error("Expected a directed edge in from->to format.");
      return parts.map((p) => p.trim()).join("\0");
    }),
  );
  const prepared = [...candidates.values()].map((candidate) => {
    const meta = wiki.scenes.get(candidate.id)?.frontmatter;
    const existingDependsOn =
      meta?.dependsOn.filter((to) => {
        if (kept.has(`${candidate.id}\0${to}`)) return true;
        if (meta.autoDependsOn !== undefined) return !meta.autoDependsOn.includes(to);
        if (options.pruneUnattributed) return false;
        if (options.preserveUnmarkedDerived) return true;
        return (
          !isCanonicalAutoEdge(prior, candidate.id, to) &&
          !isCanonicalAutoEdge(canonical, candidate.id, to)
        );
      }) ?? [];
    return { ...candidate, existingDependsOn };
  });
  const links = connectReferenceGroups(prepared, current, options);
  const updates = prepared.map(({ id, existingDependsOn }) => {
    const autoDependsOn = links.dependsOnByScene.get(id) ?? [];
    return {
      id,
      dependsOn: [...new Set([...existingDependsOn, ...autoDependsOn])].sort(),
      autoDependsOn,
    };
  });
  return { links, pairs, updates, canonical };
}

export function auditReferenceProvenance(wiki: LoadedWiki, options: ProvenanceOptions = {}) {
  const { links, pairs, updates, canonical } = planReferenceUpdates(wiki, options);
  const edges: ReferenceProvenanceEdge[] = [];
  const missingAutoEdges: { from: string; to: string; codes: string[] }[] = [];
  for (const { id: from, autoDependsOn } of updates) {
    const meta = wiki.scenes.get(from)!.frontmatter;
    for (const to of meta.dependsOn) {
      const codes = pairs.get(undirectedKey(from, to)) ?? [];
      const recordedInAutoDependsOn = meta.autoDependsOn?.includes(to) ?? false;
      const directedAuto = isCanonicalAutoEdge(canonical, from, to);
      const status = recordedInAutoDependsOn
        ? codes.length && directedAuto
          ? "derived_active"
          : "derived_stale"
        : meta.autoDependsOn !== undefined
          ? "attributed_manual"
          : directedAuto
            ? "derived_active"
            : "legacy_unattributed";
      edges.push({ from, to, codes, recordedInAutoDependsOn, status });
    }
    for (const to of autoDependsOn)
      if (!meta.dependsOn.includes(to))
        missingAutoEdges.push({ from, to, codes: pairs.get(undirectedKey(from, to))! });
  }
  const unattributedDerivedEdges = edges.filter(
    (e) => e.status === "derived_active" && !e.recordedInAutoDependsOn,
  );
  return {
    unattributedDerivedEdges,
    scopeMode: options.scopeMode ?? "auto",
    edges,
    missingAutoEdges,
    ambiguousCodes: links.ambiguousCodes,
    skippedHubCodes: links.skippedHubCodes,
    summary: {
      totalEdges: edges.length,
      derivedActiveCount: edges.filter((e) => e.status === "derived_active").length,
      attributedManualCount: edges.filter((e) => e.status === "attributed_manual").length,
      legacyUnattributedCount: edges.filter((e) => e.status === "legacy_unattributed").length,
      unattributedDerivedCount: unattributedDerivedEdges.length,
      missingAutoEdgeCount: missingAutoEdges.length,
    },
  };
}
