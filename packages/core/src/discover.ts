import type {
  DiscoverDomainsOptions,
  DiscoverScenesOptions,
  DomainDiscoveryItem,
  LoadedWiki,
  SceneDiscoveryItem,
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
  /\.(?:py|ts|tsx|js|jsx|mjs|cjs|go|java|rs|rb|php|cs|cpp|cc|c|h|hpp|sql|json|yaml|yml|toml|md)$/i;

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
}

export interface TokenizedDiscoveryQuery {
  normalizedPhrase: string;
  groups: TokenizedQueryGroup[];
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

/**
 * Smart CJK + Mixed-Script tokenizer for progressive discovery queries.
 * - Splits on whitespace and punctuation while preserving `.`, `-`, `_`, `#` inside identifiers/filenames.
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
    groups.push({
      primary: t,
      threeGrams: [],
      twoGrams: [],
      ...(subTokens.length > 0 ? { subTokens } : {}),
    });
  }

  for (const segment of rawSegments) {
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

interface IndexedDocument {
  // Tier 1 (Highest)
  id: string;
  shortId?: string;
  title: string;
  aliases: string[];
  // Tier 2 (High)
  chainTerms?: string[];
  anchorTerms?: string[];
  repoTerms?: string[];
  // Tier 3 (Medium)
  summary: string;
  headings?: string[];
  detailTitles?: string[];
  // Child scene rollups (for Level-1 domain discovery)
  childHighTerms?: string[];
  childAnchorTerms?: string[];
  childRepoTerms?: string[];
  childBodySources?: string[];
  // Tier 4 (Body & Code Spans — lowest weight so Tier 1/2/3 always outrank body mentions)
  codeSpans?: string[];
  bodySources?: string[];
  detailBodySources?: string[];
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
  "summary",
  "heading",
  "detail",
  "scene",
  "code",
  "body",
];

function scoreTermAgainstDoc(term: string, doc: IndexedDocument): TermHit {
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
  const idLower = doc.id.toLowerCase();
  const shortIdLower = doc.shortId?.toLowerCase();
  if (idLower === term || shortIdLower === term) {
    record(120, "id", "high");
  } else if (idLower.startsWith(term) || shortIdLower?.startsWith(term)) {
    record(86, "id", "high");
  } else if (idLower.includes(term)) {
    record(66, "id", "high");
  } else if (shortIdLower && shortIdLower.length >= 3 && term.includes(shortIdLower)) {
    record(58, "id", "high");
  }

  const titleLower = doc.title.toLowerCase();
  if (titleLower === term) {
    record(115, "title", "high");
  } else if (titleLower.startsWith(term)) {
    record(84, "title", "high");
  } else if (titleLower.includes(term)) {
    record(64, "title", "high");
  } else if (titleLower.length >= 2 && term.length >= 2 && term.includes(titleLower)) {
    record(58, "title", "high");
  }

  for (const alias of doc.aliases) {
    const aliasLower = alias.toLowerCase();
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

  // Tier 2: chainNames, anchors (file & symbol), repositories
  for (const chainTerm of doc.chainTerms ?? []) {
    const cLower = chainTerm.toLowerCase();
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

  for (const anchorTerm of doc.anchorTerms ?? []) {
    const aLower = toPosixPath(anchorTerm).toLowerCase();
    const baseName = aLower.split("/").pop() ?? aLower;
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

  for (const repoTerm of doc.repoTerms ?? []) {
    const rLower = toPosixPath(repoTerm).toLowerCase();
    const repoBase = rLower.split("/").pop() ?? rLower;
    if (rLower === term || repoBase === term) {
      record(82, "repo", "high");
    } else if (rLower.includes(term)) {
      record(44, "repo", "high");
    } else if (repoBase.length >= 3 && term.includes(repoBase)) {
      record(38, "repo", "high");
    }
  }

  // Tier 3: summary, headings, detail titles/names, and domain child high-tier terms
  const summaryLower = doc.summary.toLowerCase();
  if (summaryLower === term) {
    record(60, "summary", "high");
  } else if (summaryLower.includes(term)) {
    record(36, "summary", "high");
  }

  for (const heading of doc.headings ?? []) {
    const hLower = heading.toLowerCase();
    if (hLower === term) {
      record(56, "heading", "high");
    } else if (hLower.includes(term)) {
      record(34, "heading", "high");
    }
  }

  for (const dTitle of doc.detailTitles ?? []) {
    const dLower = dTitle.toLowerCase();
    if (dLower === term) {
      record(62, "detail", "high");
    } else if (dLower.includes(term)) {
      record(38, "detail", "high");
    }
  }

  for (const chTerm of doc.childHighTerms ?? []) {
    const chLower = chTerm.toLowerCase();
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

  for (const chAnchor of doc.childAnchorTerms ?? []) {
    const aLower = toPosixPath(chAnchor).toLowerCase();
    const baseName = aLower.split("/").pop() ?? aLower;
    if (aLower === term || baseName === term) {
      record(64, "anchor", "high");
    } else if (aLower.includes(term)) {
      record(38, "anchor", "high");
    }
  }

  for (const chRepo of doc.childRepoTerms ?? []) {
    const rLower = toPosixPath(chRepo).toLowerCase();
    const repoBase = rLower.split("/").pop() ?? rLower;
    if (rLower === term || repoBase === term) {
      record(58, "repo", "high");
    } else if (rLower.includes(term)) {
      record(34, "repo", "high");
    }
  }

  // Tier 4: inline code spans (`...`), body content, detail content, child scene content
  if (term.length >= 2) {
    for (const span of doc.codeSpans ?? []) {
      const sLower = toPosixPath(span).toLowerCase();
      const sBase = sLower.split(/[/:.#\s]/).filter(Boolean);
      if (sLower === term || sBase.includes(term)) {
        record(28, "code", "code");
      } else if (sLower.includes(term)) {
        record(22, "code", "code");
      }
    }

    for (const body of doc.bodySources ?? []) {
      if (body.toLowerCase().includes(term)) {
        record(16, "body", "body");
        break;
      }
    }

    for (const dBody of doc.detailBodySources ?? []) {
      if (dBody.toLowerCase().includes(term)) {
        record(14, "detail", "code");
        break;
      }
    }

    for (const cBody of doc.childBodySources ?? []) {
      if (cBody.toLowerCase().includes(term)) {
        record(12, "body", "body");
        break;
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

interface EvaluationResult {
  score: number;
  matchedFields: string[];
  matchSnippet?: string;
}

function evaluateDiscoveryQuery(
  query: string,
  doc: IndexedDocument,
  allowSubTokenFallback = false,
): EvaluationResult {
  const tokenized = tokenizeDiscoveryQuery(query);
  if (!tokenized.normalizedPhrase) {
    return { score: 1, matchedFields: [] };
  }

  const allMatchedFields = new Set<string>();
  const bodySnippetTerms: string[] = [];

  const phraseHit = scoreTermAgainstDoc(tokenized.normalizedPhrase, doc);
  if (phraseHit.bestScore > 0) {
    for (const f of phraseHit.fields) {
      allMatchedFields.add(f);
    }
    if (phraseHit.matchedBodyText || phraseHit.matchedCodeOrDetail) {
      bodySnippetTerms.push(tokenized.normalizedPhrase);
    }
  }

  const groupScores: number[] = [];
  let matchedGroupCount = 0;

  for (const group of tokenized.groups) {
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
        // Require raw token or >= 2 CJK bigrams for high-score hits; single bigram is low-weight fallback
        weightedBi = Math.min(rawBi, 28);
      } else {
        weightedBi = rawBi;
      }
    }

    // Identifier sub-token co-occurrence fallback (activated on zero-hit pass when exact identifier isn't verbatim in wiki)
    const subTokHits: Array<{ term: string; hit: TermHit }> = [];
    if (
      allowSubTokenFallback &&
      primaryHit.bestScore === 0 &&
      group.subTokens &&
      group.subTokens.length >= 2
    ) {
      for (const st of group.subTokens) {
        const h = scoreTermAgainstDoc(st, doc);
        if (h.bestScore > 0) {
          subTokHits.push({ term: st, hit: h });
        }
      }
    }
    let weightedSubTok = 0;
    if (subTokHits.length >= 2) {
      subTokHits.sort((a, b) => b.hit.bestScore - a.hit.bestScore);
      const topSubSum = subTokHits.slice(0, 3).reduce((acc, cur) => acc + cur.hit.bestScore, 0);
      const coSubBonus = (subTokHits.length - 1) * 14;
      weightedSubTok = Math.round(topSubSum * 0.42) + coSubBonus;
    }

    const subGramScore = Math.max(weightedTri, weightedBi, weightedSubTok);
    let groupScore = 0;

    if (primaryHit.bestScore > 0) {
      groupScore = primaryHit.bestScore + (subGramScore > primaryHit.bestScore ? 8 : 0);
      for (const f of primaryHit.fields) {
        allMatchedFields.add(f);
      }
      if (primaryHit.matchedBodyText || primaryHit.matchedCodeOrDetail) {
        bodySnippetTerms.push(effectivePrimaryTerm);
      }
    } else if (subGramScore > 0) {
      groupScore = subGramScore;
      if (weightedTri >= weightedBi && weightedTri >= weightedSubTok) {
        for (const f of triFields) {
          allMatchedFields.add(f);
        }
        bodySnippetTerms.push(...triBodyTerms);
      } else if (weightedSubTok > weightedBi) {
        for (const st of subTokHits) {
          for (const f of st.hit.fields) {
            allMatchedFields.add(f);
          }
          if (st.hit.matchedBodyText || st.hit.matchedCodeOrDetail) {
            bodySnippetTerms.push(st.term);
          }
        }
      } else {
        for (const b of usableBiHits) {
          for (const f of b.hit.fields) {
            allMatchedFields.add(f);
          }
          if (b.hit.matchedBodyText || b.hit.matchedCodeOrDetail) {
            bodySnippetTerms.push(b.term);
          }
        }
      }
    }

    if (groupScore > 0) {
      matchedGroupCount += 1;
      groupScores.push(groupScore);
    }
  }

  if (matchedGroupCount === 0 && phraseHit.bestScore === 0) {
    return { score: 0, matchedFields: [] };
  }

  // Sum top-K matched token groups without linear division by tokens.length (no multi-token dilution!)
  groupScores.sort((a, b) => b - a);
  const topGroupSum = groupScores.slice(0, 4).reduce((sum, s) => sum + s, 0);
  const multiTokenBonus =
    matchedGroupCount >= 2
      ? (matchedGroupCount - 1) * 25 + (matchedGroupCount === tokenized.groups.length ? 15 : 0)
      : 0;

  const combinedScore = Math.max(
    phraseHit.bestScore,
    topGroupSum +
      multiTokenBonus +
      (tokenized.groups.length > 1 ? Math.round(phraseHit.bestScore * 0.35) : 0),
  );

  const orderedFields = FIELD_DISPLAY_ORDER.filter((f) => allMatchedFields.has(f));

  const snippetSources = [
    ...(doc.bodySources ?? []),
    ...(doc.detailBodySources ?? []),
    ...(doc.childBodySources ?? []),
  ];
  const matchSnippet =
    bodySnippetTerms.length > 0
      ? extractMatchSnippet(snippetSources, bodySnippetTerms, 80)
      : undefined;

  return {
    score: combinedScore,
    matchedFields: orderedFields,
    ...(matchSnippet ? { matchSnippet } : {}),
  };
}

/**
 * Level-1 progressive discovery: returns compact 1-entry-per-domain summaries and aliases.
 */
export function discoverDomains(
  wiki: LoadedWiki,
  options: DiscoverDomainsOptions = {},
): DomainDiscoveryItem[] {
  const includeInfra = options.includeInfrastructure ?? true;
  const hasQuery = Boolean(options.query?.trim());

  const prepared: Array<{
    domain: NonNullable<ReturnType<LoadedWiki["domains"]["get"]>>;
    doc?: IndexedDocument;
  }> = [];

  for (const domain of wiki.domains.values()) {
    if (!includeInfra && domain.isInfrastructureDomain) {
      continue;
    }

    if (!hasQuery || !options.query) {
      prepared.push({ domain });
      continue;
    }

    const childHighTerms: string[] = [];
    const childAnchorTerms: string[] = [];
    const childRepoTerms: string[] = [];
    const childBodySources: string[] = [];
    const codeSpans = extractInlineCodeSpans(domain.content);

    for (const sceneId of domain.sceneIds) {
      const scene = wiki.scenes.get(sceneId);
      if (!scene) {
        continue;
      }
      childHighTerms.push(
        scene.sceneId,
        scene.frontmatter.title,
        ...scene.frontmatter.aliases,
        scene.frontmatter.summary,
        ...scene.headings,
        ...scene.chains.map((c) => c.title),
        ...scene.chains.flatMap((c) => (c.entryPoint ? [c.entryPoint] : [])),
        ...scene.details.flatMap((d) => [d.name, d.title]),
      );
      for (const repoRef of scene.frontmatter.repositories) {
        childRepoTerms.push(repoRef.repo);
      }
      for (const anchor of scene.frontmatter.anchors ?? []) {
        childAnchorTerms.push(anchor.file);
        if (anchor.symbol) {
          childAnchorTerms.push(anchor.symbol);
        }
      }
      codeSpans.push(...extractInlineCodeSpans(scene.content));
      childBodySources.push(scene.content, ...scene.details.map((d) => d.content));
    }

    prepared.push({
      domain,
      doc: {
        id: domain.domainId,
        title: domain.frontmatter.title,
        aliases: domain.frontmatter.aliases,
        summary: domain.frontmatter.summary,
        headings: domain.headings,
        codeSpans,
        bodySources: [domain.content],
        childHighTerms,
        childAnchorTerms,
        childRepoTerms,
        childBodySources,
      },
    });
  }

  function collectDomains(allowSubTokenFallback: boolean): DomainDiscoveryItem[] {
    const out: DomainDiscoveryItem[] = [];
    for (const { domain, doc } of prepared) {
      let score: number | undefined;
      let matchedFields: string[] | undefined;
      let matchSnippet: string | undefined;

      if (hasQuery && options.query && doc) {
        const evalRes = evaluateDiscoveryQuery(options.query, doc, allowSubTokenFallback);
        if (evalRes.score <= 0) {
          continue;
        }
        score = evalRes.score;
        matchedFields = evalRes.matchedFields;
        matchSnippet = evalRes.matchSnippet;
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
        ...(score !== undefined ? { score } : {}),
        ...(matchedFields && matchedFields.length > 0 ? { matchedFields } : {}),
        ...(matchSnippet ? { matchSnippet } : {}),
      });
    }
    return out;
  }

