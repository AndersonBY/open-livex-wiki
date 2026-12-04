import type {
  DetailDoc,
  SceneDoc,
  QuerySceneTableRowsOptions,
  QuerySceneTableRowsResult,
  TableRowMatch,
} from "./types.js";

export const rowsHeader = "# Verbatim Source Rows\n<!-- olw-generated-rows: v1 -->\n\n";

// The same scanner validates streaming ingestion and the offset-only index.
function recordEnd(
  text: string,
  start: number,
  delimiter: number,
  partial: boolean,
  field?: (start: number, end: number, closed: boolean) => void,
) {
  let begin = start,
    quoted = false,
    closed = false;
  for (let i = start; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (quoted) {
      if (c === 34) {
        if (text.charCodeAt(i + 1) === 34) i++;
        else {
          quoted = false;
          closed = true;
        }
      }
    } else if (c === delimiter) {
      field?.(begin, i, closed);
      begin = i + 1;
      closed = false;
    } else if (c === 13 || c === 10 || c === 12) {
      field?.(begin, i, closed);
      return i;
    } else if (c === 34 && i === begin) quoted = true;
    else if (closed || c === 34) throw new Error("Unexpected character in delimited field");
  }
  if (quoted && !partial) throw new Error("Unclosed quoted field in delimited record");
  field?.(begin, text.length, closed);
  return text.length;
}

function nextStart(text: string, end: number) {
  return end + (text.charCodeAt(end) === 13 && text.charCodeAt(end + 1) === 10 ? 2 : 1);
}

export function* delimitedRecords(text: string, delimiter: string, partial = false) {
  for (let start = 0; start < text.length; ) {
    const cells: string[] = [];
    const end = recordEnd(text, start, delimiter.charCodeAt(0), partial, (a, b, closed) => {
      const raw = text.slice(a, b);
      cells.push(
        raw.startsWith('"') ? raw.slice(1, closed ? -1 : undefined).replaceAll('""', '"') : raw,
      );
    });
    yield { start, end, cells, rawLine: text.slice(start, end) };
    start = nextStart(text, end);
  }
}
function decodeRowCells(line: string, delimiter: string) {
  return delimitedRecords(line, delimiter).next().value?.cells ?? [""];
}

export function sceneTableSource(scene: SceneDoc) {
  const detail = scene.details.find((d) => d.name === "rows");
  const framing =
    detail &&
    /^# Verbatim Source Rows\r?\n<!-- olw-generated-rows: v1 -->\r?\n\r?\n/.exec(detail.raw);
  if (!detail || !framing) return;
  const file = scene.frontmatter.sources?.[0]?.path;
  const delimiter = file?.toLowerCase().endsWith(".tsv") ? ("\t" as const) : ("," as const);
  return { file, delimiter, text: detail.raw.slice(framing[0].length), framing: framing[0] };
}

