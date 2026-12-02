import type {
  Anchor,
  DiscoverDomainsOptions,
  DiscoverScenesOptions,
  DomainDiscoveryItem,
  DomainDoc,
  LoadedWiki,
  MatchedAnchorSummary,
  SceneDiscoveryItem,
  SceneDoc,
} from "./types.js";
import { toPosixPath } from "./utils.js";

const QUERY_PUNCT_SPLIT_REGEX = /[\s,;，；、。？?！!|/\\()（）[\]【】<>:："'`]+/;
const CJK_CHAR_REGEX = /[\u3400-\u9fff\uf900-\ufaff]/;
const CJK_RUN_OR_OTHER_REGEX = /[\u3400-\u9fff\uf900-\ufaff]+|[^\u3400-\u9fff\uf900-\ufaff]+/g;

const CJK_PREFIX_FILLERS = ["关于", "请问", "帮我", "如何", "怎么", "什么", "查询", "查看", "排查"];
const CJK_SUFFIX_FILLERS = ["相关", "模块", "逻辑", "功能", "问题", "异常", "吗", "呢", "了"];
const CJK_BOUNDARY_PARTICLES = ["的", "与", "和", "及", "在"];
const CJK_STOP_WORDS_SET = new Set([
  ...CJK_PREFIX_FILLERS,
  ...CJK_SUFFIX_FILLERS,
  ...CJK_BOUNDARY_PARTICLES,
]);

const GENERIC_CJK_SUFFIX_BIGRAMS = new Set([
  "协议",
  "契约",
  "接口",
  "服务",
  "系统",
  "平台",
  "管理",
  "中心",
  "规范",
  "标准",
  "机制",
  "流程",
  "链路",
  "方案",
  "组件",
  "引擎",
]);

const SOURCE_FILE_EXT_REGEX =
  /\.(?:py|ts|tsx|js|jsx|mjs|cjs|go|java|rs|rb|php|cs|cpp|cc|c|h|hpp|sql|json|yaml|yml|toml|md|pdf|png|jpg|jpeg|webp|svg|csv|parquet)$/i;

const IDENTIFIER_NOISE_SUBTOKENS = new Set([
  "py",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "go",
  "rs",
  "rb",
  "md",
  "src",
  "lib",
]);

const NON_DESIGNATOR_PREFIX_WORDS = new Set([
  // Document / UI structural nouns & citation handle prefixes
  "figure",
  "figures",
  "fig",
  "figs",
  "table",
  "tables",
  "tab",
  "tbl",
  "section",
  "sections",
  "sec",
  "secs",
  "chapter",
  "chapters",
  "chap",
  "chaps",
  "page",
  "pages",
  "pg",
  "pp",
  "part",
  "parts",
  "appendix",
  "appendices",
  "item",
  "items",
  "step",
  "steps",
  "stage",
  "stages",
  "phase",
  "phases",
  "tier",
  "tiers",
  "level",
  "levels",
  "version",
  "versions",
  "ver",
  "vol",
  "volume",
  "issue",
  "line",
  "lines",
  "row",
  "rows",
  "col",
  "cols",
  "column",
  "columns",
  "chart",
  "charts",
  "graph",
  "diagram",
  "anc",
  "anchor",
  "scene",
  "scenes",
  "domain",
  "domains",
  "chain",
  "chains",
  "doc",
  "docs",
  "file",
  "files",
  "test",
  "tests",
  "task",
  "tasks",
  // Time / fiscal / calendar / common units
  "fy",
  "cy",
  "ty",
  "year",
  "years",
  "yr",
  "yrs",
  "month",
  "months",
  "mo",
  "week",
  "weeks",
  "wk",
  "day",
  "days",
  "hour",
  "hours",
  "hr",
  "hrs",
  "min",
  "mins",
  "minute",
  "minutes",
  "second",
  "seconds",
  "jan",
  "feb",
  "mar",
  "apr",
  "jun",
  "jul",
  "aug",
  "sep",
  "sept",
  "oct",
  "nov",
  "dec",
  // Common English prepositions, conjunctions, verbs, articles, tech tokens
  "the",
  "and",
  "for",
  "with",
  "from",
  "into",
  "over",
  "under",
  "between",
  "about",
  "after",
  "before",
  "during",
  "within",
  "through",
  "across",
  "among",
  "than",
  "per",
  "via",
  "see",
  "ref",
  "note",
  "notes",
  "report",
  "reports",
  "compare",
  "versus",
  "top",
  "max",
  "limit",
  "port",
  "code",
  "type",
  "mode",
  "node",
  "edge",
  "utf",
  "sha",
  "int",
  "uint",
  "float",
  "win",
  "ipv",
  "http",
  "https",
  "tcp",
  "udp",
]);

const SPACE_STOP_PREFIXES = new Set([
  "in",
  "on",
  "at",
  "to",
  "of",
  "by",
  "or",
  "as",
  "is",
  "be",
  "an",
  "no",
  "so",
  "up",
  "if",
  "do",
  "go",
  "we",
  "it",
  "he",
  "me",
  "my",
  "us",
  "vs",
]);

export interface DesignatorMention {
  raw: string;
  canonical: string;
  variants: string[];
}

export interface TokenizedQueryGroup {
  /** Primary normalized token (e.g. "联合电子战", "ios", "内购", "settings_api.py") */
  primary: string;
  /** Original unstripped CJK token when `primary` was derived by stripping filler particles */
  rawToken?: string;
  /** True when `primary` is a stripped CJK stem rather than a verbatim query token */
  isStrippedStem?: boolean;
  /** Overlapping CJK 3-grams when `primary` is a CJK string of length >= 4 */
  threeGrams: string[];
  /** Overlapping CJK 2-grams when `primary` is a CJK string of length >= 3 */
  twoGrams: string[];
  /** Decomposed identifier sub-tokens for snake_case / kebab-case / camelCase / filename queries (e.g. "settings_api.py" -> ["settings", "api"]) */
  subTokens?: string[];
  /** Canonical alphanumeric designator variants (e.g. "FFG-62" -> ["ffg62"], "CRS-R44972" -> ["crsr44972", "r44972"]) */
  designators?: string[];
}

export interface TokenizedDiscoveryQuery {
  normalizedPhrase: string;
  groups: TokenizedQueryGroup[];
}

/**
 * Normalizes a single alphanumeric model, weapon, report, or standard designator
 * (e.g. `"FFG-62"`, `"FFG 62"`, `"FFG62"` -> `"ffg62"`; `"ATP 7-100.1"` -> `"atp71001"`).
 * Returns `undefined` for ordinary prose words, pure numbers, commit SHAs, or structural labels.
 */
export function normalizeDesignatorToken(text: string): string | undefined {
  if (typeof text !== "string") {
    return undefined;
  }
  const cleaned = text
    .trim()
    .replace(/^[([{"'`]+|[)\]}"'`,.;:!?]+$/g, "")
    .trim();
  if (!cleaned) {
    return undefined;
  }

  // Must start with 1..10 ASCII letters and contain only ASCII letters, digits, spaces, and ./_- separators
  if (!/^[A-Za-z]{1,10}(?:[\s./_-]+[A-Za-z0-9]+|[0-9][A-Za-z0-9./_-]*)+$/.test(cleaned)) {
    return undefined;
  }
  if (!/[A-Za-z]/.test(cleaned) || !/[0-9]/.test(cleaned)) {
    return undefined;
  }

  // Reject unseparated hex SHA-1/SHA-256/short-SHA digests and UUIDs
  if (!/[\s./_-]/.test(cleaned) && /^[0-9a-f]{7,64}$/i.test(cleaned)) {
    return undefined;
  }
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(cleaned)) {
    return undefined;
  }

  // Reject semver / version tags like v1, v1.2, v0.2.0 (while keeping hyphenated V-22!)
  if (/^v\s*\d+(?:\.\d+)*$/i.test(cleaned)) {
    return undefined;
  }

  // Reject source filenames with extensions (e.g. `v2.ts`, `route_v1.py`)
  if (SOURCE_FILE_EXT_REGEX.test(cleaned)) {
    return undefined;
  }

  const collapsed = cleaned.replace(/[^A-Za-z0-9]+/g, "").toLowerCase();
  if (collapsed.length < 3 || collapsed.length > 32) {
    return undefined;
  }

  const prefixMatch = /^([A-Za-z]+)/.exec(cleaned);
  const rawPrefix = prefixMatch?.[1] ?? "";
  const lowerPrefix = rawPrefix.toLowerCase();
  if (!rawPrefix || NON_DESIGNATOR_PREFIX_WORDS.has(lowerPrefix)) {
    return undefined;
  }

  // Guard space-separated prefixes against lowercase articles/prepositions ("a 10", "in 2025", "if 2")
  const afterPrefix = cleaned.slice(rawPrefix.length);
  if (/^\s/.test(afterPrefix)) {
    if (rawPrefix.length === 1 && rawPrefix === lowerPrefix) {
      return undefined;
    }
    if (SPACE_STOP_PREFIXES.has(lowerPrefix)) {
      const isUppercaseCrsReport =
        rawPrefix === rawPrefix.toUpperCase() && /^[A-Z]{2}\s+\d{4,5}[A-Z]?$/.test(cleaned);
      if (!isUppercaseCrsReport) {
        return undefined;
      }
    }
  }

  return collapsed;
}

function buildDesignatorVariants(rawText: string, primaryCanonical: string): string[] {
  const variants = [primaryCanonical];
  const parts = rawText
    .trim()
    .split(/[\s/_-]+/)
    .filter(Boolean);
  if (parts.length >= 2 && /^[A-Za-z]+$/.test(parts[0] ?? "")) {
    const suffixRaw = parts.slice(1).join("-");
    if (/^[A-Za-z]/.test(suffixRaw) && /[0-9]/.test(suffixRaw)) {
      const subNorm = normalizeDesignatorToken(suffixRaw);
      if (subNorm && !variants.includes(subNorm)) {
        variants.push(subNorm);
      }
    }
  }
  return variants;
}

/**
 * Scans arbitrary text and returns structured designator mentions (preserving original span + canonical variants).
 */
export function extractDesignatorMentions(text: string): DesignatorMention[] {
  if (typeof text !== "string" || !text || !/[0-9]/.test(text) || !/[A-Za-z]/.test(text)) {
    return [];
  }

  // Mask URLs and SCP remotes with spaces only when `://` or `@` is actually present
  let masked = text;
  if (masked.includes("://")) {
    masked = masked.replace(/(?:git\+)?(?:https?|ssh|git):\/\/[^\s)>\]"']+/gi, " ");
  }
  if (masked.includes("@")) {
    masked = masked.replace(/[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+:[^\s)>\]"']+/g, " ");
  }

  const spans: Array<{ text: string; start: number; end: number }> = [];
  for (const m of masked.matchAll(/[A-Za-z0-9]+(?:[-/.][A-Za-z0-9]+)*/g)) {
    const tokenText = m[0];
    const start = m.index ?? 0;
    if (tokenText) {
      spans.push({ text: tokenText, start, end: start + tokenText.length });
    }
  }

  const mentions: DesignatorMention[] = [];
  const seenPrimary = new Set<string>();

  for (let i = 0; i < spans.length; i++) {
    const cur = spans[i]!;
    const next = spans[i + 1];

    if (next && /^[A-Za-z]{1,8}(?:[-/][A-Za-z]{1,8})?$/.test(cur.text)) {
      const between = masked.slice(cur.end, next.start);
      const isSpaceOnly = /^[ \t]+$/.test(between);
      const isSpacedContinuation =
        /^[0-9][0-9A-Za-z]*(?:[-/.][0-9A-Za-z]+)*$/.test(next.text) ||
        /^[A-Za-z]{1,2}[0-9]{3,}[A-Za-z]?$/.test(next.text);

      if (isSpaceOnly && isSpacedContinuation) {
        const combinedRaw = `${cur.text} ${next.text}`;
        const combinedNorm = normalizeDesignatorToken(combinedRaw);
        if (combinedNorm) {
          if (!seenPrimary.has(combinedNorm)) {
            seenPrimary.add(combinedNorm);
            mentions.push({
              raw: combinedRaw,
              canonical: combinedNorm,
              variants: buildDesignatorVariants(combinedRaw, combinedNorm),
            });
          }
          i += 1;
          continue;
        }
      }
    }

    if (!/[0-9]/.test(cur.text)) {
      continue;
    }

    const singleNorm = normalizeDesignatorToken(cur.text);
    if (singleNorm && !seenPrimary.has(singleNorm)) {
      seenPrimary.add(singleNorm);
      mentions.push({
        raw: cur.text,
        canonical: singleNorm,
        variants: buildDesignatorVariants(cur.text, singleNorm),
      });
    }
  }

  return mentions;
}

/**
 * Extracts deduplicated canonical alphanumeric designator tokens from arbitrary text
 * (e.g. `"CRS-R44972"` -> `["crsr44972", "r44972"]`, `"FFG 62"` -> `["ffg62"]`, `"ATP 7-100.1"` -> `["atp71001"]`).
 */
export function extractDesignatorTokens(text: string): string[] {
  const out = new Set<string>();
  for (const mention of extractDesignatorMentions(text)) {
    for (const v of mention.variants) {
      out.add(v);
    }
  }
  return Array.from(out);
}

function isPureCjk(text: string): boolean {
  return text.length > 0 && /^[\u3400-\u9fff\uf900-\ufaff]+$/.test(text);
}

function stripCjkFillers(rawCjk: string): string[] {
  let cleaned = rawCjk;

  // Iteratively strip prefix/suffix query filler words while remaining length >= 2
  let changed = true;
  while (changed && cleaned.length > 2) {
    changed = false;
    for (const prefix of CJK_PREFIX_FILLERS) {
      if (cleaned.startsWith(prefix) && cleaned.length - prefix.length >= 2) {
        cleaned = cleaned.slice(prefix.length);
        changed = true;
      }
    }
    for (const suffix of CJK_SUFFIX_FILLERS) {
      if (cleaned.endsWith(suffix) && cleaned.length - suffix.length >= 2) {
        cleaned = cleaned.slice(0, -suffix.length);
        changed = true;
      }
    }
    for (const particle of CJK_BOUNDARY_PARTICLES) {
      if (cleaned.startsWith(particle) && cleaned.length - particle.length >= 2) {
        cleaned = cleaned.slice(particle.length);
        changed = true;
      }
      if (cleaned.endsWith(particle) && cleaned.length - particle.length >= 2) {
        cleaned = cleaned.slice(0, -particle.length);
        changed = true;
      }
    }
  }

  // Split conjunctive CJK phrases like "飞书和微信" or "网关的协议" when both sides have >= 2 chars
  const parts = cleaned.split(/[的与和及]/).filter((p) => p.length >= 2);
  if (parts.length >= 2) {
    return parts;
  }

  return [cleaned];
}

function buildCjkGroup(cjkToken: string, rawOriginal?: string): TokenizedQueryGroup {
  const threeGrams: string[] = [];
  const twoGrams: string[] = [];

  if (cjkToken.length >= 3) {
    const trailingBigram = cjkToken.length >= 4 ? cjkToken.slice(-2) : "";
    const hasGenericSuffix =
      cjkToken.length >= 4 &&
      GENERIC_CJK_SUFFIX_BIGRAMS.has(trailingBigram) &&
      cjkToken.length - 2 >= 2;

    if (hasGenericSuffix) {
      // Preserve morpheme boundary `<head><genericSuffix>` (e.g. "中台" + "服务") so cross-boundary
      // phantom n-grams ("台服务", "台服") never false-match unrelated siblings ("前台服务")!
      const head = cjkToken.slice(0, -2);
      if (head.length === 3 && !CJK_STOP_WORDS_SET.has(head)) {
        threeGrams.push(head);
      } else if (head.length >= 4) {
        for (let i = 0; i <= head.length - 3; i++) {
          const tri = head.slice(i, i + 3);
          if (!CJK_STOP_WORDS_SET.has(tri)) {
            threeGrams.push(tri);
          }
        }
      }
      for (let i = 0; i <= head.length - 2; i++) {
        const bi = head.slice(i, i + 2);
        if (!CJK_STOP_WORDS_SET.has(bi)) {
          twoGrams.push(bi);
        }
      }
      if (!CJK_STOP_WORDS_SET.has(trailingBigram)) {
        twoGrams.push(trailingBigram);
      }
    } else {
      if (cjkToken.length >= 4) {
        for (let i = 0; i <= cjkToken.length - 3; i++) {
          const tri = cjkToken.slice(i, i + 3);
          if (!CJK_STOP_WORDS_SET.has(tri)) {
            threeGrams.push(tri);
          }
        }
      }
      for (let i = 0; i <= cjkToken.length - 2; i++) {
        const bi = cjkToken.slice(i, i + 2);
        if (!CJK_STOP_WORDS_SET.has(bi)) {
          twoGrams.push(bi);
        }
      }
    }
  }

  const isStrippedStem = Boolean(rawOriginal && rawOriginal !== cjkToken);
  return {
    primary: cjkToken,
    ...(isStrippedStem && rawOriginal ? { rawToken: rawOriginal, isStrippedStem: true } : {}),
    threeGrams: Array.from(new Set(threeGrams)),
    twoGrams: Array.from(new Set(twoGrams)),
  };
}

function extractIdentifierSubTokens(rawAsciiToken: string, lowerPrimary: string): string[] {
  const withoutExt = rawAsciiToken.trim().replace(SOURCE_FILE_EXT_REGEX, "");
  // Split camelCase ("AgentAPI" -> "Agent API", "HTMLParser" -> "HTML Parser") and snake/kebab/path separators
  const camelSplit = withoutExt
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  const rawParts = camelSplit
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2 && p !== lowerPrimary && !IDENTIFIER_NOISE_SUBTOKENS.has(p));

  const deduped = Array.from(new Set(rawParts));
  return deduped.length >= 2 ? deduped : [];
}

function escapeRegExpLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Smart CJK + Mixed-Script + Designator-Aware tokenizer for progressive discovery queries.
 * - Splits on whitespace and punctuation while preserving `.`, `-`, `_`, `#` inside identifiers/filenames.
 * - Canonicalizes alphanumeric designators (`"FFG-62"` / `"FFG 62"` -> `"ffg62"`, `"CRS-R44972"` -> `["crsr44972", "r44972"]`).
 * - Splits CJK <-> ASCII/number transitions (`"iOS内购"` -> `["ios", "内购"]`, `"LLM网关"` -> `["llm", "网关"]`).
 * - Strips Chinese filler/stop particles when remaining CJK length >= 2.
 * - Emits overlapping CJK 2-grams and 3-grams for CJK compound tokens of length >= 3.
 * - Decomposes compound code/file identifiers (`"settings_api.py"` -> `["settings", "api"]`) for fallback co-occurrence matching.
 */
export function tokenizeDiscoveryQuery(query: string): TokenizedDiscoveryQuery {
  const trimmedOriginal = query.trim();
  const normalizedPhrase = trimmedOriginal.toLowerCase();
  if (!normalizedPhrase) {
    return { normalizedPhrase: "", groups: [] };
  }

  const rawSegments = trimmedOriginal.split(QUERY_PUNCT_SPLIT_REGEX).filter(Boolean);
  const seenPrimary = new Set<string>();
  const groups: TokenizedQueryGroup[] = [];

  function addToken(rawTok: string, rawCjkRun?: string): void {
    const cleanedOriginal = rawTok.trim().replace(/^[._#-]+|[._#-]+$/g, "");
    const t = cleanedOriginal.toLowerCase();
    if (!t || seenPrimary.has(t)) {
      return;
    }
    if (isPureCjk(t)) {
      if (CJK_STOP_WORDS_SET.has(t) && normalizedPhrase !== t) {
        return;
      }
      seenPrimary.add(t);
      groups.push(buildCjkGroup(t, rawCjkRun?.toLowerCase()));
      return;
    }
    if (t.length < 2 && normalizedPhrase.length >= 2) {
      return;
    }
    seenPrimary.add(t);
    const subTokens = extractIdentifierSubTokens(cleanedOriginal, t);
    const normDesig = normalizeDesignatorToken(cleanedOriginal);
    const designators = normDesig ? buildDesignatorVariants(cleanedOriginal, normDesig) : [];
    groups.push({
      primary: t,
      threeGrams: [],
      twoGrams: [],
      ...(subTokens.length > 0 ? { subTokens } : {}),
      ...(designators.length > 0 ? { designators } : {}),
    });
  }

  for (let idx = 0; idx < rawSegments.length; idx++) {
    const segment = rawSegments[idx]!;
    const nextSeg = rawSegments[idx + 1];

    // Coalesce adjacent space-separated designators (e.g. "FFG 62", "SSBN 826", "CRS R44972", "ATP 7-100.1")
    if (
      nextSeg &&
      !CJK_CHAR_REGEX.test(segment) &&
      !CJK_CHAR_REGEX.test(nextSeg) &&
      /^[A-Za-z]{1,8}(?:-[A-Za-z]{1,8})?$/.test(segment) &&
      (/^[0-9][0-9A-Za-z._-]*$/.test(nextSeg) || /^[A-Za-z]{1,2}[0-9]{3,}[A-Za-z]?$/.test(nextSeg))
    ) {
      const spacedRegex = new RegExp(
        `(?<![A-Za-z0-9_])${escapeRegExpLiteral(segment)}[ \\t]+${escapeRegExpLiteral(nextSeg)}(?![A-Za-z0-9_])`,
      );
      const combinedRaw = `${segment} ${nextSeg}`;
      const combinedNorm = spacedRegex.test(trimmedOriginal)
        ? normalizeDesignatorToken(combinedRaw)
        : undefined;
      if (combinedNorm) {
        const primaryLower = combinedRaw.toLowerCase();
        if (!seenPrimary.has(primaryLower)) {
          seenPrimary.add(primaryLower);
          const subTokens = extractIdentifierSubTokens(`${segment}-${nextSeg}`, primaryLower);
          const designators = buildDesignatorVariants(combinedRaw, combinedNorm);
          groups.push({
            primary: primaryLower,
            threeGrams: [],
            twoGrams: [],
            ...(subTokens.length > 0 ? { subTokens } : {}),
            designators,
          });
        }
        idx += 1;
        continue;
      }
    }

    const hasMixedScript =
      CJK_CHAR_REGEX.test(segment) && /[^\u3400-\u9fff\uf900-\ufaff]/.test(segment);
    if (!hasMixedScript) {
      if (isPureCjk(segment)) {
        for (const stripped of stripCjkFillers(segment)) {
          addToken(stripped, segment);
        }
      } else {
        addToken(segment);
      }
      continue;
    }

    // Split CJK <-> ASCII/number runs (e.g. "iOS内购" -> ["ios", "内购"], "LLM网关" -> ["llm", "网关"])
    const runs = segment.match(CJK_RUN_OR_OTHER_REGEX) ?? [segment];
    for (const run of runs) {
      if (isPureCjk(run)) {
        for (const stripped of stripCjkFillers(run)) {
          addToken(stripped, run);
        }
      } else {
        addToken(run);
      }
    }
  }

  if (groups.length === 0) {
    groups.push(
      isPureCjk(normalizedPhrase)
        ? buildCjkGroup(normalizedPhrase)
        : { primary: normalizedPhrase, threeGrams: [], twoGrams: [] },
    );
  }

  return { normalizedPhrase, groups };
}

function extractInlineCodeSpans(markdown: string): string[] {
  const spans: string[] = [];
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (const rawLine of lines) {
    if (!inFence) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(rawLine);
      if (open?.[1] && !(open[1][0] === "`" && (open[2] ?? "").includes("`"))) {
        inFence = true;
        fenceChar = open[1][0] ?? "`";
        fenceLen = open[1].length;
        continue;
      }
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(rawLine);
      if (close?.[1] && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        inFence = false;
      }
      continue;
    }

    const matches = rawLine.matchAll(/`([^`\r\n]+)`/g);
    for (const m of matches) {
      const code = m[1]?.trim();
      if (code) {
        spans.push(code);
      }
    }
  }

  return spans;
}

function sanitizeMarkdownForSnippet(markdown: string): string {
  const withoutComments = markdown.replace(/<!--[\s\S]*?-->/g, " ");
  let out = "";
  for (let i = 0; i < withoutComments.length; i++) {
    const code = withoutComments.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? " " : withoutComments[i];
  }
  return out.replace(/\s+/g, " ").trim();
}

function extractMatchSnippet(
  sources: string[],
  matchedTerms: string[],
  targetLength = 80,
): string | undefined {
  if (matchedTerms.length === 0 || sources.length === 0) {
    return undefined;
  }

  // Sort matched terms longest first so snippet centers on the most specific term
  const sortedTerms = Array.from(new Set(matchedTerms))
    .filter((t) => t.length > 0)
    .sort((a, b) => b.length - a.length);

  for (const rawSource of sources) {
    const clean = sanitizeMarkdownForSnippet(rawSource);
    if (!clean) {
      continue;
    }
    const cleanLower = clean.toLowerCase();
    for (const term of sortedTerms) {
      const idx = cleanLower.indexOf(term.toLowerCase());
      if (idx === -1) {
        continue;
      }
      if (clean.length <= targetLength) {
        return clean;
      }
      const half = Math.max(10, Math.floor((targetLength - term.length) / 2));
      let start = Math.max(0, idx - half);
      const end = Math.min(clean.length, start + targetLength);
      if (end - start < targetLength) {
        start = Math.max(0, end - targetLength);
      }
      const slice = clean.slice(start, end).trim();
      const prefix = start > 0 ? "..." : "";
      const suffix = end < clean.length ? "..." : "";
      return `${prefix}${slice}${suffix}`;
    }
  }

  return undefined;
}

interface PrecomputedPathTerm {
  lower: string;
  base: string;
}

interface PrecomputedCodeSpan {
  lower: string;
  parts: string[];
}

interface PrecomputedChainEntry {
  title: string;
  termsLower: string[];
  bodyLower: string;
  designators: ReadonlySet<string>;
}

interface PrecomputedDetailEntry {
  name: string;
  titleLower: string;
  nameLower: string;
  contentLower: string;
  designators: ReadonlySet<string>;
}

interface PrecomputedAnchorEntry {
  anchor: Anchor;
  summary: MatchedAnchorSummary;
  terms: PrecomputedPathTerm[];
  designators: ReadonlySet<string>;
}

interface PrecomputedDesignatorTiers {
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

interface IndexedDocument {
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
  // Sub-scene pinpointing structures (scenes only)
  chainEntries?: PrecomputedChainEntry[];
  detailEntries?: PrecomputedDetailEntry[];
  anchorEntries?: PrecomputedAnchorEntry[];
}

interface PreparedSceneEntry {
  scene: SceneDoc;
  repoNames: string[];
  sourceNames: string[];
  chainNames: string[];
  doc: IndexedDocument;
}

interface PreparedDomainEntry {
  domain: DomainDoc;
  doc: IndexedDocument;
}

interface PrecomputedWikiIndex {
  domainCount: number;
  sceneCount: number;
  scenes: PreparedSceneEntry[];
  sceneById: ReadonlyMap<string, PreparedSceneEntry>;
  domains?: PreparedDomainEntry[];
  termDfCache: Map<string, number>;
  designatorDfCache: Map<string, number>;
}

const WIKI_INDEX_CACHE = new WeakMap<LoadedWiki, PrecomputedWikiIndex>();

function toPathTerm(raw: string): PrecomputedPathTerm {
  const lower = toPosixPath(raw).toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  return { lower, base };
}

function collectDesignatorsFromStrings(
  strings: readonly string[],
  rawMap?: Map<string, string>,
): Set<string> {
  const out = new Set<string>();
  for (const s of strings) {
    if (!s) {
      continue;
    }
    for (const mention of extractDesignatorMentions(s)) {
      for (const v of mention.variants) {
        out.add(v);
        if (rawMap && !rawMap.has(v)) {
          rawMap.set(v, mention.raw);
        }
      }
    }
  }
  return out;
}

export function formatAnchorSummaryLabel(anchor: Anchor): string {
  const owner = anchor.source ?? anchor.repo ?? "anchor";
  const pagePart = anchor.pageRange ? `#p${anchor.pageRange[0]}-${anchor.pageRange[1]}` : "";
  const symbolPart = anchor.symbol ? `#${anchor.symbol}` : "";
  const extraPart = anchor.assetId
    ? ` (${anchor.assetId})`
    : anchor.sectionTitle
      ? ` (${anchor.sectionTitle})`
      : "";
  const handlePrefix = anchor.handle ? `[${anchor.handle}] ` : "";
  return `${handlePrefix}${owner}:${toPosixPath(anchor.file)}${pagePart}${symbolPart}${extraPart}`;
}

export function toMatchedAnchorSummary(anchor: Anchor): MatchedAnchorSummary {
  return {
    label: formatAnchorSummaryLabel(anchor),
    ...(anchor.repo ? { repo: anchor.repo } : {}),
    ...(anchor.source ? { source: anchor.source } : {}),
    file: anchor.file,
    ...(anchor.symbol ? { symbol: anchor.symbol } : {}),
    ...(anchor.kind ? { kind: anchor.kind } : {}),
    ...(anchor.pageRange
      ? { pageRange: [anchor.pageRange[0], anchor.pageRange[1]] as [number, number] }
      : {}),
    ...(anchor.sectionTitle ? { sectionTitle: anchor.sectionTitle } : {}),
    ...(anchor.assetId ? { assetId: anchor.assetId } : {}),
    ...(anchor.handle ? { handle: anchor.handle } : {}),
    ...(anchor.scopeNote ? { scopeNote: anchor.scopeNote } : {}),
  };
}

function collectAnchorSearchStrings(anchor: Anchor): string[] {
  const raw: string[] = [anchor.file];
  if (anchor.symbol) {
    raw.push(anchor.symbol);
  }
  if (anchor.sectionTitle) {
    raw.push(anchor.sectionTitle);
  }
  if (anchor.assetId) {
    raw.push(anchor.assetId);
  }
  if (anchor.handle) {
    raw.push(anchor.handle);
  }
  if (anchor.scopeNote) {
    raw.push(anchor.scopeNote);
  }
  if (anchor.pageRange) {
    raw.push(`p.${anchor.pageRange[0]}-${anchor.pageRange[1]}`);
    raw.push(`p${anchor.pageRange[0]}-${anchor.pageRange[1]}`);
  }
  return raw;
}

function buildSceneIndexedDoc(scene: SceneDoc): PreparedSceneEntry {
  const repoNames = scene.frontmatter.repositories.map((r) => r.repo);
  const sourceRefs = scene.frontmatter.sources ?? [];
  const sourceNames = sourceRefs.map((s) => s.source);
  const sourceSearchRaw = sourceRefs.flatMap((s) => [s.source, ...(s.path ? [s.path] : [])]);
  const chainNames = scene.chains.map((c) => c.title);

  const rawByDesignator = new Map<string, string>();

  const chainEntries: PrecomputedChainEntry[] = scene.chains.map((c) => {
    const terms = [c.id, c.title, ...(c.entryPoint ? [c.entryPoint] : [])];
    return {
      title: c.title,
      termsLower: terms.map((t) => t.toLowerCase()),
      bodyLower: c.markdown.toLowerCase(),
      designators: collectDesignatorsFromStrings([...terms, c.markdown], rawByDesignator),
    };
  });

  const detailEntries: PrecomputedDetailEntry[] = scene.details.map((d) => ({
    name: d.name,
    nameLower: d.name.toLowerCase(),
    titleLower: d.title.toLowerCase(),
    contentLower: d.content.toLowerCase(),
    designators: collectDesignatorsFromStrings([d.name, d.title, d.content], rawByDesignator),
  }));

  const anchorEntries: PrecomputedAnchorEntry[] = (scene.frontmatter.anchors ?? []).map((a) => {
    const rawStrings = collectAnchorSearchStrings(a);
    return {
      anchor: a,
      summary: toMatchedAnchorSummary(a),
      terms: rawStrings.map(toPathTerm),
      designators: collectDesignatorsFromStrings(rawStrings, rawByDesignator),
    };
  });

  const chainTermsRaw = scene.chains.flatMap((c) => [
    c.id,
    c.title,
    ...(c.entryPoint ? [c.entryPoint] : []),
  ]);
  const anchorTerms = anchorEntries.flatMap((ae) => ae.terms);
  const repoTermsRaw = [
    ...repoNames,
    ...(scene.frontmatter.anchors ?? []).flatMap((a) => (a.repo ? [a.repo] : [])),
  ];
  const sourceTermsAllRaw = [
    ...sourceSearchRaw,
    ...(scene.frontmatter.anchors ?? []).flatMap((a) => (a.source ? [a.source] : [])),
  ];

  const repoTerms = Array.from(new Set(repoTermsRaw)).map(toPathTerm);
  const sourceTerms = Array.from(new Set(sourceTermsAllRaw)).map(toPathTerm);

  const detailTitlesRaw = scene.details.flatMap((d) => [d.name, d.title]);
  const rawCodeSpans = [
    ...extractInlineCodeSpans(scene.content),
    ...scene.details.flatMap((d) => extractInlineCodeSpans(d.content)),
  ];
  const codeSpans: PrecomputedCodeSpan[] = rawCodeSpans.map((span) => {
    const lower = toPosixPath(span).toLowerCase();
    return {
      lower,
      parts: lower.split(/[/:.#\s]/).filter(Boolean),
    };
  });

  const idLower = scene.id.toLowerCase();
  const shortIdLower = scene.sceneId.toLowerCase();
  const titleLower = scene.frontmatter.title.toLowerCase();
  const aliasesLower = scene.frontmatter.aliases.map((a) => a.toLowerCase());
  const chainTermsLower = chainTermsRaw.map((c) => c.toLowerCase());
  const summaryLower = scene.frontmatter.summary.toLowerCase();
  const headingsLower = scene.headings.map((h) => h.toLowerCase());
  const detailTitlesLower = detailTitlesRaw.map((t) => t.toLowerCase());
  const bodyLower = scene.content.toLowerCase();
  const detailBodySourcesLower = detailEntries.map((d) => d.contentLower);

  const tier34GateLower = [
    summaryLower,
    ...headingsLower,
    ...detailTitlesLower,
    ...codeSpans.map((c) => c.lower),
    bodyLower,
    ...detailBodySourcesLower,
  ].join("\n");

  const allTextLower = [
    idLower,
    shortIdLower,
    titleLower,
    ...aliasesLower,
    ...chainTermsLower,
    ...anchorTerms.map((a) => a.lower),
    ...repoTerms.map((r) => r.lower),
    ...sourceTerms.map((s) => s.lower),
    tier34GateLower,
  ].join("\n");

  const idDesig = collectDesignatorsFromStrings([scene.id, scene.sceneId], rawByDesignator);
  const titleDesig = collectDesignatorsFromStrings([scene.frontmatter.title], rawByDesignator);
  const aliasDesig = collectDesignatorsFromStrings(scene.frontmatter.aliases, rawByDesignator);
  const chainDesig = collectDesignatorsFromStrings(chainTermsRaw, rawByDesignator);
  const anchorDesig = new Set<string>();
  for (const ae of anchorEntries) {
    for (const d of ae.designators) {
      anchorDesig.add(d);
    }
  }
  const repoDesig = collectDesignatorsFromStrings(repoTermsRaw, rawByDesignator);
  const sourceDesig = collectDesignatorsFromStrings(sourceTermsAllRaw, rawByDesignator);
  const summaryDesig = collectDesignatorsFromStrings([scene.frontmatter.summary], rawByDesignator);
  const headingDesig = collectDesignatorsFromStrings(scene.headings, rawByDesignator);
  const detailTitleDesig = collectDesignatorsFromStrings(detailTitlesRaw, rawByDesignator);
  const codeDesig = collectDesignatorsFromStrings(rawCodeSpans, rawByDesignator);
  const bodyDesig = collectDesignatorsFromStrings(
    [scene.content, ...scene.details.map((d) => d.content)],
    rawByDesignator,
  );

  const allDesig = new Set<string>([
    ...idDesig,
    ...titleDesig,
    ...aliasDesig,
    ...chainDesig,
    ...anchorDesig,
    ...repoDesig,
    ...sourceDesig,
    ...summaryDesig,
    ...headingDesig,
    ...detailTitleDesig,
    ...codeDesig,
    ...bodyDesig,
  ]);

  const emptySet = new Set<string>();

  const reverseCandidatesLower = Array.from(
    new Set([
      ...(shortIdLower.length >= 3 ? [shortIdLower] : []),
      ...(titleLower.length >= 2 ? [titleLower] : []),
      ...aliasesLower.filter((a) => a.length >= 2),
      ...chainTermsLower.filter((c) => c.length >= 3),
      ...anchorTerms.map((a) => a.base).filter((b) => b.length >= 3),
      ...repoTerms.map((r) => r.base).filter((b) => b.length >= 3),
      ...sourceTerms.map((s) => s.base).filter((b) => b.length >= 3),
    ]),
  );

  return {
    scene,
    repoNames,
    sourceNames,
    chainNames,
    doc: {
      idLower,
      idCollapsed: idLower.replace(/[^a-z0-9]+/g, ""),
      shortIdLower,
      shortIdCollapsed: shortIdLower.replace(/[^a-z0-9]+/g, ""),
      titleLower,
      titleCollapsed: titleLower.replace(/[^a-z0-9]+/g, ""),
      aliasesLower,
      chainTermsLower,
      anchorTerms,
      repoTerms,
      sourceTerms,
      summaryLower,
      headingsLower,
      detailTitlesLower,
      childHighTermsLower: [],
      childAnchorTerms: [],
      childRepoTerms: [],
      childSourceTerms: [],
      childBodySourcesLower: [],
      codeSpans,
      bodySourcesLower: [bodyLower],
      detailBodySourcesLower,
      tier34GateLower,
      allTextLower,
      reverseCandidatesLower,
      rawSnippetSources: [scene.content, ...scene.details.map((d) => d.content)],
      designators: {
        id: idDesig,
        title: titleDesig,
        alias: aliasDesig,
        chain: chainDesig,
        anchor: anchorDesig,
        repo: repoDesig,
        source: sourceDesig,
        summary: summaryDesig,
        heading: headingDesig,
        detail: detailTitleDesig,
        scene: emptySet,
        code: codeDesig,
        body: bodyDesig,
        all: allDesig,
        rawByDesignator,
      },
      chainEntries,
      detailEntries,
      anchorEntries,
    },
  };
}

function buildDomainIndexedDoc(
  domain: DomainDoc,
  sceneById: ReadonlyMap<string, PreparedSceneEntry>,
): PreparedDomainEntry {
  const rawByDesignator = new Map<string, string>();
  const childHighTermsLower: string[] = [];
  const childAnchorTerms: PrecomputedPathTerm[] = [];
  const childRepoTerms: PrecomputedPathTerm[] = [];
  const childSourceTerms: PrecomputedPathTerm[] = [];
  const childBodySourcesLower: string[] = [];
  const rawSnippetSources: string[] = [domain.content];

  const domainRawCodeSpans = extractInlineCodeSpans(domain.content);
  const codeSpans: PrecomputedCodeSpan[] = domainRawCodeSpans.map((span) => {
    const lower = toPosixPath(span).toLowerCase();
    return {
      lower,
      parts: lower.split(/[/:.#\s]/).filter(Boolean),
    };
  });

  const sceneDesig = new Set<string>();
  const childAnchorDesig = new Set<string>();
  const childRepoDesig = new Set<string>();
  const childSourceDesig = new Set<string>();
  const childBodyDesig = new Set<string>();
  const codeDesig = collectDesignatorsFromStrings(domainRawCodeSpans, rawByDesignator);

  for (const sceneId of domain.sceneIds) {
    const prepScene = sceneById.get(sceneId);
    if (!prepScene) {
      continue;
    }
    const sDoc = prepScene.doc;
    if (sDoc.shortIdLower) {
      childHighTermsLower.push(sDoc.shortIdLower);
    }
    childHighTermsLower.push(
      sDoc.titleLower,
      ...sDoc.aliasesLower,
      sDoc.summaryLower,
      ...sDoc.headingsLower,
      ...sDoc.chainTermsLower,
      ...sDoc.detailTitlesLower,
    );
    childAnchorTerms.push(...sDoc.anchorTerms);
    childRepoTerms.push(...sDoc.repoTerms);
    childSourceTerms.push(...sDoc.sourceTerms);
    codeSpans.push(...sDoc.codeSpans);
    childBodySourcesLower.push(...sDoc.bodySourcesLower, ...sDoc.detailBodySourcesLower);
    rawSnippetSources.push(...sDoc.rawSnippetSources);

    for (const d of [
      ...sDoc.designators.id,
      ...sDoc.designators.title,
      ...sDoc.designators.alias,
      ...sDoc.designators.summary,
      ...sDoc.designators.heading,
      ...sDoc.designators.chain,
      ...sDoc.designators.detail,
    ]) {
      sceneDesig.add(d);
      const raw = sDoc.designators.rawByDesignator.get(d);
      if (raw && !rawByDesignator.has(d)) {
        rawByDesignator.set(d, raw);
      }
    }
    for (const d of sDoc.designators.anchor) {
      childAnchorDesig.add(d);
      const raw = sDoc.designators.rawByDesignator.get(d);
      if (raw && !rawByDesignator.has(d)) {
        rawByDesignator.set(d, raw);
      }
    }
    for (const d of sDoc.designators.repo) {
      childRepoDesig.add(d);
    }
    for (const d of sDoc.designators.source) {
      childSourceDesig.add(d);
    }
    for (const d of sDoc.designators.code) {
      codeDesig.add(d);
      const raw = sDoc.designators.rawByDesignator.get(d);
      if (raw && !rawByDesignator.has(d)) {
        rawByDesignator.set(d, raw);
      }
    }
    for (const d of sDoc.designators.body) {
      childBodyDesig.add(d);
      const raw = sDoc.designators.rawByDesignator.get(d);
      if (raw && !rawByDesignator.has(d)) {
        rawByDesignator.set(d, raw);
      }
    }
  }

  const idLower = domain.domainId.toLowerCase();
  const titleLower = domain.frontmatter.title.toLowerCase();
  const aliasesLower = domain.frontmatter.aliases.map((a) => a.toLowerCase());
  const summaryLower = domain.frontmatter.summary.toLowerCase();
  const headingsLower = domain.headings.map((h) => h.toLowerCase());
  const domainBodyLower = domain.content.toLowerCase();

  const tier34GateLower = [
    summaryLower,
    ...headingsLower,
    ...codeSpans.map((c) => c.lower),
    domainBodyLower,
    ...childBodySourcesLower,
  ].join("\n");

  const allTextLower = [
    idLower,
    titleLower,
    ...aliasesLower,
    ...childHighTermsLower,
    ...childAnchorTerms.map((a) => a.lower),
    ...childRepoTerms.map((r) => r.lower),
    ...childSourceTerms.map((s) => s.lower),
    tier34GateLower,
  ].join("\n");

  const idDesig = collectDesignatorsFromStrings([domain.domainId], rawByDesignator);
  const titleDesig = collectDesignatorsFromStrings([domain.frontmatter.title], rawByDesignator);
  const aliasDesig = collectDesignatorsFromStrings(domain.frontmatter.aliases, rawByDesignator);
  const summaryDesig = collectDesignatorsFromStrings([domain.frontmatter.summary], rawByDesignator);
  const headingDesig = collectDesignatorsFromStrings(domain.headings, rawByDesignator);
  const domainBodyDesig = collectDesignatorsFromStrings([domain.content], rawByDesignator);
  for (const d of domainBodyDesig) {
    childBodyDesig.add(d);
  }

  const emptySet = new Set<string>();
  const allDesig = new Set<string>([
    ...idDesig,
    ...titleDesig,
    ...aliasDesig,
    ...summaryDesig,
    ...headingDesig,
    ...sceneDesig,
    ...childAnchorDesig,
    ...childRepoDesig,
    ...childSourceDesig,
    ...codeDesig,
    ...childBodyDesig,
  ]);

  const reverseCandidatesLower = Array.from(
    new Set([
      ...(titleLower.length >= 2 ? [titleLower] : []),
      ...aliasesLower.filter((a) => a.length >= 2),
      ...childHighTermsLower.filter((c) => c.length >= 2),
    ]),
  );

  return {
    domain,
    doc: {
      idLower,
      idCollapsed: idLower.replace(/[^a-z0-9]+/g, ""),
      titleLower,
      titleCollapsed: titleLower.replace(/[^a-z0-9]+/g, ""),
      aliasesLower,
      chainTermsLower: [],
      anchorTerms: [],
      repoTerms: [],
      sourceTerms: [],
      summaryLower,
      headingsLower,
      detailTitlesLower: [],
      childHighTermsLower,
      childAnchorTerms,
      childRepoTerms,
      childSourceTerms,
      childBodySourcesLower,
      codeSpans,
      bodySourcesLower: [domainBodyLower],
      detailBodySourcesLower: [],
      tier34GateLower,
      allTextLower,
      reverseCandidatesLower,
      rawSnippetSources,
      designators: {
        id: idDesig,
        title: titleDesig,
        alias: aliasDesig,
        chain: emptySet,
        anchor: childAnchorDesig,
        repo: childRepoDesig,
        source: childSourceDesig,
        summary: summaryDesig,
        heading: headingDesig,
        detail: emptySet,
        scene: sceneDesig,
        code: codeDesig,
        body: childBodyDesig,
        all: allDesig,
        rawByDesignator,
      },
    },
  };
}

function getPrecomputedWikiIndex(wiki: LoadedWiki): PrecomputedWikiIndex {
  const cached = WIKI_INDEX_CACHE.get(wiki);
  if (
    cached &&
    cached.domainCount === wiki.domains.size &&
    cached.sceneCount === wiki.scenes.size
  ) {
    return cached;
  }

  const sceneById = new Map<string, PreparedSceneEntry>();
  const scenes: PreparedSceneEntry[] = [];
  for (const scene of wiki.scenes.values()) {
    const prep = buildSceneIndexedDoc(scene);
    scenes.push(prep);
    sceneById.set(scene.id, prep);
  }

  const index: PrecomputedWikiIndex = {
    domainCount: wiki.domains.size,
    sceneCount: wiki.scenes.size,
    scenes,
    sceneById,
    termDfCache: new Map<string, number>(),
    designatorDfCache: new Map<string, number>(),
  };
  WIKI_INDEX_CACHE.set(wiki, index);
  return index;
}

function getPrecomputedDomains(
  wiki: LoadedWiki,
  index: PrecomputedWikiIndex,
): PreparedDomainEntry[] {
  if (index.domains) {
    return index.domains;
  }
  const domains: PreparedDomainEntry[] = [];
  for (const domain of wiki.domains.values()) {
    domains.push(buildDomainIndexedDoc(domain, index.sceneById));
  }
  index.domains = domains;
  return domains;
}

function getSceneTermDf(index: PrecomputedWikiIndex, term: string): number {
  const cached = index.termDfCache.get(term);
  if (cached !== undefined) {
    return cached;
  }
  let df = 0;
  for (const entry of index.scenes) {
    if (entry.doc.allTextLower.includes(term)) {
      df += 1;
    }
  }
  index.termDfCache.set(term, df);
  return df;
}

function getSceneDesignatorDf(index: PrecomputedWikiIndex, designator: string): number {
  const cached = index.designatorDfCache.get(designator);
  if (cached !== undefined) {
    return cached;
  }
  let df = 0;
  for (const entry of index.scenes) {
    if (entry.doc.designators.all.has(designator)) {
      df += 1;
    }
  }
  index.designatorDfCache.set(designator, df);
  return df;
}

const IDF_SCALING_MIN_SCENES = 8;

interface GroupIdfProfile {
  multiplier: number;
  docRatio: number;
}

function computeIdfProfileForGroup(
  index: PrecomputedWikiIndex,
  group: TokenizedQueryGroup,
): GroupIdfProfile {
  const totalScenes = index.sceneCount;
  if (totalScenes < IDF_SCALING_MIN_SCENES) {
    return { multiplier: 1, docRatio: 0 };
  }

  let effectiveDf = getSceneTermDf(index, group.primary);
  if (group.designators && group.designators.length > 0) {
    let minDesigDf = Number.POSITIVE_INFINITY;
    for (const d of group.designators) {
      const dDf = getSceneDesignatorDf(index, d);
      if (dDf > 0 && dDf < minDesigDf) {
        minDesigDf = dDf;
      }
    }
    if (Number.isFinite(minDesigDf)) {
      effectiveDf = effectiveDf > 0 ? Math.min(effectiveDf, minDesigDf) : minDesigDf;
    }
  } else if (effectiveDf === 0 && group.subTokens && group.subTokens.length >= 2) {
    // Upper-bound co-occurrence DF by the rarest required sub-token
    let minSubDf = Number.POSITIVE_INFINITY;
    for (const st of group.subTokens) {
      const sDf = getSceneTermDf(index, st);
      if (sDf < minSubDf) {
        minSubDf = sDf;
      }
    }
    if (Number.isFinite(minSubDf)) {
      effectiveDf = minSubDf;
    }
  }

  const clampedDf = Math.max(1, effectiveDf);
  const docRatio = clampedDf / totalScenes;
  const normIdf = Math.log((totalScenes + 1) / (clampedDf + 0.5)) / Math.log(totalScenes + 1);

  let mult: number;
  if (docRatio > 0.4) {
    const t = Math.min(1, (docRatio - 0.4) / 0.6);
    mult = 0.62 - t * 0.27;
  } else {
    const scarcity = 1 - docRatio / 0.4;
    mult = 0.62 + 0.58 * scarcity + 1.0 * normIdf ** 1.35;
  }

  if (group.designators && group.designators.length > 0 && docRatio <= 0.25) {
    mult = Math.max(mult, 1.45);
  }

  return {
    multiplier: Math.max(0.35, Math.min(2.2, mult)),
    docRatio,
  };
}

interface TermHit {
  bestScore: number;
  fields: Set<string>;
  matchedHigherThanBody: boolean;
  matchedCodeOrDetail: boolean;
  matchedBodyText: boolean;
}

const FIELD_DISPLAY_ORDER = [
  "id",
  "title",
  "alias",
  "chain",
  "anchor",
  "repo",
  "source",
  "summary",
  "heading",
  "detail",
  "scene",
  "code",
  "body",
];

const EMPTY_FIELD_SET: Set<string> = new Set<string>();

function scoreTermAgainstDoc(term: string, doc: IndexedDocument): TermHit {
  if (
    !doc.allTextLower.includes(term) &&
    !doc.reverseCandidatesLower.some((rc) => term.length > rc.length && term.includes(rc))
  ) {
    return {
      bestScore: 0,
      fields: EMPTY_FIELD_SET,
      matchedHigherThanBody: false,
      matchedCodeOrDetail: false,
      matchedBodyText: false,
    };
  }

  let best = 0;
  const fields = new Set<string>();
  let matchedHigherThanBody = false;
  let matchedCodeOrDetail = false;
  let matchedBodyText = false;

  function record(score: number, field: string, tier: "high" | "code" | "body"): void {
    if (score <= 0) {
      return;
    }
    best = Math.max(best, score);
    fields.add(field);
    if (tier === "high") {
      matchedHigherThanBody = true;
    } else if (tier === "code") {
      matchedCodeOrDetail = true;
    } else {
      matchedBodyText = true;
    }
  }

  // Tier 1: id / shortId, title, aliases
  const idLower = doc.idLower;
  const shortIdLower = doc.shortIdLower;
  if (idLower === term || shortIdLower === term) {
    record(120, "id", "high");
  } else if (idLower.startsWith(term) || shortIdLower?.startsWith(term)) {
    record(86, "id", "high");
  } else if (idLower.includes(term)) {
    record(66, "id", "high");
  } else if (shortIdLower && shortIdLower.length >= 3 && term.includes(shortIdLower)) {
    record(58, "id", "high");
  }

  const titleLower = doc.titleLower;
  if (titleLower === term) {
    record(115, "title", "high");
  } else if (titleLower.startsWith(term)) {
    record(84, "title", "high");
  } else if (titleLower.includes(term)) {
    record(64, "title", "high");
  } else if (titleLower.length >= 2 && term.length >= 2 && term.includes(titleLower)) {
    record(58, "title", "high");
  }

  for (const aliasLower of doc.aliasesLower) {
    if (aliasLower === term) {
      record(110, "alias", "high");
    } else if (aliasLower.startsWith(term)) {
      record(80, "alias", "high");
    } else if (aliasLower.includes(term)) {
      record(60, "alias", "high");
    } else if (aliasLower.length >= 2 && term.length >= 2 && term.includes(aliasLower)) {
      record(56, "alias", "high");
    }
  }

  // Tier 2: chainNames, anchors, repositories, sources
  for (const cLower of doc.chainTermsLower) {
    if (cLower === term) {
      record(95, "chain", "high");
    } else if (cLower.startsWith(term)) {
      record(72, "chain", "high");
    } else if (cLower.includes(term)) {
      record(52, "chain", "high");
    } else if (cLower.length >= 3 && term.length >= 3 && term.includes(cLower)) {
      record(46, "chain", "high");
    }
  }

  for (const anchorTerm of doc.anchorTerms) {
    const aLower = anchorTerm.lower;
    const baseName = anchorTerm.base;
    if (aLower === term || baseName === term) {
      record(92, "anchor", "high");
    } else if (baseName.startsWith(term) || aLower.startsWith(term)) {
      record(68, "anchor", "high");
    } else if (aLower.includes(term)) {
      record(50, "anchor", "high");
    } else if (baseName.length >= 3 && term.includes(baseName)) {
      record(44, "anchor", "high");
    }
  }

  for (const repoTerm of doc.repoTerms) {
    const rLower = repoTerm.lower;
    const repoBase = repoTerm.base;
    if (rLower === term || repoBase === term) {
      record(82, "repo", "high");
    } else if (rLower.includes(term)) {
      record(44, "repo", "high");
    } else if (repoBase.length >= 3 && term.includes(repoBase)) {
      record(38, "repo", "high");
    }
  }

  for (const srcTerm of doc.sourceTerms) {
    const sLower = srcTerm.lower;
    const srcBase = srcTerm.base;
    if (sLower === term || srcBase === term) {
      record(82, "source", "high");
    } else if (sLower.includes(term)) {
      record(44, "source", "high");
    } else if (srcBase.length >= 3 && term.includes(srcBase)) {
      record(38, "source", "high");
    }
  }

  // Domain child high-tier terms (include reverse substring check)
  for (const chLower of doc.childHighTermsLower) {
    if (chLower === term) {
      record(72, "scene", "high");
    } else if (chLower.startsWith(term)) {
      record(52, "scene", "high");
    } else if (chLower.includes(term)) {
      record(40, "scene", "high");
    } else if (chLower.length >= 2 && term.length >= 2 && term.includes(chLower)) {
      record(38, "scene", "high");
    }
  }

  for (const chAnchor of doc.childAnchorTerms) {
    if (chAnchor.lower === term || chAnchor.base === term) {
      record(64, "anchor", "high");
    } else if (chAnchor.lower.includes(term)) {
      record(38, "anchor", "high");
    }
  }

  for (const chRepo of doc.childRepoTerms) {
    if (chRepo.lower === term || chRepo.base === term) {
      record(58, "repo", "high");
    } else if (chRepo.lower.includes(term)) {
      record(34, "repo", "high");
    }
  }

  for (const chSrc of doc.childSourceTerms) {
    if (chSrc.lower === term || chSrc.base === term) {
      record(58, "source", "high");
    } else if (chSrc.lower.includes(term)) {
      record(34, "source", "high");
    }
  }

  // Tier 3 & Tier 4: gated by single O(1) pre-concatenated lowercase check
  if (doc.tier34GateLower.includes(term)) {
    const summaryLower = doc.summaryLower;
    if (summaryLower === term) {
      record(60, "summary", "high");
    } else if (summaryLower.includes(term)) {
      record(36, "summary", "high");
    }

    for (const hLower of doc.headingsLower) {
      if (hLower === term) {
        record(56, "heading", "high");
      } else if (hLower.includes(term)) {
        record(34, "heading", "high");
      }
    }

    for (const dLower of doc.detailTitlesLower) {
      if (dLower === term) {
        record(62, "detail", "high");
      } else if (dLower.includes(term)) {
        record(38, "detail", "high");
      }
    }

    if (term.length >= 2) {
      for (const span of doc.codeSpans) {
        if (span.lower === term || span.parts.includes(term)) {
          record(28, "code", "code");
        } else if (span.lower.includes(term)) {
          record(22, "code", "code");
        }
      }

      for (const bodyLower of doc.bodySourcesLower) {
        if (bodyLower.includes(term)) {
          record(16, "body", "body");
          break;
        }
      }

      for (const dBodyLower of doc.detailBodySourcesLower) {
        if (dBodyLower.includes(term)) {
          record(14, "detail", "code");
          break;
        }
      }

      for (const cBodyLower of doc.childBodySourcesLower) {
        if (cBodyLower.includes(term)) {
          record(12, "body", "body");
          break;
        }
      }
    }
  }

  return {
    bestScore: best,
    fields,
    matchedHigherThanBody,
    matchedCodeOrDetail,
    matchedBodyText,
  };
}

function scoreDesignatorsAgainstDoc(
  designators: readonly string[],
  doc: IndexedDocument,
): { hit: TermHit; matchedSnippetTerm?: string } {
  let best = 0;
  const fields = new Set<string>();
  let matchedHigherThanBody = false;
  let matchedCodeOrDetail = false;
  let matchedBodyText = false;
  let matchedSnippetTerm: string | undefined;

  function record(score: number, field: string, tier: "high" | "code" | "body", d: string): void {
    best = Math.max(best, score);
    fields.add(field);
    if (tier === "high") {
      matchedHigherThanBody = true;
    } else if (tier === "code") {
      matchedCodeOrDetail = true;
      matchedSnippetTerm ??= doc.designators.rawByDesignator.get(d);
    } else {
      matchedBodyText = true;
      matchedSnippetTerm ??= doc.designators.rawByDesignator.get(d);
    }
  }

  for (let idx = 0; idx < designators.length; idx++) {
    const d = designators[idx]!;
    if (!doc.designators.all.has(d)) {
      continue;
    }
    // Slight discount only when matching a stripped sub-designator (e.g. `r44972` from `CRS-R44972`)
    const weight = idx === 0 ? 1 : 0.92;
    const tiers = doc.designators;

    if (tiers.id.has(d)) {
      const idExact = doc.idCollapsed === d || doc.shortIdCollapsed === d;
      record(Math.round((idExact ? 115 : 66) * weight), "id", "high", d);
    }
    if (tiers.title.has(d)) {
      const titleExact = doc.titleCollapsed === d;
      record(Math.round((titleExact ? 112 : 78) * weight), "title", "high", d);
    }
    if (tiers.alias.has(d)) {
      record(Math.round(108 * weight), "alias", "high", d);
    }
    if (tiers.chain.has(d)) {
      record(Math.round(94 * weight), "chain", "high", d);
    }
    if (tiers.anchor.has(d)) {
      record(Math.round(92 * weight), "anchor", "high", d);
    }
    if (tiers.repo.has(d)) {
      record(Math.round(80 * weight), "repo", "high", d);
    }
    if (tiers.source.has(d)) {
      record(Math.round(80 * weight), "source", "high", d);
    }
    if (tiers.scene.has(d)) {
      record(Math.round(70 * weight), "scene", "high", d);
    }
    if (tiers.detail.has(d)) {
      record(Math.round(60 * weight), "detail", "high", d);
    }
    if (tiers.summary.has(d)) {
      record(Math.round(56 * weight), "summary", "high", d);
    }
    if (tiers.heading.has(d)) {
      record(Math.round(52 * weight), "heading", "high", d);
    }
    if (tiers.code.has(d)) {
      record(Math.round(48 * weight), "code", "code", d);
    }
    if (tiers.body.has(d)) {
      // Formal model/report designators in body tables/prose carry much stronger identity signal than casual words
      record(Math.round(46 * weight), "body", "body", d);
    }
  }

  return {
    hit: {
      bestScore: best,
      fields,
      matchedHigherThanBody,
      matchedCodeOrDetail,
      matchedBodyText,
    },
    ...(matchedSnippetTerm ? { matchedSnippetTerm } : {}),
  };
}

function mergeTermHits(a: TermHit, b: TermHit): TermHit {
  if (b.bestScore === 0) {
    return a;
  }
  if (a.bestScore === 0) {
    return b;
  }
  const mergedFields = new Set<string>([...a.fields, ...b.fields]);
  return {
    bestScore: Math.max(a.bestScore, b.bestScore),
    fields: mergedFields,
    matchedHigherThanBody: a.matchedHigherThanBody || b.matchedHigherThanBody,
    matchedCodeOrDetail: a.matchedCodeOrDetail || b.matchedCodeOrDetail,
    matchedBodyText: a.matchedBodyText || b.matchedBodyText,
  };
}

interface MatchedSubScenePinpoint {
  matchedChains: string[];
  matchedDetails: string[];
  matchedAnchors: MatchedAnchorSummary[];
}

function pinpointSubSceneMatches(
  doc: IndexedDocument,
  pinpointTerms: readonly string[],
  pinpointDesignators: ReadonlySet<string>,
): MatchedSubScenePinpoint {
  const matchedChains: string[] = [];
  const matchedDetails: string[] = [];
  const matchedAnchors: MatchedAnchorSummary[] = [];

  if (pinpointTerms.length === 0 && pinpointDesignators.size === 0) {
    return { matchedChains, matchedDetails, matchedAnchors };
  }

  const usableTerms = pinpointTerms.filter((t) => t.length >= 2);

  for (const chain of doc.chainEntries ?? []) {
    let hit = false;
    for (const d of pinpointDesignators) {
      if (chain.designators.has(d)) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      for (const term of usableTerms) {
        if (
          chain.termsLower.some(
            (ct) => ct.includes(term) || (ct.length >= 3 && term.includes(ct)),
          ) ||
          chain.bodyLower.includes(term)
        ) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      matchedChains.push(chain.title);
    }
  }

  for (const detail of doc.detailEntries ?? []) {
    let hit = false;
    for (const d of pinpointDesignators) {
      if (detail.designators.has(d)) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      for (const term of usableTerms) {
        if (
          detail.nameLower.includes(term) ||
          detail.titleLower.includes(term) ||
          detail.contentLower.includes(term)
        ) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      matchedDetails.push(detail.name);
    }
  }

  for (const ae of doc.anchorEntries ?? []) {
    let hit = false;
    for (const d of pinpointDesignators) {
      if (ae.designators.has(d)) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      for (const term of usableTerms) {
        if (
          ae.terms.some(
            (at) =>
              at.lower.includes(term) ||
              at.base === term ||
              (at.base.length >= 3 && term.includes(at.base)),
          )
        ) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      matchedAnchors.push(ae.summary);
    }
  }

  return { matchedChains, matchedDetails, matchedAnchors };
}

interface EvaluationResult {
  score: number;
  matchedFields: string[];
  bodySnippetTerms?: string[];
  pinpointTerms?: string[];
  pinpointDesignators?: ReadonlySet<string>;
}

interface SelectiveBigramPhrase {
  phrase: string;
  bodyBoost: number;
  highBoost: number;
}

interface PreparedQueryPlan {
  tokenized: TokenizedDiscoveryQuery;
  groupIdf: GroupIdfProfile[];
  phraseIdfMultiplier: number;
  useCorpusIdf: boolean;
  selectiveBigrams: SelectiveBigramPhrase[];
}

function buildPreparedQueryPlan(query: string, index: PrecomputedWikiIndex): PreparedQueryPlan {
  const tokenized = tokenizeDiscoveryQuery(query);
  const useCorpusIdf = index.sceneCount >= IDF_SCALING_MIN_SCENES;
  const groupIdf = tokenized.groups.map((g) => computeIdfProfileForGroup(index, g));

  let phraseIdfMultiplier = 1;
  const selectiveBigrams: SelectiveBigramPhrase[] = [];

  if (useCorpusIdf && tokenized.normalizedPhrase) {
    const phraseDf = Math.max(1, getSceneTermDf(index, tokenized.normalizedPhrase));
    const phraseRatio = phraseDf / index.sceneCount;
    if (phraseRatio > 0.4) {
      phraseIdfMultiplier = Math.max(0.35, 0.62 - ((phraseRatio - 0.4) / 0.6) * 0.27);
    } else if (tokenized.groups.length === 1 && groupIdf[0]) {
      phraseIdfMultiplier = groupIdf[0].multiplier;
    } else {
      const avgMult =
        groupIdf.reduce((acc, g) => acc + g.multiplier, 0) / Math.max(1, groupIdf.length);
      phraseIdfMultiplier = Math.max(0.6, Math.min(2.2, avgMult));
    }

    // Extract selective adjacent non-designator 2-word concept phrases (e.g. "program performance", "bar charts")
    const seenPhrases = new Set<string>();
    for (let i = 0; i < tokenized.groups.length - 1; i++) {
      const g1 = tokenized.groups[i]!;
      const g2 = tokenized.groups[i + 1]!;
      if (g1.designators?.length || g2.designators?.length) {
        continue;
      }
      const w1 = g1.primary;
      const w2 = g2.primary;
      if (w1.length < 2 || w2.length < 2 || isPureCjk(w1) || isPureCjk(w2)) {
        continue;
      }
      const phrase = `${w1} ${w2}`;
      if (seenPhrases.has(phrase)) {
        continue;
      }
      seenPhrases.add(phrase);
      const biDf = getSceneTermDf(index, phrase);
      if (biDf > 0 && biDf / index.sceneCount <= 0.25) {
        const biScarcity = 1 - biDf / (index.sceneCount * 0.3);
        const bodyBoost = Math.max(32, Math.round(78 * biScarcity));
        selectiveBigrams.push({
          phrase,
          bodyBoost,
          highBoost: bodyBoost + 26,
        });
      }
    }
  }

  return {
    tokenized,
    groupIdf,
    phraseIdfMultiplier,
    useCorpusIdf,
    selectiveBigrams,
  };
}

function evaluatePreparedQuery(
  plan: PreparedQueryPlan,
  doc: IndexedDocument,
  includePinpoint: boolean,
): EvaluationResult {
  const { tokenized, groupIdf, phraseIdfMultiplier, useCorpusIdf } = plan;
  if (!tokenized.normalizedPhrase) {
    return { score: 1, matchedFields: [] };
  }

  const allMatchedFields = new Set<string>();
  const bodySnippetTerms: string[] = [];

  const specificPinpointTerms: string[] = [];
  const fallbackPinpointTerms: string[] = [];
  const specificPinpointDesignators = new Set<string>();
  const fallbackPinpointDesignators = new Set<string>();

  const rawPhraseHit = scoreTermAgainstDoc(tokenized.normalizedPhrase, doc);
  const weightedPhraseScore =
    rawPhraseHit.bestScore > 0
      ? Math.max(1, Math.round(rawPhraseHit.bestScore * phraseIdfMultiplier))
      : 0;
  if (rawPhraseHit.bestScore > 0) {
    for (const f of rawPhraseHit.fields) {
      allMatchedFields.add(f);
    }
    if (rawPhraseHit.matchedBodyText || rawPhraseHit.matchedCodeOrDetail) {
      bodySnippetTerms.push(tokenized.normalizedPhrase);
    }
  }

  const groupScores: number[] = [];
  let matchedGroupCount = 0;
  let specificMatchedGroupCount = 0;

  for (let gIdx = 0; gIdx < tokenized.groups.length; gIdx++) {
    const group = tokenized.groups[gIdx]!;
    const idfProfile = groupIdf[gIdx] ?? { multiplier: 1, docRatio: 0 };
    const isSpecificGroup = !useCorpusIdf || idfProfile.docRatio <= 0.35;

    let primaryHit: TermHit;
    let effectivePrimaryTerm = group.primary;
    if (group.isStrippedStem && group.rawToken) {
      const rawHit = scoreTermAgainstDoc(group.rawToken, doc);
      const stemHit = scoreTermAgainstDoc(group.primary, doc);
      const discountedStemScore =
        stemHit.bestScore > 0 ? Math.max(1, Math.round(stemHit.bestScore * 0.45)) : 0;
      if (rawHit.bestScore >= discountedStemScore && rawHit.bestScore > 0) {
        primaryHit = rawHit;
        effectivePrimaryTerm = group.rawToken;
      } else {
        primaryHit = {
          ...stemHit,
          bestScore: discountedStemScore,
        };
      }
    } else {
      primaryHit = scoreTermAgainstDoc(group.primary, doc);
    }

    // Match canonical designator variants ("FFG-62" <-> "FFG 62" <-> "FFG62", "CRS-R44972" <-> "R44972") at full tier strength
    if (group.designators && group.designators.length > 0) {
      const desigEval = scoreDesignatorsAgainstDoc(group.designators, doc);
      if (desigEval.hit.bestScore > 0) {
        primaryHit = mergeTermHits(primaryHit, desigEval.hit);
        if (desigEval.matchedSnippetTerm) {
          effectivePrimaryTerm = desigEval.matchedSnippetTerm;
        }
      }
    }

    // Also normalize single-letter hyphenated acronyms ("M-SHORAD" <-> "M SHORAD")
    if (primaryHit.bestScore === 0 && /^[a-z]-[a-z]{4,}$/.test(group.primary)) {
      const spacedAcronym = group.primary.replace(/-/g, " ");
      const spacedHit = scoreTermAgainstDoc(spacedAcronym, doc);
      if (spacedHit.bestScore > 0) {
        primaryHit = spacedHit;
        effectivePrimaryTerm = spacedAcronym;
      }
    }

    let bestTriScore = 0;
    let secondTriScore = 0;
    const triFields = new Set<string>();
    const triBodyTerms: string[] = [];
    for (const tri of group.threeGrams) {
      const h = scoreTermAgainstDoc(tri, doc);
      if (h.bestScore > 0) {
        for (const f of h.fields) {
          triFields.add(f);
        }
        if (h.matchedBodyText || h.matchedCodeOrDetail) {
          triBodyTerms.push(tri);
        }
        if (h.bestScore >= bestTriScore) {
          secondTriScore = bestTriScore;
          bestTriScore = h.bestScore;
        } else if (h.bestScore > secondTriScore) {
          secondTriScore = h.bestScore;
        }
      }
    }
    const stemDiscount = group.isStrippedStem ? 0.45 : 1;
    const weightedTri = Math.round((bestTriScore * 0.6 + secondTriScore * 0.2) * stemDiscount);

    const biHits: Array<{ term: string; hit: TermHit }> = [];
    for (const bi of group.twoGrams) {
      const h = scoreTermAgainstDoc(bi, doc);
      if (h.bestScore > 0) {
        biHits.push({ term: bi, hit: h });
      }
    }

    // Precision guard on body-only 2-gram hits: require >= 2 distinct 2-grams if ONLY matching body prose
    const usableBiHits = biHits.filter(
      (item) =>
        item.hit.matchedHigherThanBody ||
        item.hit.matchedCodeOrDetail ||
        primaryHit.bestScore > 0 ||
        bestTriScore > 0 ||
        biHits.length >= 2,
    );

    const hasSpecificHeadBigram = group.twoGrams.some((bi) => !GENERIC_CJK_SUFFIX_BIGRAMS.has(bi));
    const matchedOnlyGenericSuffix =
      hasSpecificHeadBigram &&
      usableBiHits.length > 0 &&
      usableBiHits.every((item) => GENERIC_CJK_SUFFIX_BIGRAMS.has(item.term));

    usableBiHits.sort((a, b) => b.hit.bestScore - a.hit.bestScore);
    let weightedBi = 0;
    if (usableBiHits.length > 0 && !matchedOnlyGenericSuffix) {
      const topBiSum = usableBiHits.slice(0, 3).reduce((acc, cur) => acc + cur.hit.bestScore, 0);
      const coBiBonus = usableBiHits.length >= 2 ? (usableBiHits.length - 1) * 12 : 0;
      const rawBi = Math.round((topBiSum * 0.38 + coBiBonus) * stemDiscount);
      if (usableBiHits.length === 1) {
        weightedBi = Math.min(rawBi, 28);
      } else {
        weightedBi = rawBi;
      }
    }

    // Per-group identifier sub-token co-occurrence fallback whenever primaryHit.bestScore === 0
    const subTokHits: Array<{ term: string; hit: TermHit }> = [];
    if (primaryHit.bestScore === 0 && group.subTokens && group.subTokens.length >= 2) {
      for (const st of group.subTokens) {
        const h = scoreTermAgainstDoc(st, doc);
        if (h.bestScore > 0) {
          // Do not treat a parent domainId prefix match as an 86-pt sceneId prefix during subToken decomposition
          const onlyDomainPrefixId =
            Boolean(doc.shortIdLower) &&
            !st.includes("/") &&
            !doc.shortIdLower!.includes(st) &&
            h.fields.size === 1 &&
            h.fields.has("id");
          const adjustedHit = onlyDomainPrefixId
            ? { ...h, bestScore: Math.min(h.bestScore, 42) }
            : h;
          subTokHits.push({ term: st, hit: adjustedHit });
        }
      }
    }
    let weightedSubTok = 0;
    if (subTokHits.length >= 2) {
      subTokHits.sort((a, b) => b.hit.bestScore - a.hit.bestScore);
      const leadSub = subTokHits[0]?.hit.bestScore ?? 0;
      const restSubSum = subTokHits.slice(1, 3).reduce((acc, cur) => acc + cur.hit.bestScore, 0);
      const allPartsMatched = Boolean(
        group.subTokens && subTokHits.length === group.subTokens.length,
      );
      const coSubBonus = (subTokHits.length - 1) * 14 + (allPartsMatched ? 6 : 0);
      // Cap below verbatim anchor/chain/alias/title/id matches (>= 92) while beating single noisy words
      weightedSubTok = Math.min(88, Math.round(leadSub * 0.62 + restSubSum * 0.45) + coSubBonus);
    }

    const subGramScore = Math.max(weightedTri, weightedBi, weightedSubTok);
    let rawGroupScore = 0;
    const matchedTermsForGroup: string[] = [];

    if (primaryHit.bestScore > 0) {
      rawGroupScore = primaryHit.bestScore + (subGramScore > primaryHit.bestScore ? 8 : 0);
      for (const f of primaryHit.fields) {
        allMatchedFields.add(f);
      }
      matchedTermsForGroup.push(effectivePrimaryTerm);
      if (primaryHit.matchedBodyText || primaryHit.matchedCodeOrDetail) {
        bodySnippetTerms.push(effectivePrimaryTerm);
      }
    } else if (subGramScore > 0) {
      rawGroupScore = subGramScore;
      if (weightedTri >= weightedBi && weightedTri >= weightedSubTok) {
        for (const f of triFields) {
          allMatchedFields.add(f);
        }
        matchedTermsForGroup.push(...triBodyTerms, ...group.threeGrams);
        bodySnippetTerms.push(...triBodyTerms);
      } else if (weightedSubTok > weightedBi) {
        for (const st of subTokHits) {
          for (const f of st.hit.fields) {
            allMatchedFields.add(f);
          }
          matchedTermsForGroup.push(st.term);
          if (st.hit.matchedBodyText || st.hit.matchedCodeOrDetail) {
            bodySnippetTerms.push(st.term);
          }
        }
      } else {
        for (const b of usableBiHits) {
          for (const f of b.hit.fields) {
            allMatchedFields.add(f);
          }
          matchedTermsForGroup.push(b.term);
          if (b.hit.matchedBodyText || b.hit.matchedCodeOrDetail) {
            bodySnippetTerms.push(b.term);
          }
        }
      }
    }

    if (rawGroupScore > 0) {
      matchedGroupCount += 1;
      if (isSpecificGroup) {
        specificMatchedGroupCount += 1;
        specificPinpointTerms.push(...matchedTermsForGroup);
        for (const d of group.designators ?? []) {
          specificPinpointDesignators.add(d);
        }
      } else {
        fallbackPinpointTerms.push(...matchedTermsForGroup);
        for (const d of group.designators ?? []) {
          fallbackPinpointDesignators.add(d);
        }
      }
      const scaledScore = Math.max(1, Math.round(rawGroupScore * idfProfile.multiplier));
      groupScores.push(scaledScore);
    }
  }

  if (matchedGroupCount === 0 && weightedPhraseScore === 0) {
    return { score: 0, matchedFields: [] };
  }

  groupScores.sort((a, b) => b - a);
  const topGroupSum = groupScores.slice(0, 4).reduce((sum, s) => sum + s, 0);

  // On >= 8 scene wikis, only specific (non-ubiquitous) matched groups earn full +25 coordination bonus
  let multiTokenBonus = 0;
  if (!useCorpusIdf) {
    multiTokenBonus =
      matchedGroupCount >= 2
        ? (matchedGroupCount - 1) * 25 + (matchedGroupCount === tokenized.groups.length ? 15 : 0)
        : 0;
  } else {
    const specificBonus = specificMatchedGroupCount >= 2 ? (specificMatchedGroupCount - 1) * 25 : 0;
    const crossSupportBonus =
      specificMatchedGroupCount >= 1 && matchedGroupCount > specificMatchedGroupCount
        ? Math.min(18, (matchedGroupCount - specificMatchedGroupCount) * 6)
        : 0;
    const fullMatchBonus =
      specificMatchedGroupCount >= 1 && matchedGroupCount === tokenized.groups.length ? 12 : 0;
    multiTokenBonus = specificBonus + crossSupportBonus + fullMatchBonus;
  }

  let selectivePhraseBonus = 0;
  for (const sb of plan.selectiveBigrams) {
    if (!doc.allTextLower.includes(sb.phrase)) {
      continue;
    }
    const inHighField =
      doc.titleLower.includes(sb.phrase) ||
      doc.summaryLower.includes(sb.phrase) ||
      doc.headingsLower.some((h) => h.includes(sb.phrase)) ||
      doc.chainTermsLower.some((c) => c.includes(sb.phrase));
    selectivePhraseBonus += inHighField ? sb.highBoost : sb.bodyBoost;
    bodySnippetTerms.push(sb.phrase);
  }

  const combinedScore = Math.max(
    weightedPhraseScore,
    topGroupSum +
      multiTokenBonus +
      selectivePhraseBonus +
      (tokenized.groups.length > 1 ? Math.round(weightedPhraseScore * 0.35) : 0),
  );

  const orderedFields = FIELD_DISPLAY_ORDER.filter((f) => allMatchedFields.has(f));

  let activeTerms: string[] | undefined;
  let activeDesigs: ReadonlySet<string> | undefined;
  if (includePinpoint) {
    activeTerms =
      specificPinpointTerms.length > 0 || specificPinpointDesignators.size > 0
        ? specificPinpointTerms
        : fallbackPinpointTerms;
    activeDesigs =
      specificPinpointTerms.length > 0 || specificPinpointDesignators.size > 0
        ? specificPinpointDesignators
        : fallbackPinpointDesignators;
  }

  return {
    score: combinedScore,
    matchedFields: orderedFields,
    ...(bodySnippetTerms.length > 0 ? { bodySnippetTerms } : {}),
    ...(activeTerms && activeTerms.length > 0 ? { pinpointTerms: activeTerms } : {}),
    ...(activeDesigs && activeDesigs.size > 0 ? { pinpointDesignators: activeDesigs } : {}),
  };
}

function collectActiveQueries(query?: string, queries?: string[]): string[] {
  const active: string[] = [];
  if (query?.trim()) {
    active.push(query.trim());
  }
  for (const q of queries ?? []) {
    const trimmed = q.trim();
    if (trimmed && !active.includes(trimmed)) {
      active.push(trimmed);
    }
  }
  return active;
}

function filterWeakBodyOnlyHits<T extends { score?: number; matchedFields?: string[] }>(
  items: T[],
): T[] {
  if (items.length <= 1) {
    return items;
  }
  let topStructuredScore = 0;
  for (const item of items) {
    const hasStructuredField = item.matchedFields?.some((f) => f !== "body") ?? false;
    if (hasStructuredField && (item.score ?? 0) > topStructuredScore) {
      topStructuredScore = item.score ?? 0;
    }
  }
  if (topStructuredScore < 65) {
    return items;
  }
  const minBodyOnlyScore = Math.max(25, Math.round(topStructuredScore * 0.25));
  return items.filter((item) => {
    const isBodyOnly =
      item.matchedFields !== undefined &&
      item.matchedFields.length === 1 &&
      item.matchedFields[0] === "body";
    return !isBodyOnly || (item.score ?? 0) >= minBodyOnlyScore;
  });
}

function applyLimit<T>(items: T[], limit?: number): T[] {
  if (limit === undefined) {
    return items;
  }
  if (limit <= 0) {
    return [];
  }
  return items.slice(0, limit);
}

/**
 * Level-1 progressive discovery: returns compact 1-entry-per-domain summaries and aliases.
 */
export function discoverDomains(
  wiki: LoadedWiki,
  options: DiscoverDomainsOptions = {},
): DomainDiscoveryItem[] {
  const includeInfra = options.includeInfrastructure ?? true;
  const activeQueries = collectActiveQueries(options.query, options.queries);

  if (activeQueries.length === 0) {
    const out: DomainDiscoveryItem[] = [];
    for (const domain of wiki.domains.values()) {
      if (!includeInfra && domain.isInfrastructureDomain) {
        continue;
      }
      out.push({
        domainId: domain.domainId,
        title: domain.frontmatter.title,
        aliases: domain.frontmatter.aliases,
        summary: domain.frontmatter.summary,
        maintainers: domain.frontmatter.maintainers,
        isInfrastructureDomain: domain.isInfrastructureDomain,
        sceneCount: domain.sceneIds.length,
        relativePath: domain.relativePath,
      });
    }
    out.sort((a, b) => a.domainId.localeCompare(b.domainId));
    return applyLimit(out, options.limit);
  }

  const index = getPrecomputedWikiIndex(wiki);
  const allDomains = getPrecomputedDomains(wiki, index);
  const candidateDomains = allDomains.filter(
    (entry) => includeInfra || !entry.domain.isInfrastructureDomain,
  );
  const domainDocById = new Map<string, IndexedDocument>(
    candidateDomains.map((d) => [d.domain.domainId, d.doc]),
  );

  function runSingleDomainQuery(q: string): Array<{
    item: DomainDiscoveryItem;
    snippetTerms?: string[];
  }> {
    const plan = buildPreparedQueryPlan(q, index);
    const hits: Array<{
      item: DomainDiscoveryItem;
      score: number;
      matchedFields?: string[];
      snippetTerms?: string[];
    }> = [];
    for (const { domain, doc } of candidateDomains) {
      const evalRes = evaluatePreparedQuery(plan, doc, false);
      if (evalRes.score <= 0) {
        continue;
      }
      const item: DomainDiscoveryItem = {
        domainId: domain.domainId,
        title: domain.frontmatter.title,
        aliases: domain.frontmatter.aliases,
        summary: domain.frontmatter.summary,
        maintainers: domain.frontmatter.maintainers,
        isInfrastructureDomain: domain.isInfrastructureDomain,
        sceneCount: domain.sceneIds.length,
        relativePath: domain.relativePath,
        score: evalRes.score,
        ...(evalRes.matchedFields.length > 0 ? { matchedFields: evalRes.matchedFields } : {}),
      };
      hits.push({
        item,
        score: evalRes.score,
        matchedFields: item.matchedFields,
        snippetTerms: evalRes.bodySnippetTerms,
      });
    }
    const filtered = filterWeakBodyOnlyHits(hits);
    filtered.sort((a, b) => b.score - a.score || a.item.domainId.localeCompare(b.item.domainId));
    return filtered;
  }

  if (activeQueries.length === 1) {
    const limited = applyLimit(runSingleDomainQuery(activeQueries[0]!), options.limit);
    return limited.map(({ item, snippetTerms }) => {
      if (!snippetTerms || snippetTerms.length === 0) {
        return item;
      }
      const doc = domainDocById.get(item.domainId);
      const snippet = doc
        ? extractMatchSnippet(doc.rawSnippetSources, snippetTerms, 80)
        : undefined;
      return snippet ? { ...item, matchSnippet: snippet } : item;
    });
  }

  // Multi-query Reciprocal Rank Fusion (RRF) across sub-queries
  const fusedById = new Map<
    string,
    {
      base: DomainDiscoveryItem;
      rrfSum: number;
      maxRawScore: number;
      bestRank: number;
      fields: Set<string>;
      bestSnippetTerms?: string[];
    }
  >();

  for (const q of activeQueries) {
    const subResults = runSingleDomainQuery(q);
    const topScore = Math.max(1, subResults[0]?.item.score ?? 1);
    const rrfWindow = Math.min(subResults.length, 30);
    for (let idx = 0; idx < rrfWindow; idx++) {
      const { item, snippetTerms } = subResults[idx]!;
      const rank = idx + 1;
      const rawScore = item.score ?? 0;
      const rrfContribution = 1200 / (1 + rank) + 40 * (rawScore / topScore);
      const existing = fusedById.get(item.domainId);
      if (!existing) {
        fusedById.set(item.domainId, {
          base: item,
          rrfSum: rrfContribution,
          maxRawScore: rawScore,
          bestRank: rank,
          fields: new Set(item.matchedFields ?? []),
          bestSnippetTerms: snippetTerms,
        });
      } else {
        existing.rrfSum += rrfContribution;
        existing.maxRawScore = Math.max(existing.maxRawScore, rawScore);
        for (const f of item.matchedFields ?? []) {
          existing.fields.add(f);
        }
        if (rank < existing.bestRank && snippetTerms?.length) {
          existing.bestRank = rank;
          existing.bestSnippetTerms = snippetTerms;
        } else if (!existing.bestSnippetTerms && snippetTerms?.length) {
          existing.bestSnippetTerms = snippetTerms;
        }
      }
    }
  }

  const sortedEntries = Array.from(fusedById.values())
    .map((entry) => ({
      entry,
      fusedScore: Math.round(entry.rrfSum + 0.15 * entry.maxRawScore),
    }))
    .sort(
      (a, b) =>
        b.fusedScore - a.fusedScore || a.entry.base.domainId.localeCompare(b.entry.base.domainId),
    );

  return applyLimit(sortedEntries, options.limit).map(({ entry, fusedScore }) => {
    const orderedFields = FIELD_DISPLAY_ORDER.filter((f) => entry.fields.has(f));
    const doc = domainDocById.get(entry.base.domainId);
    const snippet =
      doc && entry.bestSnippetTerms?.length
        ? extractMatchSnippet(doc.rawSnippetSources, entry.bestSnippetTerms, 80)
        : undefined;
    return {
      ...entry.base,
      score: fusedScore,
      ...(orderedFields.length > 0 ? { matchedFields: orderedFields } : {}),
      ...(snippet ? { matchSnippet: snippet } : {}),
    };
  });
}

const COMPARISON_GLUE_WORDS = new Set([
  "compare",
  "comparing",
  "comparison",
  "between",
  "versus",
  "vs",
  "and",
  "or",
  "for",
  "with",
  "from",
  "into",
  "the",
  "of",
  "in",
  "on",
  "to",
  "by",
]);

function expandMultiEntitySingleQuery(
  rawQuery: string,
  index: PrecomputedWikiIndex,
  candidateScenes: readonly PreparedSceneEntry[],
): string[] {
  if (index.sceneCount < IDF_SCALING_MIN_SCENES) {
    return [rawQuery];
  }
  const plan = buildPreparedQueryPlan(rawQuery, index);
  const { tokenized, groupIdf } = plan;
  if (tokenized.groups.length < 2) {
    return [rawQuery];
  }

  const entityClusters: Array<{
    text: string;
    groupIndices: number[];
    designators: string[];
    primaryLower: string;
  }> = [];
  const entityGroupIndices = new Set<number>();

  for (let i = 0; i < tokenized.groups.length; i++) {
    if (entityGroupIndices.has(i)) {
      continue;
    }
    const g = tokenized.groups[i]!;
    const idf = groupIdf[i]!;
    const isModelOrDesignator =
      Boolean(g.designators && g.designators.length > 0) ||
      /^[a-z]{1,6}-[a-z0-9]{2,}(?:-[a-z0-9]+)*$/.test(g.primary);
    if (!isModelOrDesignator || idf.docRatio > 0.08) {
      continue;
    }

    const hasCorpusPresence =
      getSceneTermDf(index, g.primary) > 0 ||
      (g.designators?.some((d) => getSceneDesignatorDf(index, d) > 0) ?? false);
    if (!hasCorpusPresence) {
      continue;
    }

    // Coalesce an immediately following rare model-variant token (e.g. "b-52" + "rmp" -> "b-52 rmp")
    const nextGroup = tokenized.groups[i + 1];
    const nextIdf = groupIdf[i + 1];
    if (
      nextGroup &&
      nextIdf &&
      !nextGroup.designators?.length &&
      /^[a-z0-9]{2,6}$/.test(nextGroup.primary) &&
      nextIdf.docRatio <= 0.08 &&
      getSceneTermDf(index, `${g.primary} ${nextGroup.primary}`) > 0
    ) {
      entityGroupIndices.add(i);
      entityGroupIndices.add(i + 1);
      entityClusters.push({
        text: `${g.primary} ${nextGroup.primary}`,
        groupIndices: [i, i + 1],
        designators: g.designators ?? [],
        primaryLower: `${g.primary} ${nextGroup.primary}`,
      });
      i += 1;
      continue;
    }

    entityGroupIndices.add(i);
    entityClusters.push({
      text: g.primary,
      groupIndices: [i],
      designators: g.designators ?? [],
      primaryLower: g.primary,
    });
  }

  if (entityClusters.length < 2) {
    return [rawQuery];
  }

  // Only decompose into per-entity RRF sub-queries when NO single scene contains all entities together
  const singleSceneCoversAll = candidateScenes.some(({ doc }) =>
    entityClusters.every(
      (ent) =>
        doc.allTextLower.includes(ent.primaryLower) ||
        ent.designators.some((d) => doc.designators.all.has(d)),
    ),
  );
  if (singleSceneCoversAll) {
    return [rawQuery];
  }

  const sharedContextTokens: string[] = [];
  for (let i = 0; i < tokenized.groups.length; i++) {
    if (entityGroupIndices.has(i)) {
      continue;
    }
    const tok = tokenized.groups[i]!.primary;
    if (!COMPARISON_GLUE_WORDS.has(tok)) {
      sharedContextTokens.push(tok);
    }
  }
  const sharedContext = sharedContextTokens.join(" ");

  return [
    rawQuery,
    ...entityClusters.map((ent) => (sharedContext ? `${ent.text} ${sharedContext}` : ent.text)),
  ];
}

/**
 * Level-2 progressive discovery: lists scenes/infrastructure entries filtered by domain and/or query/queries.
 */
export function discoverScenes(
  wiki: LoadedWiki,
  options: DiscoverScenesOptions = {},
): SceneDiscoveryItem[] {
  const kindFilter = options.kind ?? "all";
  const rawActiveQueries = collectActiveQueries(options.query, options.queries);

  if (rawActiveQueries.length === 0) {
    const out: SceneDiscoveryItem[] = [];
    for (const scene of wiki.scenes.values()) {
      if (options.domainId && scene.domainId !== options.domainId) {
        continue;
      }
      if (kindFilter !== "all" && scene.kind !== kindFilter) {
        continue;
      }
      const repoNames = scene.frontmatter.repositories.map((r) => r.repo);
      const sourceNames = scene.frontmatter.sources?.map((s) => s.source);
      const chainNames = scene.chains.map((c) => c.title);
      out.push({
        id: scene.id,
        domainId: scene.domainId,
        sceneId: scene.sceneId,
        kind: scene.kind,
        title: scene.frontmatter.title,
        aliases: scene.frontmatter.aliases,
        summary: scene.frontmatter.summary,
        maintainers: scene.frontmatter.maintainers,
        ...(scene.frontmatter.confidence !== undefined
          ? { confidence: scene.frontmatter.confidence }
          : {}),
        dependsOn: scene.frontmatter.dependsOn,
        repositories: repoNames,
        ...(sourceNames && sourceNames.length > 0 ? { sources: sourceNames } : {}),
        chainNames,
        hasPendingConfirmations: scene.hasPendingConfirmations,
        detailCount: scene.details.length,
        relativePath: scene.relativePath,
      });
    }
    out.sort((a, b) => a.id.localeCompare(b.id));
    return applyLimit(out, options.limit);
  }

  const index = getPrecomputedWikiIndex(wiki);
  const candidateScenes = index.scenes.filter((entry) => {
    if (options.domainId && entry.scene.domainId !== options.domainId) {
      return false;
    }
    if (kindFilter !== "all" && entry.scene.kind !== kindFilter) {
      return false;
    }
    return true;
  });

  const activeQueries =
    rawActiveQueries.length === 1
      ? expandMultiEntitySingleQuery(rawActiveQueries[0]!, index, candidateScenes)
      : rawActiveQueries;

  function runSingleSceneQuery(q: string): Array<{
    item: SceneDiscoveryItem;
    snippetTerms?: string[];
    pinpointTerms?: string[];
    pinpointDesignators?: ReadonlySet<string>;
  }> {
    const plan = buildPreparedQueryPlan(q, index);
    const hits: Array<{
      item: SceneDiscoveryItem;
      score: number;
      matchedFields?: string[];
      snippetTerms?: string[];
      pinpointTerms?: string[];
      pinpointDesignators?: ReadonlySet<string>;
    }> = [];

    for (const { scene, repoNames, sourceNames, chainNames, doc } of candidateScenes) {
      const evalRes = evaluatePreparedQuery(plan, doc, true);
      if (evalRes.score <= 0) {
        continue;
      }

      const item: SceneDiscoveryItem = {
        id: scene.id,
        domainId: scene.domainId,
        sceneId: scene.sceneId,
        kind: scene.kind,
        title: scene.frontmatter.title,
        aliases: scene.frontmatter.aliases,
        summary: scene.frontmatter.summary,
        maintainers: scene.frontmatter.maintainers,
        ...(scene.frontmatter.confidence !== undefined
          ? { confidence: scene.frontmatter.confidence }
          : {}),
        dependsOn: scene.frontmatter.dependsOn,
        repositories: repoNames,
        ...(sourceNames.length > 0 ? { sources: sourceNames } : {}),
        chainNames,
        hasPendingConfirmations: scene.hasPendingConfirmations,
        detailCount: scene.details.length,
        relativePath: scene.relativePath,
        score: evalRes.score,
        ...(evalRes.matchedFields.length > 0 ? { matchedFields: evalRes.matchedFields } : {}),
      };
      hits.push({
        item,
        score: evalRes.score,
        matchedFields: item.matchedFields,
        snippetTerms: evalRes.bodySnippetTerms,
        pinpointTerms: evalRes.pinpointTerms,
        pinpointDesignators: evalRes.pinpointDesignators,
      });
    }

    const filtered = filterWeakBodyOnlyHits(hits);
    filtered.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
    return filtered;
  }

  function enrichSceneItem(
    base: SceneDiscoveryItem,
    snippetTerms: readonly string[] | undefined,
    pTerms: readonly string[],
    pDesigs: ReadonlySet<string>,
  ): SceneDiscoveryItem {
    const doc = index.sceneById.get(base.id)?.doc;
    if (!doc) {
      return base;
    }
    const snippet =
      snippetTerms && snippetTerms.length > 0
        ? extractMatchSnippet(doc.rawSnippetSources, [...snippetTerms], 80)
        : undefined;
    const pinpoint = pinpointSubSceneMatches(doc, pTerms, pDesigs);
    return {
      ...base,
      ...(snippet ? { matchSnippet: snippet } : {}),
      ...(pinpoint.matchedChains.length > 0 ? { matchedChains: pinpoint.matchedChains } : {}),
      ...(pinpoint.matchedDetails.length > 0 ? { matchedDetails: pinpoint.matchedDetails } : {}),
      ...(pinpoint.matchedAnchors.length > 0 ? { matchedAnchors: pinpoint.matchedAnchors } : {}),
    };
  }

  if (activeQueries.length === 1) {
    const emptyDesigs = new Set<string>();
    const limited = applyLimit(runSingleSceneQuery(activeQueries[0]!), options.limit);
    return limited.map(({ item, snippetTerms, pinpointTerms, pinpointDesignators }) =>
      enrichSceneItem(item, snippetTerms, pinpointTerms ?? [], pinpointDesignators ?? emptyDesigs),
    );
  }

  // Multi-query Reciprocal Rank Fusion (RRF) so every queried entity/report gets top-K representation without cannibalization
  const fusedById = new Map<
    string,
    {
      base: SceneDiscoveryItem;
      rrfSum: number;
      maxRawScore: number;
      bestRank: number;
      fields: Set<string>;
      pinpointTerms: Set<string>;
      pinpointDesignators: Set<string>;
      bestSnippetTerms?: string[];
    }
  >();

  const rrfPerQueryCap = options.limit !== undefined ? Math.max(40, options.limit * 4) : 60;

  for (const q of activeQueries) {
    const subResults = runSingleSceneQuery(q);
    const topScore = Math.max(1, subResults[0]?.item.score ?? 1);
    const windowLen = Math.min(subResults.length, rrfPerQueryCap);

    for (let idx = 0; idx < windowLen; idx++) {
      const { item, snippetTerms, pinpointTerms, pinpointDesignators } = subResults[idx]!;
      const rank = idx + 1;
      const rawScore = item.score ?? 0;
      const rrfContribution = 1200 / (1 + rank) + 40 * (rawScore / topScore);
      const existing = fusedById.get(item.id);

      if (!existing) {
        fusedById.set(item.id, {
          base: item,
          rrfSum: rrfContribution,
          maxRawScore: rawScore,
          bestRank: rank,
          fields: new Set(item.matchedFields ?? []),
          pinpointTerms: new Set(pinpointTerms ?? []),
          pinpointDesignators: new Set(pinpointDesignators ?? []),
          bestSnippetTerms: snippetTerms,
        });
      } else {
        existing.rrfSum += rrfContribution;
        existing.maxRawScore = Math.max(existing.maxRawScore, rawScore);
        for (const f of item.matchedFields ?? []) {
          existing.fields.add(f);
        }
        for (const pt of pinpointTerms ?? []) {
          existing.pinpointTerms.add(pt);
        }
        for (const pd of pinpointDesignators ?? []) {
          existing.pinpointDesignators.add(pd);
        }
        if (rank < existing.bestRank && snippetTerms?.length) {
          existing.bestRank = rank;
          existing.bestSnippetTerms = snippetTerms;
        } else if (!existing.bestSnippetTerms && snippetTerms?.length) {
          existing.bestSnippetTerms = snippetTerms;
        }
      }
    }
  }

  const sortedFused = Array.from(fusedById.values())
    .map((entry) => ({
      entry,
      fusedScore: Math.round(entry.rrfSum + 0.15 * entry.maxRawScore),
    }))
    .sort((a, b) => b.fusedScore - a.fusedScore || a.entry.base.id.localeCompare(b.entry.base.id));

  return applyLimit(sortedFused, options.limit).map(({ entry, fusedScore }) => {
    const orderedFields = FIELD_DISPLAY_ORDER.filter((f) => entry.fields.has(f));
    const baseWithScore: SceneDiscoveryItem = {
      ...entry.base,
      score: fusedScore,
      ...(orderedFields.length > 0 ? { matchedFields: orderedFields } : {}),
    };
    return enrichSceneItem(
      baseWithScore,
      entry.bestSnippetTerms,
      Array.from(entry.pinpointTerms),
      entry.pinpointDesignators,
    );
  });
}

/**
 * Returns precomputed lowercase corpus text & canonical designator set for a scene in O(N_init) / O(1_cached).
 */
export function inspectSceneCoverageData(
  wiki: LoadedWiki,
  sceneId: string,
): { allTextLower: string; designators: ReadonlySet<string> } | undefined {
  const index = getPrecomputedWikiIndex(wiki);
  const found = index.sceneById.get(sceneId);
  if (!found) {
    return undefined;
  }
  return {
    allTextLower: found.doc.allTextLower,
    designators: found.doc.designators.all,
  };
}
