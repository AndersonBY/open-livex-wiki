import type { ChainSummary } from "./types.js";

export const KEBAB_CASE_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SCENE_REF_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const COMMIT_SHA_REGEX = /^[0-9a-f]{7,40}$/i;
export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

/**
 * Normalizes filesystem path separators (`\`) to POSIX forward slashes (`/`).
 */
export function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/");
}

function hasAsciiControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Returns `true` iff `rawPath` is a non-empty relative path strictly contained inside a root
 * directory (rejects POSIX/Windows absolute paths, UNC paths, NUL/control chars, `.` root alias,
 * and `..` traversal segments). Browser-safe (zero `node:*` imports).
 */
export function isSafeContainedRelativePath(rawPath: string): boolean {
  if (typeof rawPath !== "string") {
    return false;
  }
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || hasAsciiControlChars(trimmed)) {
    return false;
  }
  const posix = toPosixPath(trimmed);
  if (posix.startsWith("/") || /^[a-zA-Z]:/.test(posix)) {
    return false;
  }
  const rawSegments = posix.split("/");
  let meaningfulCount = 0;
  for (const seg of rawSegments) {
    if (seg === "..") {
      return false;
    }
    if (seg.length > 0 && seg !== ".") {
      meaningfulCount += 1;
    }
  }
  return meaningfulCount > 0;
}

export interface MarkdownHeading {
  level: number;
  text: string;
  line: number;
}

function stripInlineDecorations(text: string): string {
  return text
    .trim()
    .replace(/^(?:\*\*|__|\*|_)+|(?:\*\*|__|\*|_)+$/g, "")
    .trim();
}

function updateFenceState(
  rawLine: string,
  state: { inFence: boolean; fenceChar: string; fenceLen: number },
): boolean {
  const firstNonSpaceIdx = rawLine.search(/[^ ]/);
  if (firstNonSpaceIdx === -1 || firstNonSpaceIdx > 3) {
    return false;
  }
  const ch0 = rawLine[firstNonSpaceIdx];
  if (ch0 !== "`" && ch0 !== "~") {
    return false;
  }

  if (!state.inFence) {
    // CommonMark fenced code blocks allow 0..3 leading spaces (4+ spaces is an indented code block)
    const openMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(rawLine);
    if (openMatch?.[1]) {
      const marker = openMatch[1];
      const info = openMatch[2] ?? "";
      const ch = marker[0] ?? "`";
      if (ch === "`" && info.includes("`")) {
        return false;
      }
      state.inFence = true;
      state.fenceChar = ch;
      state.fenceLen = marker.length;
      return true;
    }
    return false;
  }

  const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(rawLine);
  if (
    closeMatch?.[1] &&
    closeMatch[1][0] === state.fenceChar &&
    closeMatch[1].length >= state.fenceLen
  ) {
    state.inFence = false;
    state.fenceChar = "";
    state.fenceLen = 0;
    return true;
  }
  return false;
}

function hasFourColumnIndent(rawLine: string): boolean {
  let cols = 0;
  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i];
    if (ch === " ") {
      cols += 1;
    } else if (ch === "\t") {
      cols += 4 - (cols % 4);
    } else {
      break;
    }
    if (cols >= 4) {
      return true;
    }
  }
  return false;
}

/**
 * Strips `<!-- ... -->` HTML comments on a single line while respecting inline backtick code spans
 * when not already inside a multi-line HTML comment. Mutates `commentState.inHtmlComment`.
 */
function stripHtmlCommentsFromLine(line: string, commentState: { inHtmlComment: boolean }): string {
  if (!commentState.inHtmlComment && !line.includes("<!--")) {
    return line;
  }
  let out = "";
  let i = 0;
  let inBackticks = 0;

  while (i < line.length) {
    if (commentState.inHtmlComment) {
      const closeIdx = line.indexOf("-->", i);
      if (closeIdx === -1) {
        return out;
      }
      i = closeIdx + 3;
      commentState.inHtmlComment = false;
      continue;
    }

    if (line[i] === "`") {
      let tickLen = 1;
      while (i + tickLen < line.length && line[i + tickLen] === "`") {
        tickLen += 1;
      }
      if (inBackticks === 0) {
        // Only enter inline code span if a matching closing backtick run exists on the same line
        let searchPos = i + tickLen;
        let hasClosing = false;
        while (searchPos < line.length) {
          const nextTick = line.indexOf("`", searchPos);
          if (nextTick === -1) {
            break;
          }
          let closeLen = 1;
          while (nextTick + closeLen < line.length && line[nextTick + closeLen] === "`") {
            closeLen += 1;
          }
          if (closeLen === tickLen) {
            hasClosing = true;
            break;
          }
          searchPos = nextTick + closeLen;
        }
        if (hasClosing) {
          inBackticks = tickLen;
        }
      } else if (inBackticks === tickLen) {
        inBackticks = 0;
      }
      out += line.slice(i, i + tickLen);
      i += tickLen;
      continue;
    }

    if (inBackticks === 0 && line.startsWith("<!--", i)) {
      const closeIdx = line.indexOf("-->", i + 4);
      if (closeIdx === -1) {
        commentState.inHtmlComment = true;
        return out;
      }
      i = closeIdx + 3;
      continue;
    }

    out += line[i];
    i += 1;
  }

  return out;
}

interface ScannedMarkdownLine {
  lineNumber: number;
  rawLine: string;
  /** Non-null when the line is visible prose (not inside fence, HTML comment, or indented code block) */
  proseLine: string | null;
  heading: MarkdownHeading | null;
}

