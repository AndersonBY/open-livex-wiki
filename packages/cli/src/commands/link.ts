import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  loadWiki,
  resolveLocalRepoDir,
  resolveSceneRepoLocalPaths,
  toPosixPath,
} from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import {
  assertTargetWithinRoot,
  readWikiConfigFile,
  resolveReposDirOption,
  writeFileAtomic,
} from "../repo-utils.js";
import {
  buildBuiltinStarterFiles,
  getStarterTemplateCandidates,
  loadStarterBundleFiles,
} from "./init.js";

export interface LinkCommandOptions {
  wiki?: string;
  reposDir?: string;
  cliPath?: string;
  local?: boolean;
  platform?: NodeJS.Platform;
  json?: boolean;
}

export interface LinkedRepoSummary {
  repo: string;
  localPath: string | null;
  existsOnDisk: boolean;
}

export interface LinkCommandResult {
  ok: true;
  targetProjectDir: string;
  wikiDir: string;
  wikiName: string;
  reposDir: string | null;
  linkedRepositories: LinkedRepoSummary[];
  updatedFiles: {
    skillPath: string;
    codexConfigPath: string;
    mcpJsonPath: string;
    agentsMdPath: string;
  };
}

export const AGENTS_START_MARKER = "<!-- open-livex-wiki:start -->";
export const AGENTS_END_MARKER = "<!-- open-livex-wiki:end -->";

function detectEol(raw: string | undefined): "\r\n" | "\n" {
  return raw?.includes("\r\n") ? "\r\n" : "\n";
}

function applyEol(text: string, eol: "\r\n" | "\n"): string {
  const lf = text.replace(/\r\n/g, "\n");
  return eol === "\r\n" ? lf.replace(/\n/g, "\r\n") : lf;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readOptionalUtf8File(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return undefined;
    }
    throw err;
  }
}

/**
 * Parses a TOML table header's dotted key into exact key segments, preserving dots inside
 * basic (`"..."`) or literal (`'...'`) quoted segments so `[mcp_servers."open-livex-wiki.dev"]`
 * parses as `["mcp_servers", "open-livex-wiki.dev"]` (distinct from `["mcp_servers", "open-livex-wiki"]`).
 */
export function parseTomlKeySegments(rawHeaderContent: string): string[] | null {
  const s = rawHeaderContent.trim();
  if (!s) {
    return null;
  }

  const segments: string[] = [];
  let i = 0;

  while (i < s.length) {
    while (i < s.length && (s[i] === " " || s[i] === "\t")) {
      i += 1;
    }
    if (i >= s.length) {
      return null;
    }

    const ch = s[i];
    if (ch === '"') {
      let jsonLiteral = '"';
      i += 1;
      let closed = false;
      while (i < s.length) {
        const c = s[i]!;
        jsonLiteral += c;
        i += 1;
        if (c === "\\" && i < s.length) {
          jsonLiteral += s[i]!;
          i += 1;
          continue;
        }
        if (c === '"') {
          closed = true;
          break;
        }
      }
      if (!closed) {
        return null;
      }
      try {
        segments.push(JSON.parse(jsonLiteral) as string);
      } catch {
        // Fallback minimal unescape for TOML-specific escapes
        segments.push(jsonLiteral.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
      }
    } else if (ch === "'") {
      i += 1;
      const start = i;
      const closeIdx = s.indexOf("'", start);
      if (closeIdx === -1) {
        return null;
      }
      segments.push(s.slice(start, closeIdx));
      i = closeIdx + 1;
    } else {
      const start = i;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i]!)) {
        i += 1;
      }
      if (i === start) {
        return null;
      }
      segments.push(s.slice(start, i));
    }

    while (i < s.length && (s[i] === " " || s[i] === "\t")) {
      i += 1;
    }
    if (i < s.length) {
      if (s[i] !== ".") {
        return null;
      }
      i += 1;
      if (i >= s.length) {
        return null;
      }
    }
  }

  return segments.length > 0 ? segments : null;
}

