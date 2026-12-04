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
  const rawCore = entry ? restoreCrlf(page, entry.cr) : page;
  const raw = locate(rawCore);
  if (!raw) return;
  const start = raw.charOffset;
  const end = start + raw.length;
  const exactMatch = rawCore.slice(start, end) === quote;
  const location: CitationMatchedLocation = {
    kind: "page",
    page: pageNumber,
    carrier: "pages_detail",
    lineEnding: "lf",
    ...raw,
  };
  if (!entry) return { location, exactMatch };

  const splitsCrlf = (i: number) => rawCore[i - 1] === "\r" && rawCore[i] === "\n";
  if (splitsCrlf(start) || splitsCrlf(end)) return;
  const lfOffset = (i: number) => i - entry.cr.filter((c, j) => c + j < i).length;
  return {
    exactMatch,
    location: {
      ...location,
      ...rawSpan(page, lfOffset(start), lfOffset(end)),
      rawPageCharOffset: entry.leadTrim + start,
      rawPageLength: raw.length,
      rawSourceCharOffset: entry.rawStart + entry.leadTrim + start,
    },
  };
}
