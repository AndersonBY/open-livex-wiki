import { createSymbolInspector } from "./validator/code-symbols.js";
import fsSync from "node:fs";
import { loadWiki } from "./loader.js";
import { sourcePagesWithRawMap } from "./source-pages.js";
import type {
  LoadedWiki,
  ValidateWikiOptions,
  ValidationIssue,
  ValidationResult,
} from "./types.js";
import {
  detectSceneContentPlaceholders,
  extractPendingConfirmations,
  hasExplicitChainSubheadings,
  KEBAB_CASE_REGEX,
  normalizeGitUrlKey,
  toPosixPath,
} from "./utils.js";
import {
  verifyAnchorOnDisk,
  verifyCorpusSourceRefOnDisk,
  verifySourceAnchorOnDisk,
} from "./validator/anchor-checker.js";
import { resolveLocalRepoDir, resolveLocalSourceDir } from "./validator/source-resolver.js";

export {
  verifyCorpusSourceRefOnDisk,
  verifySourceAnchorOnDisk,
} from "./validator/anchor-checker.js";
export {
  computeFileSha256,
  resolveLocalRepoDir,
  resolveLocalSourceDir,
  resolveSceneRepoLocalPaths,
  resolveSceneSourceLocalPaths,
} from "./validator/source-resolver.js";

export { normalizeGitUrlKey };

const DOMAIN_BOUNDARY_HEADING_REGEX =
  /^(?:\d+\s*[.、:：)\]]\s*)?(?:域身份与边界|Domain Identity\s*(?:&|and)\s*Boundaries)(?:$|\s|[:：(/（-])/i;

const REQUIRED_SCENE_SECTIONS: Array<{ label: string; regex: RegExp }> = [
  {
    label: "1. 业务背景 / 1. Business Background",
    regex: /^(?:1\s*[.、:：)\]]\s*)?(?:业务背景|Business Background)(?:$|\s|[:：(/（-])/i,
  },
  {
    label: "2. 变更历史 / 2. Change History",
    regex: /^(?:2\s*[.、:：)\]]\s*)?(?:变更历史|Change History)(?:$|\s|[:：(/（-])/i,
  },
  {
    label: "3. 链路详解 / 3. Chain Details",
    regex: /^(?:3\s*[.、:：)\]]\s*)?(?:链路详解|Chain Details)(?:$|\s|[:：(/（-])/i,
  },
  {
    label: "4. 待确认项 / 4. Pending Confirmations",
    regex: /^(?:4\s*[.、:：)\]]\s*)?(?:待确认项|Pending Confirmations)(?:$|\s|[:：(/（-])/i,
  },
];

function detectDependencyCycles(wiki: LoadedWiki): string[][] {
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenCycleKeys = new Set<string>();

  const sortedIds = Array.from(wiki.scenes.keys()).sort((a, b) => a.localeCompare(b));

  function dfs(nodeId: string): void {
    visited.add(nodeId);
    inStack.add(nodeId);
    stack.push(nodeId);

    const scene = wiki.scenes.get(nodeId);
    const uniqueDeps = Array.from(new Set(scene?.frontmatter.dependsOn ?? []));
    for (const depId of uniqueDeps) {
      if (!wiki.scenes.has(depId) || depId === nodeId) {
        continue;
      }
      if (!visited.has(depId)) {
        dfs(depId);
      } else if (inStack.has(depId)) {
        const idx = stack.indexOf(depId);
        if (idx !== -1) {
          const cycle = [...stack.slice(idx), depId];
          const key = cycle.slice(0, -1).sort().join("|");
          if (!seenCycleKeys.has(key)) {
            seenCycleKeys.add(key);
            cycles.push(cycle);
          }
        }
      }
    }

    stack.pop();
    inStack.delete(nodeId);
  }

  for (const sceneId of sortedIds) {
    if (!visited.has(sceneId)) {
      dfs(sceneId);
    }
  }

  return cycles;
}

/**
 * Validates structural OKF contracts, frontmatter schemas, required Markdown sections,
 * dependency graph integrity, and optional live source anchors.
 */