function extractTomlLineHeader(line: string): { kind: "table" | "array"; inner: string } | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith("[")) {
    return null;
  }

  const isArray = trimmed.startsWith("[[");
  const startOffset = isArray ? 2 : 1;
  let i = startOffset;
  let inDoubleQuote = false;
  let inSingleQuote = false;

  while (i < trimmed.length) {
    const ch = trimmed[i]!;
    if (inDoubleQuote) {
      if (ch === "\\" && i + 1 < trimmed.length) {
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDoubleQuote = false;
      }
      i += 1;
      continue;
    }
    if (inSingleQuote) {
      if (ch === "'") {
        inSingleQuote = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      i += 1;
      continue;
    }
    if (isArray) {
      if (ch === "]" && trimmed[i + 1] === "]") {
        const rest = trimmed.slice(i + 2).trim();
        if (rest === "" || rest.startsWith("#")) {
          return { kind: "array", inner: trimmed.slice(startOffset, i) };
        }
        return null;
      }
    } else if (ch === "]") {
      const rest = trimmed.slice(i + 1).trim();
      if (rest === "" || rest.startsWith("#")) {
        return { kind: "table", inner: trimmed.slice(startOffset, i) };
      }
      return null;
    }
    i += 1;
  }

  return null;
}

function isOlwTomlSection(rawHeaderContent: string): boolean {
  const segments = parseTomlKeySegments(rawHeaderContent);
  return (
    segments !== null &&
    segments.length >= 2 &&
    segments[0] === "mcp_servers" &&
    segments[1] === "open-livex-wiki"
  );
}

function countUnescapedTripleQuotes(line: string, delimiter: '"""' | "'''"): number {
  let count = 0;
  let idx = 0;
  while (idx <= line.length - 3) {
    const found = line.indexOf(delimiter, idx);
    if (found === -1) {
      break;
    }
    if (delimiter === '"""' && found > 0 && line[found - 1] === "\\") {
      idx = found + 1;
      continue;
    }
    count += 1;
    idx = found + 3;
  }
  return count;
}

export function buildCodexOlwSection(
  posixWikiAbsPath: string,
  posixReposAbsPath: string | undefined,
  platform: NodeJS.Platform,
  posixCliBinPath?: string,
): string {
  const isWin = platform === "win32";
  const command = posixCliBinPath ? "node" : isWin ? "cmd" : "npx";
  const args = posixCliBinPath
    ? [posixCliBinPath, "mcp", "--wiki", posixWikiAbsPath]
    : isWin
      ? ["/c", "npx", "-y", "open-livex-wiki", "mcp", "--wiki", posixWikiAbsPath]
      : ["-y", "open-livex-wiki", "mcp", "--wiki", posixWikiAbsPath];

  const envEntries = [`OLW_WIKI_DIR = ${JSON.stringify(posixWikiAbsPath)}`];
  if (posixReposAbsPath) {
    envEntries.push(`OLW_REPOS_DIR = ${JSON.stringify(posixReposAbsPath)}`);
  }

  return [
    "[mcp_servers.open-livex-wiki]",
    `command = ${JSON.stringify(command)}`,
    `args = [${args.map((a) => JSON.stringify(a)).join(", ")}]`,
    "startup_timeout_sec = 60",
    `env = { ${envEntries.join(", ")} }`,
  ].join("\n");
}

export function upsertCodexConfigToml(existingRaw: string | undefined, olwSection: string): string {
  const eol = detectEol(existingRaw);
  const normalizedSection = olwSection.replace(/\r\n/g, "\n");

  if (!existingRaw || existingRaw.trim().length === 0) {
    return applyEol(`${normalizedSection}\n`, eol);
  }

  const lines = existingRaw.replace(/\r\n/g, "\n").split("\n");
  interface TomlBlock {
    kind: "preamble" | "table" | "array";
    header: string | null;
    lines: string[];
  }
  const blocks: TomlBlock[] = [{ kind: "preamble", header: null, lines: [] }];
  let multilineDelimiter: '"""' | "'''" | null = null;

  for (const line of lines) {
    if (multilineDelimiter) {
      blocks[blocks.length - 1]!.lines.push(line);
      if (countUnescapedTripleQuotes(line, multilineDelimiter) % 2 === 1) {
        multilineDelimiter = null;
      }
      continue;
    }

    const parsedHeader = extractTomlLineHeader(line);
    if (parsedHeader) {
      blocks.push({
        kind: parsedHeader.kind,
        header: parsedHeader.inner,
        lines: [line],
      });
    } else {
      blocks[blocks.length - 1]!.lines.push(line);
      if (countUnescapedTripleQuotes(line, '"""') % 2 === 1) {
        multilineDelimiter = '"""';
      } else if (countUnescapedTripleQuotes(line, "'''") % 2 === 1) {
        multilineDelimiter = "'''";
      }
    }
  }

  const outBlocks: string[] = [];
  let inserted = false;

  for (const block of blocks) {
    if (block.header !== null && isOlwTomlSection(block.header)) {
      if (!inserted) {
        outBlocks.push(normalizedSection);
        inserted = true;
      }
      continue;
    }
    const text = block.lines.join("\n").trimEnd();
    if (text.length > 0) {
      outBlocks.push(text);
    }
  }

  if (!inserted) {
    outBlocks.push(normalizedSection);
  }

  return applyEol(`${outBlocks.join("\n\n")}\n`, eol);
}

