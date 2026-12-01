import type { ReactNode } from "react";

export interface MarkdownViewerProps {
  markdown: string;
}

interface KeyedText {
  id: string;
  text: string;
}

interface KeyedRow {
  id: string;
  cells: KeyedText[];
}

type BlockToken =
  | { id: string; kind: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { id: string; kind: "code"; lang: string; content: string }
  | { id: string; kind: "table"; headers: KeyedText[]; rows: KeyedRow[] }
  | { id: string; kind: "blockquote"; lines: KeyedText[] }
  | { id: string; kind: "ul"; items: KeyedText[] }
  | { id: string; kind: "ol"; items: KeyedText[] }
  | { id: string; kind: "hr" }
  | { id: string; kind: "paragraph"; text: string };

function parseTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) {
    return false;
  }
  const cells = parseTableCells(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function toKeyedList(prefix: string, items: string[]): KeyedText[] {
  return items.map((text, idx) => ({ id: `${prefix}-${idx}`, text }));
}

function tokenizeMarkdown(markdown: string): BlockToken[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const tokens: BlockToken[] = [];
  let i = 0;
  let seq = 0;

  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    seq += 1;
    const blockId = `blk-${seq}`;

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) {
        i += 1;
      }
      tokens.push({ id: blockId, kind: "code", lang, content: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      tokens.push({ id: blockId, kind: "hr" });
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1]!.length) as 1 | 2 | 3 | 4;
      tokens.push({ id: blockId, kind: "heading", level, text: headingMatch[2]!.trim() });
      i += 1;
      continue;
    }

    // Table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? "")) {
      const headers = toKeyedList(`${blockId}-th`, parseTableCells(trimmed));
      const rows: KeyedRow[] = [];
      i += 2;
      let rSeq = 0;
      while (i < lines.length) {
        const rowLine = (lines[i] ?? "").trim();
        if (!rowLine.includes("|")) {
          break;
        }
        const rowId = `${blockId}-tr-${rSeq}`;
        rows.push({
          id: rowId,
          cells: toKeyedList(`${rowId}-td`, parseTableCells(rowLine)),
        });
        rSeq += 1;
        i += 1;
      }
      tokens.push({ id: blockId, kind: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      tokens.push({
        id: blockId,
        kind: "blockquote",
        lines: toKeyedList(`${blockId}-bq`, quoteLines),
      });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^[-*+]\s+/, ""));
        i += 1;
      }
      tokens.push({ id: blockId, kind: "ul", items: toKeyedList(`${blockId}-ul`, items) });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      tokens.push({ id: blockId, kind: "ol", items: toKeyedList(`${blockId}-ol`, items) });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = (lines[i] ?? "").trim();
      if (
        !next ||
        next.startsWith("```") ||
        next.startsWith("#") ||
        next.startsWith(">") ||
        /^[-*+]\s+/.test(next) ||
        /^\d+\.\s+/.test(next) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(next)
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    tokens.push({ id: blockId, kind: "paragraph", text: paraLines.join(" ") });
  }

  return tokens;
}

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match = pattern.exec(text);
  let keyIdx = 0;

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    keyIdx += 1;

    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={`c-${keyIdx}`}
          className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11.5px] text-indigo-700"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={`b-${keyIdx}`} className="font-semibold text-slate-900">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const label = linkMatch[1]!;
        const href = linkMatch[2]!.trim();
        const isSafeExternal = /^https?:\/\//i.test(href);
        if (isSafeExternal) {
          nodes.push(
            <a
              key={`a-${keyIdx}`}
              href={href}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-indigo-600 underline decoration-indigo-300 underline-offset-2 hover:text-indigo-700"
            >
              {label}
            </a>,
          );
        } else {
          nodes.push(
            <span
              key={`a-${keyIdx}`}
              title={href}
              className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[11.5px] text-indigo-700"
            >
              {label}
            </span>,
          );
        }
      } else {
        nodes.push(token);
      }
    }

    lastIndex = match.index + token.length;
    match = pattern.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function renderBlock(token: BlockToken): ReactNode {
  switch (token.kind) {
    case "heading": {
      const isPendingHeading =
        token.text.includes("待确认项") ||
        token.text.toLowerCase().includes("pending confirmations");
      if (token.level === 1) {
        return (
          <h1 key={token.id} className="pt-1 text-base font-bold text-slate-900">
            {renderInline(token.text)}
          </h1>
        );
      }
      if (token.level === 2) {
        return (
          <h2
            key={token.id}
            className={`flex items-center gap-2 border-b pb-1 pt-2 text-[13.5px] font-bold ${
              isPendingHeading
                ? "border-amber-200 text-amber-900"
                : "border-slate-100 text-slate-900"
            }`}
          >
            <span>{renderInline(token.text)}</span>
            {isPendingHeading && (
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                未核实隔离区
              </span>
            )}
          </h2>
        );
      }
      return (
        <h3 key={token.id} className="pt-1 text-xs font-semibold text-slate-800">
          {renderInline(token.text)}
        </h3>
      );
    }

    case "code":
      return (
        <div
          key={token.id}
          className="overflow-hidden rounded-lg border border-slate-200 bg-slate-900 text-slate-100"
        >
          {token.lang && (
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/70 px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">
              <span>{token.lang === "mermaid" ? "mermaid · 链路拓扑定义" : token.lang}</span>
            </div>
          )}
          <pre className="overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed">
            <code>{token.content}</code>
          </pre>
        </div>
      );

    case "table":
      return (
        <div key={token.id} className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-slate-50 text-slate-700">
              <tr>
                {token.headers.map((header) => (
                  <th
                    key={header.id}
                    className="border-b border-slate-200 px-2.5 py-1.5 font-semibold"
                  >
                    {renderInline(header.text)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {token.rows.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50/70">
                  {row.cells.map((cell) => (
                    <td key={cell.id} className="px-2.5 py-1.5 text-slate-600">
                      {renderInline(cell.text)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

    case "blockquote":
      return (
        <blockquote
          key={token.id}
          className="rounded-r-md border-l-2 border-indigo-400 bg-indigo-50/50 px-3 py-2 text-xs text-slate-700"
        >
          {token.lines.map((line) => (
            <p key={line.id}>{renderInline(line.text)}</p>
          ))}
        </blockquote>
      );

    case "ul":
      return (
        <ul key={token.id} className="list-disc space-y-1 pl-5 text-[12.5px] text-slate-700">
          {token.items.map((item) => (
            <li key={item.id}>{renderInline(item.text)}</li>
          ))}
        </ul>
      );

    case "ol":
      return (
        <ol key={token.id} className="list-decimal space-y-1 pl-5 text-[12.5px] text-slate-700">
          {token.items.map((item) => (
            <li key={item.id}>{renderInline(item.text)}</li>
          ))}
        </ol>
      );

    case "hr":
      return <hr key={token.id} className="border-slate-200" />;

    case "paragraph":
      return <p key={token.id}>{renderInline(token.text)}</p>;
  }
}

export function MarkdownViewer({ markdown }: MarkdownViewerProps) {
  const tokens = tokenizeMarkdown(markdown);

  if (tokens.length === 0) {
    return <p className="text-xs italic text-slate-400">暂无正文内容</p>;
  }

  return (
    <div className="space-y-3 text-[13px] leading-relaxed text-slate-700 select-text">
      {tokens.map((token) => renderBlock(token))}
    </div>
  );
}
