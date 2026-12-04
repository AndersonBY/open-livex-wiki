import { type findQuoteSpan, rawSpan } from "./citation-provenance.js";
import type { CitationMatchedLocation, SourcePageRawMapEntry } from "./types.js";

function restoreCrlf(page: string, cr: number[]) {
  const parts: string[] = [];
  let start = 0;
  for (const index of cr) {
    parts.push(page.slice(start, index), "\r");
    start = index;
  }
  return parts.join("") + page.slice(start);
}

export function matchCitationPage(
  page: string,
  pageNumber: number,
  entry: SourcePageRawMapEntry | undefined,
  quote: string,
  locate: (text: string) => ReturnType<typeof findQuoteSpan>,
) {
  let span = locate(page);
  let rawCore: string | undefined;
  if (!span && entry && quote.includes("\r\n")) {
    rawCore = restoreCrlf(page, entry.cr);
    const raw = locate(rawCore);
    if (!raw) return;
    const start = raw.charOffset,
      end = start + raw.length;
    const splitsCrlf = (i: number) => rawCore![i - 1] === "\r" && rawCore![i] === "\n";
    if (splitsCrlf(start) || splitsCrlf(end)) return;
    const lfOffset = (i: number) => i - entry.cr.filter((c, j) => c + j < i).length;
    span = rawSpan(page, lfOffset(start), lfOffset(end));
  }
  if (!span) return;
  const start = span.charOffset,
    end = start + span.length;
  const location: CitationMatchedLocation = {
    kind: "page",
    page: pageNumber,
    carrier: "pages_detail",
    lineEnding: "lf",
    ...span,
  };
  let exactMatch = page.slice(start, end) === quote;
  if (entry) {
    const rawOffset = (i: number) => i + entry.cr.filter((c) => c < i).length;
    const rawStart = rawOffset(start),
      rawEnd = rawOffset(end);
    location.rawPageCharOffset = entry.leadTrim + rawStart;
    location.rawPageLength = rawEnd - rawStart;
    location.rawSourceCharOffset = entry.rawStart + location.rawPageCharOffset;
    if (!exactMatch && quote.includes("\r\n")) {
      rawCore ??= restoreCrlf(page, entry.cr);
      exactMatch = rawCore.slice(rawStart, rawEnd) === quote;
    }
  }
  return { location, exactMatch };
}
