import { soleScenePageRef } from "./citation-grounding.js";
import { maskRemotes } from "./discover/designators.js";
import { isPureCjk, tokenizeDiscoveryQuery } from "./discover/tokenizer.js";
import { discoverScenes, sceneItem } from "./discover.js";
import {
  normalizeReferenceCode,
  scopedReferenceGroups,
  stripReferenceCodes,
  wikiReferenceCandidates,
} from "./reference-groups.js";
import type { LoadedWiki, ReferenceScopeMode, SceneDiscoveryItem, SceneDoc } from "./types.js";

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
  includeAllTerminals?: boolean;
  seedTopK?: number;
  maxSteps?: number;
  limit?: number;
  scopeMode?: ReferenceScopeMode;
}
export interface TraceReferenceStep {
  step: number;
  code: string;
  candidateCount: number;
  suppressedTerminalCount: number;
  suppressedSceneIds: string[];
  retainedSceneIds: string[];
  novelCodes: string[];
}
export interface TraceReferencesResult {
  seeds: string[];
  scenes: SceneDiscoveryItem[];
  steps: TraceReferenceStep[];
  searchedCodes: string[];
  suppressedTerminalCount: number;
  suppressedSceneIds: string[];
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

const traversalWords = new Set(
  "the and for with from into through under trace return cite page pages step steps exact quote quotes each both every show find give".split(
    " ",
  ),
);
function substantiveTokens(options: TraceReferencesOptions) {
  const text = [options.query, ...(options.queries ?? [])].join("\n").toLowerCase();
  return [
    ...new Set([
      ...(text.match(/[a-z]{3,}/g) ?? []).filter((t) => !traversalWords.has(t)),
      ...tokenizeDiscoveryQuery(text)
        .groups.map((g) => g.primary)
        .filter((t) => t.length >= 2 && isPureCjk(t)),
    ]),
  ];
}
interface TraceCandidate {
  match: ReferenceSceneMatch;
  novel: ScopedCode[];
  count: number;
  templateKey: string;
  hasQuantity: boolean;
  tokens: string[];
  discriminative: number;
}
function extractSubstantiveSceneLines(scene: SceneDoc): string {
  const lines = new Map<string, string>();
  for (const raw of [scene.frontmatter.title, scene.frontmatter.summary, scene.content]
    .join("\n")
    .split("\n")) {
    let line = raw.trim();
    if (
      !line ||
      /^##\s+[1-4]\.\s+(?:Business Background|Change History|Chain Details|Pending Confirmations|业务背景|变更历史|链路详解|待确认项)\s*$/i.test(
        line,
      ) ||
      /^-\s*\*\*(?:Corpus Source|Ingestion|Location)\*\*:/.test(line) ||
      /^\|\s*(?:Date\s*\|\s*Summary|---|\d{4}-\d{2}-\d{2}\s*\|\s*Ingested document outline via `olw ingest-docs`)/.test(
        line,
      ) ||
      /^Fixed snapshot\.$/.test(line) ||
      /^###\s+Document Overview\s*\([^)]*\)\s*$/.test(line)
    )
      continue;

    const section = /^###\s+Section\s+\d+:\s*(.+)$/.exec(line);
    line = section
      ? section[1]!.replace(/\s*\(pp?\.\d+(?:-\d+)?\)\s*$/, "").trim()
      : line.replace(/^#\s+/, "").replace(/^-\s*\*\*Summary\*\*:\s*/, "");
    if (
      !line ||
      /^(?:None|无)$/.test(line) ||
      /^Outline of ".*" \([^)]+\) from corpus source ".*"\.$/.test(line)
    )
      continue;
    const key = line.toLowerCase().replace(/\s+/g, " ");
    if (!lines.has(key)) lines.set(key, line);
  }
  return [...lines.values()].join("\n");
}

function terminalTemplate(substantive: string) {
  const stripped = stripReferenceCodes(substantive);
  const signed = stripped
    .replace(/(?<![\p{L}\p{N}])[-−–]\s*(\d+(?:[.,]\d+)?)/gu, " neg_$1 ")
    .replace(/\(\s*(\d+(?:[.,]\d+)?)\s*\)/g, " neg_$1 ")
    .replace(/(?<![\p{L}\p{N}])\+\s*(\d+(?:[.,]\d+)?)/gu, " pos_$1 ");
  return {
    templateKey: (signed.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).join(" "),
    hasQuantity: /\b\d+(?:[.,]\d+)?\b/.test(stripped),
  };
}
const terminalPriority = (a: TraceCandidate, b: TraceCandidate) =>
  b.discriminative - a.discriminative ||
  b.tokens.length - a.tokens.length ||
  Number(b.hasQuantity) - Number(a.hasQuantity);
const byTerminalPriority = (a: TraceCandidate, b: TraceCandidate) =>
  terminalPriority(a, b) || compareMatches(a.match, b.match);

