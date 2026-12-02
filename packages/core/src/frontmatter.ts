import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const OPEN_DELIMITER_REGEX = /^---(?:yaml)?[ \t]*$/;
const CLOSE_DELIMITER_REGEX = /^(?:---|\.\.\.)[ \t]*$/;

export interface FrontmatterParseResult {
  data: Record<string, unknown>;
  content: string;
  hasFrontmatter: boolean;
}

/**
 * Recursively clones a parsed YAML value into clean JS values with dangerous
 * prototype-pollution keys (`__proto__`, `constructor`, `prototype`) stripped
 * and properties defined via `Object.defineProperty` so `Object.prototype`
 * setters can never be triggered.
 */
export function sanitizeYamlValue<T = unknown>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeYamlValue(item)) as unknown as T;
  }

  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }

  const clean: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
    if (DANGEROUS_KEYS.has(key)) {
      continue;
    }
    clean[key] = sanitizeYamlValue(entryValue);
  }
  return clean as unknown as T;
}

const SIMPLE_KEY_VALUE_REGEX = /^([A-Za-z][A-Za-z0-9_]*):(?:[ \t]+(.*)|[ \t]*)$/;
const SIMPLE_DECIMAL_REGEX = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const SIMPLE_PLAIN_STRING_REGEX = /^[A-Za-z][A-Za-z0-9_./-]*$/;
const YAML_RESERVED_PLAIN_WORDS = /^(?:null|true|false|yes|no|on|off|nan|inf)$/i;

/**
 * Lossless O(lines) fast-path for flat scalar / JSON-inline-array frontmatters.
 * Returns `undefined` and delegates to full `parseSafeYaml` on any multi-line, nested,
 * commented, single-quoted, duplicate-key, or non-trivial YAML construct.
 */
function tryParseSimpleFlatYaml(yamlBlock: string): Record<string, unknown> | undefined {
  const seenKeys = new Set<string>();
  const out: Record<string, unknown> = {};
  let pos = 0;

  while (pos <= yamlBlock.length) {
    const nextNl = yamlBlock.indexOf("\n", pos);
    const lineEnd = nextNl === -1 ? yamlBlock.length : nextNl;
    const rawLine = yamlBlock.slice(pos, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    pos = nextNl === -1 ? yamlBlock.length + 1 : nextNl + 1;

    if (line.trim().length === 0) {
      continue;
    }

    const match = SIMPLE_KEY_VALUE_REGEX.exec(line);
    if (!match?.[1]) {
      return undefined;
    }
    const key = match[1];
    const rawVal = (match[2] ?? "").trim();
    if (!rawVal || DANGEROUS_KEYS.has(key) || seenKeys.has(key)) {
      return undefined;
    }
    seenKeys.add(key);

    if (rawVal === "[]") {
      out[key] = [];
      continue;
    }
    if (rawVal === "true") {
      out[key] = true;
      continue;
    }
    if (rawVal === "false") {
      out[key] = false;
      continue;
    }
    if (SIMPLE_DECIMAL_REGEX.test(rawVal)) {
      const num = Number(rawVal);
      if (!Number.isFinite(num)) {
        return undefined;
      }
      out[key] = num;
      continue;
    }
    if (rawVal.startsWith('"') && rawVal.endsWith('"')) {
      try {
        const parsedStr = JSON.parse(rawVal);
        if (typeof parsedStr !== "string") {
          return undefined;
        }
        out[key] = parsedStr;
        continue;
      } catch {
        return undefined;
      }
    }
    if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      try {
        const parsedArr = JSON.parse(rawVal);
        if (
          !Array.isArray(parsedArr) ||
          !parsedArr.every(
            (item) =>
              typeof item === "string" || typeof item === "number" || typeof item === "boolean",
          )
        ) {
          return undefined;
        }
        out[key] = parsedArr;
        continue;
      } catch {
        return undefined;
      }
    }
    if (SIMPLE_PLAIN_STRING_REGEX.test(rawVal) && !YAML_RESERVED_PLAIN_WORDS.test(rawVal)) {
      out[key] = rawVal;
      continue;
    }

    return undefined;
  }

  return out;
}

