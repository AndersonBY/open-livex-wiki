import type {
  Anchor,
  AnchorKind,
  ConfidenceBreakdown,
  CorpusSourceConfig,
  CorpusSourceRef,
  DomainFrontmatter,
  FreshnessStatus,
  GraphData,
  GraphEdge,
  GraphEdgeType,
  GraphNode,
  GraphNodeType,
  GraphStats,
  InfrastructureFrontmatter,
  RepositoryRef,
  SceneFrontmatter,
  WikiConfig,
  WikiGovernanceConfig,
  WikiRepoConfig,
} from "./schemas.js";

export type {
  Anchor,
  AnchorKind,
  ConfidenceBreakdown,
  CorpusSourceConfig,
  CorpusSourceRef,
  DomainFrontmatter,
  FreshnessStatus,
  GraphData,
  GraphEdge,
  GraphEdgeType,
  GraphNode,
  GraphNodeType,
  GraphStats,
  InfrastructureFrontmatter,
  RepositoryRef,
  SceneFrontmatter,
  WikiConfig,
  WikiGovernanceConfig,
  WikiRepoConfig,
};

export type AnySceneFrontmatter = SceneFrontmatter | InfrastructureFrontmatter;

export interface ChainSummary {
  id: string;
  title: string;
  entryPoint?: string;
  markdown: string;
}

export interface TableRowMatch {
  /** One-based data row, excluding the header. */
  rowNumber: number;
  rawLine: string;
  cells: string[];
}
export interface QuerySceneTableRowsOptions {
  column?: string | number;
  query?: string;
  rowRange?: [number, number];
  limit?: number;
  contextRows?: number;
}
export interface QuerySceneTableRowsResult {
  unknownColumn?: string;
  sceneId: string;
  file?: string;
  delimiter: "," | "\t";
  headers: string[];
  totalRows: number;
  matchedCount: number;
  truncated: boolean;
  matches: TableRowMatch[];
}

export interface DetailDoc {
  name: string;
  title: string;
  /** POSIX path relative to wiki root */
  relativePath: string;
  filePath: string;
  frontmatter: Record<string, unknown>;
  content: string;
  raw: string;
}

export interface DomainDoc {
  domainId: string;
  /** POSIX path relative to wiki root */
  relativePath: string;
  filePath: string;
  frontmatter: DomainFrontmatter;
  content: string;
  raw: string;
  headings: string[];
  isInfrastructureDomain: boolean;
  sceneIds: string[];
}

export interface SceneDoc {
  /** Canonical "<domainId>/<sceneId>" */
  id: string;
  domainId: string;
  sceneId: string;
  kind: "scene" | "infrastructure";
  /** POSIX path relative to wiki root */
  relativePath: string;
  filePath: string;
  frontmatter: AnySceneFrontmatter;
  content: string;
  raw: string;
  headings: string[];
  chains: ChainSummary[];
  pendingItems: string[];
  tamperedMediaAnchorIndices?: number[];
  cachedMedia?: { integrity: "ok" | "mismatch" | "missing" | "none"; digest?: string }[];
  hasPendingConfirmations: boolean;
  details: DetailDoc[];
}

export interface WikiLoadParseError {
  /** POSIX path relative to wiki root */
  relativePath: string;
  filePath: string;
  entityId?: string;
  field?: string;
  code: string;
  message: string;
}

export interface LoadedWiki {
  rootDir: string;
  /** True when `wiki.config.yaml` exists on disk (or in the inspected Git tree), false when missing */
  configExists: boolean;
  configDigest?: string;
  config: WikiConfig;
  domains: Map<string, DomainDoc>;
  scenes: Map<string, SceneDoc>;
  /** Deterministic reverse adjacency map: target sceneId -> sorted dependent sceneIds */
  reverseDependencies: Map<string, string[]>;
  parseErrors: WikiLoadParseError[];
}

export interface LoadWikiOptions {
  /** Throw immediately if wiki.config.yaml or any frontmatter fails schema parsing */
  strict?: boolean;
}

export interface DomainDiscoveryItem {
  domainId: string;
  title: string;
  aliases: string[];
  summary: string;
  maintainers: string[];
  isInfrastructureDomain: boolean;
  sceneCount: number;
  relativePath: string;
  score?: number;
  matchedFields?: string[];
  matchSnippet?: string;
}

export interface DiscoverDomainsOptions {
  query?: string;
  queries?: string[];
  includeInfrastructure?: boolean;
  limit?: number;
}