function collectCertifiedSceneIds(wiki: LoadedWiki, sceneIds: Iterable<string>): Set<string> {
  const byPage = new Map<string, string>();
  for (const scene of wiki.scenes.values()) {
    const page = soleScenePageRef(scene);
    if (page) byPage.set(page, scene.id);
  }
  const certified = new Set<string>();
  for (const id of sceneIds) {
    const scene = wiki.scenes.get(id)!;
    const text = maskRemotes(
      [scene.frontmatter.title, scene.frontmatter.summary, scene.content].join("\n"),
    );
    for (const match of text.matchAll(/(?<![\w/-])([a-zA-Z][\w-]*):(\d+)(?![\w/-])/g)) {
      const target = byPage.get(`${match[1]}:${Number(match[2])}`);
      if (target) certified.add(target);
    }
    for (const [target] of text.matchAll(/\b([a-z0-9-]+)\/([a-z0-9-]+)\b/gi))
      if (wiki.scenes.has(target)) certified.add(target);
  }
  return certified;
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
  const tokens = substantiveTokens(options);
  const deferred: { candidate: TraceCandidate; stepIndex: number; step: number }[] = [];
  const suppressed: typeof deferred = [];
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
          const scene = wiki.scenes.get(match.id)!;
          const substantive = extractSubstantiveSceneLines(scene);
          const text = tokens.length
            ? (
                substantive ||
                [scene.frontmatter.title, scene.frontmatter.summary, scene.content].join("\n")
              ).toLowerCase()
            : "";
          return {
            match,
            novel,
            count: new Set(novel.map((r) => r.code)).size,
            ...terminalTemplate(substantive || scene.content),
            tokens: tokens.filter((t) => text.includes(t)),
            discriminative: 0,
          };
        });
      const bridges = candidates
        .filter((c) => c.count)
        .sort(
          (a, b) =>
            b.tokens.length - a.tokens.length ||
            b.count - a.count ||
            compareMatches(a.match, b.match),
        );
      const terminals = candidates.filter((c) => !c.count);
      const templateCounts = new Map<string, number>(),
        tokenCounts = new Map<string, number>();
      for (const t of terminals) {
        templateCounts.set(t.templateKey, (templateCounts.get(t.templateKey) ?? 0) + 1);
        for (const token of t.tokens) tokenCounts.set(token, (tokenCounts.get(token) ?? 0) + 1);
      }
      for (const t of terminals)
        t.discriminative = t.tokens.filter((token) => tokenCounts.get(token)! <= 2).length;
      const suppressedSceneIds: string[] = [];
      let certified: Set<string> | undefined;
      const usableTerminals = terminals.filter((candidate) => {
        if (
          options.includeAllTerminals ||
          templateCounts.get(candidate.templateKey)! < 3 ||
          candidate.discriminative ||
          candidate.hasQuantity
        )
          return true;
        certified ??= collectCertifiedSceneIds(wiki, accepted.keys());
        if (certified.has(candidate.match.id)) return true;
        suppressedSceneIds.push(candidate.match.id);
        suppressed.push({ candidate, stepIndex: steps.length, step });
        return false;
      });
      let retained: TraceCandidate[];
      if (bridges.length) {
        const promoted = [];
        for (const t of usableTerminals) {
          if (t.discriminative >= 2 && t.discriminative > bridges[0]!.tokens.length)
            promoted.push(t);
          else deferred.push({ candidate: t, stepIndex: steps.length, step });
        }
        promoted.sort(byTerminalPriority);
        retained =
          limit - accepted.size <= bridges.length
            ? [...promoted, ...bridges]
            : [...bridges, ...promoted];
      } else retained = usableTerminals.sort(byTerminalPriority);
      const chosen = retained.slice(0, limit - accepted.size);
      truncated ||= chosen.length < retained.length;
      for (const { match, novel } of chosen) {
        accepted.set(match.id, sceneItem(wiki.scenes.get(match.id)!));
        next.push(...novel);
      }
      steps.push({
        step,
        code: ref.code,
        suppressedSceneIds,
        suppressedTerminalCount: suppressedSceneIds.length,
        candidateCount: candidates.length,
        retainedSceneIds: chosen.map((c) => c.match.id),
        novelCodes: [...new Set(chosen.flatMap((c) => c.novel.map((r) => r.code)))],
      });
    }
    frontier = next.filter(unseen);
  }
  if (suppressed.length) {
    const certified = collectCertifiedSceneIds(wiki, accepted.keys());
    for (const record of suppressed) {
      const id = record.candidate.match.id;
      if (certified.has(id) && !accepted.has(id)) deferred.push(record);
    }
    for (const step of steps) {
      step.suppressedSceneIds = step.suppressedSceneIds.filter((id) => !certified.has(id));
      step.suppressedTerminalCount = step.suppressedSceneIds.length;
    }
  }
  deferred.sort(
    (a, b) =>
      terminalPriority(a.candidate, b.candidate) ||
      a.step - b.step ||
      compareMatches(a.candidate.match, b.candidate.match),
  );
  for (const { candidate, stepIndex } of deferred) {
    const id = candidate.match.id;
    if (accepted.has(id)) continue;
    if (accepted.size >= limit) {
      truncated = true;
      break;
    }
    accepted.set(id, sceneItem(wiki.scenes.get(id)!));
    steps[stepIndex]!.retainedSceneIds.push(id);
  }
  return {
    seeds,
    scenes: [...accepted.values()],
    steps,
    searchedCodes: [...searchedCodes],
    suppressedSceneIds: steps.flatMap((s) => s.suppressedSceneIds),
    suppressedTerminalCount: steps.reduce((sum, s) => sum + s.suppressedTerminalCount, 0),
    exhaustedBudget: truncated || frontier.some(unseen),
  };
}
