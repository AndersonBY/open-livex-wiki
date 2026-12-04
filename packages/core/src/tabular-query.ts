import type {
  SceneDoc,
  QuerySceneTableRowsOptions,
  QuerySceneTableRowsResult,
  TableRowMatch,
} from "./types.js";

export const rowsHeader = "# Verbatim Source Rows\n<!-- olw-generated-rows: v1 -->\n\n";

export function* delimitedRecords(text: string, delimiter: string, partial = false) {
  let cells: string[] = [],
    start = 0,
    fieldStart = 0,
    quoted = false,
    closed = false;
  function field(end: number) {
    if (text[fieldStart] !== '"') return text.slice(fieldStart, end);
    return text.slice(fieldStart + 1, closed ? end - 1 : end).replaceAll('""', '"');
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') i++;
        else {
          quoted = false;
          closed = true;
        }
      }
      continue;
    }
    if (c === delimiter) {
      cells.push(field(i));
      fieldStart = i + 1;
      closed = false;
    } else if (c === "\r" || c === "\n" || c === "\f") {
      cells.push(field(i));
      yield { start, end: i, cells, rawLine: text.slice(start, i) };
      if (c === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
      fieldStart = start;
      cells = [];
      closed = false;
    } else if (c === '"' && i === fieldStart) quoted = true;
    else if (closed || c === '"') throw new Error("Unexpected character in delimited field");
  }
  if (quoted && !partial) throw new Error("Unclosed quoted field in delimited record");
  if (start < text.length) {
    cells.push(field(text.length));
    yield { start, end: text.length, cells, rawLine: text.slice(start) };
  }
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

export function querySceneTableRows(
  scene: SceneDoc,
  options: QuerySceneTableRowsOptions = {},
): QuerySceneTableRowsResult | undefined {
  const table = sceneTableSource(scene);
  if (!table) return;
  const { text, file, delimiter } = table;
  const records = delimitedRecords(text, delimiter);
  const header = records.next();
  const headers = header.done ? [] : header.value.cells;
  const limit = Math.max(1, Math.min(1000, Math.trunc(options.limit ?? 50)));
  const context = Math.max(0, Math.trunc(options.contextRows ?? 0));
  const [start, end] = options.rowRange ?? [1, Infinity];
  const q = options.query?.trim().toLowerCase(),
    tokens = q?.split(/\s+/) ?? [];
  const matches: TableRowMatch[] = [];
  let totalRows = 0,
    matchedCount = 0;
  // Merge overlapping context ranges as hits arrive. Only the first limit records need retaining.
  const ranges: [number, number][] = [];
  for (const { rawLine, cells } of records) {
    totalRows++;
    if (totalRows < start || totalRows > end) continue;
    if (q) {
      const line = rawLine.toLowerCase();
      if (!line.includes(q) && !tokens.every((t) => line.includes(t))) continue;
    }
    if (!context) {
      matchedCount++;
      if (matches.length < limit) matches.push({ rowNumber: totalRows, rawLine, cells });
    } else {
      const lo = Math.max(1, totalRows - context),
        hi = totalRows + context,
        prev = ranges.at(-1);
      if (prev && prev[1] + 1 >= lo) prev[1] = hi;
      else ranges.push([lo, hi]);
    }
  }
  if (ranges.length) {
    matchedCount = ranges.reduce((sum, [lo, hi]) => sum + Math.min(totalRows, hi) - lo + 1, 0);
    let rowNumber = -1,
      index = 0;
    for (const { cells, rawLine } of delimitedRecords(text, delimiter)) {
      rowNumber++;
      if (rowNumber > ranges[index][1] && ++index === ranges.length) break;
      if (rowNumber >= ranges[index][0]) matches.push({ rowNumber, cells, rawLine });
      if (matches.length === limit) break;
    }
  }
  return {
    sceneId: scene.id,
    file,
    delimiter,
    headers,
    totalRows,
    matchedCount,
    truncated: matchedCount > limit,
    matches,
  };
}
