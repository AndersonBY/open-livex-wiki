import { z } from "zod";
import {
  COMMIT_SHA_REGEX,
  isSafeContainedRelativePath,
  KEBAB_CASE_REGEX,
  SCENE_REF_REGEX,
  SHA256_HEX_REGEX,
} from "./utils/paths.js";

export const WikiRepoConfigSchema = z.object({
  repo: z.string().min(1),
  gitUrl: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
  localPath: z.string().min(1).optional(),
});

export type WikiRepoConfig = z.infer<typeof WikiRepoConfigSchema>;

export const CorpusSourceConfigSchema = z.object({
  source: z.string().min(1),
  localPath: z.string().min(1).optional(),
  description: z.string().optional(),
});

export type CorpusSourceConfig = z.infer<typeof CorpusSourceConfigSchema>;

export const WikiGovernanceConfigSchema = z.object({
  autoMergeMinConfidence: z.number().min(0).max(1).default(0.9),
  requireZeroPendingForAutoMerge: z.boolean().default(true),
  protectedSchemas: z
    .array(z.enum(["domain-index/v1", "infrastructure-index/v1", "scene-index/v1"]))
    .default(["domain-index/v1", "infrastructure-index/v1"]),
});

export type WikiGovernanceConfig = z.infer<typeof WikiGovernanceConfigSchema>;

export const WikiConfigSchema = z.object({
  version: z.union([z.number().int().positive(), z.string().min(1)]).default(1),
  name: z.string().min(1),
  description: z.string().optional(),
  domainsDir: z
    .string()
    .min(1)
    .refine(
      isSafeContainedRelativePath,
      "domainsDir must be a relative subdirectory inside the wiki root (no absolute paths or '..' segments)",
    )
    .default("domains"),
  infrastructureDomains: z
    .array(z.string().regex(KEBAB_CASE_REGEX, "Domain ID must be kebab-case"))
    .default(["business-infrastructure"]),
  repositories: z.array(WikiRepoConfigSchema).optional(),
  sources: z.array(CorpusSourceConfigSchema).optional(),
  governance: WikiGovernanceConfigSchema.optional(),
});

export type WikiConfig = z.infer<typeof WikiConfigSchema>;

export const RepositoryRefSchema = z.object({
  repo: z.string().min(1),
  gitUrl: z.string().min(1),
  branch: z.string().min(1).optional(),
  commitId: z
    .string()
    .regex(COMMIT_SHA_REGEX, "commitId must be a 7-40 character hexadecimal Git SHA"),
  paths: z.array(z.string().min(1)).optional(),
});

export type RepositoryRef = z.infer<typeof RepositoryRefSchema>;

export const CorpusSourceRefSchema = z.object({
  ingestDigest: z
    .string()
    .regex(SHA256_HEX_REGEX, "ingestDigest must be a 64-character hexadecimal SHA-256 digest")
    .optional(),
  source: z.string().min(1),
  path: z.string().min(1).optional(),
  sha256: z
    .string()
    .regex(SHA256_HEX_REGEX, "sha256 must be a 64-character hexadecimal SHA-256 digest")
    .optional(),
  pageCount: z.number().int().positive().optional(),
});

export type CorpusSourceRef = z.infer<typeof CorpusSourceRefSchema>;

export const AnchorKindSchema = z.enum([
  "interface",
  "class",
  "function",
  "config",
  "table",
  "document",
  "section",
  "figure",
  "dataset",
]);

export type AnchorKind = z.infer<typeof AnchorKindSchema>;

