import fs from "node:fs/promises";
import path from "node:path";
import {
  DomainFrontmatterSchema,
  InfrastructureFrontmatterSchema,
  KEBAB_CASE_REGEX,
  type RepositoryRef,
  SCENE_REF_REGEX,
  SceneFrontmatterSchema,
  sanitizeGitRemoteUrl,
  stringifySafeYaml,
  toPosixPath,
  type WikiRepoConfig,
} from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import {
  assertTargetWithinRoot,
  inspectLocalGitRepo,
  isDirectoryOnDisk,
  readWikiConfigFile,
  splitCsvList,
  upsertWikiConfigRepositories,
  writeFileAtomic,
  writeWikiConfigFile,
  yamlQuote,
} from "../repo-utils.js";

export interface DomainNewCommandOptions {
  title?: string;
  summary?: string;
  aliases?: string;
  maintainers?: string;
  infra?: boolean;
  force?: boolean;
  wiki?: string;
  json?: boolean;
}

export interface DomainNewResult {
  ok: true;
  domainId: string;
  title: string;
  isInfrastructureDomain: boolean;
  path: string;
  relativePath: string;
}

export interface SceneNewCommandOptions {
  title?: string;
  kind?: string;
  summary?: string;
  aliases?: string;
  maintainers?: string;
  dependsOn?: string;
  repo?: string[];
  paths?: string;
  confidence?: string;
  verified?: boolean;
  force?: boolean;
  wiki?: string;
  json?: boolean;
}

export interface SceneNewResult {
  ok: true;
  id: string;
  domainId: string;
  sceneId: string;
  kind: "scene" | "infrastructure";
  schema: "scene-index/v1" | "infrastructure-index/v1";
  title: string;
  confidence: number;
  hasPendingConfirmations: boolean;
  path: string;
  relativePath: string;
  repositories: RepositoryRef[];
  parentDomainExists: boolean;
}

function containsCjk(text: string): boolean {
  return /[\u3400-\u9fff]/.test(text);
}

function failCommand(ctx: CliContext, json: boolean | undefined, message: string): undefined {
  if (json) {
    writeJson(ctx.io, { ok: false, error: message });
  } else {
    writeErrorLine(ctx.io, pc.red(`Error: ${message}`));
  }
  ctx.exitCode = 1;
  return undefined;
}