const HTML_BLOCK_TYPE1_OPEN_REGEX = /^ {0,3}<(?:pre|script|style|textarea)(?:[\s>]|$)/i;
const HTML_BLOCK_TYPE1_CLOSE_REGEX = /<\/(?:pre|script|style|textarea)>/i;
const HTML_BLOCK_TYPE2_OPEN_REGEX = /^ {0,3}<!--/;
const HTML_BLOCK_TYPE3_OPEN_REGEX = /^ {0,3}<\?/;
const HTML_BLOCK_TYPE4_OPEN_REGEX = /^ {0,3}<![A-Za-z]/;
const HTML_BLOCK_TYPE5_OPEN_REGEX = /^ {0,3}<!\[CDATA\[/;
const HTML_BLOCK_TYPE6_OPEN_REGEX =
  /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$)/i;
const HTML_BLOCK_TYPE7_OPEN_REGEX =
  /^ {0,3}(?:<[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[A-Za-z][A-Za-z0-9-]*\s*>)[ \t]*$/;

type HtmlBlockEndCondition = "type1" | "type2" | "type3" | "type4" | "type5" | "blank" | null;

function detectHtmlBlockStart(rawLine: string, canInterrupt: boolean): HtmlBlockEndCondition {
  if (!rawLine.includes("<")) {
    return null;
  }
  if (HTML_BLOCK_TYPE1_OPEN_REGEX.test(rawLine)) {
    return "type1";
  }
  if (HTML_BLOCK_TYPE2_OPEN_REGEX.test(rawLine)) {
    return "type2";
  }
  if (HTML_BLOCK_TYPE3_OPEN_REGEX.test(rawLine)) {
    return "type3";
  }
  if (HTML_BLOCK_TYPE5_OPEN_REGEX.test(rawLine)) {
    return "type5";
  }
  if (HTML_BLOCK_TYPE4_OPEN_REGEX.test(rawLine)) {
    return "type4";
  }
  if (HTML_BLOCK_TYPE6_OPEN_REGEX.test(rawLine)) {
    return "blank";
  }
  if (canInterrupt && HTML_BLOCK_TYPE7_OPEN_REGEX.test(rawLine)) {
    return "blank";
  }
  return null;
}

function isHtmlBlockClosedOnLine(
  rawLine: string,
  condition: Exclude<HtmlBlockEndCondition, null>,
): boolean {
  switch (condition) {
    case "type1":
      return HTML_BLOCK_TYPE1_CLOSE_REGEX.test(rawLine);
    case "type2":
      return rawLine.includes("-->");
    case "type3":
      return rawLine.includes("?>");
    case "type4":
      return rawLine.includes(">");
    case "type5":
      return rawLine.includes("]]>");
    case "blank":
      return false;
  }
}

/**
 * Scans Markdown line-by-line following CommonMark block precedence so fenced code blocks,
 * CommonMark HTML blocks (Types 1-7: `<pre|script|style|textarea>`, `<!--`, `<?`, `<!`, `<![CDATA[`,
 * `<div>`/`<details>`/`<table>`/etc.), inline HTML comments, and indented code blocks (4+ spaces / `\t`)
 * can never spoof ATX headings or section bodies.
 */
function scanMarkdownDocument(markdown: string): ScannedMarkdownLine[] {
  const lines = markdown.split(/\r?\n/);
  const result: ScannedMarkdownLine[] = [];
  const fenceState = { inFence: false, fenceChar: "", fenceLen: 0 };
  const inlineCommentState = { inHtmlComment: false };
  let htmlBlockEnd: HtmlBlockEndCondition = null;
  let inIndentedCode = false;
  let canStartIndentedCode = true;

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx] ?? "";
    const lineNumber = idx + 1;
    const isBlankRaw = rawLine.trim().length === 0;

    // 1. Active CommonMark HTML block (Types 1-7)
    if (htmlBlockEnd !== null) {
      if (htmlBlockEnd === "blank") {
        if (isBlankRaw) {
          htmlBlockEnd = null;
          canStartIndentedCode = true;
          result.push({ lineNumber, rawLine, proseLine: "", heading: null });
        } else {
          result.push({ lineNumber, rawLine, proseLine: null, heading: null });
        }
      } else {
        if (isHtmlBlockClosedOnLine(rawLine, htmlBlockEnd)) {
          htmlBlockEnd = null;
          canStartIndentedCode = true;
        }
        result.push({ lineNumber, rawLine, proseLine: null, heading: null });
      }
      continue;
    }

    // 2. Active multi-line inline HTML comment started mid-line on an earlier prose line
    if (inlineCommentState.inHtmlComment) {
      const remainder = stripHtmlCommentsFromLine(rawLine, inlineCommentState);
      const remTrimmed = remainder.trim();
      if (remTrimmed.length === 0) {
        result.push({ lineNumber, rawLine, proseLine: null, heading: null });
        continue;
      }
      result.push({ lineNumber, rawLine, proseLine: remainder, heading: null });
      canStartIndentedCode = false;
      continue;
    }

    // 3. Fenced code block open/close/body
    if (!inIndentedCode && updateFenceState(rawLine, fenceState)) {
      canStartIndentedCode = true;
      result.push({ lineNumber, rawLine, proseLine: null, heading: null });
      continue;
    }
    if (fenceState.inFence) {
      result.push({ lineNumber, rawLine, proseLine: null, heading: null });
      continue;
    }

    // 4. Indented code block (4+ columns after blank line / start / heading / fence / HTML block)
    if (inIndentedCode) {
      if (isBlankRaw || hasFourColumnIndent(rawLine)) {
        result.push({ lineNumber, rawLine, proseLine: null, heading: null });
        continue;
      }
      inIndentedCode = false;
    } else if (!isBlankRaw && canStartIndentedCode && hasFourColumnIndent(rawLine)) {
      inIndentedCode = true;
      result.push({ lineNumber, rawLine, proseLine: null, heading: null });
      continue;
    }

    if (isBlankRaw) {
      canStartIndentedCode = true;
      result.push({ lineNumber, rawLine, proseLine: "", heading: null });
      continue;
    }

    // 5. CommonMark HTML block start (Types 1-7)
    const startedHtmlBlock = detectHtmlBlockStart(rawLine, canStartIndentedCode);
    if (startedHtmlBlock !== null) {
      if (startedHtmlBlock === "blank" || !isHtmlBlockClosedOnLine(rawLine, startedHtmlBlock)) {
        htmlBlockEnd = startedHtmlBlock;
      } else {
        canStartIndentedCode = true;
      }
      result.push({ lineNumber, rawLine, proseLine: null, heading: null });
      continue;
    }

    // 6. Strip any inline `<!-- ... -->` comments on prose/heading lines
    const commentStripped = stripHtmlCommentsFromLine(rawLine, inlineCommentState);

    // 7. CommonMark ATX heading: strictly 0..3 leading spaces before `#` (never 4+ spaces or `\t`)
    if (commentStripped.includes("#") && !hasFourColumnIndent(rawLine)) {
      const headingMatch = /^ {0,3}(#{1,6})(?:[ \t]+(.+?))?[ \t]*#*[ \t]*$/.exec(commentStripped);
      if (headingMatch?.[2]) {
        const level = (headingMatch[1] ?? "#").length;
        const text = stripInlineDecorations(headingMatch[2]);
        if (text.length > 0) {
          canStartIndentedCode = true;
          const heading: MarkdownHeading = { level, text, line: lineNumber };
          result.push({ lineNumber, rawLine, proseLine: commentStripped, heading });
          continue;
        }
      }
    }

    // Horizontal rules also allow indented code blocks immediately following
    const trimmedProse = commentStripped.trim();
    canStartIndentedCode = /^(?:-\s*){3,}$|^(?:\*\s*){3,}$|^(?:_\s*){3,}$/.test(trimmedProse);
    result.push({
      lineNumber,
      rawLine,
      proseLine: trimmedProse.length > 0 ? commentStripped : null,
      heading: null,
    });
  }

  return result;
}

/**
 * Extracts ATX Markdown headings (`#` .. `######`), ignoring fenced code blocks,
 * HTML comments (`<!-- ... -->`), and indented code blocks (4+ spaces / `\t`).
 */
export function extractMarkdownHeadings(markdown: string): MarkdownHeading[] {
  const scanned = scanMarkdownDocument(markdown);
  const headings: MarkdownHeading[] = [];
  for (const entry of scanned) {
    if (entry.heading) {
      headings.push(entry.heading);
    }
  }
  return headings;
}

function slugifyChainId(input: string, fallbackIndex: number): string {
  const cleaned = input.replace(/^[`"']+|[`"']+$/g, "").trim();
  const apiMatch = /([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_/-]+)+|\/[a-zA-Z0-9_/-]+)/.exec(cleaned);
  if (apiMatch?.[1]) {
    return apiMatch[1];
  }
  const normalized = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || `chain-${fallbackIndex + 1}`;
}

function extractEntryPointFromTitle(title: string): string | undefined {
  const colonSplit = /[:：]\s*(.+)$/.exec(title);
  if (colonSplit?.[1]) {
    const cleaned = colonSplit[1].replace(/^[`"']+|[`"']+$/g, "").trim();
    if (cleaned) {
      return cleaned;
    }
  }

  const inlineCode = /`([^`]+)`/.exec(title);
  if (inlineCode?.[1]?.trim()) {
    return inlineCode[1].trim();
  }

  const rpcOrPath = /([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_-]+){2,}|\/[a-zA-Z0-9_/-]{2,})/.exec(title);
  return rpcOrPath?.[1];
}

const CHAIN_SECTION_HEADING_REGEX =
  /^(?:3\s*[.、:：)\]]\s*)?(?:链路详解|Chain Details)(?:$|\s|[:：(/（-])/i;

const LAYER_BULLET_NAME_REGEX =
  /^(?:L[1-4](?:\b|\s|[-_—:：])|Step\s*\d+\b|阶段\s*\d+|步骤\s*\d+|入口接口|服务编排|核心模块|下游依赖|配置|实验|数据库(?:表)?)/i;

/**
 * Checks whether Section 3 (`3. 链路详解` / `3. Chain Details`) contains at least one explicit
 * chain subheading (`###` under `## 3.`, or `##`/`###` under `# 3.`), ignoring fenced code blocks,
 * HTML comments, and indented code blocks.
 */
export function hasExplicitChainSubheadings(markdown: string): boolean {
  const scanned = scanMarkdownDocument(markdown);
  let inChainSection = false;
  let chainSectionLevel = 2;

  for (const entry of scanned) {
    if (!entry.heading) {
      continue;
    }
    const { level, text: plainText } = entry.heading;
    if (!inChainSection) {
      if (CHAIN_SECTION_HEADING_REGEX.test(plainText)) {
        inChainSection = true;
        chainSectionLevel = level;
      }
      continue;
    }
    if (level <= chainSectionLevel) {
      break;
    }
    if (level <= Math.max(3, chainSectionLevel + 1)) {
      return true;
    }
  }

  return false;
}

/**
 * Extracts core interface chains from Section 3 (`3. 链路详解` / `3. Chain Details`).
 * Supports `# 3. 链路详解` or `## 3. 链路详解` with `##` or `###` chain headings (as in `img-10.png`),
 * ignoring headings inside fenced code blocks, HTML comments, or indented code blocks.
 * Falls back to named `- **Chain Name**: ...` bullets or a single Section 3 overview chain when
 * Section 3 contains non-empty prose without explicit `###` chain subheadings.
 */
export function extractSceneChains(markdown: string): ChainSummary[] {
  return extractSceneChainsFromScanned(scanMarkdownDocument(markdown));
}

function extractSceneChainsFromScanned(scanned: readonly ScannedMarkdownLine[]): ChainSummary[] {
  let inChainSection = false;
  let chainSectionLevel = 2;
  let chainHeadingLevel: number | null = null;

  const rawSubsections: Array<{ title: string; lines: string[] }> = [];
  let currentSub: { title: string; lines: string[] } | null = null;
  const sectionEntries: ScannedMarkdownLine[] = [];

  for (const entry of scanned) {
    if (entry.heading) {
      const { level, text: plainText } = entry.heading;

      if (!inChainSection) {
        if (CHAIN_SECTION_HEADING_REGEX.test(plainText)) {
          inChainSection = true;
          chainSectionLevel = level;
        }
        continue;
      }

      if (level <= chainSectionLevel) {
        break;
      }

      sectionEntries.push(entry);

      if (
        level <= Math.max(3, chainSectionLevel + 1) &&
        (chainHeadingLevel === null || level <= chainHeadingLevel)
      ) {
        chainHeadingLevel = level;
        if (currentSub) {
          rawSubsections.push(currentSub);
        }
        currentSub = { title: plainText, lines: [entry.rawLine] };
        continue;
      }
    } else if (inChainSection) {
      sectionEntries.push(entry);
    }

    if (inChainSection && currentSub) {
      currentSub.lines.push(entry.rawLine);
    }
  }

  if (currentSub) {
    rawSubsections.push(currentSub);
  }

  if (rawSubsections.length > 0) {
    return rawSubsections.map((sub, idx) => {
      const entryPoint = extractEntryPointFromTitle(sub.title);
      return {
        id: slugifyChainId(entryPoint ?? sub.title, idx),
        title: sub.title,
        ...(entryPoint ? { entryPoint } : {}),
        markdown: sub.lines.join("\n").trim(),
      };
    });
  }

  if (!inChainSection) {
    return [];
  }

  const hasVisibleProse = sectionEntries.some(
    (e) => e.proseLine !== null && e.proseLine.trim().length > 0,
  );
  if (!hasVisibleProse) {
    return [];
  }

  // Fallback 1: Named top-level `- **Name**: ...` chain bullets (excluding L1..L4 layer bullets)
  const bulletChains: Array<{ title: string; lines: string[] }> = [];
  let currentBullet: { title: string; lines: string[] } | null = null;
  let allBulletsAreNamedNonLayer = true;

  for (const entry of sectionEntries) {
    if (entry.proseLine === null) {
      if (currentBullet) {
        currentBullet.lines.push(entry.rawLine);
      }
      continue;
    }

    const trimmed = entry.proseLine.trim();
    if (!trimmed) {
      if (currentBullet) {
        currentBullet.lines.push(entry.rawLine);
      }
      continue;
    }

    const isTopLevelBullet = /^(?:[-*+]|\d+[.)、])\s+/.test(entry.proseLine);
    if (isTopLevelBullet) {
      const namedBulletMatch = /^(?:[-*+]|\d+[.)、])\s+\*\*([^*]+)\*\*\s*(?:[:：—-]\s*(.*))?$/.exec(
        entry.proseLine.trim(),
      );
      const rawName = namedBulletMatch?.[1]?.trim();
      if (!rawName || LAYER_BULLET_NAME_REGEX.test(rawName)) {
        allBulletsAreNamedNonLayer = false;
        break;
      }
      if (currentBullet) {
        bulletChains.push(currentBullet);
      }
      currentBullet = { title: rawName, lines: [entry.rawLine] };
      continue;
    }

    if (currentBullet && /^\s+/.test(entry.rawLine)) {
      currentBullet.lines.push(entry.rawLine);
    } else if (!currentBullet) {
      allBulletsAreNamedNonLayer = false;
      break;
    }
  }

  if (currentBullet && allBulletsAreNamedNonLayer) {
    bulletChains.push(currentBullet);
  }

  if (allBulletsAreNamedNonLayer && bulletChains.length > 0) {
    return bulletChains.map((b, idx) => {
      const entryPoint = extractEntryPointFromTitle(b.title);
      return {
        id: slugifyChainId(entryPoint ?? b.title, idx),
        title: b.title,
        ...(entryPoint ? { entryPoint } : {}),
        markdown: b.lines.join("\n").trim(),
      };
    });
  }

  // Fallback 2: Single Section 3 overview chain so `scene.chains` is never empty on legacy prose
  const sectionBody = sectionEntries
    .map((e) => e.rawLine)
    .join("\n")
    .trim();
  if (!sectionBody) {
    return [];
  }

  return [
    {
      id: "section-3-overview",
      title: "Section 3 Overview (missing ### chain subheadings)",
      markdown: sectionBody,
    },
  ];
}

const PENDING_SECTION_HEADING_REGEX =
  /^(?:4\s*[.、:：)\]]\s*)?(?:待确认项|Pending Confirmations)(?:$|\s|[:：(/（-])/i;

const CLEAN_PENDING_VALUES = new Set([
  "无",
  "暂无",
  "无待确认项",
  "暂无待确认项",
  "none",
  "n/a",
  "na",
  "nil",
  "null",
  "no pending confirmations",
  "no pending items",
  "nothing pending",
]);

function normalizePendingToken(value: string): string {
  return value
    .replace(/^(?:\*\*|__|\*|_)+|(?:\*\*|__|\*|_)+$/g, "")
    .replace(/^[（(]\s*|\s*[)）]$/g, "")
    .replace(/^[>.`\s]+|[.`\s。!！;；]+$/g, "")
    .trim()
    .toLowerCase();
}

/**
 * Parses Section 4 (`4. 待确认项` / `4. Pending Confirmations`) and determines whether
 * active unresolved confirmation items remain. Ignores headings and body lines inside
 * HTML comments (`<!-- ... -->`), fenced code blocks, and indented code blocks (4+ spaces / `\t`).
 */
export function extractPendingConfirmations(markdown: string): {
  sectionFound: boolean;
  items: string[];
  hasActiveItems: boolean;
  isEmptyBody?: boolean;
} {
  return extractPendingConfirmationsFromScanned(scanMarkdownDocument(markdown));
}

export function parseSceneMarkdownStructure(markdown: string): {
  headings: string[];
  chains: ChainSummary[];
  pending: {
    sectionFound: boolean;
    items: string[];
    hasActiveItems: boolean;
    isEmptyBody?: boolean;
  };
} {
  const scanned = scanMarkdownDocument(markdown);
  const headings: string[] = [];
  for (const entry of scanned) {
    if (entry.heading) {
      headings.push(entry.heading.text);
    }
  }
  return {
    headings,
    chains: extractSceneChainsFromScanned(scanned),
    pending: extractPendingConfirmationsFromScanned(scanned),
  };
}

function extractPendingConfirmationsFromScanned(scanned: readonly ScannedMarkdownLine[]): {
  sectionFound: boolean;
  items: string[];
  hasActiveItems: boolean;
  isEmptyBody?: boolean;
} {
  let inPendingSection = false;
  let pendingLevel = 2;
  const nonEmptyLines: string[] = [];

  for (const entry of scanned) {
    if (entry.heading) {
      const { level, text: plainText } = entry.heading;
      if (!inPendingSection) {
        if (PENDING_SECTION_HEADING_REGEX.test(plainText)) {
          inPendingSection = true;
          pendingLevel = level;
        }
        continue;
      }

      if (level <= pendingLevel) {
        break;
      }
    }

    if (inPendingSection && entry.proseLine !== null) {
      const trimmed = entry.proseLine.trim();
      if (trimmed.length > 0) {
        nonEmptyLines.push(trimmed);
      }
    }
  }

  if (!inPendingSection) {
    return { sectionFound: false, items: [], hasActiveItems: false };
  }

  if (nonEmptyLines.length === 0) {
    return { sectionFound: true, items: [], hasActiveItems: false, isEmptyBody: true };
  }

  const items: string[] = [];
  for (let i = 0; i < nonEmptyLines.length; i++) {
    const rawLine = nonEmptyLines[i] ?? "";

    // Ignore Markdown horizontal rules (`---`, `***`, `___`)
    if (/^(?:-\s*){3,}$|^(?:\*\s*){3,}$|^(?:_\s*){3,}$/.test(rawLine)) {
      continue;
    }

    // Ignore Markdown table separator lines (`| --- | --- |`)
    const isTableSep = /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(rawLine);
    if (isTableSep) {
      continue;
    }

    // Ignore Markdown table header row immediately preceding a separator line
    const nextLine = nonEmptyLines[i + 1] ?? "";
    if (rawLine.includes("|") && /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(nextLine)) {
      continue;
    }

    // Handle Markdown table data rows (`| col1 | col2 |`)
    if (rawLine.startsWith("|") && rawLine.endsWith("|")) {
      const cells = rawLine
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim())
        .filter((c) => c.length > 0 && c !== "-");
      if (cells.length === 0) {
        continue;
      }
      const firstCellNorm = normalizePendingToken(cells[0] ?? "");
      if (CLEAN_PENDING_VALUES.has(firstCellNorm)) {
        continue;
      }
      items.push(cells.join(" — "));
      continue;
    }

    // Completed markdown checkboxes (`- [x] ...`) are resolved
    if (/^[-*+]\s+\[[xX]\]\s+/.test(rawLine)) {
      continue;
    }

    const stripped = rawLine
      .replace(/^[-*+]\s+(?:\[\s*\]\s+)?/, "")
      .replace(/^\d+[.)、]\s+/, "")
      .replace(/^[>.`\s]+|[.`\s。]+$/g, "")
      .trim();

    if (!stripped) {
      continue;
    }

    if (CLEAN_PENDING_VALUES.has(normalizePendingToken(stripped))) {
      continue;
    }

    items.push(stripped);
  }

  return {
    sectionFound: true,
    items,
    hasActiveItems: items.length > 0,
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const IDENTIFIER_ONLY_REGEX = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const OWNER_MEMBER_SYMBOL_REGEX = /^([A-Za-z_$][A-Za-z0-9_$]*)[#.]([A-Za-z_$][A-Za-z0-9_$]*)$/;
const STATEMENT_STARTER_REGEX =
  /^(?:export|import|function|async|class|abstract|interface|type|enum|namespace|module|const|let|var|return|if|for|while|switch|try|throw)\b/;

/**
 * Masks `//...` line comments, `/*...*\/` block comments, and string/template literal contents
 * with spaces while preserving line breaks, `${...}` template expressions, and `{ ... }` braces.
 */
function stripCodeCommentsAndStrings(source: string): string {
  const out: string[] = new Array(source.length);
  type LexState =
    | "code"
    | "line_comment"
    | "block_comment"
    | "single_quote"
    | "double_quote"
    | "template";
  let state: LexState = "code";
  const templateBraceStack: number[] = [];

  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (state === "code") {
      if (ch === "/" && next === "/") {
        out[i] = " ";
        out[i + 1] = " ";
        state = "line_comment";
        i += 2;
        continue;
      }
      if (ch === "/" && next === "*") {
        out[i] = " ";
        out[i + 1] = " ";
        state = "block_comment";
        i += 2;
        continue;
      }
      if (ch === "'") {
        out[i] = "'";
        state = "single_quote";
        i += 1;
        continue;
      }
      if (ch === '"') {
        out[i] = '"';
        state = "double_quote";
        i += 1;
        continue;
      }
      if (ch === "`") {
        out[i] = "`";
        state = "template";
        i += 1;
        continue;
      }
      if (templateBraceStack.length > 0) {
        const topIdx = templateBraceStack.length - 1;
        if (ch === "{") {
          templateBraceStack[topIdx]! += 1;
        } else if (ch === "}") {
          const depth = templateBraceStack[topIdx]!;
          if (depth === 0) {
            templateBraceStack.pop();
            out[i] = " ";
            state = "template";
            i += 1;
            continue;
          }
          templateBraceStack[topIdx] = depth - 1;
        }
      }
      out[i] = ch;
      i += 1;
      continue;
    }

    if (state === "line_comment") {
      if (ch === "\n" || ch === "\r") {
        out[i] = ch;
        if (ch === "\n") {
          state = "code";
        }
      } else {
        out[i] = " ";
      }
      i += 1;
      continue;
    }

    if (state === "block_comment") {
      if (ch === "*" && next === "/") {
        out[i] = " ";
        out[i + 1] = " ";
        state = "code";
        i += 2;
        continue;
      }
      out[i] = ch === "\n" || ch === "\r" ? ch : " ";
      i += 1;
      continue;
    }

    if (state === "single_quote" || state === "double_quote") {
      const quoteChar = state === "single_quote" ? "'" : '"';
      if (ch === "\\" && next !== undefined) {
        out[i] = " ";
        out[i + 1] = next === "\n" || next === "\r" ? next : " ";
        i += 2;
        continue;
      }
      if (ch === quoteChar) {
        out[i] = quoteChar;
        state = "code";
        i += 1;
        continue;
      }
      if (ch === "\n" || ch === "\r") {
        out[i] = ch;
        if (ch === "\n") {
          state = "code";
        }
        i += 1;
        continue;
      }
      out[i] = " ";
      i += 1;
      continue;
    }

    // state === "template"
    if (ch === "\\" && next !== undefined) {
      out[i] = " ";
      out[i + 1] = next === "\n" || next === "\r" ? next : " ";
      i += 2;
      continue;
    }
    if (ch === "$" && next === "{") {
      out[i] = " ";
      out[i + 1] = " ";
      templateBraceStack.push(0);
      state = "code";
      i += 2;
      continue;
    }
    if (ch === "`") {
      out[i] = "`";
      state = "code";
      i += 1;
      continue;
    }
    out[i] = ch === "\n" || ch === "\r" ? ch : " ";
    i += 1;
  }

  return out.join("");
}

function hasIdentifier(cleanedText: string, ident: string): boolean {
  const idRegex = new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(ident)}(?![A-Za-z0-9_$])`);
  return idRegex.test(cleanedText);
}

function readBalancedBraceBlock(
  cleaned: string,
  openBraceIndex: number,
): { block: string; endIndex: number } | undefined {
  if (cleaned[openBraceIndex] !== "{") {
    return undefined;
  }
  let depth = 0;
  for (let i = openBraceIndex; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return {
          block: cleaned.slice(openBraceIndex, i + 1),
          endIndex: i + 1,
        };
      }
    }
  }
  return undefined;
}

function extractOwnerDeclarationBlocks(cleaned: string, owner: string): string[] {
  const blocks: string[] = [];
  const escapedOwner = escapeRegExp(owner);

  // 1. Nominal block declarations: class / interface / enum / namespace / module / struct
  const blockDeclRegex = new RegExp(
    `(?<![A-Za-z0-9_$])(?:class|interface|enum|namespace|module|struct)\\s+${escapedOwner}(?![A-Za-z0-9_$])`,
    "g",
  );
  for (const match of cleaned.matchAll(blockDeclRegex)) {
    const startIdx = (match.index ?? 0) + match[0].length;
    let angleDepth = 0;
    let parenDepth = 0;
    for (let i = startIdx; i < cleaned.length; i++) {
      const ch = cleaned[i]!;
      if (angleDepth === 0 && parenDepth === 0) {
        if (ch === ";") {
          break;
        }
        if (ch === "{") {
          const extracted = readBalancedBraceBlock(cleaned, i);
          if (extracted) {
            blocks.push(extracted.block);
          }
          break;
        }
      }
      if (ch === "<") {
        angleDepth += 1;
      } else if (ch === ">" && angleDepth > 0 && cleaned[i - 1] !== "=") {
        angleDepth -= 1;
      } else if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")" && parenDepth > 0) {
        parenDepth -= 1;
      }
    }
  }

  // 2. Type alias & value declarations: type / const / let / var Owner = ... { ... }
  const assignDeclRegex = new RegExp(
    `(?<![A-Za-z0-9_$])(?:type|const|let|var)\\s+${escapedOwner}(?![A-Za-z0-9_$])`,
    "g",
  );
  for (const match of cleaned.matchAll(assignDeclRegex)) {
    const startIdx = (match.index ?? 0) + match[0].length;
    let angleDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    let seenEquals = false;
    let seenRhsToken = false;

    let i = startIdx;
    while (i < cleaned.length) {
      const ch = cleaned[i]!;

      if (angleDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
        if (ch === ";") {
          break;
        }
        if (
          !seenEquals &&
          ch === "=" &&
          cleaned[i + 1] !== "=" &&
          cleaned[i + 1] !== ">" &&
          cleaned[i - 1] !== "!" &&
          cleaned[i - 1] !== "<" &&
          cleaned[i - 1] !== ">"
        ) {
          seenEquals = true;
          i += 1;
          continue;
        }
        if (ch === "{") {
          const extracted = readBalancedBraceBlock(cleaned, i);
          if (!extracted) {
            break;
          }
          blocks.push(extracted.block);
          if (seenEquals) {
            seenRhsToken = true;
          }
          i = extracted.endIndex;
          continue;
        }
        if (seenEquals && seenRhsToken && ch === "\n") {
          const restTrimmed = cleaned.slice(i + 1).trimStart();
          if (STATEMENT_STARTER_REGEX.test(restTrimmed)) {
            break;
          }
        }
      }

      if (ch === "<" && !seenEquals) {
        angleDepth += 1;
      } else if (ch === ">" && angleDepth > 0 && cleaned[i - 1] !== "=") {
        angleDepth -= 1;
      } else if (ch === "(") {
        parenDepth += 1;
        if (seenEquals) {
          seenRhsToken = true;
        }
      } else if (ch === ")" && parenDepth > 0) {
        parenDepth -= 1;
      } else if (ch === "[") {
        bracketDepth += 1;
        if (seenEquals) {
          seenRhsToken = true;
        }
      } else if (ch === "]" && bracketDepth > 0) {
        bracketDepth -= 1;
      } else if (seenEquals && !/\s/.test(ch)) {
        seenRhsToken = true;
      }

      i += 1;
    }
  }

  return blocks;
}

/**
 * Checks whether `symbol` exists in live source `content`.
 * - Strips `//...` line comments, `/*...*\/` block comments, and string literals first so dead code
 *   or log strings never pass anchor verification.
 * - For `Owner#member` or `Owner.member`, extracts `Owner`'s balanced `{ ... }` declaration block
 *   (`class` / `interface` / `type` / `const` / etc.) and verifies `member` is declared inside `Owner`.
 */
export function containsSymbol(content: string, symbol: string): boolean {
  const trimmed = symbol.trim();
  if (!trimmed) {
    return true;
  }

  const cleaned = stripCodeCommentsAndStrings(content);

  if (IDENTIFIER_ONLY_REGEX.test(trimmed)) {
    return hasIdentifier(cleaned, trimmed);
  }

  const ownerMemberMatch = OWNER_MEMBER_SYMBOL_REGEX.exec(trimmed);
  if (ownerMemberMatch) {
    const owner = ownerMemberMatch[1]!;
    const member = ownerMemberMatch[2]!;
    const ownerBlocks = extractOwnerDeclarationBlocks(cleaned, owner);
    if (ownerBlocks.some((block) => hasIdentifier(block, member))) {
      return true;
    }

    // Support explicit static/prototype assignment (`Owner.member = ...` / `Owner.prototype.member = ...`)
    const propAssignRegex = new RegExp(
      `(?<![A-Za-z0-9_$])${escapeRegExp(owner)}\\s*\\.(?:\\s*prototype\\s*\\.)?\\s*${escapeRegExp(member)}(?![A-Za-z0-9_$])\\s*=`,
    );
    if (propAssignRegex.test(cleaned)) {
      return true;
    }

    // Support Go receiver methods (`func (r *Owner) member(...)`)
    const goReceiverRegex = new RegExp(
      `(?<![A-Za-z0-9_$])func\\s*\\(\\s*(?:[A-Za-z_$][A-Za-z0-9_$]*\\s+)?\\*?\\s*${escapeRegExp(owner)}\\s*\\)\\s*${escapeRegExp(member)}(?![A-Za-z0-9_$])`,
    );
    return goReceiverRegex.test(cleaned);
  }

  return cleaned.includes(trimmed);
}

function globToRegExp(globPattern: string): RegExp {
  let regexStr = "^";
  let i = 0;

  while (i < globPattern.length) {
    const ch = globPattern[i]!;
    if (ch === "*") {
      if (globPattern[i + 1] === "*") {
        if (globPattern[i + 2] === "/") {
          // `**/` matches zero or more directories
          regexStr += "(?:.+/)?";
          i += 3;
          continue;
        }
        if (i > 0 && globPattern[i - 1] === "/" && i + 2 === globPattern.length) {
          // Trailing `/**` matches anything inside directory
          regexStr += ".*";
          i += 2;
          continue;
        }
        regexStr += ".*";
        i += 2;
        continue;
      }
      regexStr += "[^/]*";
      i += 1;
      continue;
    }

    if (ch === "?") {
      regexStr += "[^/]";
      i += 1;
      continue;
    }

    if (ch === "{") {
      const closeBrace = globPattern.indexOf("}", i + 1);
      if (closeBrace !== -1) {
        const alternatives = globPattern
          .slice(i + 1, closeBrace)
          .split(",")
          .map((alt) => escapeRegExp(alt.trim()));
        regexStr += `(?:${alternatives.join("|")})`;
        i = closeBrace + 1;
        continue;
      }
    }

    regexStr += escapeRegExp(ch);
    i += 1;
  }

  regexStr += "$";
  return new RegExp(regexStr);
}

/**
 * Matches a POSIX-normalized changed file path against optional `RepositoryRef.paths`
 * entries, supporting both directory/file prefixes (`src/checkin`) and globs (`src/checkin/**`, `*.yaml`).
 */
export function matchesWatchPaths(changedFile: string, watchPaths?: string[]): boolean {
  if (!watchPaths || watchPaths.length === 0) {
    return true;
  }

  const normalizedChanged = toPosixPath(changedFile).replace(/^(?:\.\/|\/)+/, "");

  return watchPaths.some((rawPattern) => {
    const normalizedPattern = toPosixPath(rawPattern)
      .trim()
      .replace(/^(?:\.\/|\/)+/, "")
      .replace(/\/+$/, "");

    if (!normalizedPattern || normalizedPattern === "." || normalizedPattern === "**") {
      return true;
    }

    if (/[*?[{]/.test(normalizedPattern)) {
      if (normalizedPattern.endsWith("/**")) {
        const baseDir = normalizedPattern.slice(0, -3).replace(/\/+$/, "");
        if (
          !baseDir ||
          normalizedChanged === baseDir ||
          normalizedChanged.startsWith(`${baseDir}/`)
        ) {
          return true;
        }
      }
      return globToRegExp(normalizedPattern).test(normalizedChanged);
    }

    return (
      normalizedChanged === normalizedPattern ||
      normalizedChanged.startsWith(`${normalizedPattern}/`)
    );
  });
}

const SCAFFOLD_PLACEHOLDER_PATTERNS: ReadonlyArray<{ token: string; label: string }> = [
  { token: "<API / Handler>", label: "<API / Handler>" },
  { token: "<Service / Coordinator>", label: "<Service / Coordinator>" },
];

/**
 * Detects unedited scaffold placeholder tokens (`<API / Handler>`, `<Service / Coordinator>`)
 * in visible Markdown headings/prose while ignoring fenced code blocks and HTML comments.
 */
export function detectSceneContentPlaceholders(markdown: string): string[] {
  const scanned = scanMarkdownDocument(markdown);
  const found = new Set<string>();
  for (const entry of scanned) {
    if (entry.proseLine === null) {
      continue;
    }
    for (const item of SCAFFOLD_PLACEHOLDER_PATTERNS) {
      if (entry.proseLine.includes(item.token)) {
        found.add(item.label);
      }
    }
  }
  return Array.from(found);
}

/**
 * Strips embedded credentials (`username` / `password` / PAT tokens) from Git remote URLs
 * so sanitized URLs are safe to persist in `wiki.config.yaml`, frontmatter, JSON, and logs.
 * Browser-safe (zero `node:*` imports).
 *
 * - For `http://`, `https://`, `ssh://`, `git://` (and `git+...://`) URLs: parses via `new URL(...)`,
 *   clears `username` and `password`, and returns the clean URL string.
 * - For SCP-style SSH URLs (`user@host:path` or `user:secret@host:path`): preserves `user@host:path`
 *   (e.g. `git@github.com:org/repo.git`) while stripping `:secret`!
 */
export function sanitizeGitRemoteUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    return "";
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return "";
  }

  // 1. Standard scheme:// URLs (http://, https://, ssh://, git://, git+https://, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      parsed.username = "";
      parsed.password = "";
      return parsed.toString();
    } catch {
      return trimmed.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)(?:[^@/\s]+@)+/, "$1");
    }
  }

  // 2. SCP-style SSH URLs: [user[:secret]@]host:path (excluding Windows drive paths like E:\... or C:/...)
  if (!/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    const scpWithUser = /^([^@/\s]*)@([a-zA-Z0-9.-]+|\[[^\]]+\]):(.+)$/.exec(trimmed);
    if (scpWithUser) {
      const rawUserInfo = scpWithUser[1] ?? "";
      const host = scpWithUser[2] ?? "";
      const repoPath = scpWithUser[3] ?? "";
      const cleanUser = (rawUserInfo.split(":")[0] ?? "").trim();
      return cleanUser ? `${cleanUser}@${host}:${repoPath}` : `${host}:${repoPath}`;
    }
  }

  return trimmed;
}

