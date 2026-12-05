import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseSafeYaml,
  sanitizeGitRemoteUrl,
  toPosixPath,
  type WikiConfig,
  WikiConfigSchema,
  type WikiRepoConfig,
} from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import {
  assertTargetWithinRoot,
  inspectLocalGitRepo,
  serializeWikiConfigYaml,
  upsertWikiConfigRepositories,
  writeFileAtomic,
} from "../repo-utils.js";
import { buildBuiltinStarterFiles } from "./init/templates.js";

export { type BuildBuiltinStarterOptions, buildBuiltinStarterFiles } from "./init/templates.js";

export interface InitCommandOptions {
  name?: string;
  template?: string;
  bare?: boolean;
  repo?: string[];
  force?: boolean;
  json?: boolean;
}

export interface InitCommandResult {
  ok: boolean;
  targetDir: string;
  wikiName: string;
  bare: boolean;
  source: "template" | "builtin";
  templateDir?: string;
  repositories: WikiRepoConfig[];
  createdFiles: string[];
}

function getCliPackageRoot(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../..");
}

export function getStarterTemplateCandidates(): string[] {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const cliPkgRoot = getCliPackageRoot();
  const distDir = path.resolve(cliPkgRoot, "dist");
  const candidates = [
    path.resolve(distDir, "templates/wiki-starter"),
    path.resolve(currentDir, "../templates/wiki-starter"),
    path.resolve(cliPkgRoot, "../../templates/wiki-starter"),
    path.resolve(cliPkgRoot, "templates/wiki-starter"),
  ];
  return Array.from(new Set(candidates));
}

export function getStarterBundleCandidates(): string[] {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const cliPkgRoot = getCliPackageRoot();
  const distDir = path.resolve(cliPkgRoot, "dist");
  return Array.from(
    new Set([
      path.resolve(distDir, "templates/starter-bundle.json"),
      path.resolve(currentDir, "../templates/starter-bundle.json"),
    ]),
  );
}

export async function loadStarterBundleFiles(
  bundlePath?: string,
): Promise<Record<string, string> | undefined> {
  const candidates = bundlePath ? [path.resolve(bundlePath)] : getStarterBundleCandidates();
  for (const candidate of candidates) {
    try {
      const raw = await fs.readFile(candidate, "utf8");
      const parsed = JSON.parse(raw) as { version?: number; files?: Record<string, unknown> };
      if (
        !parsed ||
        typeof parsed !== "object" ||
        !parsed.files ||
        typeof parsed.files !== "object"
      ) {
        continue;
      }
      const files: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.files)) {
        if (typeof v === "string") {
          files[toPosixPath(k)] = v;
        }
      }
      if ("wiki.config.yaml" in files) {
        return files;
      }
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

async function isValidStarterTemplate(dir: string): Promise<boolean> {
  try {
    const [configStat, domainsStat] = await Promise.all([
      fs.stat(path.join(dir, "wiki.config.yaml")),
      fs.stat(path.join(dir, "domains")),
    ]);
    return configStat.isFile() && domainsStat.isDirectory();
  } catch {
    return false;
  }
}

async function listFilesRecursively(baseDir: string, currentDir = baseDir): Promise<string[]> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === ".olw" || entry.name === "node_modules") {
      continue;
    }
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      const nested = await listFilesRecursively(baseDir, absPath);
      files.push(...nested);
    } else if (entry.isFile()) {
      files.push(toPosixPath(path.relative(baseDir, absPath)));
    }
  }
  return files.sort((a, b) => a.localeCompare(b));
}