  let results = collectDomains(false);
  if (
    results.length === 0 &&
    hasQuery &&
    options.query &&
    tokenizeDiscoveryQuery(options.query).groups.some((g) => (g.subTokens?.length ?? 0) >= 2)
  ) {
    results = collectDomains(true);
  }

  if (hasQuery) {
    if (results.length > 1) {
      let topStructuredScore = 0;
      for (const item of results) {
        const hasStructuredField = item.matchedFields?.some((f) => f !== "body") ?? false;
        if (hasStructuredField && (item.score ?? 0) > topStructuredScore) {
          topStructuredScore = item.score ?? 0;
        }
      }
      if (topStructuredScore >= 65) {
        const minBodyOnlyScore = Math.max(25, Math.round(topStructuredScore * 0.25));
        results = results.filter((item) => {
          const isBodyOnly =
            item.matchedFields !== undefined &&
            item.matchedFields.length === 1 &&
            item.matchedFields[0] === "body";
          return !isBodyOnly || (item.score ?? 0) >= minBodyOnlyScore;
        });
      }
    }
    results.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.domainId.localeCompare(b.domainId));
  } else {
    results.sort((a, b) => a.domainId.localeCompare(b.domainId));
  }

  return results;
}

/**
 * Level-2 progressive discovery: lists scenes/infrastructure entries filtered by domain and/or query.
 */