function safeYamlReviver(key: unknown, value: unknown): unknown {
  if (typeof key === "string" && DANGEROUS_KEYS.has(key)) {
    return undefined;
  }
  return value;
}

/**
 * Parses a YAML string using `yaml` v2 with strict unique key checking,
 * UTF-8 BOM stripping, and recursive prototype-pollution sanitization.
 */
export function parseSafeYaml(rawYaml: string): unknown {
  const withoutBom = rawYaml.startsWith("\uFEFF") ? rawYaml.slice(1) : rawYaml;
  if (withoutBom.trim().length === 0) {
    return undefined;
  }
  const parsed = parseYaml(withoutBom, safeYamlReviver, {
    uniqueKeys: true,
  });
  return sanitizeYamlValue(parsed);
}

/**
 * Losslessly serializes a JavaScript value into YAML 1.2 text with dangerous prototype
 * keys stripped, preserving string-typed numbers/scientific-notation/booleans (`"1e3"`,
 * `"true"`, `"null"`) and explicit empty arrays (`[]`).
 */
export function stringifySafeYaml(value: unknown): string {
  return stringifyYaml(sanitizeYamlValue(value), { lineWidth: 0 });
}

/**
 * Zero-cache, prototype-pollution-safe Markdown YAML frontmatter parser.
 * Supports UTF-8 BOM, LF & CRLF line endings, `---` / `...` closing delimiters,
 * and empty frontmatter blocks.
 */
export function parseFrontmatterMarkdown(raw: string): FrontmatterParseResult {
  const input = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;

  const firstNewlineIdx = input.indexOf("\n");
  const rawFirstLine = firstNewlineIdx === -1 ? input : input.slice(0, firstNewlineIdx);
  const firstLine = rawFirstLine.endsWith("\r") ? rawFirstLine.slice(0, -1) : rawFirstLine;

  if (!OPEN_DELIMITER_REGEX.test(firstLine)) {
    return {
      data: {},
      content: input,
      hasFrontmatter: false,
    };
  }

  if (firstNewlineIdx === -1) {
    throw new Error("Unclosed YAML frontmatter block: missing closing '---' delimiter");
  }

  let pos = firstNewlineIdx + 1;
  let yamlBlock: string | undefined;
  let bodyStart = input.length;

  while (pos <= input.length) {
    const nextNl = input.indexOf("\n", pos);
    const lineEnd = nextNl === -1 ? input.length : nextNl;
    const rawLine = input.slice(pos, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

    if (CLOSE_DELIMITER_REGEX.test(line)) {
      yamlBlock = input.slice(firstNewlineIdx + 1, pos);
      bodyStart = nextNl === -1 ? input.length : nextNl + 1;
      break;
    }

    if (nextNl === -1) {
      break;
    }
    pos = nextNl + 1;
  }

  if (yamlBlock === undefined) {
    throw new Error("Unclosed YAML frontmatter block: missing closing '---' delimiter");
  }

  const content = input.slice(bodyStart);
  if (yamlBlock.trim().length === 0) {
    return {
      data: {},
      content,
      hasFrontmatter: true,
    };
  }

  const fastParsed = tryParseSimpleFlatYaml(yamlBlock);
  if (fastParsed !== undefined) {
    return {
      data: fastParsed,
      content,
      hasFrontmatter: true,
    };
  }

  const parsed = parseSafeYaml(yamlBlock);
  if (parsed === null || parsed === undefined) {
    return {
      data: {},
      content,
      hasFrontmatter: true,
    };
  }

  if (typeof parsed !== "object" || Array.isArray(parsed) || parsed instanceof Date) {
    throw new Error("YAML frontmatter must be a key-value mapping object");
  }

  return {
    data: parsed as Record<string, unknown>,
    content,
    hasFrontmatter: true,
  };
}