interface TableIndex extends NonNullable<ReturnType<typeof sceneTableSource>> {
  raw: string;
  headerRawLine: string;
  headers: string[];
  rowStarts: Int32Array;
  rowEnds: Int32Array;
  pageStarts?: number[];
  lowerText?: string;
  lowerStarts?: Int32Array;
}
const indexes = new WeakMap<DetailDoc, TableIndex>();
function tableIndex(scene: SceneDoc) {
  const detail = scene.details.find((d) => d.name === "rows");
  if (!detail) return;
  const cached = indexes.get(detail);
  const file = scene.frontmatter.sources?.[0]?.path;
  if (cached && cached.raw === detail.raw && cached.file === file) return cached;
  const source = sceneTableSource(scene);
  if (!source) return;
  const { text, delimiter } = source,
    code = delimiter.charCodeAt(0);
  const headerEnd = recordEnd(text, 0, code, false);
  const headerRawLine = text.slice(0, headerEnd);
  const starts: number[] = [],
    ends: number[] = [];
  for (let start = nextStart(text, headerEnd); start < text.length; ) {
    const end = recordEnd(text, start, code, false);
    starts.push(start);
    ends.push(end);
    start = nextStart(text, end);
  }
  const index: TableIndex = {
    ...source,
    raw: detail.raw,
    headerRawLine,
    headers: text.length ? decodeRowCells(headerRawLine, delimiter) : [],
    rowStarts: Int32Array.from(starts),
    rowEnds: Int32Array.from(ends),
  };
  indexes.set(detail, index);
  return index;
}
function rowAt(starts: Int32Array, offset: number) {
  let lo = 0,
    hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid]! <= offset) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function* candidateRows(index: TableIndex, needle: string, lo: number, hi: number, fold: boolean) {
  if (lo > hi) return;
  const { text, rowStarts, rowEnds } = index;
  let haystack = text,
    starts = rowStarts;
  if (fold) {
    haystack = index.lowerText ??= text.toLowerCase();
    // Unicode case folding can increase UTF-16 length (e.g. dotted capital I).
    if (haystack.length !== text.length) {
      if (!index.lowerStarts) {
        let offset = 0,
          last = 0;
        index.lowerStarts = rowStarts.map((start) => {
          offset += text.slice(last, start).toLowerCase().length;
          last = start;
          return offset;
        });
      }
      starts = index.lowerStarts;
    }
  }
  const stop = starts[hi + 1] ?? haystack.length;
  const matchEnd = starts === rowStarts ? rowEnds[hi]! : stop;
  let position = starts[lo]!;
  while (position < stop) {
    const hit = haystack.indexOf(needle, position);
    if (hit < 0 || hit >= stop || hit + needle.length > matchEnd) break;
    const row = rowAt(starts, hit);
    yield row;
    position = starts[row + 1] ?? stop;
  }
}

// Index construction has already validated the quote and delimiter boundaries.
function extractColumnCell(
  text: string,
  rowStart: number,
  rowEnd: number,
  delimiterCode: number,
  colIndex: number,
): string {
  let start = rowStart;
  for (let col = 0; start < rowEnd; col++) {
    let end = start;
    if (text.charCodeAt(start) === 34) {
      end++;
      while (end < rowEnd) {
        if (text.charCodeAt(end++) !== 34) continue;
        if (text.charCodeAt(end) !== 34) break;
        end++;
      }
      if (col === colIndex) return text.slice(start + 1, end - 1).replaceAll('""', '"');
    } else {
      while (end < rowEnd && text.charCodeAt(end) !== delimiterCode) end++;
      if (col === colIndex) return text.slice(start, end);
    }
    start = end + 1;
  }
  return "";
}

function columnIndex(headers: string[], column: string | number) {
  if (typeof column === "string") {
    const name = column.trim().toLowerCase();
    const found = headers.findIndex((h) => h.trim().toLowerCase() === name);
    if (found >= 0) return found;
    if (!/^\d+$/.test(name)) return -1;
    column = Number(name);
  }
  return Number.isInteger(column) && column >= 1 && column <= headers.length ? column - 1 : -1;
}

