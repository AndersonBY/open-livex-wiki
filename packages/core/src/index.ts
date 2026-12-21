export { MAX_ROUTE_EVIDENCE_REQUESTS, RouteEvidenceRequestSchema } from "./coverage/requests.js";
export { evaluateRouteCoverage } from "./coverage.js";
export {
  querySceneTableRows,
  sceneTableSource,
  delimitedRecords,
  rowsHeader,
} from "./tabular-query.js";
export type {
  TableRowMatch,
  QuerySceneTableRowsOptions,
  QuerySceneTableRowsResult,
} from "./types.js";
export { analyzeDiffImpact, scenesByReviewPriority } from "./diff-impact.js";
export {
  type DesignatorMention,
  discoverDomains,
  discoverScenes,
  discoverScenesWithRelations,
  extractDesignatorMentions,
  extractDesignatorTokens,
  formatAnchorSummaryLabel,
  normalizeDesignatorToken,
  type TokenizedDiscoveryQuery,
  type TokenizedQueryGroup,
  toMatchedAnchorSummary,
  tokenizeDiscoveryQuery,
} from "./discover.js";
export {
  type FrontmatterParseResult,
  parseFrontmatterMarkdown,
  parseSafeYaml,
  sanitizeYamlValue,
  stringifySafeYaml,
} from "./frontmatter.js";
export { evaluateGovernanceGate } from "./gate.js";
export { assertSafeGitRef, isBareGitRepository, isSafeGitRef } from "./git-utils.js";
export { buildGraphData } from "./graph.js";
export { loadWiki } from "./loader.js";
export { getRelations } from "./relations.js";
export {
  AnchorKindSchema,
  AnchorSchema,
  ConfidenceBreakdownSchema,
  CorpusSourceConfigSchema,
  CorpusSourceRefSchema,
  DomainFrontmatterSchema,
  exportJsonSchemas,
  FreshnessStatusSchema,
  GraphDataSchema,
  GraphEdgeSchema,
  GraphEdgeTypeSchema,
  GraphNodeSchema,
  GraphNodeTypeSchema,
  GraphStatsSchema,
  InfrastructureFrontmatterSchema,
  RepositoryRefSchema,
  SceneFrontmatterSchema,
  WikiConfigSchema,
  WikiGovernanceConfigSchema,
  WikiRepoConfigSchema,
} from "./schemas.js";
export {
  computeCrossSceneReferenceLinks,
  extractReferenceCodes,
  extractReferenceLabels,
  inferReferenceNamespace,
} from "./reference-linker.js";
export type {
  AnalyzeDiffImpactOptions,
  Anchor,
  AnchorKind,
  AnySceneFrontmatter,
  BrokenAnchor,
  BuildGraphDataOptions,
  ChainSummary,
  ChangedWikiFile,
  ConfidenceBreakdown,
  CorpusSourceConfig,
  CorpusSourceRef,
  DetailDoc,
  DiffImpactResult,
  DiscoverDomainsOptions,
  DiscoverScenesOptions,
  DomainDiscoveryItem,
  DomainDoc,
  DomainFrontmatter,
  EvaluateGovernanceGateOptions,
  EvidenceHandleItem,
  FreshnessStatus,
  GateDecision,
  GetRelationsOptions,
  GitChangeStatus,
  GovernanceGateResult,
  GraphData,
  GraphEdge,
  GraphEdgeType,
  GraphNode,
  GraphNodeType,
  GraphStats,
  ImpactedScene,
  SymbolImpact,
  InfrastructureFrontmatter,
  LoadedWiki,
  LoadWikiOptions,
  MatchedAnchorSummary,
  ComputeCrossSceneReferenceLinksOptions,
  CrossSceneReferenceLinksResult,
  SkippedHubCode,
  ExpandRelationsOption,
  ReferenceLinkCandidateScene,
  ReferenceNamespaceMeta,
  ReferenceScopeMode,
  RelationEdge,
  RelationsDirection,
  RelationsNodeSummary,
  RelationsResult,
  RepoDiffStatus,
  RepositoryRef,
  ResolveLocalRepoOptions,
  ResolveLocalSourceOptions,
  PageRangeInput,
  PageRangeObject,
  RouteEvidenceRequest,
  RouteResolutionMode,
  RouteCoverageOptions,
  RouteCoverageResult,
  RouteDecision,
  RouteModality,
  SceneDiscoveryItem,
  SceneDoc,
  SceneFrontmatter,
  TouchedSceneGateInfo,
  ValidateWikiOptions,
  ValidationIssue,
  ValidationResult,
  ValidationSeverity,
  WikiConfig,
  WikiGovernanceConfig,
  WikiLoadParseError,
  WikiRepoConfig,
} from "./types.js";
export {
  COMMIT_SHA_REGEX,
  containsSymbol,
  detectSceneContentPlaceholders,
  extractMarkdownHeadings,
  extractPendingConfirmations,
  extractSceneChains,
  hasExplicitChainSubheadings,
  isSafeContainedRelativePath,
  KEBAB_CASE_REGEX,
  matchesWatchPaths,
  normalizeGitUrlKey,
  SCENE_REF_REGEX,
  SHA256_HEX_REGEX,
  sanitizeGitRemoteUrl,
  toPosixPath,
} from "./utils.js";
export {
  computeFileSha256,
  resolveLocalRepoDir,
  resolveLocalSourceDir,
  resolveSceneRepoLocalPaths,
  resolveSceneSourceLocalPaths,
  validateWiki,
} from "./validator.js";

export {
  auditReferenceProvenance,
  planReferenceUpdates,
  type PlanReferenceUpdatesOptions,
  type ReferenceProvenanceEdge,
} from "./reference-provenance.js";
export { normalizeReferenceCode, referenceCandidate } from "./reference-groups.js";

export * from "./reference-tracer.js";
export { verifyEvidenceCitations } from "./citations.js";
export { sourcePages, sourcePagesWithRawMap } from "./source-pages.js";
export type {
  EvidenceCitationInput,
  CitationIssueCode,
  CitationMatchedLocation,
  CitationCarrier,
  CitationLineEnding,
  SourcePageRawMapEntry,
  CitationProvenanceStatus,
  CitationVerificationItem,
  VerifyEvidenceCitationsOptions,
  VerifyEvidenceCitationsResult,
} from "./types.js";

export { indexAnchorHandles, allocateSceneAnchorHandles } from "./coverage/anchor-handles.js";
export { sourceHeader, verbatimSourceDoc } from "./verbatim-source.js";
export { catalogEntry, catalogLine } from "./scene-catalog.js";
export * from "./sqlite/index.js";
export {
  inspectSceneDrift,
  evaluateLiveRouteCoverage,
  type RepositoryDrift,
} from "./scene-drift.js";
