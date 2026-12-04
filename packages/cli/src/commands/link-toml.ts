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

export function extractTomlLineHeader(
  line: string,
): { kind: "table" | "array"; inner: string } | null {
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

export function isOlwTomlSection(rawHeaderContent: string): boolean {
  const segments = parseTomlKeySegments(rawHeaderContent);
  return (
    segments !== null &&
    segments.length >= 2 &&
    segments[0] === "mcp_servers" &&
    segments[1] === "open-livex-wiki"
  );
}

export function countUnescapedTripleQuotes(line: string, delimiter: '"""' | "'''"): number {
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