export async function validateWiki(
  rootDirOrWiki: string | LoadedWiki,
  options: ValidateWikiOptions = {},
): Promise<ValidationResult> {
  const wiki =
    typeof rootDirOrWiki === "string"
      ? await loadWiki(rootDirOrWiki, { strict: false })
      : rootDirOrWiki;
  const strict = options.strict ?? false;
  const issues: ValidationIssue[] = [];
  const inspectSymbol = createSymbolInspector();
  const reportedMismatchPaths = new Set<string>();

  let rootDirExists = false;
  try {
    rootDirExists = fsSync.statSync(wiki.rootDir).isDirectory();
  } catch {
    rootDirExists = false;
  }

  if (!rootDirExists || !wiki.configExists) {
    const alreadyHasConfigParseError = wiki.parseErrors.some(
      (e) => e.relativePath === "wiki.config.yaml",
    );
    if (!alreadyHasConfigParseError) {
      issues.push({
        code: "MISSING_WIKI_CONFIG",
        severity: "error",
        message: !rootDirExists
          ? `Wiki root directory "${wiki.rootDir}" does not exist`
          : `Missing required "wiki.config.yaml" in "${wiki.rootDir}"`,
        path: "wiki.config.yaml",
      });
    }
  }

  for (const err of wiki.parseErrors) {
    if (err.code === "FOLDER_ID_MISMATCH") {
      reportedMismatchPaths.add(err.relativePath);
    }
    issues.push({
      code: err.code,
      severity: "error",
      message: err.message,
      path: err.relativePath,
      ...(err.entityId ? { entityId: err.entityId } : {}),
      ...(err.field ? { field: err.field } : {}),
    });
  }

  // Domain structural checks & duplicate domain alias checks
  const domainAliasOwners = new Map<string, string>();
  const sortedDomains = Array.from(wiki.domains.values()).sort((a, b) =>
    a.domainId.localeCompare(b.domainId),
  );

  for (const domain of sortedDomains) {
    if (!KEBAB_CASE_REGEX.test(domain.domainId)) {
      issues.push({
        code: "INVALID_DOMAIN_FOLDER",
        severity: "error",
        message: `Domain folder "${domain.domainId}" must be kebab-case`,
        path: domain.relativePath,
        entityId: domain.domainId,
      });
    }

    if (
      domain.frontmatter.domainId !== domain.domainId &&
      !reportedMismatchPaths.has(domain.relativePath)
    ) {
      issues.push({
        code: "FOLDER_ID_MISMATCH",
        severity: "error",
        message: `Frontmatter domainId "${domain.frontmatter.domainId}" does not match folder name "${domain.domainId}"`,
        path: domain.relativePath,
        entityId: domain.domainId,
        field: "domainId",
      });
    }

    const hasBoundarySection = domain.headings.some((h) => DOMAIN_BOUNDARY_HEADING_REGEX.test(h));
    if (!hasBoundarySection) {
      issues.push({
        code: "MISSING_DOMAIN_SECTION",
        severity: "error",
        message: `Domain "${domain.domainId}" is missing required section "域身份与边界" or "Domain Identity & Boundaries"`,
        path: domain.relativePath,
        entityId: domain.domainId,
        field: "markdown",
      });
    }

    for (const alias of domain.frontmatter.aliases) {
      const key = alias.trim().toLowerCase();
      if (!key) {
        continue;
      }
      const existing = domainAliasOwners.get(key);
      if (existing && existing !== domain.domainId) {
        issues.push({
          code: "DUPLICATE_DOMAIN_ALIAS",
          severity: "warning",
          message: `Alias "${alias}" is shared between domains "${existing}" and "${domain.domainId}"`,
          path: domain.relativePath,
          entityId: domain.domainId,
          field: "aliases",
        });
      } else if (!existing) {
        domainAliasOwners.set(key, domain.domainId);
      }
    }
  }

  // Scene structural, graph reference, alias, placeholder, and optional anchor checks
  const sceneAliasOwners = new Map<string, string>();
  const infraDomains = new Set(wiki.config.infrastructureDomains);
  const referencedRepoKeys = new Set<string>();
  const referencedGitUrlKeys = new Set<string>();
  let sceneCount = 0;
  let infrastructureCount = 0;

  const sortedScenes = Array.from(wiki.scenes.values()).sort((a, b) => a.id.localeCompare(b.id));
  const sha256Cache = new Map<string, string>();

  for (const scene of sortedScenes) {
    if (scene.kind === "infrastructure") {
      infrastructureCount += 1;
    } else {
      sceneCount += 1;
    }

    for (const repoRef of scene.frontmatter.repositories) {
      referencedRepoKeys.add(
        toPosixPath(repoRef.repo.trim())
          .replace(/\.git$/i, "")
          .toLowerCase(),
      );
      if (repoRef.gitUrl) {
        referencedGitUrlKeys.add(normalizeGitUrlKey(repoRef.gitUrl));
      }
    }
    for (const anchor of scene.frontmatter.anchors ?? []) {
      if (anchor.repo) {
        referencedRepoKeys.add(
          toPosixPath(anchor.repo.trim())
            .replace(/\.git$/i, "")
            .toLowerCase(),
        );
      }
    }

    const parentDomain = wiki.domains.get(scene.domainId);
    const isInfraDomain =
      infraDomains.has(scene.domainId) || Boolean(parentDomain?.isInfrastructureDomain);
    if (isInfraDomain && scene.frontmatter.schema !== "infrastructure-index/v1") {
      issues.push({
        code: "INFRA_DOMAIN_SCHEMA_MISMATCH",
        severity: "error",
        message: `Scene "${scene.id}" sits inside infrastructure domain "${scene.domainId}" with schema "${scene.frontmatter.schema}". Change schema to "infrastructure-index/v1"`,
        path: scene.relativePath,
        entityId: scene.id,
        field: "schema",
      });
    }

    if (!KEBAB_CASE_REGEX.test(scene.sceneId)) {
      issues.push({
        code: "INVALID_SCENE_FOLDER",
        severity: "error",
        message: `Scene folder "${scene.sceneId}" in "${scene.id}" must be kebab-case`,
        path: scene.relativePath,
        entityId: scene.id,
      });
    }

    if (
      scene.frontmatter.sceneId !== scene.sceneId &&
      !reportedMismatchPaths.has(scene.relativePath)
    ) {
      issues.push({
        code: "FOLDER_ID_MISMATCH",
        severity: "error",
        message: `Frontmatter sceneId "${scene.frontmatter.sceneId}" does not match folder name "${scene.sceneId}"`,
        path: scene.relativePath,
        entityId: scene.id,
        field: "sceneId",
      });
    }

    if (!wiki.domains.has(scene.domainId)) {
      issues.push({
        code: "MISSING_PARENT_DOMAIN",
        severity: "error",
        message: `Scene "${scene.id}" belongs to domain "${scene.domainId}", which has no valid domain index.md`,
        path: scene.relativePath,
        entityId: scene.id,
      });
    }

    if (scene.kind === "scene") {
      let hasChainSectionHeading = false;
      for (const reqSection of REQUIRED_SCENE_SECTIONS) {
        const found = scene.headings.some((h) => reqSection.regex.test(h));
        if (found && reqSection.label.startsWith("3.")) {
          hasChainSectionHeading = true;
        }
        if (!found) {
          issues.push({
            code: "MISSING_SCENE_SECTION",
            severity: "error",
            message: `Scene "${scene.id}" is missing required Markdown heading "${reqSection.label}"`,
            path: scene.relativePath,
            entityId: scene.id,
            field: "markdown",
          });
        }
      }

      if (hasChainSectionHeading && !hasExplicitChainSubheadings(scene.content)) {
        issues.push({
          code: "MISSING_CHAIN_SUBHEADINGS",
          severity: "warning",
          message: `Scene "${scene.id}" has no explicit "### <Chain Name>" subheadings under Section 3 (3. 链路详解 / 3. Chain Details); organize each interface chain under a "###" subheading`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "markdown",
        });
      }

      const pendingCheck = extractPendingConfirmations(scene.content);
      if (pendingCheck.sectionFound && pendingCheck.isEmptyBody) {
        issues.push({
          code: "EMPTY_PENDING_CONFIRMATIONS",
          severity: "error",
          message: `Scene "${scene.id}" has an empty "4. Pending Confirmations" section (HTML comments and code blocks do not count); explicitly write "None" / "无" or list unresolved items`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "markdown",
        });
      }

      const contentPlaceholders = detectSceneContentPlaceholders(scene.content);
      const zeroShaRepos = scene.frontmatter.repositories.filter((r) =>
        /^0+$/.test(r.commitId.trim()),
      );
      if (contentPlaceholders.length > 0 || zeroShaRepos.length > 0) {
        const details: string[] = [
          ...contentPlaceholders.map((p) => `placeholder "${p}"`),
          ...zeroShaRepos.map((r) => `all-zero commitId "${r.commitId}" on "${r.repo}"`),
        ];
        issues.push({
          code: "PLACEHOLDER_CONTENT",
          severity: "warning",
          message: `Scene "${scene.id}" contains unverified scaffold placeholders (${details.join(", ")})`,
          path: scene.relativePath,
          entityId: scene.id,
          field:
            zeroShaRepos.length > 0 && contentPlaceholders.length === 0
              ? "repositories"
              : "markdown",
        });
      }
    }

    const pagesDetail = scene.details.find((d) => d.name === "pages");
    if (pagesDetail) {
      const framed = sourcePagesWithRawMap(scene);
      if (!framed) {
        issues.push({
          code: "INVALID_PAGES_FRAMING",
          severity: "error",
          message: `Scene "${scene.id}" has a "pages.md" detail with invalid physical page framing (expected "# Source Pages" with valid olw-page-lengths or sequential "## Page N (p.N)" headings)`,
          path: pagesDetail.relativePath,
          entityId: scene.id,
          field: "pages",
        });
      } else if (
        scene.frontmatter.sources?.length === 1 &&
        scene.frontmatter.sources[0]?.pageCount !== undefined &&
        framed.pages.length !== scene.frontmatter.sources[0].pageCount
      ) {
        issues.push({
          code: "PAGES_COUNT_MISMATCH",
          severity: "error",
          message: `Scene "${scene.id}" declares pageCount=${scene.frontmatter.sources[0].pageCount} in frontmatter sources, but "pages.md" contains ${framed.pages.length} framed page(s)`,
          path: pagesDetail.relativePath,
          entityId: scene.id,
          field: "pages",
        });
      }
    }

    const seenDeps = new Set<string>();
    for (const depId of scene.frontmatter.dependsOn) {
      if (seenDeps.has(depId)) {
        issues.push({
          code: "DUPLICATE_DEPENDENCY",
          severity: "warning",
          message: `Scene "${scene.id}" lists duplicate dependency "${depId}" in dependsOn`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "dependsOn",
        });
        continue;
      }
      seenDeps.add(depId);

      if (depId === scene.id) {
        issues.push({
          code: "SELF_DEPENDENCY",
          severity: "error",
          message: `Scene "${scene.id}" cannot list itself in dependsOn`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "dependsOn",
        });
      } else if (!wiki.scenes.has(depId)) {
        issues.push({
          code: "DANGLING_DEPENDENCY",
          severity: "error",
          message: `Scene "${scene.id}" dependsOn "${depId}", which does not exist`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "dependsOn",
        });
      }
    }

    if (scene.frontmatter.autoDependsOn) {
      const seenAuto = new Set<string>();
      const location = { path: scene.relativePath, entityId: scene.id, field: "autoDependsOn" };
      for (const depId of scene.frontmatter.autoDependsOn) {
        if (seenAuto.has(depId)) {
          issues.push({
            ...location,
            code: "DUPLICATE_DEPENDENCY",
            severity: "warning",
            message: `Scene "${scene.id}" lists duplicate dependency "${depId}" in autoDependsOn`,
          });
          continue;
        }
        seenAuto.add(depId);
        if (!seenDeps.has(depId)) {
          issues.push({
            ...location,
            code: "ORPHAN_AUTO_DEPENDENCY",
            severity: "error",
            message: `Scene "${scene.id}" lists "${depId}" in autoDependsOn, which is not present in dependsOn`,
          });
        }
      }
    }

    for (const alias of scene.frontmatter.aliases) {
      const key = alias.trim().toLowerCase();
      if (!key) {
        continue;
      }
      const existing = sceneAliasOwners.get(key);
      if (existing && existing !== scene.id) {
        issues.push({
          code: "DUPLICATE_SCENE_ALIAS",
          severity: "warning",
          message: `Alias "${alias}" is shared between "${existing}" and "${scene.id}"`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "aliases",
        });
      } else if (!existing) {
        sceneAliasOwners.set(key, scene.id);
      }
    }

    if (options.checkAnchors) {
      if (scene.frontmatter.sources) {
        for (const sourceRef of scene.frontmatter.sources) {
          if (!sourceRef.path && !sourceRef.sha256) {
            continue;
          }
          const docAnchors = (scene.frontmatter.anchors ?? []).filter(
            (a) =>
              a.source &&
              toPosixPath(a.source.trim()).toLowerCase() ===
                toPosixPath(sourceRef.source.trim()).toLowerCase() &&
              a.kind === "document",
          );
          const fallbackDocFile = docAnchors.length === 1 ? docAnchors[0]?.file : undefined;
          const sourceDir = resolveLocalSourceDir(wiki, sourceRef.source, options);
          const srcCheck = await verifyCorpusSourceRefOnDisk(
            sourceDir,
            sourceRef,
            fallbackDocFile,
            sha256Cache,
          );
          if (!srcCheck.ok) {
            issues.push({
              code: srcCheck.code,
              severity: "error",
              message: srcCheck.message,
              path: scene.relativePath,
              entityId: scene.id,
              field: "sources",
            });
          }
        }
      }

      if (scene.frontmatter.anchors) {
        for (const anchor of scene.frontmatter.anchors) {
          if (anchor.repo) {
            const anchorNorm = toPosixPath(anchor.repo.trim())
              .replace(/\.git$/i, "")
              .toLowerCase();
            const matchingRepoRef = scene.frontmatter.repositories.find(
              (r) =>
                toPosixPath(r.repo.trim())
                  .replace(/\.git$/i, "")
                  .toLowerCase() === anchorNorm,
            );
            const repoDir = resolveLocalRepoDir(wiki, anchor.repo, {
              ...options,
              ...(matchingRepoRef?.gitUrl ? { gitUrl: matchingRepoRef.gitUrl } : {}),
            });
            const check = await verifyAnchorOnDisk(repoDir, anchor, inspectSymbol);
            if (!check.ok) {
              issues.push({
                code: check.code,
                severity: check.code === "ANCHOR_SYMBOL_UNVERIFIED" ? "warning" : "error",
                message: check.message,
                path: scene.relativePath,
                entityId: scene.id,
                field: "anchors",
              });
            }
          } else if (anchor.source) {
            const sourceDir = resolveLocalSourceDir(wiki, anchor.source, options);
            const check = await verifySourceAnchorOnDisk(sourceDir, anchor);
            if (!check.ok) {
              issues.push({
                code: check.code,
                severity: "error",
                message: check.message,
                path: scene.relativePath,
                entityId: scene.id,
                field: "anchors",
              });
            }
          }
        }
      }
    }
  }

  // Orphan repositories in wiki.config.yaml when wiki has at least one scene/infrastructure doc
  if (wiki.scenes.size > 0 && wiki.config.repositories) {
    for (const cfgRepo of wiki.config.repositories) {
      const normKey = toPosixPath(cfgRepo.repo.trim())
        .replace(/\.git$/i, "")
        .toLowerCase();
      const normUrl = cfgRepo.gitUrl ? normalizeGitUrlKey(cfgRepo.gitUrl) : "";
      const isReferenced =
        referencedRepoKeys.has(normKey) || Boolean(normUrl && referencedGitUrlKeys.has(normUrl));
      if (!isReferenced) {
        issues.push({
          code: "ORPHAN_CONFIG_REPO",
          severity: "warning",
          message: `Repository '${cfgRepo.repo}' in wiki.config.yaml is not referenced by any scene`,
          path: "wiki.config.yaml",
          field: "repositories",
        });
      }
    }
  }

  // Dependency cycles: reported as warning by default, promoted to error when strict === true
  const cycles = detectDependencyCycles(wiki);
  for (const cycle of cycles) {
    const startScene = cycle[0] ? wiki.scenes.get(cycle[0]) : undefined;
    issues.push({
      code: "DEPENDENCY_CYCLE",
      severity: strict ? "error" : "warning",
      message: `Dependency cycle detected: ${cycle.join(" -> ")}`,
      ...(startScene ? { path: startScene.relativePath } : {}),
      ...(cycle[0] ? { entityId: cycle[0] } : {}),
      field: "dependsOn",
    });
  }

  let checkedDetails = 0;
  for (const scene of wiki.scenes.values()) {
    checkedDetails += scene.details.length;
  }

  const checkedFiles =
    (wiki.configExists ? 1 : 0) +
    wiki.domains.size +
    wiki.scenes.size +
    checkedDetails +
    wiki.parseErrors.length;
  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;
  const valid = errorCount === 0 && (!strict || warningCount === 0);

  return {
    valid,
    strict,
    checkedFiles,
    domainCount: wiki.domains.size,
    sceneCount,
    infrastructureCount,
    errorCount,
    warningCount,
    issues,
  };
}
