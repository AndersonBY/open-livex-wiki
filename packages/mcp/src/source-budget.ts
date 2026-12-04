import { type SceneDoc, verbatimSourceDoc } from "@open-livex-wiki/core";
import { escapeUntrustedBoundaryTags, truncateAtLineBoundary } from "./content-safety.js";

function countLines(text: string) {
  let lines = 0,
    start = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code !== 10 && code !== 13) continue;
    if (code === 13 && text.charCodeAt(i + 1) === 10) i++;
    lines++;
    start = i + 1;
  }
  return lines + Number(start < text.length);
}

export function renderSourceWithinBudget(
  scene: SceneDoc,
  maxChars: number,
  exampleChainId: string,
  render: (source: string) => string,
  compactRender: (source: string) => string,
) {
  const text = verbatimSourceDoc(scene)!.text;
  const full = render(text);
  if (full.length <= maxChars) return full;
  const total = countLines(text);
  const notice = (n: number) =>
    `[... ${n} middle lines omitted at maxChars=${maxChars} — call read_scene("${scene.id}", { detailName: "source", maxChars: ${full.length} }) for full verbatim text ...]`;
  const reserve = notice(total).length + 1;
  const renderer =
    maxChars - render("").length - reserve < Math.min(512, text.length) ? compactRender : render;
  const budget = maxChars - renderer("").length - reserve;
  if (renderer === compactRender && escapeUntrustedBoundaryTags(text).length <= budget + reserve)
    return renderer(text);
  // Slice only the two budget-sized windows, even if the source has millions of short lines.
  const headLimit = Math.max(0, Math.floor(budget * 0.55));
  const headText = text.slice(0, headLimit);
  let head = 0,
    kept = 0,
    cost = 0;
  for (const eol of headText.matchAll(/\r\n|\n|\r/g)) {
    const end = eol.index + eol[0].length;
    if (end === headLimit && text[end - 1] === "\r" && text[end] === "\n") break;
    const size = escapeUntrustedBoundaryTags(text.slice(head, end)).length;
    if (cost + size > headLimit) break;
    cost += size;
    head = end;
    kept++;
  }
  const low = Math.max(head, text.length - Math.max(0, budget - cost));
  let tail = text.length;
  // Include each complete final line, preserving its original terminator.
  for (let i = text.length - 1; i >= low && i >= 0; ) {
    if (text[i] === "\n") {
      i--;
      if (text[i] === "\r") i--;
    } else if (text[i] === "\r") i--;
    while (i >= low && text[i] !== "\n" && text[i] !== "\r") i--;
    const start = i + 1;
    if (start > 0 && text[start - 1] !== "\n" && text[start - 1] !== "\r") break;
    if (start < head || start >= tail) break;
    const size = escapeUntrustedBoundaryTags(text.slice(start, tail)).length;
    if (cost + size > budget) break;
    cost += size;
    tail = start;
    kept++;
  }
  return truncateAtLineBoundary(
    renderer(text.slice(0, head) + notice(total - kept) + "\n" + text.slice(tail)),
    maxChars,
    exampleChainId,
  );
}