export const AnchorSchema = z
  .object({
    repo: z.string().min(1).optional(),
    source: z.string().min(1).optional(),
    file: z.string().min(1),
    symbol: z.string().min(1).optional(),
    kind: AnchorKindSchema.optional(),
    pageRange: z
      .tuple([z.number().int().positive(), z.number().int().positive()])
      .refine(([s, e]) => s <= e, "pageRange start must be <= end")
      .optional(),
    caption: z.string().min(1).optional(),
    mediaPath: z
      .string()
      .min(1)
      .refine(isSafeContainedRelativePath, "mediaPath must be a safe contained relative POSIX path")
      .refine((value) => !value.includes("\\"), "mediaPath must use POSIX separators")
      .optional(),
    mediaSha256: z
      .string()
      .regex(SHA256_HEX_REGEX, "mediaSha256 must be a 64-character hexadecimal SHA-256 digest")
      .optional(),
    sectionTitle: z.string().min(1).optional(),
    assetId: z.string().min(1).optional(),
    handle: z
      .string()
      .regex(
        /^(?:[A-Za-z0-9_-]{1,24}|FIG-[A-Z0-9]+(?:-[A-Z0-9]+)*-[1-9]\d*)$/,
        "Expected a short anchor handle or FIG-<SCENE>-<number>",
      )
      .optional(),
    scopeNote: z.string().min(1).optional(),
  })
  .refine((a) => Boolean(a.repo || a.source), {
    message: "Anchor must specify either repo or source",
    path: ["repo"],
  });

export type Anchor = z.infer<typeof AnchorSchema>;

export const ConfidenceBreakdownSchema = z.object({
  architecture: z.number().min(0).max(1),
  chain: z.number().min(0).max(1),
  config: z.number().min(0).max(1),
  experiment: z.number().min(0).max(1),
});

export type ConfidenceBreakdown = z.infer<typeof ConfidenceBreakdownSchema>;

export const DomainFrontmatterSchema = z.object({
  schema: z.literal("domain-index/v1"),
  domainId: z.string().regex(KEBAB_CASE_REGEX, "domainId must be kebab-case"),
  title: z.string().min(1),
  aliases: z.array(z.string().min(1)),
  summary: z.string().min(1),
  maintainers: z.array(z.string().min(1)).min(1, "maintainers must contain at least one entry"),
});

export type DomainFrontmatter = z.infer<typeof DomainFrontmatterSchema>;

const autoDependsOn = z
  .array(
    z
      .string()
      .regex(SCENE_REF_REGEX, "autoDependsOn entry must match <domainId>/<sceneId> in kebab-case"),
  )
  .optional();

export const SceneFrontmatterSchema = z
  .object({
    schema: z.literal("scene-index/v1"),
    sceneId: z.string().regex(KEBAB_CASE_REGEX, "sceneId must be kebab-case"),
    title: z.string().min(1),
    aliases: z.array(z.string().min(1)),
    summary: z.string().min(1),
    maintainers: z.array(z.string().min(1)).min(1, "maintainers must contain at least one entry"),
    confidence: z.number().min(0).max(1),
    confidenceBreakdown: ConfidenceBreakdownSchema.optional(),
    autoDependsOn,
    dependsOn: z.array(
      z
        .string()
        .regex(SCENE_REF_REGEX, "dependsOn entry must match <domainId>/<sceneId> in kebab-case"),
    ),
    repositories: z.array(RepositoryRefSchema),
    sources: z.array(CorpusSourceRefSchema).optional(),
    anchors: z.array(AnchorSchema).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.confidenceBreakdown) {
      const minVal = Math.min(...Object.values(data.confidenceBreakdown));
      if (Math.abs(data.confidence - minVal) >= 1e-6) {
        ctx.addIssue({
          code: "custom",
          path: ["confidence"],
          message: `confidence (${data.confidence}) must equal min(confidenceBreakdown) (${minVal})`,
        });
      }
    }
  });

export type SceneFrontmatter = z.infer<typeof SceneFrontmatterSchema>;

export const InfrastructureFrontmatterSchema = z
  .object({
    schema: z.literal("infrastructure-index/v1"),
    sceneId: z.string().regex(KEBAB_CASE_REGEX, "sceneId must be kebab-case"),
    title: z.string().min(1),
    aliases: z.array(z.string().min(1)),
    summary: z.string().min(1),
    maintainers: z.array(z.string().min(1)).min(1, "maintainers must contain at least one entry"),
    autoDependsOn,
    dependsOn: z
      .array(
        z
          .string()
          .regex(SCENE_REF_REGEX, "dependsOn entry must match <domainId>/<sceneId> in kebab-case"),
      )
      .optional()
      .default([]),
    repositories: z.array(RepositoryRefSchema).optional().default([]),
    sources: z.array(CorpusSourceRefSchema).optional(),
    confidence: z.number().min(0).max(1).optional(),
    confidenceBreakdown: ConfidenceBreakdownSchema.optional(),
    anchors: z.array(AnchorSchema).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.confidence !== undefined && data.confidenceBreakdown) {
      const minVal = Math.min(...Object.values(data.confidenceBreakdown));
      if (Math.abs(data.confidence - minVal) >= 1e-6) {
        ctx.addIssue({
          code: "custom",
          path: ["confidence"],
          message: `confidence (${data.confidence}) must equal min(confidenceBreakdown) (${minVal})`,
        });
      }
    }
  });

