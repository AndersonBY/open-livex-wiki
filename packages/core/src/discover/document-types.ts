import type { Anchor, DomainDoc, MatchedAnchorSummary, SceneDoc } from "../types.js";

export interface PrecomputedPathTerm {
  lower: string;
  base: string;
}

export interface PrecomputedCodeSpan {
  lower: string;
  parts: string[];
}

export interface PrecomputedChainEntry {
  title: string;
  termsLower: string[];
  bodyLower: string;
  designators: ReadonlySet<string>;
}

export interface PrecomputedDetailEntry {
  name: string;
  titleLower: string;
  nameLower: string;
  contentLower: string;
  designators: ReadonlySet<string>;
}

export interface PrecomputedAnchorEntry {
  anchor: Anchor;
  summary: MatchedAnchorSummary;
  terms: PrecomputedPathTerm[];
  designators: ReadonlySet<string>;
}

export interface PrecomputedDesignatorTiers {
  id: ReadonlySet<string>;
  title: ReadonlySet<string>;
  alias: ReadonlySet<string>;
  chain: ReadonlySet<string>;
  anchor: ReadonlySet<string>;
  repo: ReadonlySet<string>;
  source: ReadonlySet<string>;
  summary: ReadonlySet<string>;
  heading: ReadonlySet<string>;
  detail: ReadonlySet<string>;
  scene: ReadonlySet<string>;
  code: ReadonlySet<string>;
  body: ReadonlySet<string>;
  all: ReadonlySet<string>;
  rawByDesignator: ReadonlyMap<string, string>;
}

export interface IndexedDocument {
  // Tier 1 (Highest)
  idLower: string;
  idCollapsed: string;
  shortIdLower?: string;
  shortIdCollapsed?: string;
  titleLower: string;
  titleCollapsed: string;
  aliasesLower: string[];
  // Tier 2 (High)
  chainTermsLower: string[];
  anchorTerms: PrecomputedPathTerm[];
  repoTerms: PrecomputedPathTerm[];
  sourceTerms: PrecomputedPathTerm[];
  // Tier 3 (Medium)
  summaryLower: string;
  headingsLower: string[];
  detailTitlesLower: string[];
  // Child scene rollups (for Level-1 domain discovery)
  childHighTermsLower: string[];
  childAnchorTerms: PrecomputedPathTerm[];
  childRepoTerms: PrecomputedPathTerm[];
  childSourceTerms: PrecomputedPathTerm[];
  childBodySourcesLower: string[];
  // Tier 4 (Body & Code Spans — lowest weight so Tier 1/2/3 always outrank casual body mentions)
  codeSpans: PrecomputedCodeSpan[];
  bodySourcesLower: string[];
  detailBodySourcesLower: string[];
  // Fast pre-concatenated lowercase string gating Tier 3/4 scans
  tier34GateLower: string;
  // Full document lowercase string for O(1) DF counting and exact negative filtering
  allTextLower: string;
  // Candidate strings >= 2 chars eligible for reverse-substring matching (`term.includes(candidate)`)
  reverseCandidatesLower: string[];
  // Raw body strings kept by reference for snippet extraction
  rawSnippetSources: string[];
  // Canonical designator sets per tier
  designators: PrecomputedDesignatorTiers;
  designatorsFor?: (key: string) => PrecomputedDesignatorTiers;
  // Sub-scene pinpointing structures (scenes only)
  chainEntries?: PrecomputedChainEntry[];
  detailEntries?: PrecomputedDetailEntry[];
  anchorEntries?: PrecomputedAnchorEntry[];
}

export interface PreparedSceneEntry {
  scene: SceneDoc;
  repoNames: string[];
  sourceNames: string[];
  chainNames: string[];
  doc: IndexedDocument;
}

export interface PreparedDomainEntry {
  domain: DomainDoc;
  doc: IndexedDocument;
}