export async function runDomainNewCommand(
  rawDomainId: string,
  options: DomainNewCommandOptions,
  ctx: CliContext,
): Promise<DomainNewResult | undefined> {
  const domainId = rawDomainId.trim();
  if (!KEBAB_CASE_REGEX.test(domainId)) {
    return failCommand(
      ctx,
      options.json,
      `Invalid domainId "${domainId}". Must be lowercase kebab-case (e.g. "user-growth").`,
    );
  }

  const title = options.title?.trim();
  if (!title) {
    return failCommand(
      ctx,
      options.json,
      `Missing required --title <title> for domain "${domainId}".`,
    );
  }

  const wikiDir = path.resolve(options.wiki ?? process.cwd());
  let config: Awaited<ReturnType<typeof readWikiConfigFile>>;
  try {
    config = await readWikiConfigFile(wikiDir);
  } catch (err) {
    return failCommand(ctx, options.json, err instanceof Error ? err.message : String(err));
  }

  const domainsDir = config.domainsDir || "domains";
  const targetPath = path.resolve(wikiDir, domainsDir, domainId, "index.md");
  const relativePath = toPosixPath(path.relative(wikiDir, targetPath));

  try {
    assertTargetWithinRoot(wikiDir, targetPath);
  } catch (err) {
    return failCommand(ctx, options.json, err instanceof Error ? err.message : String(err));
  }

  if (!options.force) {
    try {
      await fs.lstat(targetPath);
      return failCommand(
        ctx,
        options.json,
        `Domain file already exists at "${relativePath}". Pass --force to overwrite.`,
      );
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        // Ignore ENOTDIR / non-existent parent
      }
    }
  }

  const isCjk = containsCjk(title);
  const currentInfraDomains = config.infrastructureDomains ?? ["business-infrastructure"];
  const isInfra = Boolean(options.infra) || currentInfraDomains.includes(domainId);
  const aliases = splitCsvList(options.aliases);
  const maintainers = splitCsvList(options.maintainers);
  const effectiveMaintainers =
    maintainers.length > 0 ? maintainers : [isInfra ? "@infra-maintainers" : "@wiki-maintainers"];

  const defaultSummary = isCjk
    ? isInfra
      ? `${title}的跨业务域共享基础能力、SDK 与统一接入约束。`
      : `${title}的核心业务边界、领域职责与核心场景目录。`
    : isInfra
      ? `Reusable cross-domain infrastructure capabilities and integration contracts for ${title}.`
      : `Core business boundaries, ownership, and scene catalog for ${title}.`;
  const summary = options.summary?.trim() || defaultSummary;

  const validatedDomainFm = DomainFrontmatterSchema.parse({
    schema: "domain-index/v1",
    domainId,
    title,
    aliases,
    summary,
    maintainers: effectiveMaintainers,
  });

  const fmLines: string[] = ["---", stringifySafeYaml(validatedDomainFm).trimEnd(), "---"];

  const bodyLines = isCjk
    ? [
        "",
        `# ${title}`,
        "",
        "## 域身份与边界",
        "",
        isInfra
          ? `- **职责范围（In Scope）**：承载 ${title} 相关的跨业务域基础 SDK、公共配置与统一运行时能力。`
          : `- **职责范围（In Scope）**：承载 ${title} 相关的核心业务流程、接口编排与领域模型。`,
        isInfra
          ? "- **治理规则（Governance）**：本域下文档均使用 `infrastructure-index/v1`，变更须经维护者人工审核，禁止自动合入。"
          : "- **非职责范围（Out of Scope）**：跨业务域复用的底层 SDK 与公共基础设施（归属 `business-infrastructure`）。",
        "",
      ]
    : [
        "",
        `# ${title}`,
        "",
        "## Domain Identity & Boundaries",
        "",
        isInfra
          ? `- **In Scope**: Cross-domain SDKs, shared configuration primitives, and platform capabilities for ${title}.`
          : `- **In Scope**: Core user workflows, service orchestration, and domain invariants for ${title}.`,
        isInfra
          ? "- **Governance**: Entries under this domain use `infrastructure-index/v1` and always require maintainer review (never auto-merged)."
          : "- **Out of Scope**: Cross-domain runtime SDKs and shared infrastructure primitives (owned by `business-infrastructure`).",
        "",
      ];

  try {
    await writeFileAtomic(targetPath, [...fmLines, ...bodyLines].join("\n"), wikiDir);
  } catch (err) {
    return failCommand(ctx, options.json, err instanceof Error ? err.message : String(err));
  }

  if (options.infra && !currentInfraDomains.includes(domainId)) {
    const nextInfra = [...currentInfraDomains, domainId];
    await writeWikiConfigFile(wikiDir, {
      ...config,
      infrastructureDomains: nextInfra,
    });
  }

  const result: DomainNewResult = {
    ok: true,
    domainId,
    title,
    isInfrastructureDomain: isInfra,
    path: targetPath,
    relativePath,
  };

  if (options.json) {
    writeJson(ctx.io, result);
  } else {
    writeLine(
      ctx.io,
      pc.green(
        `Created ${isInfra ? "infrastructure " : ""}domain "${domainId}" at ${relativePath}`,
      ),
    );
  }

  return result;
}

function looksLikeExplicitPath(raw: string): boolean {
  return (
    raw.startsWith(".") ||
    raw.startsWith("/") ||
    raw.startsWith("\\") ||
    raw.startsWith("~") ||
    /^[A-Za-z]:[\\/]/.test(raw)
  );
}

export const DEFAULT_DRAFT_SCENE_CONFIDENCE = 0.85;

