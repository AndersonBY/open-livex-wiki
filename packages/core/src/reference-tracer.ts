import { discoverScenes, sceneItem } from "./discover.js";
import {
  normalizeReferenceCode,
  scopedReferenceGroups,
  wikiReferenceCandidates,
} from "./reference-groups.js";
import type { LoadedWiki, ReferenceScopeMode, SceneDiscoveryItem } from "./types.js";

interface ScopedCode {
  code: string;
  namespace?: string;
}
export interface ReferenceSceneMatch {
  id: string;
  code: string;
  namespace: string;
  bridgeDegree: number;
}
export interface LookupScenesByReferenceOptions {
  scopeMode?: ReferenceScopeMode;
  namespace?: string;
  limit?: number;
}
export interface TraceReferencesOptions {
  query?: string;
  queries?: string[];
  domainId?: string;
  seedSceneIds?: string[];
  codes?: string[];
  seedTopK?: number;
  maxSteps?: number;
  limit?: number;
  scopeMode?: ReferenceScopeMode;
}
export interface TraceReferenceStep {
  step: number;
  code: string;
  candidateCount: number;
  retainedSceneIds: string[];
  novelCodes: string[];
}
export interface TraceReferencesResult {
  seeds: string[];
  scenes: SceneDiscoveryItem[];
  steps: TraceReferenceStep[];
  searchedCodes: string[];
  exhaustedBudget: boolean;
}
interface WikiReferenceIndex {
  byCode: Map<string, ReferenceSceneMatch[]>;
  byScene: Map<string, ScopedCode[]>;
}
const cache = new WeakMap<LoadedWiki, Map<ReferenceScopeMode, WikiReferenceIndex>>();
const compareMatches = (a: ReferenceSceneMatch, b: ReferenceSceneMatch) =>
  b.bridgeDegree - a.bridgeDegree || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function referenceIndex(wiki: LoadedWiki, mode: ReferenceScopeMode) {
  const modes = cache.get(wiki) ?? new Map<ReferenceScopeMode, WikiReferenceIndex>();
  const cached = modes.get(mode);
  if (cached) return cached;
  const index: WikiReferenceIndex = { byCode: new Map(), byScene: new Map() };
  const { groups, bridgeDegree } = scopedReferenceGroups(wikiReferenceCandidates(wiki), mode);
  for (const { code, namespace, members } of groups) {
    const matches = index.byCode.get(code) ?? [];
    for (const { id } of members) {
      matches.push({ id, code, namespace, bridgeDegree: bridgeDegree.get(id)! });
      const codes = index.byScene.get(id) ?? [];
      codes.push({ code, namespace });
      index.byScene.set(id, codes);
    }
    index.byCode.set(code, matches);
  }
  for (const matches of index.byCode.values()) matches.sort(compareMatches);
  modes.set(mode, index);
  cache.set(wiki, modes);
  return index;
}

export function lookupScenesByReference(
  wiki: LoadedWiki,
  raw: string,
  options: LookupScenesByReferenceOptions = {},
): ReferenceSceneMatch[] {
  const code = normalizeReferenceCode(raw);
  if (!code) return [];
  const mode = options.scopeMode ?? "auto";
  const matches = referenceIndex(wiki, mode).byCode.get(code) ?? [];
  const seen = new Set<string>();
  return matches
    .filter((m) => {
      if (mode !== "global" && options.namespace !== undefined && options.namespace !== m.namespace)
        return false;
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    })
    .slice(0, options.limit)
    .map((m) => ({ ...m }));
}

export function traceReferences(
  wiki: LoadedWiki,
  options: TraceReferencesOptions = {},
): TraceReferencesResult {
  const { scopeMode = "auto", seedTopK = 1, maxSteps = 5, limit = 12 } = options;
  const index = referenceIndex(wiki, scopeMode);
  const accepted = new Map<string, SceneDiscoveryItem>();
  for (const id of options.seedSceneIds ?? []) {
    const scene = wiki.scenes.get(id);
    if (scene && accepted.size < limit) accepted.set(id, sceneItem(scene));
  }
  if ([options.query, ...(options.queries ?? [])].some((q) => q?.trim())) {
    const hits = discoverScenes(wiki, {
      domainId: options.domainId,
      query: options.query,
      queries: options.queries,
      limit: Math.max(8, seedTopK),
    });
    for (const [i, hit] of hits.slice(0, seedTopK).entries()) {
      if (accepted.size >= limit) break;
      if (!i || (hits[0]?.score ?? 0) < 1.3 * Math.max(1, hit.score ?? 0))
        accepted.set(hit.id, hit);
    }
  }
  const seeds = [...accepted.keys()];
  let frontier: ScopedCode[] = [];
  for (const raw of options.codes ?? []) {
    const code = normalizeReferenceCode(raw);
    if (code) frontier.push({ code });
  }
  for (const id of seeds) frontier.push(...(index.byScene.get(id) ?? []));
  const searched = new Set<string>();
  const searchedCodes = new Set<string>();
  const steps: TraceReferenceStep[] = [];
  const key = (r: ScopedCode) => `${r.code}\0${r.namespace ?? ""}`;
  const unseen = (r: ScopedCode) => !searched.has(key(r)) && !searched.has(key({ code: r.code }));
  let truncated = false;
  for (let step = 1; step <= maxSteps && frontier.length && accepted.size < limit; step++) {
    const next: ScopedCode[] = [];
    for (const ref of frontier) {
      if (!unseen(ref)) continue;
      if (accepted.size >= limit) {
        truncated = true;
        break;
      }
      searched.add(key(ref));
      searchedCodes.add(ref.code);
      const candidates = lookupScenesByReference(wiki, ref.code, {
        scopeMode,
        namespace: ref.namespace,
      })
        .filter((m) => !accepted.has(m.id))
        .map((match) => {
          const novel = (index.byScene.get(match.id) ?? []).filter(
            (r) => r.code !== ref.code && unseen(r),
          );
          return { match, novel, count: new Set(novel.map((r) => r.code)).size };
        });
      const bridges = candidates
        .filter((c) => c.count)
        .sort((a, b) => b.count - a.count || compareMatches(a.match, b.match));
      const retained = bridges.length ? bridges : candidates;
      const chosen = retained.slice(0, limit - accepted.size);
      truncated ||= chosen.length < retained.length;
      for (const { match, novel } of chosen) {
        accepted.set(match.id, sceneItem(wiki.scenes.get(match.id)!));
        next.push(...novel);
      }
      steps.push({
        step,
        code: ref.code,
        candidateCount: candidates.length,
        retainedSceneIds: chosen.map((c) => c.match.id),
        novelCodes: [...new Set(chosen.flatMap((c) => c.novel.map((r) => r.code)))],
      });
    }
    frontier = next.filter(unseen);
  }
  return {
    seeds,
    scenes: [...accepted.values()],
    steps,
    searchedCodes: [...searchedCodes],
    exhaustedBudget: truncated || frontier.some(unseen),
  };
}
