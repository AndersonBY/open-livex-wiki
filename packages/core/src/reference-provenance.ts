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
  options: ProvenanceOptions & { pruneUnattributed?: boolean } = {},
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
  const priorPairs = needOriginal
    ? referencePairs(linkableGroups(original, options).groups)
    : pairs;
  const prepared = [...candidates.values()].map((candidate) => {
    const meta = wiki.scenes.get(candidate.id)?.frontmatter;
    const existingDependsOn =
      meta?.dependsOn.filter((to) => {
        if (meta.autoDependsOn !== undefined) return !meta.autoDependsOn.includes(to);
        const key = undirectedKey(candidate.id, to);
        return !options.pruneUnattributed && !priorPairs.has(key) && !pairs.has(key);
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
  return { links, pairs, updates };
}

export function auditReferenceProvenance(wiki: LoadedWiki, options: ProvenanceOptions = {}) {
  const { links, pairs, updates } = planReferenceUpdates(wiki, options);
  const edges: ReferenceProvenanceEdge[] = [];
  const missingAutoEdges: { from: string; to: string; codes: string[] }[] = [];
  for (const { id: from, autoDependsOn } of updates) {
    const meta = wiki.scenes.get(from)!.frontmatter;
    for (const to of meta.dependsOn) {
      const codes = pairs.get(undirectedKey(from, to)) ?? [];
      const recordedInAutoDependsOn = meta.autoDependsOn?.includes(to) ?? false;
      const status = codes.length
        ? "derived_active"
        : recordedInAutoDependsOn
          ? "derived_stale"
          : meta.autoDependsOn
            ? "attributed_manual"
            : "legacy_unattributed";
      edges.push({ from, to, codes, recordedInAutoDependsOn, status });
    }
    for (const to of autoDependsOn)
      if (!meta.dependsOn.includes(to))
        missingAutoEdges.push({ from, to, codes: pairs.get(undirectedKey(from, to))! });
  }
  return {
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
      unattributedDerivedCount: edges.filter((e) => e.codes.length && !e.recordedInAutoDependsOn)
        .length,
      missingAutoEdgeCount: missingAutoEdges.length,
    },
  };
}
