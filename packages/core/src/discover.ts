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
const NUMBERED_LABEL =
  /\b(?:figures?|fig|tables?|tab|tbl|section|sec|chapter|chap|appendix|part|exhibit|chart)[ \t]+(?:\d{1,4}[a-z]?|[ivxlcdm]{1,5}|[a-d])\b/i;
const LABEL_SEGMENTS = new RegExp(`(${NUMBERED_LABEL.source})`, "gi");
const WHOLE_LABEL = new RegExp(`^${NUMBERED_LABEL.source}$`, "i");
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
  "exhibit",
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

export function sourceYearMentions(text: string): RegExpMatchArray[] {
  return Array.from(text.matchAll(/\b([a-z]+)[ \t]+(?:19[7-9]\d|20[0-4]\d)\b/gi)).filter(
    (match) => {
      const prefix = match[1]!.toLowerCase();
      return !NON_DESIGNATOR_PREFIX_WORDS.has(prefix) && !SPACE_STOP_PREFIXES.has(prefix);
    },
  );
}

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
  if (!cleaned || /^[a-z]+\s+(?:19[7-9]\d|20[0-4]\d)$/i.test(cleaned)) {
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

function asciiLetter(code: number): boolean {
  return (code | 32) >= 97 && (code | 32) <= 122;
}

function asciiAlnum(code: number): boolean {
  return asciiLetter(code) || (code >= 48 && code <= 57);
}

function tokenStart(text: string, end: number): number {
  let start = end;
  while (start > 0) {
    const prior = text.charCodeAt(start - 1);
    if (asciiAlnum(prior)) start--;
    else if (
      start < text.length &&
      asciiAlnum(text.charCodeAt(start)) &&
      (prior === 45 || prior === 46 || prior === 47) &&
      asciiAlnum(text.charCodeAt(start - 2))
    )
      start -= 2;
    else break;
  }
  return start;
}

/**
 * Scans arbitrary text and returns structured designator mentions (preserving original span + canonical variants).
 */
export function extractDesignatorMentions(text: string): DesignatorMention[] {
  return scanDesignators(text, normalizeDesignatorToken);
}

function maskRemotes(text: string): string {
  let masked = text;
  if (masked.includes("://")) {
    masked = masked.replace(/(?:git\+)?(?:https?|ssh|git):\/\/[^\s)>\]"']+/gi, " ");
  }
  if (masked.includes("@")) {
    masked = masked.replace(/[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+:[^\s)>\]"']+/g, " ");
  }

  return masked;
}

function scanDesignators(
  text: string,
  normalize: typeof normalizeDesignatorToken,
  signature?: string,
): DesignatorMention[] {
  if (typeof text !== "string" || !text || !/[0-9]/.test(text) || !/[A-Za-z]/.test(text)) return [];
  const masked = maskRemotes(text);
  const mentions: DesignatorMention[] = [];
  const seenPrimary = new Set<string>();
  const digits = /\d[a-z0-9]*(?:[-/.][a-z0-9]+)*/gi;
  for (let match = digits.exec(masked); match; match = digits.exec(masked)) {
    if (signature && (match[0][0] !== signature[0] || match[0].replace(/\D/g, "") !== signature))
      continue;
    const start = tokenStart(masked, match.index);
    let raw = masked.slice(start, digits.lastIndex);
    let canonical: string | undefined;
    if (
      (masked[start - 1] === " " || masked[start - 1] === "\t") &&
      /^(?:\d|[a-z]{1,2}\d{3,}[a-z]?$)/i.test(raw)
    ) {
      let end = start;
      while (masked[end - 1] === " " || masked[end - 1] === "\t") end--;
      const previous = masked.slice(tokenStart(masked, end), end);
      if (/^[a-z]{1,8}(?:[-/][a-z]{1,8})?$/i.test(previous)) {
        const spaced = `${previous} ${raw}`;
        canonical = normalize(spaced);
        if (canonical) raw = spaced;
      }
    }
    if (!canonical && asciiLetter(raw.charCodeAt(0))) canonical = normalize(raw);
    if (canonical && !seenPrimary.has(canonical)) {
      seenPrimary.add(canonical);
      mentions.push({ raw, canonical, variants: buildDesignatorVariants(raw, canonical) });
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

  const rawSegments = trimmedOriginal
    .split(LABEL_SEGMENTS)
    .flatMap((part, index) =>
      index % 2 ? [part.trim().replace(/\s+/, " ")] : part.split(QUERY_PUNCT_SPLIT_REGEX),
    )
    .filter(Boolean);
  const seenPrimary = new Set<string>();
  const groups: TokenizedQueryGroup[] = [];

  function addToken(rawTok: string, rawCjkRun?: string): void {
    if (rawTok.includes(" ")) {
      const primary = rawTok.toLowerCase();
      if (!seenPrimary.has(primary)) groups.push({ primary, threeGrams: [], twoGrams: [] });
      seenPrimary.add(primary);
      return;
    }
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
  if (!markdown.includes("`")) return [];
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
  designatorsFor?: (key: string) => PrecomputedDesignatorTiers;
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
  scenes: SceneSearchRow[];
  sceneById: ReadonlyMap<string, SceneSearchRow>;
  domains?: PreparedDomainEntry[];
  cjkBigramPostings: Map<string, number[]>;
  designatorPostings: Map<string, Map<number, number>>;
  reversePostings: Map<string, number[]>;
  collapsedPostings: Map<string, number[]>;
  cjkCharacters: Map<string, number[]>;
  termPostings: Map<string, number[]>;
  reverseLengths: Map<string, Set<number>>;
  fieldBounds: Map<string, Uint8Array>;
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
  normalize = normalizeDesignatorToken,
  signature?: string,
): Set<string> {
  const out = new Set<string>();
  for (const s of strings) {
    if (signature ? !s.includes(signature[0]!) : !/\d/.test(s)) {
      continue;
    }
    for (const mention of scanDesignators(s, normalize, signature)) {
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

const EMPTY_LIST: never[] = [];
const EMPTY_DESIGNATORS = new Set<string>();

function chainTerms(chain: SceneDoc["chains"][number]): string[] {
  return chain.entryPoint ? [chain.id, chain.title, chain.entryPoint] : [chain.id, chain.title];
}

class SceneSearchRow {
  readonly identity: string;
  readonly structured: string;
  private joined?: string;
  readonly body: string;
  readonly id: string;
  readonly shortId: string;
  readonly title: string;
  readonly aliases: string[];
  readonly reverse: string[];
  readonly chains: string[];
  readonly paths: PrecomputedPathTerm[][];
  readonly repoRaw: string[];
  readonly sourceRaw: string[];
  readonly rawSources: string[];
  readonly details: string[];
  readonly hasCode: boolean;
  private prepared?: PreparedSceneEntry;
  private rawSpans?: string[];
  private spans?: PrecomputedCodeSpan[];
  private chartEvidence?: boolean;

  constructor(
    readonly scene: SceneDoc,
    readonly normalize: typeof normalizeDesignatorToken,
  ) {
    const meta = scene.frontmatter;
    this.id = scene.id.toLowerCase();
    this.shortId = scene.sceneId.toLowerCase();
    this.title = meta.title.toLowerCase();
    this.aliases = meta.aliases.map((alias) => alias.toLowerCase());
    this.chains =
      scene.chains.length === 1 ? chainTerms(scene.chains[0]!) : scene.chains.flatMap(chainTerms);
    const anchors = meta.anchors ?? EMPTY_LIST;
    this.repoRaw = meta.repositories.length
      ? meta.repositories.map((repo) => repo.repo)
      : anchors.length
        ? []
        : EMPTY_LIST;
    this.sourceRaw =
      meta.sources?.flatMap((source) =>
        source.path ? [source.source, source.path] : [source.source],
      ) ?? (anchors.length ? [] : EMPTY_LIST);
    for (const anchor of anchors) {
      if (anchor.repo) this.repoRaw.push(anchor.repo);
      if (anchor.source) this.sourceRaw.push(anchor.source);
    }
    this.paths =
      anchors.length || this.repoRaw.length || this.sourceRaw.length
        ? [
            anchors.flatMap(collectAnchorSearchStrings).map(toPathTerm),
            [...new Set(this.repoRaw)].map(toPathTerm),
            [...new Set(this.sourceRaw)].map(toPathTerm),
          ]
        : EMPTY_LIST;
    const chainLower = this.chains.map((term) => term.toLowerCase());
    this.reverse = [this.shortId, this.title, ...this.aliases].filter(
      (term, idx) => term.length >= (idx ? 2 : 3),
    );
    for (const term of chainLower) if (term.length >= 3) this.reverse.push(term);
    const identity = [this.id, this.shortId, this.title, ...this.aliases, ...chainLower];
    for (const paths of this.paths)
      for (const path of paths) {
        identity.push(path.lower);
        if (path.base.length >= 3) this.reverse.push(path.base);
      }
    this.identity = identity.join("\n");
    this.details = scene.details.length
      ? scene.details.map((detail) => detail.content.toLowerCase())
      : EMPTY_LIST;
    this.rawSources = scene.details.length
      ? [scene.content, ...scene.details.map((detail) => detail.content)]
      : [scene.content];
    this.hasCode = this.rawSources.some((text) => text.includes("`"));
    const summary = meta.summary === meta.title ? this.title : meta.summary.toLowerCase();
    const other = scene.details.length
      ? [...scene.headings, ...scene.details.flatMap((detail) => [detail.name, detail.title])]
      : scene.headings;
    const support = other.length ? `${summary}\n${other.join("\n").toLowerCase()}` : summary;
    this.structured = `${this.identity}\n${support}`;
    this.body = scene.content.toLowerCase();
  }

  get text(): string {
    this.joined ??= [
      this.structured,
      ...this.codeSpans.map((span) => span.lower),
      this.body,
      ...this.details,
    ].join("\n");
    return this.joined;
  }

  contains(term: string): boolean {
    return term.includes("\n")
      ? this.text.includes(term)
      : this.structured.includes(term) ||
          this.body.includes(term) ||
          this.details.some((text) => text.includes(term)) ||
          (this.hasCode && this.codeSpans.some((span) => span.lower.includes(term)));
  }

  get rawCodeSpans(): string[] {
    if (!this.hasCode) return EMPTY_LIST;
    this.rawSpans ??= this.rawSources.flatMap(extractInlineCodeSpans);
    return this.rawSpans;
  }
  get codeSpans(): PrecomputedCodeSpan[] {
    if (!this.hasCode) return EMPTY_LIST;
    this.spans ??= this.rawCodeSpans.map((span) => {
      const lower = toPosixPath(span).toLowerCase();
      return { lower, parts: lower.split(/[/:.#\s]/).filter(Boolean) };
    });
    return this.spans;
  }
  get entry(): PreparedSceneEntry {
    this.prepared ??= buildSceneIndexedDoc(this);
    return this.prepared;
  }

  get hasChartEvidence(): boolean {
    this.chartEvidence ??=
      !!this.scene.frontmatter.anchors?.some((anchor) => anchor.kind === "figure") ||
      /\b(?:dollars?|units?) in (?:millions?|billions?|thousands?)\b/.test(
        this.entry.doc.tier34GateLower,
      );
    return this.chartEvidence;
  }
}

function buildSceneIndexedDoc(row: SceneSearchRow): PreparedSceneEntry {
  const {
    scene,
    normalize,
    id: idLower,
    shortId: shortIdLower,
    title: titleLower,
    aliases: aliasesLower,
    body: bodyLower,
    rawSources: rawSnippetSources,
    details: detailBodySourcesLower,
    chains: chainTermsRaw,
    repoRaw: repoTermsRaw,
    sourceRaw: sourceTermsAllRaw,
  } = row;
  const repoNames = scene.frontmatter.repositories.map((repo) => repo.repo);
  const sourceNames = scene.frontmatter.sources?.map((source) => source.source) ?? EMPTY_LIST;
  const chainEntries: PrecomputedChainEntry[] = scene.chains.map((chain) => {
    const terms = chainTerms(chain);
    let keys: Set<string> | undefined;
    let body: string | undefined;
    return {
      title: chain.title,
      termsLower: terms.map((term) => term.toLowerCase()),
      get bodyLower() {
        body ??= chain.markdown.toLowerCase();
        return body;
      },
      get designators() {
        keys ??= collectDesignatorsFromStrings([...terms, chain.markdown]);
        return keys;
      },
    };
  });
  const detailEntries: PrecomputedDetailEntry[] = scene.details.map((detail, idx) => {
    let keys: Set<string> | undefined;
    return {
      name: detail.name,
      nameLower: detail.name.toLowerCase(),
      titleLower: detail.title.toLowerCase(),
      contentLower: row.details[idx]!,
      get designators() {
        keys ??= collectDesignatorsFromStrings([detail.content, detail.name, detail.title]);
        return keys;
      },
    };
  });
  const anchorEntries: PrecomputedAnchorEntry[] = (scene.frontmatter.anchors ?? EMPTY_LIST).map(
    (anchor) => {
      let keys: Set<string> | undefined;
      const raw = collectAnchorSearchStrings(anchor);
      return {
        anchor,
        summary: toMatchedAnchorSummary(anchor),
        terms: raw.map(toPathTerm),
        get designators() {
          keys ??= collectDesignatorsFromStrings(raw);
          return keys;
        },
      };
    },
  );
  const detailTitlesRaw = scene.details.flatMap((detail) => [detail.name, detail.title]);
  const [anchorTerms = EMPTY_LIST, repoTerms = EMPTY_LIST, sourceTerms = EMPTY_LIST] = row.paths;
  let tiers: PrecomputedDesignatorTiers | undefined;
  const signatures = new Map<string, PrecomputedDesignatorTiers>();
  function readDesignators(signature?: string): PrecomputedDesignatorTiers {
    const rawByDesignator = new Map<string, string>();
    const collect = (strings: readonly string[]) =>
      strings.length
        ? collectDesignatorsFromStrings(strings, rawByDesignator, normalize, signature)
        : EMPTY_DESIGNATORS;
    const bodyDesig = collect([scene.content]);
    const anchorDesig = anchorEntries.length ? new Set<string>() : EMPTY_DESIGNATORS;
    for (const detail of scene.details) {
      const keys = collect([detail.content]);
      for (const key of keys) bodyDesig.add(key);
      collect([detail.name, detail.title]);
    }
    for (const entry of anchorEntries) {
      const keys = collect(collectAnchorSearchStrings(entry.anchor));
      for (const key of keys) anchorDesig.add(key);
    }
    const idDesig = collect([scene.id, scene.sceneId]);
    const titleDesig = collect([scene.frontmatter.title]);
    const aliasDesig = collect(scene.frontmatter.aliases);
    const chainDesig = collect(chainTermsRaw);
    const repoDesig = collect(repoTermsRaw);
    const sourceDesig = collect(sourceTermsAllRaw);
    const summaryDesig =
      scene.frontmatter.title === scene.frontmatter.summary
        ? titleDesig
        : collect([scene.frontmatter.summary]);
    const headingDesig = collect(scene.headings);
    const detailTitleDesig = collect(detailTitlesRaw);
    const codeDesig = collect(row.rawCodeSpans);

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

    return {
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
      scene: EMPTY_DESIGNATORS,
      code: codeDesig,
      body: bodyDesig,
      all: allDesig,
      rawByDesignator,
    };
  }
  return {
    scene,
    repoNames,
    sourceNames,
    chainNames: chainEntries.map((chain) => chain.title),
    doc: {
      idLower,
      idCollapsed: idLower.replace(/[^a-z0-9]+/g, ""),
      shortIdLower,
      shortIdCollapsed: shortIdLower.replace(/[^a-z0-9]+/g, ""),
      titleLower,
      titleCollapsed: titleLower.replace(/[^a-z0-9]+/g, ""),
      aliasesLower,
      chainTermsLower: chainEntries.flatMap((chain) => chain.termsLower),
      anchorTerms,
      repoTerms,
      sourceTerms,
      summaryLower: scene.frontmatter.summary.toLowerCase(),
      headingsLower: scene.headings.map((heading) => heading.toLowerCase()),
      detailTitlesLower: detailTitlesRaw.map((title) => title.toLowerCase()),
      childHighTermsLower: EMPTY_LIST,
      childAnchorTerms: EMPTY_LIST,
      childRepoTerms: EMPTY_LIST,
      childSourceTerms: EMPTY_LIST,
      childBodySourcesLower: EMPTY_LIST,
      get codeSpans() {
        return row.codeSpans;
      },
      bodySourcesLower: [bodyLower],
      detailBodySourcesLower,
      tier34GateLower: row.text.slice(row.identity.length + 1),
      allTextLower: row.text,
      reverseCandidatesLower: row.reverse,
      rawSnippetSources,
      designatorsFor(key) {
        if (tiers) return tiers;
        const signature = key.replace(/\D/g, "");
        const cached = signatures.get(signature);
        if (cached) return cached;
        if (signatures.size >= 3) return this.designators;
        const bucket = readDesignators(signature);
        signatures.set(signature, bucket);
        return bucket;
      },
      get designators() {
        tiers ??= readDesignators();
        signatures.clear();
        return tiers;
      },
      chainEntries,
      detailEntries,
      anchorEntries,
    },
  };
}

function buildDomainIndexedDoc(
  domain: DomainDoc,
  sceneById: ReadonlyMap<string, SceneSearchRow>,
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
    const sDoc = prepScene.entry.doc;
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

function post(postings: Map<string, number[]>, key: string, row: number): void {
  const rows = postings.get(key);
  if (!rows) postings.set(key, [row]);
  else if (rows[rows.length - 1] !== row) rows.push(row);
}

function indexCjk(index: PrecomputedWikiIndex, text: string, row: number): void {
  if (!CJK_CHAR_REGEX.test(text)) return;
  for (const [run] of text.matchAll(/[\u3400-\u9fff\uf900-\ufaff]+/g)) {
    for (let offset = 0; offset < run.length; offset++) {
      post(index.cjkCharacters, run[offset]!, row);
      if (offset) post(index.cjkBigramPostings, run.slice(offset - 1, offset + 1), row);
    }
  }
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

  const sceneById = new Map<string, SceneSearchRow>();
  const scenes: SceneSearchRow[] = [];
  const index: PrecomputedWikiIndex = {
    domainCount: wiki.domains.size,
    sceneCount: wiki.scenes.size,
    scenes,
    sceneById,
    cjkBigramPostings: new Map(),
    designatorPostings: new Map(),
    reversePostings: new Map(),
    collapsedPostings: new Map(),
    cjkCharacters: new Map(),
    termPostings: new Map(),
    reverseLengths: new Map(),
    fieldBounds: new Map(),
  };
  const canonical = new Map<string, string | undefined>();
  const normalize = (raw: string) => {
    if (!canonical.has(raw)) {
      if (canonical.size >= 8192) canonical.clear();
      canonical.set(raw, normalizeDesignatorToken(raw));
    }
    return canonical.get(raw);
  };
  for (const scene of wiki.scenes.values()) {
    const row = scenes.length;
    const prep = new SceneSearchRow(scene, normalize);
    scenes.push(prep);
    sceneById.set(scene.id, prep);
    indexCjk(index, prep.structured, row);
    indexCjk(index, prep.body, row);
    for (const text of prep.details) indexCjk(index, text, row);
    for (const key of prep.reverse) post(index.reversePostings, key, row);
    post(index.collapsedPostings, prep.shortId.replace(/[^a-z0-9]+/g, ""), row);
    post(index.collapsedPostings, prep.title.replace(/[^a-z0-9]+/g, ""), row);
  }
  for (const key of index.reversePostings.keys()) {
    const first = key.slice(0, 2);
    let lengths = index.reverseLengths.get(first);
    if (!lengths) {
      lengths = new Set();
      index.reverseLengths.set(first, lengths);
    }
    lengths.add(key.length);
  }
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

function cacheTermRows(index: PrecomputedWikiIndex, term: string, rows: number[]): void {
  if (index.termPostings.size >= 8192)
    index.termPostings.delete(index.termPostings.keys().next().value!);
  index.termPostings.set(term, rows);
}

function numericProbes(canonical: string): string[] {
  const pair = /\d[a-z0-9]/.exec(canonical)?.[0];
  return pair ? [pair, ...["-", ".", "/"].map((sep) => pair[0] + sep + pair[1])] : [];
}

function collectQueryPostings(index: PrecomputedWikiIndex, groups: TokenizedQueryGroup[]): void {
  const missing = new Set<string>();
  for (const group of groups) {
    for (const term of [group.primary, group.rawToken, ...(group.subTokens ?? EMPTY_LIST)])
      if (
        term &&
        term.length >= 2 &&
        term.length <= 128 &&
        !term.includes("\n") &&
        !CJK_CHAR_REGEX.test(term) &&
        !index.termPostings.has(term)
      )
        missing.add(term);
    for (const canonical of group.designators ?? EMPTY_LIST)
      if (!index.designatorPostings.has(canonical))
        for (const probe of numericProbes(canonical))
          if (!index.termPostings.has(probe)) missing.add(probe);
  }
  if (missing.size < 4 || missing.size > 32) return;
  const terms = [...missing];
  const postings = terms.map(() => [] as number[]);
  const frequencies = new Uint16Array(128 * 128);
  const pairAt = (text: string, at: number) =>
    ((text.charCodeAt(at) & 127) << 7) | (text.charCodeAt(at + 1) & 127);
  const step = Math.max(1, Math.ceil(index.sceneCount / 16));
  for (let row = 0; row < index.sceneCount; row += step) {
    const text = index.scenes[row]!.body;
    const end = Math.min(1024, text.length - 1);
    for (let at = 0; at < end; at++) frequencies[pairAt(text, at)]!++;
  }
  const masks = new Int32Array(frequencies.length);
  const offsets = terms.map((term, idx) => {
    let rarest = 0;
    for (let at = 1; at < term.length - 1; at++) {
      if (frequencies[pairAt(term, at)]! < frequencies[pairAt(term, rarest)]!) rarest = at;
    }
    masks[pairAt(term, rarest)]! |= 1 << idx;
    return rarest;
  });
  function scan(text: string, found: number): number {
    let previous = text.charCodeAt(0) & 127;
    for (let at = 1; at < text.length; at++) {
      const current = text.charCodeAt(at) & 127;
      let candidates = masks[(previous << 7) | current]! & ~found;
      previous = current;
      while (candidates) {
        const bit = candidates & -candidates;
        const idx = 31 - Math.clz32(bit);
        const start = at - 1 - offsets[idx]!;
        if (start >= 0 && text.startsWith(terms[idx]!, start)) found |= bit;
        candidates ^= bit;
      }
    }
    return found;
  }
  for (let row = 0; row < index.sceneCount; row++) {
    const scene = index.scenes[row]!;
    let found = scan(scene.body, scan(scene.structured, 0));
    for (const text of scene.details) found = scan(text, found);
    if (scene.hasCode) for (const span of scene.codeSpans) found = scan(span.lower, found);
    while (found) {
      const bit = found & -found;
      postings[31 - Math.clz32(bit)]!.push(row);
      found ^= bit;
    }
  }
  for (const [idx, term] of terms.entries()) cacheTermRows(index, term, postings[idx]!);
}

function termRows(index: PrecomputedWikiIndex, term: string): number[] {
  const cached = index.termPostings.get(term);
  if (cached) return cached;
  let candidates: number[] | undefined;
  for (const [run] of term.matchAll(/[\u3400-\u9fff\uf900-\ufaff]+/g)) {
    const chars = index.cjkCharacters.get(run[0]!);
    if (!chars) return [];
    if (term.length === 1) return chars;
    if (!candidates || chars.length < candidates.length) candidates = chars;
    for (let offset = 1; offset < run.length; offset++) {
      const rows = index.cjkBigramPostings.get(run.slice(offset - 1, offset + 1));
      if (!rows) return [];
      if (term.length === 2) return rows;
      if (!candidates || rows.length < candidates.length) candidates = rows;
    }
  }
  for (const [part] of term.matchAll(/[a-z0-9]{2,}/g)) {
    const rows = index.termPostings.get(part);
    if (rows && (!candidates || rows.length < candidates.length)) candidates = rows;
  }
  const matches: number[] = [];
  if (candidates) {
    for (const row of candidates) if (index.scenes[row]!.contains(term)) matches.push(row);
  } else {
    for (let row = 0; row < index.scenes.length; row++)
      if (index.scenes[row]!.contains(term)) matches.push(row);
  }
  cacheTermRows(index, term, matches);
  return matches;
}

function fieldBounds(index: PrecomputedWikiIndex, term: string): Uint8Array {
  const prior = index.fieldBounds.get(term);
  if (prior) return prior;
  const bounds = new Uint8Array(index.sceneCount);
  for (const row of termRows(index, term)) {
    const doc = index.scenes[row]!;
    bounds[row] =
      doc.id === term || doc.shortId === term || doc.title === term || doc.aliases.includes(term)
        ? 120
        : doc.identity.includes(term)
          ? 95
          : doc.structured.includes(term) || doc.codeSpans.some((span) => span.lower.includes(term))
            ? 62
            : 16;
  }
  if (index.fieldBounds.size >= 128)
    index.fieldBounds.delete(index.fieldBounds.keys().next().value!);
  index.fieldBounds.set(term, bounds);
  return bounds;
}

function getSceneTermDf(index: PrecomputedWikiIndex, term: string): number {
  return termRows(index, term).length;
}

function designatorRows(index: PrecomputedWikiIndex, canonical: string): Map<number, number> {
  const cached = index.designatorPostings.get(canonical);
  if (cached) return cached;
  const possible = new RegExp([...canonical].join("[ \\t./_-]*"));
  const rows = new Map<number, number>();
  const probes = numericProbes(canonical).map((probe) => index.termPostings.get(probe));
  const candidates =
    probes.length && probes.every((posting) => posting !== undefined)
      ? new Set(probes.flat())
      : index.scenes.keys();
  for (const row of candidates) {
    const doc = index.scenes[row]!;
    if (!possible.test(doc.text)) {
      const masked = maskRemotes(doc.text);
      if (masked === doc.text || !possible.test(masked)) continue;
    }
    const score = scoreDesignatorsAgainstDoc([canonical], doc.entry.doc).hit.bestScore;
    if (score) rows.set(row, score);
  }
  if (index.designatorPostings.size >= 8192)
    index.designatorPostings.delete(index.designatorPostings.keys().next().value!);
  index.designatorPostings.set(canonical, rows);
  return rows;
}

function getSceneDesignatorDf(index: PrecomputedWikiIndex, designator: string): number {
  return designatorRows(index, designator).size;
}

const IDF_SCALING_MIN_SCENES = 8;

interface GroupIdfProfile {
  multiplier: number;
  docRatio: number;
}

function computeIdfProfileForGroup(
  index: PrecomputedWikiIndex,
  group: TokenizedQueryGroup,
  scope?: Set<number>,
): GroupIdfProfile {
  const totalScenes = scope?.size ?? index.sceneCount;
  if (!scope && totalScenes < IDF_SCALING_MIN_SCENES) {
    return { multiplier: 1, docRatio: 0 };
  }

  const count = (rows: readonly number[]) =>
    scope ? rows.filter((row) => scope.has(row)).length : rows.length;
  let effectiveDf = count(termRows(index, group.primary));
  if (group.designators && group.designators.length > 0) {
    let minDesigDf = Number.POSITIVE_INFINITY;
    for (const d of group.designators) {
      const posting = designatorRows(index, d);
      const dDf = scope ? count([...posting.keys()]) : posting.size;
      if (dDf > 0 && dDf < minDesigDf) {
        minDesigDf = dDf;
      }
    }
    if (Number.isFinite(minDesigDf)) {
      effectiveDf = scope
        ? Math.max(effectiveDf, minDesigDf)
        : effectiveDf > 0
          ? Math.min(effectiveDf, minDesigDf)
          : minDesigDf;
    }
  } else if (effectiveDf === 0 && group.subTokens && group.subTokens.length >= 2) {
    // Upper-bound co-occurrence DF by the rarest required sub-token
    let minSubDf = Number.POSITIVE_INFINITY;
    for (const st of group.subTokens) {
      const sDf = count(termRows(index, st));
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
  if (scope && (docRatio > 0.55 || docRatio <= 0.2))
    return { docRatio, multiplier: docRatio > 0.55 ? 0.24 : 2.0 };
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

const EMPTY_HIT = {
  bestScore: 0,
  fields: EMPTY_FIELD_SET,
  matchedHigherThanBody: false,
  matchedCodeOrDetail: false,
  matchedBodyText: false,
};

function scoreTermAgainstDoc(term: string, doc: IndexedDocument, label?: RegExp): TermHit {
  if (
    (label && !label.test(doc.allTextLower)) ||
    (doc.shortIdCollapsed !== term &&
      doc.titleCollapsed !== term &&
      !doc.allTextLower.includes(term) &&
      !doc.reverseCandidatesLower.some((rc) => term.length > rc.length && term.includes(rc)))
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
  if (idLower === term || shortIdLower === term || doc.shortIdCollapsed === term) {
    record(120, "id", "high");
  } else if (idLower.startsWith(term) || shortIdLower?.startsWith(term)) {
    record(86, "id", "high");
  } else if (idLower.includes(term)) {
    record(66, "id", "high");
  } else if (shortIdLower && shortIdLower.length >= 3 && term.includes(shortIdLower)) {
    record(58, "id", "high");
  }

  const titleLower = doc.titleLower;
  if (titleLower === term || doc.titleCollapsed === term) {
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

  let tiers: PrecomputedDesignatorTiers;
  function record(score: number, field: string, tier: "high" | "code" | "body", d: string): void {
    best = Math.max(best, score);
    fields.add(field);
    if (tier === "high") {
      matchedHigherThanBody = true;
    } else if (tier === "code") {
      matchedCodeOrDetail = true;
      matchedSnippetTerm ??= tiers.rawByDesignator.get(d);
    } else {
      matchedBodyText = true;
      matchedSnippetTerm ??= tiers.rawByDesignator.get(d);
    }
  }

  for (let idx = 0; idx < designators.length; idx++) {
    const d = designators[idx]!;
    tiers = doc.designatorsFor?.(d) ?? doc.designators;
    if (!tiers.all.has(d)) {
      continue;
    }
    // Slight discount only when matching a stripped sub-designator (e.g. `r44972` from `CRS-R44972`)
    const weight = idx === 0 ? 1 : 0.92;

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
  rows: Set<number>;
  bodyBoost: number;
  highBoost: number;
}

interface PreparedQueryPlan {
  tokenized: TokenizedDiscoveryQuery;
  groupIdf: GroupIdfProfile[];
  phraseIdfMultiplier: number;
  useCorpusIdf: boolean;
  selectiveBigrams: SelectiveBigramPhrase[];
  labels: Map<string, RegExp>;
  designatorMatches: (Map<number, number> | undefined)[];
}

function buildPreparedQueryPlan(
  query: string,
  index: PrecomputedWikiIndex,
  scope?: Set<number>,
): PreparedQueryPlan {
  const tokenized = tokenizeDiscoveryQuery(query);
  collectQueryPostings(index, tokenized.groups);
  const corpusSize = scope?.size ?? index.sceneCount;
  const useCorpusIdf = !!scope || corpusSize >= IDF_SCALING_MIN_SCENES;
  const df = (term: string) =>
    scope
      ? termRows(index, term).filter((row) => scope.has(row)).length
      : getSceneTermDf(index, term);
  const groupIdf = tokenized.groups.map((g) => computeIdfProfileForGroup(index, g, scope));

  let phraseIdfMultiplier = 1;
  const selectiveBigrams: SelectiveBigramPhrase[] = [];

  if (useCorpusIdf && tokenized.normalizedPhrase) {
    const phraseDf = Math.max(1, df(tokenized.normalizedPhrase));
    const phraseRatio = phraseDf / corpusSize;
    if (phraseRatio > 0.4) {
      phraseIdfMultiplier =
        scope && phraseRatio > 0.55
          ? 0.24
          : Math.max(0.35, 0.62 - ((phraseRatio - 0.4) / 0.6) * 0.27);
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
      if (scope && groupIdf[i]!.docRatio > 0.55 && groupIdf[i + 1]!.docRatio > 0.55) continue;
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
      const biDf = df(phrase);
      if (biDf > 0 && biDf / corpusSize <= 0.25) {
        const biScarcity = 1 - biDf / (corpusSize * 0.3);
        const bodyBoost = Math.max(32, Math.round(78 * biScarcity));
        selectiveBigrams.push({
          phrase,
          rows: new Set(termRows(index, phrase)),
          bodyBoost,
          highBoost: bodyBoost + 26,
        });
      }
    }
  }

  return {
    designatorMatches: tokenized.groups.map(({ designators }) => {
      if (!designators?.length) return undefined;
      const first = designatorRows(index, designators[0]!);
      if (designators.length === 1) return first;
      const union = new Map(first);
      for (const key of designators.slice(1))
        for (const [row, score] of designatorRows(index, key))
          union.set(row, Math.max(union.get(row) ?? 0, score));
      return union;
    }),
    labels: new Map(
      [tokenized.normalizedPhrase, ...tokenized.groups.map((group) => group.primary)]
        .filter((term) => WHOLE_LABEL.test(term))
        .map((term) => [term, new RegExp(`\\b${term}\\b`)]),
    ),
    tokenized,
    groupIdf,
    phraseIdfMultiplier,
    useCorpusIdf,
    selectiveBigrams,
  };
}

function coordinationBonus(
  matchedGroupCount: number,
  specificMatchedGroupCount: number,
  groupCount: number,
  useCorpusIdf: boolean,
): number {
  if (!useCorpusIdf) {
    return matchedGroupCount >= 2
      ? (matchedGroupCount - 1) * 25 + (matchedGroupCount === groupCount ? 15 : 0)
      : 0;
  } else {
    const specificBonus = specificMatchedGroupCount >= 2 ? (specificMatchedGroupCount - 1) * 25 : 0;
    const crossSupportBonus =
      specificMatchedGroupCount >= 1 && matchedGroupCount > specificMatchedGroupCount
        ? Math.min(18, (matchedGroupCount - specificMatchedGroupCount) * 6)
        : 0;
    const fullMatchBonus =
      specificMatchedGroupCount >= 1 && matchedGroupCount === groupCount ? 12 : 0;
    return specificBonus + crossSupportBonus + fullMatchBonus;
  }
}

function evaluatePreparedQuery(
  plan: PreparedQueryPlan,
  doc: IndexedDocument,
  includePinpoint: boolean,
  relevantGroups?: readonly number[],
  phraseCandidate = true,
  row?: number,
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

  function scoreTerm(term: string): TermHit {
    return scoreTermAgainstDoc(term, doc, plan.labels.get(term));
  }
  const rawPhraseHit = phraseCandidate ? scoreTerm(tokenized.normalizedPhrase) : EMPTY_HIT;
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

  for (const gIdx of relevantGroups ?? tokenized.groups.keys()) {
    const group = tokenized.groups[gIdx]!;
    const idfProfile = groupIdf[gIdx] ?? { multiplier: 1, docRatio: 0 };
    const isSpecificGroup = !useCorpusIdf || idfProfile.docRatio <= 0.35;

    let primaryHit: TermHit;
    let effectivePrimaryTerm = group.primary;
    if (group.isStrippedStem && group.rawToken) {
      const rawHit = scoreTerm(group.rawToken);
      const stemHit = scoreTerm(group.primary);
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
      primaryHit = scoreTerm(group.primary);
    }

    // Match canonical designator variants ("FFG-62" <-> "FFG 62" <-> "FFG62", "CRS-R44972" <-> "R44972") at full tier strength
    if (
      group.designators?.length &&
      (row === undefined || plan.designatorMatches[gIdx]?.has(row))
    ) {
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
      const spacedHit = scoreTerm(spacedAcronym);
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
      const h = scoreTerm(tri);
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
      const h = scoreTerm(bi);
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
        const h = scoreTerm(st);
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
  const multiTokenBonus = coordinationBonus(
    matchedGroupCount,
    specificMatchedGroupCount,
    tokenized.groups.length,
    useCorpusIdf,
  );

  let selectivePhraseBonus = 0;
  for (const sb of plan.selectiveBigrams) {
    if (row === undefined ? !doc.allTextLower.includes(sb.phrase) : !sb.rows.has(row)) {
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
  plan: PreparedQueryPlan,
  index: PrecomputedWikiIndex,
  scope?: Set<number>,
): string[] {
  if (!plan.useCorpusIdf) {
    return [rawQuery];
  }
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
  const entityRows = entityClusters
    .map((ent) => {
      const rows = new Set(termRows(index, ent.primaryLower));
      for (const key of ent.designators)
        for (const row of designatorRows(index, key).keys()) rows.add(row);
      return rows;
    })
    .sort((left, right) => left.size - right.size);
  const singleSceneCoversAll = Array.from(entityRows[0]!).some(
    (row) => (!scope || scope.has(row)) && entityRows.every((rows) => rows.has(row)),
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
  const scope = options.domainId || kindFilter !== "all" ? new Set<number>() : undefined;
  if (scope)
    index.scenes.forEach(({ scene }, row) => {
      if (
        (!options.domainId || scene.domainId === options.domainId) &&
        (kindFilter === "all" || scene.kind === kindFilter)
      )
        scope.add(row);
    });
  const localScope = options.domainId && scope && scope.size >= 6 ? scope : undefined;
  const firstQuery = rawActiveQueries[0]!;
  const firstPlan = buildPreparedQueryPlan(firstQuery, index, localScope);
  const activeQueries =
    rawActiveQueries.length === 1
      ? expandMultiEntitySingleQuery(firstQuery, firstPlan, index, scope)
      : rawActiveQueries;

  const rrfPerQueryCap = options.limit !== undefined ? Math.max(40, options.limit * 4) : 60;
  function runSingleSceneQuery(q: string): Array<{
    item: SceneDiscoveryItem;
    snippetTerms?: string[];
    pinpointTerms?: string[];
    pinpointDesignators?: ReadonlySet<string>;
  }> {
    const plan = q === firstQuery ? firstPlan : buildPreparedQueryPlan(q, index, localScope);
    const ordered: number[] = [];
    const groupCounts = new Uint32Array(index.sceneCount);
    const groupRows: Set<number>[] = [];
    const reverse = new Set<number>();
    const collect = (term: string, rows: Set<number>, trackReverse = true) => {
      for (const row of termRows(index, term)) rows.add(row);
      const exact = index.collapsedPostings.get(term);
      if (exact)
        for (const row of exact) {
          rows.add(row);
          if (trackReverse) reverse.add(row);
        }
      for (let start = 0; start + 1 < term.length; start++) {
        const lengths = index.reverseLengths.get(term.slice(start, start + 2));
        if (!lengths) continue;
        for (const length of lengths)
          if (length < term.length && start + length <= term.length) {
            const posting = index.reversePostings.get(term.slice(start, start + length));
            if (posting)
              for (const row of posting) {
                rows.add(row);
                if (trackReverse) reverse.add(row);
              }
          }
      }
    };
    const phraseRows = new Set<number>();
    collect(plan.tokenized.normalizedPhrase, phraseRows);
    const phraseForward = new Set([
      ...termRows(index, plan.tokenized.normalizedPhrase),
      ...(index.collapsedPostings.get(plan.tokenized.normalizedPhrase) ?? EMPTY_LIST),
    ]);

    const window = activeQueries.length === 1 ? options.limit : rrfPerQueryCap;
    const prune = window !== undefined && window > 0 && window < (scope?.size ?? index.sceneCount);
    const ceilings = new Float64Array(prune ? index.sceneCount : 0);
    const bestGroups = new Float64Array(ceilings.length * 4);
    const specific = new Uint32Array(ceilings.length);
    for (const [groupIndex, group] of plan.tokenized.groups.entries()) {
      reverse.clear();
      const rows = new Set<number>();
      groupRows.push(rows);
      for (const term of [group.primary, group.rawToken, ...group.threeGrams, ...group.twoGrams])
        if (term) collect(term, rows);
      if (/^[a-z]-[a-z]{4,}$/.test(group.primary)) collect(group.primary.replace("-", " "), rows);
      const canonicalHits = plan.designatorMatches[groupIndex];
      if (canonicalHits) for (const row of canonicalHits.keys()) rows.add(row);
      const cooccurring = new Set<number>();
      if (group.subTokens && group.subTokens.length >= 2) {
        const seen = new Set<number>();
        for (const part of group.subTokens) {
          const partRows = new Set<number>();
          collect(part, partRows, false);
          for (const row of partRows) {
            if (seen.has(row)) {
              rows.add(row);
              cooccurring.add(row);
            } else seen.add(row);
          }
        }
      }
      const gramFallback =
        group.twoGrams.length ||
        group.threeGrams.length ||
        group.isStrippedStem ||
        /^[a-z]-[a-z]{4,}$/.test(group.primary);
      const bounds =
        prune && rows.size && !gramFallback ? fieldBounds(index, group.primary) : undefined;
      const collapsed = index.collapsedPostings.get(group.primary);
      for (const row of rows)
        if (!scope || scope.has(row)) {
          if (prune) {
            const canonicalScore = canonicalHits?.get(row) ?? 0;
            const base = Math.max(
              bounds?.[row] ?? 0,
              canonicalScore,
              reverse.has(row) ? (collapsed?.includes(row) ? 120 : 58) : 0,
            );
            const maximum = gramFallback
              ? Number.POSITIVE_INFINITY
              : !canonicalScore && cooccurring.has(row)
                ? Math.max(88, base)
                : base;
            let value = Math.max(1, Math.round(maximum * plan.groupIdf[groupIndex]!.multiplier));
            const offset = row * 4;
            for (let slot = offset; slot < offset + 4 && value; slot++) {
              const prior = bestGroups[slot]!;
              if (value > prior) {
                bestGroups[slot] = value;
                value = prior;
              }
            }
            if (!plan.useCorpusIdf || plan.groupIdf[groupIndex]!.docRatio <= 0.35) specific[row]!++;
          }
          if (groupCounts[row]!++ === 0) ordered.push(row);
        }
    }
    const hits: Array<{
      item: SceneDiscoveryItem;
      score: number;
      matchedFields?: string[];
      snippetTerms?: string[];
      pinpointTerms?: string[];
      pinpointDesignators?: ReadonlySet<string>;
    }> = [];

    const wantsChart = /\b(?:performance|charts?|figures?)\b|原图|图表/i.test(q);
    for (const row of phraseRows)
      if (!groupCounts[row] && (!scope || scope.has(row))) ordered.push(row);
    if (prune) {
      for (const row of ordered) {
        const matched = groupCounts[row]!,
          count = specific[row]!;
        const offset = row * 4;
        ceilings[row] =
          bestGroups[offset]! +
          bestGroups[offset + 1]! +
          bestGroups[offset + 2]! +
          bestGroups[offset + 3]!;
        ceilings[row]! += coordinationBonus(
          matched,
          count,
          plan.tokenized.groups.length,
          plan.useCorpusIdf,
        );
        if (phraseRows.has(row))
          ceilings[row]! += Math.round(
            (phraseForward.has(row) ? 120 : 58) * plan.phraseIdfMultiplier,
          );
        if (wantsChart) ceilings[row]! += 24;
        for (const phrase of plan.selectiveBigrams)
          if (phrase.rows.has(row)) ceilings[row]! += phrase.highBoost;
      }
      ordered.sort((left, right) => ceilings[right]! - ceilings[left]!);
    }
    const leaders: number[] = [];
    for (const row of ordered) {
      if (prune && leaders.length === window && ceilings[row]! < leaders[0]!) break;
      const { scene, repoNames, sourceNames, chainNames, doc } = index.scenes[row]!.entry;
      const groups: number[] = [];
      for (let idx = 0; idx < groupRows.length; idx++)
        if (groupRows[idx]!.has(row)) groups.push(idx);
      const evalRes = evaluatePreparedQuery(plan, doc, true, groups, phraseRows.has(row), row);
      if (evalRes.score <= 0) {
        continue;
      }
      if (wantsChart && index.scenes[row]!.hasChartEvidence) evalRes.score += 24;

      if (
        prune &&
        evalRes.matchedFields.some((field) => field !== "body") &&
        (leaders.length < window! || evalRes.score > leaders[0]!)
      ) {
        if (leaders.length === window) leaders.shift();
        let at = leaders.length;
        while (at && leaders[at - 1]! > evalRes.score) at--;
        leaders.splice(at, 0, evalRes.score);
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
    const doc = index.sceneById.get(base.id)?.entry.doc;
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

  for (const q of activeQueries) {
    const subResults = runSingleSceneQuery(q);
    const topScore = Math.max(1, subResults[0]?.item.score ?? 1);
    const distinctWinner = subResults[1]?.item.score !== topScore;
    const windowLen = Math.min(subResults.length, rrfPerQueryCap);

    for (let idx = 0; idx < windowLen; idx++) {
      const { item, snippetTerms, pinpointTerms, pinpointDesignators } = subResults[idx]!;
      const rank = idx + 1;
      const rawScore = item.score ?? 0;
      const rrfContribution =
        1200 / (1 + rank) +
        40 * (rawScore / topScore) +
        (rank === 1 && rawScore >= 55 && distinctWinner ? 650 * activeQueries.length : 0);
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

  if (!options.domainId && wiki.domains.size > 1) {
    const domainSeenCount = new Map<string, number>();
    for (const hit of sortedFused) {
      const domain = hit.entry.base.domainId;
      const seen = domainSeenCount.get(domain) ?? 0;
      hit.fusedScore = Math.round(hit.fusedScore / (1 + Math.min(seen, 4) * 0.12));
      domainSeenCount.set(domain, seen + 1);
    }
    sortedFused.sort(
      (left, right) =>
        right.fusedScore - left.fusedScore || left.entry.base.id.localeCompare(right.entry.base.id),
    );
  }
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
    allTextLower: found.entry.doc.allTextLower,
    designators: found.entry.doc.designators.all,
  };
}