export async function runSceneNewCommand(
  rawSceneRef: string,
  options: SceneNewCommandOptions,
  ctx: CliContext,
): Promise<SceneNewResult | undefined> {
  const normalizedRef = toPosixPath(rawSceneRef.trim());
  if (!SCENE_REF_REGEX.test(normalizedRef)) {
    return failCommand(
      ctx,
      options.json,
      `Invalid scene reference "${rawSceneRef}". Expected "<domainId>/<sceneId>" in kebab-case (e.g. "user-growth/daily-check-in").`,
    );
  }

  const [domainId, sceneId] = normalizedRef.split("/") as [string, string];

  const title = options.title?.trim();
  if (!title) {
    return failCommand(
      ctx,
      options.json,
      `Missing required --title <title> for scene "${normalizedRef}".`,
    );
  }

  if (options.kind && options.kind !== "scene" && options.kind !== "infrastructure") {
    return failCommand(
      ctx,
      options.json,
      `Invalid --kind "${options.kind}". Expected "scene" or "infrastructure".`,
    );
  }

  const explicitConfidenceProvided = options.confidence !== undefined;
  const parsedConfidence = explicitConfidenceProvided
    ? Number.parseFloat(options.confidence!)
    : options.verified
      ? 0.95
      : DEFAULT_DRAFT_SCENE_CONFIDENCE;
  if (Number.isNaN(parsedConfidence) || parsedConfidence < 0 || parsedConfidence > 1) {
    return failCommand(
      ctx,
      options.json,
      `Invalid --confidence "${options.confidence}". Must be a number between 0 and 1.`,
    );
  }

  const wikiDir = path.resolve(options.wiki ?? process.cwd());
  let config: Awaited<ReturnType<typeof readWikiConfigFile>>;
  try {
    config = await readWikiConfigFile(wikiDir);
  } catch (err) {
    return failCommand(ctx, options.json, err instanceof Error ? err.message : String(err));
  }

  const infraDomains = new Set(config.infrastructureDomains ?? ["business-infrastructure"]);
  const isDomainInfra = infraDomains.has(domainId);
  const kind: "scene" | "infrastructure" = options.kind
    ? (options.kind as "scene" | "infrastructure")
    : isDomainInfra
      ? "infrastructure"
      : "scene";
  const schema = kind === "infrastructure" ? "infrastructure-index/v1" : "scene-index/v1";

  const dependsOn = splitCsvList(options.dependsOn);
  for (const dep of dependsOn) {
    if (!SCENE_REF_REGEX.test(dep)) {
      return failCommand(
        ctx,
        options.json,
        `Invalid --depends-on entry "${dep}". Must match "<domainId>/<sceneId>" in kebab-case.`,
      );
    }
    if (dep === normalizedRef) {
      return failCommand(
        ctx,
        options.json,
        `Scene "${normalizedRef}" cannot depend on itself in --depends-on.`,
      );
    }
  }

  const domainsDir = config.domainsDir || "domains";
  const targetPath = path.resolve(wikiDir, domainsDir, domainId, sceneId, "index.md");
  const relativePath = toPosixPath(path.relative(wikiDir, targetPath));
  const parentDomainPath = path.resolve(wikiDir, domainsDir, domainId, "index.md");

  try {
    assertTargetWithinRoot(wikiDir, targetPath);
  } catch (err) {
    return failCommand(ctx, options.json, err instanceof Error ? err.message : String(err));
  }

  if (!options.force) {
    try {
      await fs.lstat(targetPath);
      return failCommand(
        ctx,
        options.json,
        `Scene file already exists at "${relativePath}". Pass --force to overwrite.`,
      );
    } catch {
      // Does not exist
    }
  }

  const sceneRepos: RepositoryRef[] = [];
  const unpinnedRepoNames: string[] = [];
  const configRepoUpdates: WikiRepoConfig[] = [];

  for (const rawTarget of options.repo ?? []) {
    const trimmed = rawTarget.trim();
    if (!trimmed) {
      continue;
    }

    const cwdCandidate = path.resolve(trimmed);
    const wikiRelCandidate = path.resolve(wikiDir, trimmed);
    const existingDir = (await isDirectoryOnDisk(cwdCandidate))
      ? cwdCandidate
      : (await isDirectoryOnDisk(wikiRelCandidate))
        ? wikiRelCandidate
        : undefined;

    if (existingDir) {
      try {
        const info = await inspectLocalGitRepo(existingDir, wikiDir);
        if (!info.commitId) {
          return failCommand(
            ctx,
            options.json,
            `Local Git repository "${existingDir}" has no commits yet; create an initial commit before pinning scene commitId.`,
          );
        }
        const safeUrl = sanitizeGitRemoteUrl(info.gitUrl);
        sceneRepos.push({
          repo: info.repo,
          gitUrl: safeUrl,
          branch: info.branch,
          commitId: info.commitId,
        });
        configRepoUpdates.push({
          repo: info.repo,
          gitUrl: safeUrl,
          branch: info.branch,
          localPath: info.localPath,
        });
      } catch (err) {
        return failCommand(ctx, options.json, err instanceof Error ? err.message : String(err));
      }
      continue;
    }

    if (looksLikeExplicitPath(trimmed)) {
      return failCommand(
        ctx,
        options.json,
        `Local repository directory does not exist: ${cwdCandidate}`,
      );
    }

    // Logical repo name (check wiki.config.yaml first)
    const cleanLogical = toPosixPath(trimmed).replace(/\.git$/i, "");
    const existingCfg = (config.repositories ?? []).find(
      (r) => toPosixPath(r.repo.trim()).replace(/\.git$/i, "") === cleanLogical,
    );

    if (existingCfg?.localPath) {
      const cfgLocalAbs = path.resolve(wikiDir, existingCfg.localPath);
      if (await isDirectoryOnDisk(cfgLocalAbs)) {
        try {
          const info = await inspectLocalGitRepo(cfgLocalAbs, wikiDir);
          if (info.commitId) {
            const safeUrl = sanitizeGitRemoteUrl(existingCfg.gitUrl ?? info.gitUrl);
            sceneRepos.push({
              repo: existingCfg.repo,
              gitUrl: safeUrl,
              branch: existingCfg.branch ?? info.branch,
              commitId: info.commitId,
            });
            continue;
          }
        } catch {
          // Fall back to unpinned pending evidence below
        }
      }
    }

    // Express uncloned logical repository as pending evidence instead of fabricating an all-zero commitId
    unpinnedRepoNames.push(existingCfg?.repo ?? cleanLogical);
  }

  const parsedPaths = splitCsvList(options.paths).map((p) => toPosixPath(p));
  if (parsedPaths.length > 0) {
    if (sceneRepos.length === 0 && unpinnedRepoNames.length === 0) {
      return failCommand(
        ctx,
        options.json,
        "Cannot pass --paths without at least one --repo <localRepoDirOrName>.",
      );
    }
    if (sceneRepos.length > 0) {
      sceneRepos[0] = {
        ...sceneRepos[0]!,
        paths: parsedPaths,
      };
    }
  }

  const isCjk = containsCjk(title);
  const aliases = splitCsvList(options.aliases);
  const maintainers = splitCsvList(options.maintainers);
  const effectiveMaintainers =
    maintainers.length > 0
      ? maintainers
      : [kind === "infrastructure" ? "@infra-maintainers" : "@wiki-maintainers"];

  const defaultSummary = isCjk
    ? kind === "infrastructure"
      ? `${title}的公共能力接入指南、核心接口契约与共享约束说明。`
      : `${title}的业务定位、核心调用链路（L1-L4）与上下游依赖契约。`
    : kind === "infrastructure"
      ? `Shared capability integration guide, service contract, and runtime constraints for ${title}.`
      : `Business background, L1-L4 interface chains, and dependency contracts for ${title}.`;
  const summary = options.summary?.trim() || defaultSummary;

  const sanitizedSceneRepos = sceneRepos.map((r) => ({
    repo: r.repo,
    gitUrl: sanitizeGitRemoteUrl(r.gitUrl),
    ...(r.branch ? { branch: r.branch } : {}),
    commitId: r.commitId,
    ...(r.paths && r.paths.length > 0 ? { paths: r.paths } : {}),
  }));

  const validatedSceneFm =
    kind === "scene"
      ? SceneFrontmatterSchema.parse({
          schema: "scene-index/v1",
          sceneId,
          title,
          aliases,
          summary,
          maintainers: effectiveMaintainers,
          confidence: parsedConfidence,
          confidenceBreakdown: {
            architecture: parsedConfidence,
            chain: parsedConfidence,
            config: parsedConfidence,
            experiment: parsedConfidence,
          },
          dependsOn,
          repositories: sanitizedSceneRepos,
        })
      : InfrastructureFrontmatterSchema.parse({
          schema: "infrastructure-index/v1",
          sceneId,
          title,
          aliases,
          summary,
          maintainers: effectiveMaintainers,
          confidence: parsedConfidence,
          dependsOn,
          repositories: sanitizedSceneRepos,
        });

  const exampleAnchorRepo = sanitizedSceneRepos[0]?.repo ?? "org/service-repo";
  const anchorCommentLines = [
    "# Optional deterministic code symbol anchors (verified by `olw validate --check-anchors`):",
    "# anchors:",
    `#   - repo: ${yamlQuote(exampleAnchorRepo)}`,
    "#     file: src/module/Handler.ts",
    "#     symbol: handlePrimaryEntry",
    "#     kind: function # interface | class | function | config | table",
  ];

  const fmLines: string[] = [
    "---",
    stringifySafeYaml(validatedSceneFm).trimEnd(),
    ...anchorCommentLines,
    "---",
  ];

  const today = new Date().toISOString().slice(0, 10);
  const baselineText =
    sceneRepos.length > 0
      ? sceneRepos.map((r) => `\`${r.repo}@${r.commitId.slice(0, 8)}\``).join(", ")
      : "`unpinned`";

  const hasUnpinnedOrPlaceholderRepo =
    sceneRepos.length === 0 ||
    unpinnedRepoNames.length > 0 ||
    sceneRepos.some((r) => /^0+$/.test(r.commitId));
  const isCleanVerifiedScene =
    kind === "scene" &&
    !hasUnpinnedOrPlaceholderRepo &&
    (Boolean(options.verified) || (explicitConfidenceProvided && parsedConfidence >= 0.9));

  const unpinnedDetailSuffix =
    unpinnedRepoNames.length > 0 ? ` (${unpinnedRepoNames.map((n) => `\`${n}\``).join(", ")})` : "";
  const hasPendingConfirmations = kind === "scene" && !isCleanVerifiedScene;
  const pendingLine = isCleanVerifiedScene
    ? isCjk
      ? "无"
      : "None"
    : hasUnpinnedOrPlaceholderRepo
      ? isCjk
        ? `- [ ] 绑定源码仓真实 commitId${unpinnedDetailSuffix} 并回源核验 L1-L4 调用链路与配置实验项`
        : `- [ ] Replace placeholder commitId / pin verified commitId${unpinnedDetailSuffix} and verify L1-L4 call chain against live source`
      : isCjk
        ? "- [ ] 基于锁定源码提交回源核验 L1-L4 调用链路、配置键与实验开关后再提升 confidence >= 0.9"
        : "- [ ] Verify L1-L4 call chain, runtime config keys, and experiment flags against pinned source commit before raising confidence >= 0.9";

  let bodyLines: string[];
  if (kind === "scene") {
    bodyLines = isCjk
      ? [
          "",
          `# ${title}`,
          "",
          "## 1. 业务背景",
          "",
          summary,
          "",
          "## 2. 变更历史",
          "",
          "| 日期 | 变更摘要 | 源码基线 |",
          "| --- | --- | --- |",
          `| ${today} | 通过 \`olw scene new\` 初始化场景文档 | ${baselineText} |`,
          "",
          "## 3. 链路详解",
          "",
          "### Chain 1: Primary Entry",
          "",
          "- **L1 入口接口（Interface）**：记录 HTTP/RPC/MQ 入口路由与源码文件符号路径。",
          "- **L2 编排服务（Orchestration）**：记录参数校验、权限鉴权与主流程编排模块。",
          "- **L3 核心模块（Core Module）**：记录领域规则计算与核心状态流转模块。",
          `- **L4 下游依赖 / 配置 / 实验 / 存储（Downstream & Storage）**：${
            dependsOn.length > 0
              ? `直接依赖 ${dependsOn.map((d) => `\`${d}\``).join(", ")}；记录关键配置键与数据表。`
              : "记录下游 RPC、动态配置键、实验开关与核心数据表。"
          }`,
          "",
          "## 4. 待确认项",
          "",
          pendingLine,
          "",
        ]
      : [
          "",
          `# ${title}`,
          "",
          "## 1. Business Background",
          "",
          summary,
          "",
          "## 2. Change History",
          "",
          "| Date | Summary | Source Baseline |",
          "| --- | --- | --- |",
          `| ${today} | Scaffolded scene via \`olw scene new\` | ${baselineText} |`,
          "",
          "## 3. Chain Details",
          "",
          "### Chain 1: Primary Entry",
          "",
          "- **L1 Entry Interface**: Document HTTP/RPC/MQ entry point and source `file#symbol`.",
          "- **L2 Service Orchestration**: Document validation, auth, and workflow orchestration service.",
          "- **L3 Core Module**: Document core domain state transition and business rule engine.",
          `- **L4 Downstream / Config / Experiment / DB**: ${
            dependsOn.length > 0
              ? `Consumes ${dependsOn.map((d) => `\`${d}\``).join(", ")}; document config keys, feature flags, and tables.`
              : "Document downstream RPCs, dynamic config keys, experiment flags, and DB tables."
          }`,
          "",
          "## 4. Pending Confirmations",
          "",
          pendingLine,
          "",
        ];
  } else {
    bodyLines = isCjk
      ? [
          "",
          `# ${title}`,
          "",
          "## 适用场景与定位",
          "",
          summary,
          "",
          "## 核心服务契约",
          "",
          "| 类型 | 接口 / 入口 | 职责说明 |",
          "| --- | --- | --- |",
          "| SDK / API | `PrimaryClient.method(...)` | 描述输入参数、返回值与超时降级语义 |",
          "",
          "## 接入与共享约束",
          "",
          "1. 列出业务方接入时必须遵守的初始化顺序、幂等或兜底默认值约束。",
          "2. 复杂子模块说明可拆分为同级 Markdown 子文档（如 `initBiz.md`）。",
          "",
        ]
      : [
          "",
          `# ${title}`,
          "",
          "## Integration Guide",
          "",
          summary,
          "",
          "## Service Contract",
          "",
          "| Type | Interface / Entry | Responsibility |",
          "| --- | --- | --- |",
          "| SDK / API | `PrimaryClient.method(...)` | Describe parameters, return contract, and fallback behavior |",
          "",
          "## Shared Constraints",
          "",
          "1. Document mandatory initialization order, timeout budgets, and safe fallback defaults.",
          "2. Deep per-API reference docs may be placed in sibling Markdown files alongside this `index.md`.",
          "",
        ];
  }

  try {
    await writeFileAtomic(targetPath, [...fmLines, ...bodyLines].join("\n"), wikiDir);
  } catch (err) {
    return failCommand(ctx, options.json, err instanceof Error ? err.message : String(err));
  }

  if (configRepoUpdates.length > 0) {
    const nextConfig = upsertWikiConfigRepositories(config, configRepoUpdates);
    await writeWikiConfigFile(wikiDir, nextConfig);
  }

  let parentDomainExists = true;
  try {
    await fs.access(parentDomainPath);
  } catch {
    parentDomainExists = false;
  }

  const result: SceneNewResult = {
    ok: true,
    id: normalizedRef,
    domainId,
    sceneId,
    kind,
    schema,
    title,
    confidence: parsedConfidence,
    hasPendingConfirmations,
    path: targetPath,
    relativePath,
    repositories: sceneRepos,
    parentDomainExists,
  };

  if (options.json) {
    writeJson(ctx.io, result);
  } else {
    writeLine(ctx.io, pc.green(`Created ${schema} "${normalizedRef}" at ${relativePath}`));
    if (sceneRepos.length > 0) {
      for (const r of sceneRepos) {
        writeLine(
          ctx.io,
          pc.dim(
            `  Pinned repo: ${r.repo}@${r.commitId.slice(0, 8)} (${sanitizeGitRemoteUrl(r.gitUrl)})`,
          ),
        );
      }
    }
    if (!parentDomainExists) {
      writeLine(
        ctx.io,
        pc.yellow(
          `  Tip: Parent domain index is missing. Run: olw domain new ${domainId} --title "<Domain Title>" --wiki "${wikiDir}"`,
        ),
      );
    }
  }

  return result;
}