export function upsertMcpJson(
  existingRaw: string | undefined,
  posixWikiAbsPath: string,
  posixReposAbsPath: string | undefined,
  platform: NodeJS.Platform,
  posixCliBinPath?: string,
): string {
  const eol = detectEol(existingRaw);
  let root: Record<string, unknown> = {};

  if (existingRaw !== undefined) {
    const parsed: unknown = JSON.parse(existingRaw);
    if (!isPlainObject(parsed)) {
      throw new Error("Root value of .mcp.json must be a JSON object.");
    }
    if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
      throw new Error('Field "mcpServers" in .mcp.json must be a JSON object.');
    }
    root = { ...parsed };
  }

  const existingServers: Record<string, unknown> = isPlainObject(root.mcpServers)
    ? { ...root.mcpServers }
    : {};

  const isWin = platform === "win32";
  const env: Record<string, string> = {
    OLW_WIKI_DIR: posixWikiAbsPath,
    ...(posixReposAbsPath ? { OLW_REPOS_DIR: posixReposAbsPath } : {}),
  };

  existingServers["open-livex-wiki"] = {
    command: posixCliBinPath ? "node" : isWin ? "cmd" : "npx",
    args: posixCliBinPath
      ? [posixCliBinPath, "mcp", "--wiki", posixWikiAbsPath]
      : isWin
        ? ["/c", "npx", "-y", "open-livex-wiki", "mcp", "--wiki", posixWikiAbsPath]
        : ["-y", "open-livex-wiki", "mcp", "--wiki", posixWikiAbsPath],
    env,
  };

  root.mcpServers = existingServers;
  return applyEol(`${JSON.stringify(root, null, 2)}\n`, eol);
}

export function buildAgentsBoundedBlock(options: {
  wikiName: string;
  posixWikiAbsPath: string;
  posixReposAbsPath?: string;
  linkedRepositories: LinkedRepoSummary[];
}): string {
  const repoLines =
    options.linkedRepositories.length > 0
      ? options.linkedRepositories.map(
          (r) =>
            `- \`${r.repo}\`: ${
              r.localPath
                ? `\`${r.localPath}\`${r.existsOnDisk ? "" : " (configured, not currently found on disk)"}`
                : "(no localPath configured)"
            }`,
        )
      : ["- (none configured yet in `wiki.config.yaml`)"];

  return [
    AGENTS_START_MARKER,
    `## Linked Knowledge Base: \`${options.wikiName}\` (\`open-livex-wiki\`)`,
    "",
    `- **Wiki Root (Read-Only)**: \`${options.posixWikiAbsPath}\``,
    ...(options.posixReposAbsPath
      ? [`- **Source Repositories Base (\`OLW_REPOS_DIR\`)**: \`${options.posixReposAbsPath}\``]
      : []),
    "- **Consumption Skill**: `.agents/skills/wiki-consume/SKILL.md` (already summarized below — no need to read `SKILL.md` before calling MCP tools)",
    "- **Linked Local Source Checkouts**:",
    ...repoLines.map((l) => `  ${l}`),
    "",
    "### Mandatory Wiki-First Consumption Rules",
    "",
    "1. **Query Wiki BEFORE Grepping Code**: Call `open-livex-wiki` MCP tools directly (`discover_domains`, `discover_scenes`, `read_scene`, `read_scenes`, `get_relations`, `analyze_diff_impact`) before running `rg`, `grep`, or directory scans.",
    '2. **Short 1–3 Keyword Queries**: Pass 1–3 core domain, feature, or symbol terms to `query` (e.g. `"check-in"`, `"settings_api"`, `"高超音速"`) — never full sentences.',
    "3. **Catalog Fast-Path**: If asked what domains, scenes, or shared infrastructure the wiki covers, summarize `discover_domains()` + `discover_scenes()` directly and **DO NOT** bulk-call `read_scene` or run shell commands.",
    "4. **Baseline Drift & Diff-Impact Fast-Path**: When asked what changed in source repos compared to the wiki's baseline `commitId`s, or which scenes are directly/indirectly impacted, call MCP `analyze_diff_impact` **FIRST** (one deterministic call checks all linked repos, changed files, broken anchors, direct scenes, and 1-hop dependents — do NOT manually loop `git log` / `git rev-parse` across checkouts!).",
    '5. **Targeted Deep Read & Live Verification**: Call `read_scene` or batch `read_scenes` ONLY on the 1–3 relevant scenes, call `get_relations` (`direction: "both"`, `depth: 1`) for upstream/downstream blast radius, call `analyze_diff_impact` to detect stale `commitId`s, and inspect ONLY the specific source files at the exact absolute `localPath` checkouts listed above (`Assertion -> Live Evidence -> Verdict`; never blind-crawl `..` and never treat `4. Pending Confirmations` / `待确认项` as verified facts).',
    AGENTS_END_MARKER,
  ].join("\n");
}