export function querySceneTableRows(
  scene: SceneDoc,
  options: QuerySceneTableRowsOptions = {},
): QuerySceneTableRowsResult | undefined {
  const index = tableIndex(scene);
  if (!index) return;
  const { file, delimiter, headers, text, rowStarts, rowEnds } = index,
    totalRows = rowStarts.length;
  const matches: TableRowMatch[] = [];
  const result = {
    sceneId: scene.id,
    file,
    delimiter,
    headers: [...headers],
    totalRows,
    matchedCount: 0,
    truncated: false,
    matches,
  };
  const col = options.column === undefined ? undefined : columnIndex(headers, options.column);
  if (col === -1) return { ...result, unknownColumn: String(options.column) };
  const lo = Math.max(1, Math.ceil(options.rowRange?.[0] ?? 1)),
    hi = Math.min(totalRows, Math.floor(options.rowRange?.[1] ?? totalRows));
  const limit = Math.max(1, Math.min(1000, Math.trunc(options.limit ?? 50))),
    context = Math.max(0, Math.trunc(options.contextRows ?? 0));
  const raw = (r: number) => text.slice(rowStarts[r - 1], rowEnds[r - 1]);
  let last = 0;
  function include(first: number, end: number) {
    first = Math.max(last + 1, 1, first);
    end = Math.min(totalRows, end);
    if (first > end) return;
    result.matchedCount += end - first + 1;
    for (let r = first; r <= end && matches.length < limit; r++) {
      const rawLine = raw(r);
      matches.push({ rowNumber: r, rawLine, cells: decodeRowCells(rawLine, delimiter) });
    }
    last = end;
  }
  const tokens = options.query?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  if (lo <= hi) {
    if (!tokens.length && col === undefined) include(lo - context, hi + context);
    else {
      // Escaped quotes in a CSV field are doubled in the raw search window.
      const longest = tokens.reduce((a, b) => (a.length >= b.length ? a : b), "");
      const needle = col === undefined ? longest : longest.replaceAll('"', '""');
      const inspect = (r: number) => {
        const value =
          col === undefined
            ? raw(r)
            : extractColumnCell(
                text,
                rowStarts[r - 1]!,
                rowEnds[r - 1]!,
                delimiter.charCodeAt(0),
                col,
              );
        const lower = value.toLowerCase();
        if (tokens.length ? tokens.every((t) => lower.includes(t)) : value.trim())
          include(r - context, r + context);
      };
      if (needle)
        for (const i of candidateRows(index, needle, lo - 1, hi - 1, true)) inspect(i + 1);
      else for (let r = lo; r <= hi; r++) inspect(r);
    }
  }
  result.truncated = result.matchedCount > limit;
  return result;
}

// A delimited quote identifies an entire record, including its final cell.
export function findExactTableRecord(scene: SceneDoc, quote: string, page?: number) {
  const index = tableIndex(scene);
  if (!index) return;
  const canonical = quote.replaceAll("\r\n", "\n");
  const same = (s: string) => s.replaceAll("\r\n", "\n") === canonical;
  let first = 0,
    end = index.text.length;
  if (page !== undefined) {
    if (!index.pageStarts) {
      index.pageStarts = [0];
      for (let pos = index.text.indexOf("\f"); pos >= 0; pos = index.text.indexOf("\f", pos + 1))
        index.pageStarts.push(pos + 1);
    }
    const offset = index.pageStarts[page - 1];
    if (offset === undefined) return;
    first = offset;
    end = (index.pageStarts[page] ?? index.text.length + 1) - 1;
  }
  if (first === 0 && index.headerRawLine.length <= end && same(index.headerRawLine))
    return { rowNumber: 0, rawLine: index.headerRawLine };
  // Bound the search key. A long record ending in repeated padding is a poor substring needle.
  const line = canonical.split("\n").reduce((a, b) => (a.length >= b.length ? a : b));
  const needle = line.slice(0, 32);
  for (const i of candidateRows(
    index,
    needle,
    Math.max(0, rowAt(index.rowStarts, first)),
    rowAt(index.rowStarts, end),
    false,
  )) {
    const rawLine = index.text.slice(index.rowStarts[i], index.rowEnds[i]);
    if (index.rowStarts[i]! >= first && index.rowEnds[i]! <= end && same(rawLine))
      return { rowNumber: i + 1, rawLine };
  }
}

export function tableRecordAt(scene: SceneDoc, offset: number) {
  const index = tableIndex(scene);
  if (!index) return;
  const i = rowAt(index.rowStarts, offset);
  return i < 0
    ? { rowNumber: 0, start: 0, rawLine: index.headerRawLine }
    : {
        rowNumber: i + 1,
        start: index.rowStarts[i]!,
        rawLine: index.text.slice(index.rowStarts[i], index.rowEnds[i]),
      };
}
