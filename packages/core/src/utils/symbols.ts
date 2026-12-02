import { escapeRegExp } from "./regexp.js";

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
