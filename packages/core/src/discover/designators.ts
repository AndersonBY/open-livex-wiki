export const SOURCE_FILE_EXT_REGEX =
  /\.(?:py|ts|tsx|js|jsx|mjs|cjs|go|java|rs|rb|php|cs|cpp|cc|c|h|hpp|sql|json|yaml|yml|toml|md|pdf|png|jpg|jpeg|webp|svg|csv|parquet)$/i;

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

/**
 * Normalizes a single alphanumeric model, weapon, report, or standard designator
 * (e.g. `"AX-12"`, `"AX 12"`, `"AX12"` -> `"ax12"`).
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
  const spaceSplit = /^([A-Za-z]+(?:-[A-Za-z]+)*)\s+(.+)$/.exec(cleaned);
  if (spaceSplit) {
    const prefix = spaceSplit[1]!;
    const uppercase = prefix === prefix.toUpperCase();
    if (prefix.includes("-") && (!uppercase || prefix.split("-").some((part) => part.length > 4)))
      return undefined;
    if (!uppercase && prefix.length >= 4 && /^\d+\.\d+$/.test(spaceSplit[2]!)) return undefined;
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
      const isUppercaseReportId =
        rawPrefix === rawPrefix.toUpperCase() && /^[A-Z]{2}\s+\d{4,5}[A-Z]?$/.test(cleaned);
      if (!isUppercaseReportId) {
        return undefined;
      }
    }
  }

  return collapsed;
}

export function buildDesignatorVariants(rawText: string, primaryCanonical: string): string[] {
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

export function asciiAlnum(code: number): boolean {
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

export function maskRemotes(text: string): string {
  let masked = text;
  if (masked.includes("://")) {
    masked = masked.replace(/(?:git\+)?(?:https?|ssh|git):\/\/[^\s)>\]"']+/gi, " ");
  }
  if (masked.includes("@")) {
    masked = masked.replace(/[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+:[^\s)>\]"']+/g, " ");
  }

  return masked;
}

export function scanDesignators(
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
 * (e.g. `"ORG-R12345"` -> `["orgr12345", "r12345"]`, `"AX 12"` -> `["ax12"]`).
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
