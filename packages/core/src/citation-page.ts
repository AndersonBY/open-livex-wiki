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

export function rawPageText(page: string, entry?: SourcePageRawMapEntry) {
  return entry ? (entry.lead ?? "") + restoreCrlf(page, entry.cr) + (entry.trail ?? "") : page;
}

export function matchCitationPage(
  page: string,
  pageNumber: number,
  entry: SourcePageRawMapEntry | undefined,
  quote: string,
  locate: (text: string) => ReturnType<typeof findQuoteSpan>,
) {
  const lead = entry?.lead ?? "";
  const fullRaw = rawPageText(page, entry);
  const raw = locate(fullRaw);
  if (!raw) return;
  const start = raw.charOffset;
  const end = start + raw.length;
  const splitsCrlf = (i: number) => fullRaw[i - 1] === "\r" && fullRaw[i] === "\n";
  if (entry && (splitsCrlf(start) || splitsCrlf(end))) return;
  const exactMatch = fullRaw.slice(start, end) === quote;
  const location: CitationMatchedLocation = {
    kind: "page",
    page: pageNumber,
    carrier: "pages_detail",
    lineEnding: "lf",
    ...raw,
  };
  if (!entry) return { location, exactMatch };

  const baseLeadOffset = entry.lead === undefined ? entry.leadTrim : 0;
  const lfOffset = (i: number) => {
    const coreIdx = Math.max(0, Math.min(page.length + entry.cr.length, i - lead.length));
    return coreIdx - entry.cr.filter((c, j) => c + j < coreIdx).length;
  };
  return {
    exactMatch,
    location: {
      ...location,
      ...rawSpan(page, lfOffset(start), lfOffset(end)),
      rawPageCharOffset: baseLeadOffset + start,
      rawPageLength: end - start,
      rawSourceCharOffset: entry.rawStart + baseLeadOffset + start,
    },
  };
}
