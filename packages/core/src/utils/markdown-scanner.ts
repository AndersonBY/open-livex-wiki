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

export interface ScannedMarkdownLine {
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
export function scanMarkdownDocument(markdown: string): ScannedMarkdownLine[] {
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