async function pathExistsAny(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

function failInit(
  ctx: CliContext,
  json: boolean | undefined,
  targetDir: string,
  message: string,
  conflicts?: string[],
): undefined {
  if (json) {
    writeJson(ctx.io, {
      ok: false,
      error: message,
      targetDir,
      ...(conflicts ? { conflicts } : {}),
    });
  } else {
    writeErrorLine(ctx.io, pc.red(`Error: ${message}`));
  }
  ctx.exitCode = 1;
  return undefined;
}

export async function runInitCommand(
  dirArg: string | undefined,
  options: InitCommandOptions,
  ctx: CliContext,
): Promise<InitCommandResult | undefined> {
  const targetDir = path.resolve(dirArg ?? ".");
  const wikiName = options.name?.trim() || path.basename(targetDir) || "open-livex-wiki";
  const bare = Boolean(options.bare);

  // 1. Validate explicit --template or resolve starter template / starter-bundle.json BEFORE touching targetDir
  let resolvedTemplateDir: string | undefined;
  let bundledTemplateFiles: Record<string, string> | undefined;

  if (options.template) {
    const explicitDir = path.resolve(options.template);
    const valid = await isValidStarterTemplate(explicitDir);
    if (!valid) {
      return failInit(
        ctx,
        options.json,
        targetDir,
        `Template directory "${explicitDir}" does not exist or is missing wiki.config.yaml / domains/.`,
      );
    }
    resolvedTemplateDir = explicitDir;
  } else {
    for (const candidate of getStarterTemplateCandidates()) {
      if (await isValidStarterTemplate(candidate)) {
        resolvedTemplateDir = candidate;
        break;
      }
    }
    bundledTemplateFiles = await loadStarterBundleFiles();
  }

  // 2. Inspect --repo arguments BEFORE writing anything
  const inspectedRepos: WikiRepoConfig[] = [];
  for (const rawRepo of options.repo ?? []) {
    try {
      const info = await inspectLocalGitRepo(rawRepo, targetDir);
      inspectedRepos.push({
        repo: info.repo,
        gitUrl: sanitizeGitRemoteUrl(info.gitUrl),
        branch: info.branch,
        localPath: info.localPath,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return failInit(ctx, options.json, targetDir, msg);
    }
  }

  // 3. Build complete in-memory map of files to write (`relPosix -> utf8Content`)
  let source: "template" | "builtin";
  const filesToWrite = new Map<string, string>();

  if (resolvedTemplateDir) {
    source = "template";
    const diskRelFiles = await listFilesRecursively(resolvedTemplateDir);
    for (const relPosix of diskRelFiles) {
      if (bare && (relPosix === "domains" || relPosix.startsWith("domains/"))) {
        continue;
      }
      const absSrc = path.join(resolvedTemplateDir, ...relPosix.split("/"));
      filesToWrite.set(relPosix, await fs.readFile(absSrc, "utf8"));
    }
    // If npm/tar stripped hidden `.agents` or `.github` dotfiles on disk, backfill from `starter-bundle.json`
    if (!options.template && bundledTemplateFiles) {
      for (const [relPosix, content] of Object.entries(bundledTemplateFiles)) {
        if (bare && (relPosix === "domains" || relPosix.startsWith("domains/"))) {
          continue;
        }
        if (!filesToWrite.has(relPosix)) {
          filesToWrite.set(relPosix, content);
        }
      }
    }
  } else if (bundledTemplateFiles) {
    source = "template";
    for (const [relPosix, content] of Object.entries(bundledTemplateFiles)) {
      if (bare && (relPosix === "domains" || relPosix.startsWith("domains/"))) {
        continue;
      }
      filesToWrite.set(relPosix, content);
    }
  } else {
    source = "builtin";
    const builtinMap = buildBuiltinStarterFiles(wikiName, {
      bare,
      ...(bare || inspectedRepos.length > 0
        ? { repositories: bare ? inspectedRepos : undefined }
        : {}),
    });
    for (const [relPosix, content] of Object.entries(builtinMap)) {
      filesToWrite.set(relPosix, content);
    }
  }

  // 4. Compute final `wiki.config.yaml` in memory before any disk write
  let finalRepositories: WikiRepoConfig[] = [];
  try {
    const rawBaseCfg = filesToWrite.get("wiki.config.yaml") ?? "";
    const parsedBaseCfg = WikiConfigSchema.parse(parseSafeYaml(rawBaseCfg));
    let nextConfig: WikiConfig = {
      ...parsedBaseCfg,
      name: wikiName,
    };
    if (bare) {
      nextConfig = {
        ...nextConfig,
        repositories: [],
      };
      nextConfig = upsertWikiConfigRepositories(nextConfig, inspectedRepos);
    } else if (inspectedRepos.length > 0) {
      nextConfig = upsertWikiConfigRepositories(nextConfig, inspectedRepos);
    }
    const validatedConfig = WikiConfigSchema.parse(nextConfig);
    filesToWrite.set("wiki.config.yaml", serializeWikiConfigYaml(validatedConfig));
    finalRepositories = validatedConfig.repositories ?? [];
  } catch (err) {
    return failInit(ctx, options.json, targetDir, err instanceof Error ? err.message : String(err));
  }

  const plannedRelPaths = Array.from(filesToWrite.keys()).sort((a, b) => a.localeCompare(b));

  // 5. Enforce realpath ancestor containment BEFORE creating directories or writing files
  try {
    assertTargetWithinRoot(targetDir, targetDir, true);
    for (const relPosix of plannedRelPaths) {
      const absTarget = path.join(targetDir, ...relPosix.split("/"));
      assertTargetWithinRoot(targetDir, absTarget);
    }
    if (bare) {
      assertTargetWithinRoot(targetDir, path.join(targetDir, "domains"));
    }
  } catch (err) {
    return failInit(ctx, options.json, targetDir, err instanceof Error ? err.message : String(err));
  }

  // 6. Atomic pre-flight conflict check when --force is NOT passed
  if (!options.force) {
    const conflicts: string[] = [];
    for (const relPosix of plannedRelPaths) {
      const absTarget = path.join(targetDir, ...relPosix.split("/"));
      if (await pathExistsAny(absTarget)) {
        conflicts.push(relPosix);
      }
    }
    const targetDomainsDir = path.join(targetDir, "domains");
    if (
      !conflicts.some((c) => c.startsWith("domains/")) &&
      (await pathExistsAny(targetDomainsDir))
    ) {
      conflicts.push("domains");
    }
    if (conflicts.length > 0) {
      conflicts.sort((a, b) => a.localeCompare(b));
      const preview =
        conflicts.length <= 5
          ? conflicts.join(", ")
          : `${conflicts.slice(0, 5).join(", ")} (+${conflicts.length - 5} more)`;
      return failInit(
        ctx,
        options.json,
        targetDir,
        `Target directory already contains conflicting path(s): ${preview}. Pass --force to overwrite.`,
        conflicts,
      );
    }
  }

  // 7. Write all files atomically after pre-flight checks succeed
  await fs.mkdir(targetDir, { recursive: true });
  if (bare) {
    const targetDomains = path.join(targetDir, "domains");
    assertTargetWithinRoot(targetDir, targetDomains);
    if (options.force) {
      await fs.rm(targetDomains, { recursive: true, force: true });
    }
    await fs.mkdir(targetDomains, { recursive: true });
  }

  for (const relPosix of plannedRelPaths) {
    const absPath = path.join(targetDir, ...relPosix.split("/"));
    await writeFileAtomic(absPath, filesToWrite.get(relPosix) ?? "", targetDir);
  }

  const createdFiles = await listFilesRecursively(targetDir);

  const result: InitCommandResult = {
    ok: true,
    targetDir,
    wikiName,
    bare,
    source,
    ...(resolvedTemplateDir ? { templateDir: resolvedTemplateDir } : {}),
    repositories: finalRepositories,
    createdFiles,
  };

  if (options.json) {
    writeJson(ctx.io, result);
  } else {
    writeLine(
      ctx.io,
      pc.green(`Initialized ${bare ? "bare " : ""}LiveX Wiki "${wikiName}" in ${targetDir}`),
    );
    writeLine(
      ctx.io,
      pc.dim(
        `Source: ${source === "template" ? `template (${resolvedTemplateDir ?? "starter-bundle.json"})` : "built-in starter"} | Files created: ${createdFiles.length} | Linked repos: ${finalRepositories.length}`,
      ),
    );
    writeLine(ctx.io, "");
    writeLine(ctx.io, "Next steps:");
    if (bare) {
      writeLine(
        ctx.io,
        `  1. olw domain new <domainId> --title "<Domain Title>" --wiki "${targetDir}"`,
      );
      writeLine(
        ctx.io,
        `  2. olw scene new <domainId>/<sceneId> --title "<Scene Title>" --repo <localRepoDir> --wiki "${targetDir}"`,
      );
      writeLine(ctx.io, `  3. olw validate --wiki "${targetDir}" --strict`);
    } else {
      writeLine(ctx.io, `  1. olw validate --wiki "${targetDir}" --strict`);
      writeLine(ctx.io, `  2. olw discover --wiki "${targetDir}"`);
      writeLine(ctx.io, `  3. olw graph serve --wiki "${targetDir}"`);
    }
  }

  return result;
}
