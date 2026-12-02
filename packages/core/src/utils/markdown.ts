import type { ChainSummary } from "../types.js";
import {
  type MarkdownHeading,
  type ScannedMarkdownLine,
  scanMarkdownDocument,
} from "./markdown-scanner.js";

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