export type InfrastructureFrontmatter = z.infer<typeof InfrastructureFrontmatterSchema>;

export const GraphNodeTypeSchema = z.enum(["domain", "scene", "infrastructure"]);
export type GraphNodeType = z.infer<typeof GraphNodeTypeSchema>;

export const GraphEdgeTypeSchema = z.enum(["belongs_to", "depends_on"]);
export type GraphEdgeType = z.infer<typeof GraphEdgeTypeSchema>;

export const FreshnessStatusSchema = z.enum(["fresh", "stale", "unverified"]);
export type FreshnessStatus = z.infer<typeof FreshnessStatusSchema>;

export const GraphNodeSchema = z.object({
  id: z.string().min(1),
  type: GraphNodeTypeSchema,
  domainId: z.string().regex(KEBAB_CASE_REGEX),
  sceneId: z.string().regex(KEBAB_CASE_REGEX).optional(),
  title: z.string().min(1),
  aliases: z.array(z.string()),
  summary: z.string(),
  maintainers: z.array(z.string()),
  path: z.string().min(1),
  confidence: z.number().min(0).max(1).optional(),
  confidenceBreakdown: ConfidenceBreakdownSchema.optional(),
  dependsOn: z.array(z.string()).default([]),
  dependents: z.array(z.string()).optional(),
  repositories: z.array(RepositoryRefSchema).default([]),
  sources: z.array(CorpusSourceRefSchema).optional(),
  hasPendingConfirmations: z.boolean().optional(),
  stale: z.boolean().optional(),
  staleReason: z.string().optional(),
  freshnessStatus: FreshnessStatusSchema.optional(),
  markdown: z.string().optional(),
  detailPaths: z.array(z.string()).optional(),
});

export type GraphNode = z.infer<typeof GraphNodeSchema>;

export const GraphEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  type: GraphEdgeTypeSchema,
  crossDomain: z.boolean().optional(),
});

export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

export const GraphStatsSchema = z.object({
  domainCount: z.number().int().nonnegative(),
  sceneCount: z.number().int().nonnegative(),
  infrastructureCount: z.number().int().nonnegative(),
  dependencyEdgeCount: z.number().int().nonnegative(),
  totalNodes: z.number().int().nonnegative(),
  totalEdges: z.number().int().nonnegative(),
});

export type GraphStats = z.infer<typeof GraphStatsSchema>;

export const GraphDataSchema = z.object({
  schema: z.literal("livex-graph/v1"),
  generatedAt: z.string().min(1),
  snapshot: z.string().optional(),
  wikiName: z.string().min(1),
  stats: GraphStatsSchema,
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
});

export type GraphData = z.infer<typeof GraphDataSchema>;

/**
 * Exports canonical JSON Schemas for all OKF / LiveX Wiki contracts.
 */
export function exportJsonSchemas(): Record<string, Record<string, unknown>> {
  return {
    "wiki-config/v1": z.toJSONSchema(WikiConfigSchema, { unrepresentable: "any" }) as Record<
      string,
      unknown
    >,
    "domain-index/v1": z.toJSONSchema(DomainFrontmatterSchema, {
      unrepresentable: "any",
    }) as Record<string, unknown>,
    "scene-index/v1": z.toJSONSchema(SceneFrontmatterSchema, { unrepresentable: "any" }) as Record<
      string,
      unknown
    >,
    "infrastructure-index/v1": z.toJSONSchema(InfrastructureFrontmatterSchema, {
      unrepresentable: "any",
    }) as Record<string, unknown>,
    "livex-graph/v1": z.toJSONSchema(GraphDataSchema, { unrepresentable: "any" }) as Record<
      string,
      unknown
    >,
  };
}