export function discoverScenes(
  wiki: LoadedWiki,
  options: DiscoverScenesOptions = {},
): SceneDiscoveryItem[] {
  const kindFilter = options.kind ?? "all";
  const hasQuery = Boolean(options.query?.trim());

  const prepared: Array<{
    scene: NonNullable<ReturnType<LoadedWiki["scenes"]["get"]>>;
    repoNames: string[];
    chainNames: string[];
    doc?: IndexedDocument;
  }> = [];

  for (const scene of wiki.scenes.values()) {
    if (options.domainId && scene.domainId !== options.domainId) {
      continue;
    }
    if (kindFilter !== "all" && scene.kind !== kindFilter) {
      continue;
    }

    const repoNames = scene.frontmatter.repositories.map((r) => r.repo);
    const chainNames = scene.chains.map((c) => c.title);

    if (!hasQuery || !options.query) {
      prepared.push({ scene, repoNames, chainNames });
      continue;
    }

    const chainTerms = scene.chains.flatMap((c) => [
      c.id,
      c.title,
      ...(c.entryPoint ? [c.entryPoint] : []),
    ]);
    const anchorTerms = (scene.frontmatter.anchors ?? []).flatMap((a) => [
      a.file,
      ...(a.symbol ? [a.symbol] : []),
    ]);
    const detailTitles = scene.details.flatMap((d) => [d.name, d.title]);
    const codeSpans = [
      ...extractInlineCodeSpans(scene.content),
      ...scene.details.flatMap((d) => extractInlineCodeSpans(d.content)),
    ];

    prepared.push({
      scene,
      repoNames,
      chainNames,
      doc: {
        id: scene.id,
        shortId: scene.sceneId,
        title: scene.frontmatter.title,
        aliases: scene.frontmatter.aliases,
        chainTerms,
        anchorTerms,
        repoTerms: repoNames,
        summary: scene.frontmatter.summary,
        headings: scene.headings,
        detailTitles,
        codeSpans,
        bodySources: [scene.content],
        detailBodySources: scene.details.map((d) => d.content),
      },
    });
  }

  function collectScenes(allowSubTokenFallback: boolean): SceneDiscoveryItem[] {
    const out: SceneDiscoveryItem[] = [];
    for (const { scene, repoNames, chainNames, doc } of prepared) {
      let score: number | undefined;
      let matchedFields: string[] | undefined;
      let matchSnippet: string | undefined;

      if (hasQuery && options.query && doc) {
        const evalRes = evaluateDiscoveryQuery(options.query, doc, allowSubTokenFallback);
        if (evalRes.score <= 0) {
          continue;
        }
        score = evalRes.score;
        matchedFields = evalRes.matchedFields;
        matchSnippet = evalRes.matchSnippet;
      }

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
        chainNames,
        hasPendingConfirmations: scene.hasPendingConfirmations,
        detailCount: scene.details.length,
        relativePath: scene.relativePath,
        ...(score !== undefined ? { score } : {}),
        ...(matchedFields && matchedFields.length > 0 ? { matchedFields } : {}),
        ...(matchSnippet ? { matchSnippet } : {}),
      });
    }
    return out;
  }

  let results = collectScenes(false);
  if (
    results.length === 0 &&
    hasQuery &&
    options.query &&
    tokenizeDiscoveryQuery(options.query).groups.some((g) => (g.subTokens?.length ?? 0) >= 2)
  ) {
    results = collectScenes(true);
  }

  if (hasQuery) {
    if (results.length > 1) {
      let topStructuredScore = 0;
      for (const item of results) {
        const hasStructuredField = item.matchedFields?.some((f) => f !== "body") ?? false;
        if (hasStructuredField && (item.score ?? 0) > topStructuredScore) {
          topStructuredScore = item.score ?? 0;
        }
      }
      if (topStructuredScore >= 65) {
        const minBodyOnlyScore = Math.max(25, Math.round(topStructuredScore * 0.25));
        results = results.filter((item) => {
          const isBodyOnly =
            item.matchedFields !== undefined &&
            item.matchedFields.length === 1 &&
            item.matchedFields[0] === "body";
          return !isBodyOnly || (item.score ?? 0) >= minBodyOnlyScore;
        });
      }
    }
    results.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.id.localeCompare(b.id));
  } else {
    results.sort((a, b) => a.id.localeCompare(b.id));
  }

  return results;
}