function decodeUriPathSafe(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function isDefaultPortForScheme(baseScheme: string, port: string): boolean {
  return (
    (baseScheme === "http" && port === "80") ||
    (baseScheme === "https" && port === "443") ||
    (baseScheme === "ssh" && port === "22") ||
    (baseScheme === "git" && port === "9418")
  );
}

/**
 * Normalizes a Git remote URL or `<org>/<repo>` identifier into a canonical lowercase key
 * so SSH (`git@host:group/sub/repo.git`), HTTPS (`https://host/group/sub/repo.git`), and `ssh://`
 * URLs compare identically (`host/group/sub/repo`), while preserving explicit non-default ports
 * (`host:port/group/sub/repo`) and full multi-segment namespace paths.
 */
export function normalizeGitUrlKey(url: string): string {
  const sanitized = sanitizeGitRemoteUrl(url);
  if (!sanitized) {
    return "";
  }

  // 1. Standard protocol URLs: https://, http://, ssh://, git://, git+https://, git+ssh://
  const schemeMatch = /^(?:git\+)?(https?|ssh|git):\/\//i.exec(sanitized);
  if (schemeMatch?.[1]) {
    const baseScheme = schemeMatch[1].toLowerCase();
    try {
      const parsed = new URL(sanitized);
      const hostname = parsed.hostname.toLowerCase();
      const port = parsed.port;
      const hostPart =
        port && !isDefaultPortForScheme(baseScheme, port) ? `${hostname}:${port}` : hostname;
      const repoPath = toPosixPath(decodeUriPathSafe(parsed.pathname))
        .replace(/^\/+|\/+$/g, "")
        .replace(/\.git$/i, "")
        .toLowerCase();
      return repoPath ? `${hostPart}/${repoPath}` : hostPart;
    } catch {
      const protoFallback =
        /^(?:git\+)?(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::(\d+))?\/(.+)$/i.exec(
          sanitized,
        );
      if (protoFallback?.[1] && protoFallback[3]) {
        const hostname = protoFallback[1].toLowerCase();
        const port = protoFallback[2] ?? "";
        const hostPart =
          port && !isDefaultPortForScheme(baseScheme, port) ? `${hostname}:${port}` : hostname;
        const repoPath = toPosixPath(protoFallback[3])
          .replace(/^\/+|\/+$/g, "")
          .replace(/\.git$/i, "")
          .toLowerCase();
        return repoPath ? `${hostPart}/${repoPath}` : hostPart;
      }
    }
  }

  // 2. Already-normalized `host:port/namespace/repo` key (without `user@`): keep `:port` intact!
  if (!sanitized.includes("@") && /^[a-zA-Z0-9.-]+\.[a-zA-Z0-9-]+:\d+\/.+$/.test(sanitized)) {
    const idx = sanitized.indexOf("/");
    const hostPort = sanitized.slice(0, idx).toLowerCase();
    const repoPath = toPosixPath(sanitized.slice(idx + 1))
      .replace(/^\/+|\/+$/g, "")
      .replace(/\.git$/i, "")
      .toLowerCase();
    return repoPath ? `${hostPort}/${repoPath}` : hostPort;
  }

  // 3. SCP-style SSH URLs: git@host:group/subgroup/repo.git (excluding Windows drive paths like E:\... or C:/...)
  if (!/^[a-zA-Z]:[\\/]/.test(sanitized)) {
    const scpMatch = /^(?:[^@/\s]+@)?([a-zA-Z0-9.-]+\.[a-zA-Z0-9-]+):(.+)$/.exec(sanitized);
    if (scpMatch?.[1] && scpMatch[2]) {
      const host = scpMatch[1].toLowerCase();
      const repoPath = toPosixPath(scpMatch[2])
        .replace(/^\/+|\/+$/g, "")
        .replace(/\.git$/i, "")
        .toLowerCase();
      return repoPath ? `${host}/${repoPath}` : host;
    }
  }

  // 4. Plain `<org>/<repo>` or `<group>/<subgroup>/<repo>` identifier
  return toPosixPath(sanitized)
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
}
