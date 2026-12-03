import { explicitInstants } from "./timestamps.js";
import { escapeRegExp } from "../utils/regexp.js";
import {
  buildDesignatorVariants,
  normalizeDesignatorToken,
  SOURCE_FILE_EXT_REGEX,
} from "./designators.js";

const QUERY_PUNCT_SPLIT_REGEX = /[\s,;，；、。？?！!|\\()（）[\]【】<>:："'`]+/;

const FUNCTION_WORDS = new Set(
  "the and for with from into onto upon within without through across after before between during about what which when where whose whom how many much were was are been being have has had does did can could would should shall there their theirs these those this that than then also both each in on at to of by or as is be an if do it we so".split(
    " ",
  ),
);

const NUMBERED_LABEL =
  /\b(?:figures?|fig|tables?|tab|tbl|section|sec|chapter|chap|appendix|part|exhibit|chart)[ \t]+(?:\d{1,4}[a-z]?|[ivxlcdm]{1,5}|[a-d])\b/i;

const COMPOUND_TIMESTAMP =
  /\b\d{4}-\d{2}-\d{2}[T \t]+\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+\-\u2212]\d{2}:?\d{2})?\b/i;
const CLOCK_TIME = /\b(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\b/;
const LABEL_SEGMENTS = new RegExp(
  `(${COMPOUND_TIMESTAMP.source}|${CLOCK_TIME.source}|${NUMBERED_LABEL.source})`,
  "gi",
);

export const WHOLE_LABEL = new RegExp(`^${NUMBERED_LABEL.source}$`, "i");

export const CJK_CHAR_REGEX = /[\u3400-\u9fff\uf900-\ufaff]/;

const CJK_RUN_OR_OTHER_REGEX = /[\u3400-\u9fff\uf900-\ufaff]+|[^\u3400-\u9fff\uf900-\ufaff]+/g;

const CJK_PREFIX_FILLERS = ["关于", "请问", "帮我", "如何", "怎么", "什么", "查询", "查看", "排查"];

const CJK_SUFFIX_FILLERS = ["相关", "模块", "逻辑", "功能", "问题", "异常", "吗", "呢", "了"];

const CJK_BOUNDARY_PARTICLES = ["的", "与", "和", "及", "在"];

const CJK_STOP_WORDS_SET = new Set([
  ...CJK_PREFIX_FILLERS,
  ...CJK_SUFFIX_FILLERS,
  ...CJK_BOUNDARY_PARTICLES,
]);

export const GENERIC_CJK_SUFFIX_BIGRAMS = new Set([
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
  isTechnicalIdentifier?: boolean;
  isCompoundTimestamp?: boolean;
  canonicalInstant?: string;
  /** Canonical alphanumeric designator variants (e.g. "AX-12" -> ["ax12"], "ORG-R12345" -> ["orgr12345", "r12345"]) */
  designators?: string[];
}

export interface TokenizedDiscoveryQuery {
  normalizedPhrase: string;
  groups: TokenizedQueryGroup[];
}

export function isPureCjk(text: string): boolean {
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
 * Smart CJK + Mixed-Script + Designator-Aware tokenizer for progressive discovery queries.
 * - Splits on whitespace and punctuation while preserving `.`, `-`, `_`, `#` inside identifiers/filenames.
 * - Canonicalizes alphanumeric designators (`"AX-12"` / `"AX 12"` -> `"ax12"`, `"ORG-R12345"` -> `["orgr12345", "r12345"]`).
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

  const instants = new Map(
    explicitInstants(trimmedOriginal).map(({ surface, key }) => [surface, key]),
  );
  const rawSegments = trimmedOriginal
    .split(LABEL_SEGMENTS)
    .flatMap((part, index) =>
      index % 2 ? [part.trim().replace(/\s+/, " ")] : part.split(QUERY_PUNCT_SPLIT_REGEX),
    )
    .filter(Boolean);
  const seenPrimary = new Set<string>();
  const groups: TokenizedQueryGroup[] = [];

  function addToken(rawTok: string, rawCjkRun?: string): void {
    if (CLOCK_TIME.test(rawTok) || COMPOUND_TIMESTAMP.test(rawTok)) {
      const primary = rawTok.toLowerCase().replace("\u2212", "-");
      if (seenPrimary.has(primary)) return;
      seenPrimary.add(primary);
      const compound = COMPOUND_TIMESTAMP.test(rawTok);
      groups.push({
        primary,
        threeGrams: [],
        twoGrams: [],
        isTechnicalIdentifier: true,
        ...(instants.has(primary) ? { canonicalInstant: instants.get(primary) } : {}),
        ...(compound
          ? { isCompoundTimestamp: true, subTokens: [primary.slice(0, 10), primary.slice(11)] }
          : {}),
      });
      return;
    }
    if (rawTok.includes(" ")) {
      const primary = rawTok.toLowerCase();
      if (!seenPrimary.has(primary)) groups.push({ primary, threeGrams: [], twoGrams: [] });
      seenPrimary.add(primary);
      return;
    }
    const cleanedOriginal = rawTok.trim().replace(/^[._#-]+|[._#-]+$/g, "");
    const t = cleanedOriginal.toLowerCase();
    if (!t || seenPrimary.has(t) || (rawSegments.length >= 3 && FUNCTION_WORDS.has(t))) {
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
      ...(subTokens.length >= 2 &&
      !designators.length &&
      /[_/.]|[a-z0-9][A-Z]|[A-Z]{2,}[a-z]/.test(cleanedOriginal)
        ? { isTechnicalIdentifier: true }
        : {}),
      ...(designators.length > 0 ? { designators } : {}),
    });
  }

  for (let idx = 0; idx < rawSegments.length; idx++) {
    const segment = rawSegments[idx]!;
    const nextSeg = rawSegments[idx + 1];

    // Coalesce adjacent space-separated designators (e.g. "AX 12" and "ORG R12345").
    if (
      nextSeg &&
      !CJK_CHAR_REGEX.test(segment) &&
      !CJK_CHAR_REGEX.test(nextSeg) &&
      /^[A-Za-z]{1,8}(?:-[A-Za-z]{1,8})?$/.test(segment) &&
      (/^[0-9][0-9A-Za-z._-]*$/.test(nextSeg) || /^[A-Za-z]{1,2}[0-9]{3,}[A-Za-z]?$/.test(nextSeg))
    ) {
      const spacedRegex = new RegExp(
        `(?<![A-Za-z0-9_])${escapeRegExp(segment)}[ \\t]+${escapeRegExp(nextSeg)}(?![A-Za-z0-9_])`,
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