export interface MatchedAnchorSummary {
  mediaPath?: string;
  mediaSha256?: string;
  label: string;
  repo?: string;
  source?: string;
  file: string;
  symbol?: string;
  kind?: AnchorKind;
  pageRange?: [number, number];
  caption?: string;
  sectionTitle?: string;
  assetId?: string;
  handle?: string;
  scopeNote?: string;
}

export interface SceneDiscoveryItem {
  missingContinuationSceneIds?: string[];
  /** Canonical "<domainId>/<sceneId>" */
  id: string;
  domainId: string;
  sceneId: string;
  kind: "scene" | "infrastructure";
  title: string;
  aliases: string[];
  summary: string;
  maintainers: string[];
  confidence?: number;
  dependsOn: string[];
  repositories: string[];
  sources?: string[];
  chainNames: string[];
  hasPendingConfirmations: boolean;
  detailCount: number;
  relativePath: string;
  score?: number;
  matchedFields?: string[];
  matchSnippet?: string;
  matchedChains?: string[];
  matchedDetails?: string[];
  matchedAnchors?: MatchedAnchorSummary[];
}

export type ReferenceScopeMode = "auto" | "series-year" | "global";

export interface ReferenceNamespaceMeta {
  domainId?: string;
  source?: string;
  file?: string;
  title?: string;
}

export interface ReferenceLinkCandidateScene extends ReferenceNamespaceMeta {
  id: string;
  domainId: string;
  text: string;
  existingDependsOn?: readonly string[];
}

export interface ComputeCrossSceneReferenceLinksOptions {
  scopeMode?: ReferenceScopeMode;
  maxGroupSize?: number;
  crossDocumentOnly?: boolean;
  mutableSceneIds?: ReadonlySet<string>;
}

export interface SkippedHubCode {
  code: string;
  sceneCount: number;
}

export interface CrossSceneReferenceLinksResult {
  dependsOnByScene: Map<string, string[]>;
  edgeCount: number;
  ambiguousCodes: string[];
  skippedHubCodes: SkippedHubCode[];
}

export type ExpandRelationsOption =
  | boolean
  | {
      seedTopK?: number;
      depth?: number;
      direction?: RelationsDirection;
    };

export interface DiscoverScenesOptions {
  expandRelations?: ExpandRelationsOption;
  domainId?: string;
  query?: string;
  queries?: string[];
  kind?: "scene" | "infrastructure" | "all";
  limit?: number;
}

export type RouteDecision = "fast_path" | "escalate_to_agent";
export type RouteModality = "figure" | "table" | "section" | "code";

export type PageRangeObject = { readonly start: number; readonly end: number };
export type PageRangeInput = number | readonly [number, number] | PageRangeObject;

export interface RouteEvidenceRequest {
  /** Relative document path or filename supplied by the caller. */
  source?: string;
  /** Canonical domainId/sceneId from the wiki catalog. */
  sceneId?: string;
  /** Non-file entity or report edition. */
  target?: string;
  /** Physical 1-based page numbers and closed search ranges. */
  pages?: ReadonlyArray<PageRangeInput>;
  /** Require a witness on every selected page, or across the whole document. */
  everyPage?: boolean;
  modalities?: ReadonlyArray<RouteModality>;
  visualHint?: string;
}

export type RouteResolutionMode = "structured_requests" | "explicit_targets" | "heuristic_query";

export interface RouteCoverageOptions {
  expandRelations?: ExpandRelationsOption;
  query?: string;
  requests?: ReadonlyArray<RouteEvidenceRequest>;
  queries?: string[];
  targets?: string[];
  requireModality?: Array<"figure" | "table" | "section" | "code">;
  domainId?: string;
  topK?: number;
  minConfidence?: number;
}

export interface EvidenceHandleItem {
  sceneTitle?: string;
  mediaPath?: string;
  mediaSha256?: string;
  handle: string;
  symbol?: string;
  sceneId: string;
  kind?: AnchorKind;
  repo?: string;
  source?: string;
  file: string;
  pageRange?: [number, number];
  caption?: string;
  sectionTitle?: string;
  assetId?: string;
  scopeNote?: string;
}

export interface RouteCoverageResult {
  resolutionMode: RouteResolutionMode;
  ambiguousSources?: Record<string, string[]>;
  ambiguousVisualSceneIds?: string[];
  requiresLivePixelInspection?: boolean;
  decision: "fast_path" | "escalate_to_agent";
  reasons: string[];
  coveredTargets: string[];
  missingTargets: string[];
  coverageRatio: number;
  requiredModalities: string[];
  satisfiedModalities: string[];
  missingModalities: string[];
  lowConfidenceScenes: string[];
  pendingConfirmationScenes: string[];
  matchedScenes: SceneDiscoveryItem[];
  evidenceHandles: EvidenceHandleItem[];
}