function countMarkerOccurrences(haystack: string, marker: string): number {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(marker, pos);
    if (idx === -1) {
      break;
    }
    count += 1;
    pos = idx + marker.length;
  }
  return count;
}

export function upsertAgentsMdBoundedSection(
  existingRaw: string | undefined,
  boundedBlock: string,
): string {
  const eol = detectEol(existingRaw);
  const normalizedBlock = boundedBlock.replace(/\r\n/g, "\n");

  if (existingRaw === undefined) {
    return applyEol(`# AGENTS.md\n\n${normalizedBlock}\n`, eol);
  }

  const normalizedExisting = existingRaw.replace(/\r\n/g, "\n");
  const startCount = countMarkerOccurrences(normalizedExisting, AGENTS_START_MARKER);
  const endCount = countMarkerOccurrences(normalizedExisting, AGENTS_END_MARKER);

  if (startCount === 0 && endCount === 0) {
    if (normalizedExisting.length === 0) {
      return applyEol(`${normalizedBlock}\n`, eol);
    }
    const separator = normalizedExisting.endsWith("\n\n")
      ? ""
      : normalizedExisting.endsWith("\n")
        ? "\n"
        : "\n\n";
    return applyEol(`${normalizedExisting}${separator}${normalizedBlock}\n`, eol);
  }

  if (startCount !== 1 || endCount !== 1) {
    throw new Error(
      `Malformed or unpaired ${AGENTS_START_MARKER} / ${AGENTS_END_MARKER} markers in AGENTS.md (start=${startCount}, end=${endCount}). Repair the markers before running "olw link".`,
    );
  }

  const startIdx = normalizedExisting.indexOf(AGENTS_START_MARKER);
  const endIdx = normalizedExisting.indexOf(AGENTS_END_MARKER);
  if (endIdx < startIdx) {
    throw new Error(
      `Malformed AGENTS.md markers: ${AGENTS_END_MARKER} appears before ${AGENTS_START_MARKER}. Repair the markers before running "olw link".`,
    );
  }

  const before = normalizedExisting.slice(0, startIdx);
  const after = normalizedExisting.slice(endIdx + AGENTS_END_MARKER.length);
  return applyEol(`${before}${normalizedBlock}${after}`, eol);
}

async function resolveWikiConsumeSkillContent(wikiDir: string): Promise<string> {
  const fromWiki = path.join(wikiDir, ".agents", "skills", "wiki-consume", "SKILL.md");
  try {
    return await fs.readFile(fromWiki, "utf8");
  } catch {
    // Fall back to starter template candidates / starter-bundle.json
  }

  for (const candidate of getStarterTemplateCandidates()) {
    const candidateSkill = path.join(candidate, ".agents", "skills", "wiki-consume", "SKILL.md");
    try {
      return await fs.readFile(candidateSkill, "utf8");
    } catch {
      // Continue
    }
  }

  const bundled = await loadStarterBundleFiles();
  if (bundled?.[".agents/skills/wiki-consume/SKILL.md"]) {
    return bundled[".agents/skills/wiki-consume/SKILL.md"];
  }

  const builtin = buildBuiltinStarterFiles("wiki");
  return builtin[".agents/skills/wiki-consume/SKILL.md"] ?? "";
}

function resolveDefaultLocalBinJsPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../../dist/bin.js");
}

function failLink(
  ctx: CliContext,
  json: boolean | undefined,
  message: string,
  extra?: Record<string, unknown>,
): undefined {
  if (json) {
    writeJson(ctx.io, { ok: false, error: message, ...extra });
  } else {
    writeErrorLine(ctx.io, pc.red(`Error: ${message}`));
  }
  ctx.exitCode = 1;
  return undefined;
}

export async function runLinkCommand(
  targetDirArg: string | undefined,
  options: LinkCommandOptions,
  ctx: CliContext,
): Promise<LinkCommandResult | undefined> {
  const targetProjectDir = path.resolve(targetDirArg ?? process.cwd());
  const rawWikiDir = options.wiki?.trim() || process.env.OLW_WIKI_DIR?.trim();
  if (!rawWikiDir) {
    return failLink(
      ctx,
      options.json,
      "Missing required --wiki <wikiDir> option (or OLW_WIKI_DIR environment variable) for `olw link`.",
    );
  }

  let posixCliBinPath: string | undefined;
  const rawCliPath = options.cliPath?.trim();
  if (rawCliPath || options.local) {
    const resolvedBinPath = rawCliPath ? path.resolve(rawCliPath) : resolveDefaultLocalBinJsPath();
    try {
      const stat = await fs.stat(resolvedBinPath);
      if (!stat.isFile()) {
        throw new Error(`Not a file: ${resolvedBinPath}`);
      }
    } catch {
      return failLink(
        ctx,
        options.json,
        `CLI entry script not found at "${resolvedBinPath}". Build packages/cli first or pass a valid --cli-path <binJsPath>.`,
        { cliPath: resolvedBinPath },
      );
    }
    posixCliBinPath = toPosixPath(resolvedBinPath);
  }

  const wikiDir = path.resolve(rawWikiDir);
  const effectiveReposDir = resolveReposDirOption(options.reposDir);
  const platform = options.platform ?? process.platform;

  // Require `<wikiDir>/wiki.config.yaml` to exist and parse cleanly so a typo'd --wiki never silently links
  try {
    await readWikiConfigFile(wikiDir);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return failLink(ctx, options.json, `Invalid wiki directory "${wikiDir}": ${detail}`, {
      wikiDir,
    });
  }

  let wiki: Awaited<ReturnType<typeof loadWiki>>;
  try {
    wiki = await loadWiki(wikiDir, { strict: false });
    if (!wiki.configExists) {
      throw new Error(`Missing wiki.config.yaml in "${wikiDir}"`);
    }
  } catch (err) {
    return failLink(
      ctx,
      options.json,
      `Failed to load wiki at "${wikiDir}": ${err instanceof Error ? err.message : String(err)}`,
      { wikiDir },
    );
  }

  const posixWikiAbsPath = toPosixPath(wikiDir);
  const posixReposAbsPath = effectiveReposDir ? toPosixPath(effectiveReposDir) : undefined;

  const verifiedRepoPaths = resolveSceneRepoLocalPaths(wiki, { reposDir: effectiveReposDir });
  const allRepoNames = new Set<string>(Object.keys(verifiedRepoPaths));
  for (const cfgRepo of wiki.config.repositories ?? []) {
    allRepoNames.add(cfgRepo.repo);
  }
  for (const scene of wiki.scenes.values()) {
    for (const sceneRepo of scene.frontmatter.repositories) {
      allRepoNames.add(sceneRepo.repo);
    }
  }

  const linkedRepositories: LinkedRepoSummary[] = Array.from(allRepoNames)
    .sort((a, b) => a.localeCompare(b))
    .map((repoName) => {
      const verified = verifiedRepoPaths[repoName];
      if (verified) {
        return {
          repo: repoName,
          localPath: verified,
          existsOnDisk: true,
        };
      }
      const fallback = resolveLocalRepoDir(wiki, repoName, { reposDir: effectiveReposDir });
      return {
        repo: repoName,
        localPath: fallback ? toPosixPath(fallback) : null,
        existsOnDisk: false,
      };
    });

  const skillPath = path.join(targetProjectDir, ".agents", "skills", "wiki-consume", "SKILL.md");
  const codexConfigPath = path.join(targetProjectDir, ".codex", "config.toml");
  const mcpJsonPath = path.join(targetProjectDir, ".mcp.json");
  const agentsMdPath = path.join(targetProjectDir, "AGENTS.md");

  // Enforce realpath containment on all 4 target paths BEFORE reading or writing anything
  try {
    assertTargetWithinRoot(targetProjectDir, targetProjectDir, true);
    assertTargetWithinRoot(targetProjectDir, skillPath);
    assertTargetWithinRoot(targetProjectDir, codexConfigPath);
    assertTargetWithinRoot(targetProjectDir, mcpJsonPath);
    assertTargetWithinRoot(targetProjectDir, agentsMdPath);
  } catch (err) {
    return failLink(ctx, options.json, err instanceof Error ? err.message : String(err));
  }

  // Pre-read and validate ALL existing files BEFORE performing any disk writes
  let skillContent: string;
  let nextCodexToml: string;
  let nextMcpJson: string;
  let nextAgentsMd: string;

  try {
    const [rawSkill, existingCodexRaw, existingMcpRaw, existingAgentsRaw] = await Promise.all([
      resolveWikiConsumeSkillContent(wikiDir),
      readOptionalUtf8File(codexConfigPath),
      readOptionalUtf8File(mcpJsonPath),
      readOptionalUtf8File(agentsMdPath),
    ]);
    skillContent = rawSkill;

    const olwTomlSection = buildCodexOlwSection(
      posixWikiAbsPath,
      posixReposAbsPath,
      platform,
      posixCliBinPath,
    );
    nextCodexToml = upsertCodexConfigToml(existingCodexRaw, olwTomlSection);

    try {
      nextMcpJson = upsertMcpJson(
        existingMcpRaw,
        posixWikiAbsPath,
        posixReposAbsPath,
        platform,
        posixCliBinPath,
      );
    } catch (mcpErr) {
      throw new Error(
        `Failed to parse existing "${mcpJsonPath}": ${mcpErr instanceof Error ? mcpErr.message : String(mcpErr)}`,
      );
    }

    const boundedBlock = buildAgentsBoundedBlock({
      wikiName: wiki.config.name,
      posixWikiAbsPath,
      posixReposAbsPath,
      linkedRepositories,
    });
    nextAgentsMd = upsertAgentsMdBoundedSection(existingAgentsRaw, boundedBlock);
  } catch (err) {
    return failLink(ctx, options.json, err instanceof Error ? err.message : String(err));
  }

  // Write all 4 files atomically via temp sibling + rename
  try {
    await fs.mkdir(targetProjectDir, { recursive: true });
    await writeFileAtomic(skillPath, skillContent, targetProjectDir);
    await writeFileAtomic(codexConfigPath, nextCodexToml, targetProjectDir);
    await writeFileAtomic(mcpJsonPath, nextMcpJson, targetProjectDir);
    await writeFileAtomic(agentsMdPath, nextAgentsMd, targetProjectDir);
  } catch (err) {
    return failLink(ctx, options.json, err instanceof Error ? err.message : String(err));
  }

  const result: LinkCommandResult = {
    ok: true,
    targetProjectDir: toPosixPath(targetProjectDir),
    wikiDir: posixWikiAbsPath,
    wikiName: wiki.config.name,
    reposDir: posixReposAbsPath ?? null,
    linkedRepositories,
    updatedFiles: {
      skillPath: toPosixPath(skillPath),
      codexConfigPath: toPosixPath(codexConfigPath),
      mcpJsonPath: toPosixPath(mcpJsonPath),
      agentsMdPath: toPosixPath(agentsMdPath),
    },
  };

  if (options.json) {
    writeJson(ctx.io, result);
  } else {
    writeLine(
      ctx.io,
      pc.green(
        `Linked project "${targetProjectDir}" to wiki "${wiki.config.name}" (${posixWikiAbsPath})`,
      ),
    );
    writeLine(ctx.io, pc.dim(`  Skill:   ${skillPath}`));
    writeLine(ctx.io, pc.dim(`  Codex:   ${codexConfigPath}`));
    writeLine(ctx.io, pc.dim(`  MCP:     ${mcpJsonPath}`));
    writeLine(ctx.io, pc.dim(`  AGENTS:  ${agentsMdPath} (bounded section updated)`));
    writeLine(
      ctx.io,
      pc.dim(
        "  Tip:     On first OpenAI Codex CLI run in this repo, pass `--trust` so `.codex/config.toml` MCP loads.",
      ),
    );
  }

  return result;
}