export type RelationsDirection = "both" | "deps" | "dependents" | "undirected";

export interface RelationEdge {
  from: string;
  to: string;
  depth: number;
  direction: "deps" | "dependents";
  missingTarget?: boolean;
}

export interface RelationsNodeSummary {
  id: string;
  domainId: string;
  sceneId: string;
  kind: "scene" | "infrastructure";
  title: string;
  summary: string;
  confidence?: number;
  relativePath: string;
}

export interface RelationsResult {
  target: string;
  exists: boolean;
  direction: RelationsDirection;
  maxDepth: number;
  dependencies: RelationsNodeSummary[];
  dependents: RelationsNodeSummary[];
  edges: RelationEdge[];
  visited: string[];
  cycles: string[];
  danglingTargets: string[];
}

export interface GetRelationsOptions {
  direction?: RelationsDirection;
  depth?: number;
  visited?: Iterable<string>;
}

export type ValidationSeverity = "error" | "warning";

export interface ValidationIssue {
  code: string;
  severity: ValidationSeverity;
  message: string;
  path?: string;
  entityId?: string;
  field?: string;
}

export interface ValidationResult {
  valid: boolean;
  strict: boolean;
  checkedFiles: number;
  domainCount: number;
  sceneCount: number;
  infrastructureCount: number;
  errorCount: number;
  warningCount: number;
  issues: ValidationIssue[];
}

export interface ValidateWikiOptions {
  strict?: boolean;
  checkAnchors?: boolean;
  reposDir?: string;
  repoPaths?: Record<string, string>;
  sourcesDir?: string;
  sourcePaths?: Record<string, string>;
}

export type GateDecision = "auto_merge" | "maintainer_review" | "blocked";

export type GitChangeStatus = "added" | "modified" | "deleted" | "renamed";

export interface ChangedWikiFile {
  /** POSIX path relative to wiki root */
  path: string;
  previousPath?: string;
  status: GitChangeStatus;
  schema?: "domain-index/v1" | "scene-index/v1" | "infrastructure-index/v1" | "detail" | "other";
  entityId?: string;
}

export interface TouchedSceneGateInfo {
  id: string;
  schema: "scene-index/v1" | "infrastructure-index/v1";
  confidence?: number;
  hasPendingConfirmations: boolean;
}

export interface GovernanceGateResult {
  decision: GateDecision;
  baseRef: string;
  headRef: string;
  reasons: string[];
  changedFiles: ChangedWikiFile[];
  touchedScenes: TouchedSceneGateInfo[];
  validation: ValidationResult;
}

export interface EvaluateGovernanceGateOptions {
  baseRef?: string;
  headRef?: string;
  changedFiles?: ChangedWikiFile[];
  strict?: boolean;
  checkAnchors?: boolean;
  reposDir?: string;
  repoPaths?: Record<string, string>;
  sourcesDir?: string;
  sourcePaths?: Record<string, string>;
}

export interface ResolveLocalRepoOptions {
  reposDir?: string;
  repoPaths?: Record<string, string>;
  gitUrl?: string;
}

export interface ResolveLocalSourceOptions {
  sourcesDir?: string;
  sourcePaths?: Record<string, string>;
}

export interface RepoDiffStatus {
  repo: string;
  gitUrl: string;
  localPath?: string;
  pinnedCommitId: string;
  resolvedPinnedCommitId?: string;
  headCommitId?: string;
  remoteHeadCommitId?: string;
  behindRemote?: boolean;
  reachable: boolean;
  upToDate: boolean;
  changedFiles: string[];
  commitCount?: number;
  error?: string;
}

export interface BrokenAnchor {
  sceneId: string;
  anchor: Anchor;
  reason:
    | "repo_unreachable"
    | "source_unreachable"
    | "file_missing"
    | "symbol_missing"
    | "symbol_reference_only"
    | "symbol_unverified";
  message: string;
}

export interface SymbolImpact {
  baselineCommitId: string;
  repo: string;
  file: string;
  symbol: string;
  change:
    | "added"
    | "removed"
    | "reference_only"
    | "entry_changed"
    | "signature_changed"
    | "implementation_changed"
    | "initializer_changed"
    | "declaration_changed"
    | "unverified"
    | "unchanged";
  baselineLine?: number;
  targetLine?: number;
}

export interface ImpactedScene {
  reviewPriority: "verify" | "symbol" | "file" | "dependent";
  symbolImpacts: SymbolImpact[];
  sceneId: string;
  title: string;
  kind: "scene" | "infrastructure";
  impactType: "direct" | "dependent" | "unverified_source";
  reasons: string[];
  matchedRepos: string[];
  matchedFiles: string[];
  brokenAnchors: BrokenAnchor[];
  directDependents: string[];
}

export interface DiffImpactResult {
  analyzedAt: string;
  targetRef: string;
  repoStatuses: RepoDiffStatus[];
  impactedScenes: ImpactedScene[];
  brokenAnchors: BrokenAnchor[];
  hasUnreachableSources: boolean;
  hasIncompleteWiki?: boolean;
  parseErrorCount?: number;
  summary: {
    totalReposChecked: number;
    unreachableRepoCount: number;
    directImpactedCount: number;
    dependentImpactedCount: number;
    brokenAnchorCount: number;
  };
}

export interface AnalyzeDiffImpactOptions {
  reposDir?: string;
  repoPaths?: Record<string, string>;
  sourcesDir?: string;
  sourcePaths?: Record<string, string>;
  targetRef?: string;
  includeDependents?: boolean;
}

export interface BuildGraphDataOptions {
  snapshot?: string;
  includeMarkdown?: boolean;
  staleSceneIds?: Iterable<string>;
  unverifiedSceneIds?: Iterable<string>;
  staleReasons?: Record<string, string>;
  verifiedAgainstRepos?: boolean;
}

export interface EvidenceCitationInput {
  ref?: string;
  sceneId?: string;
  handle?: string;
  page?: number;
  quote?: string;
  mediaSha256?: string;
}
export type CitationIssueCode =
  | "filename_only_citation"
  | "unknown_reference"
  | "ambiguous_reference"
  | "conflicting_reference"
  | "undelivered_scene"
  | "missing_quote"
  | "unverified_quote"
  | "page_unverified";
export type CitationProvenanceStatus =
  | "verified_verbatim"
  | "verified_normalized"
  | "verified_scene_body"
  | "verified_visual_anchor"
  | "summary_only"
  | "anchor_metadata_only"
  | "unverified";

export type CitationCarrier = "source" | "pages_detail" | "rows_detail" | "scene_markdown";
export type CitationLineEnding = "preserve" | "lf";
export interface SourcePageRawMapEntry {
  rawStart: number;
  leadTrim: number;
  lead?: string;
  trail?: string;
  cr: number[];
}

export interface CitationMatchedLocation {
  kind: "source" | "page" | "row" | "anchor" | "scene_body" | "visual_anchor";
  carrier?: CitationCarrier;
  lineEnding?: CitationLineEnding;
  charOffset?: number;
  length?: number;
  lineRange?: [number, number];
  page?: number;
  rowNumber?: number;
  rawPageCharOffset?: number;
  rawPageLength?: number;
  rawSourceCharOffset?: number;
  mediaPath?: string;
  assetId?: string;
}
export interface CitationVerificationItem {
  exactMatch?: boolean;
  provenanceStatus?: CitationProvenanceStatus;
  summaryOnlyMatch?: boolean;
  anchorOnlyMatch?: boolean;
  matchedSourcePath?: string;
  matchedSourceSha256?: string;
  matchedLocation?: CitationMatchedLocation;
  index: number;
  input: EvidenceCitationInput;
  valid: boolean;
  resolvedSceneId?: string;
  normalizedPageRef?: string;
  matchedHandle?: string;
  sceneVerified?: boolean;
  pageVerified?: boolean;
  issues: CitationIssueCode[];
  message?: string;
  candidateSceneIds?: string[];
}
export interface VerifyEvidenceCitationsOptions {
  /** Handles delivered by this coverage request take precedence over the wiki-wide index. */
  evidenceHandles?: ReadonlyArray<EvidenceHandleItem>;
  allowedSceneIds?: Iterable<string>;
  requiredSceneGroups?: ReadonlyArray<ReadonlyArray<string>>;
  normalizeWhitespace?: boolean;
  requireQuote?: boolean;
}
export interface VerifyEvidenceCitationsResult {
  valid: boolean;
  totalCitations: number;
  verifiedCount: number;
  invalidCount: number;
  coveredSceneIds: string[];
  coveredPageRefs: string[];
  missingRequiredGroups: string[][];
  results: CitationVerificationItem[];
}
