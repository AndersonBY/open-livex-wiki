import { extractDesignatorTokens, normalizeDesignatorToken } from "../discover/designators.js";
import { isPureCjk, tokenizeDiscoveryQuery } from "../discover/tokenizer.js";
import type { EvidenceHandleItem, LoadedWiki, SceneDiscoveryItem, SceneDoc } from "../types.js";

function identitySignature(doc: SceneDoc, tokens: Set<string>) {
  const fields = [
    doc.sceneId,
    doc.frontmatter.title,
    ...doc.frontmatter.aliases,
    ...(doc.frontmatter.sources ?? []).map((s) => s.path ?? ""),
    ...doc.frontmatter.repositories.map((r) => r.repo),
  ];
  const words = new Set<string>();
  const identity = fields.map((field) => field.replace(/\.(?:docx|pdf|md|csv|tsv|txt)\b/gi, ""));
  for (const field of identity) {
    for (const word of field.toLowerCase().match(/[a-z0-9]+/g) ?? []) words.add(word);
    for (const token of extractDesignatorTokens(field)) words.add(token);
    const normalized = normalizeDesignatorToken(field);
    if (normalized) words.add(normalized);
  }
  const surface = identity.join("\n").toLowerCase();
  return [...tokens]
    .filter((t) => (isPureCjk(t) ? surface.includes(t) : words.has(t)))
    .sort()
    .join("|");
}

export function ambiguousVisualCandidates(
  wiki: LoadedWiki,
  queryTexts: readonly string[],
  scenes: SceneDiscoveryItem[],
  handles: EvidenceHandleItem[],
  covering: Iterable<SceneDoc[]>,
) {
  const visualIds = new Set(
    handles.filter((h) => h.kind === "figure" || h.mediaPath).map((h) => h.sceneId),
  );
  const candidates = scenes.filter((s) => visualIds.has(s.id));
  const best = candidates[0]?.score;
  if (!best || best <= 0 || (candidates[1]?.score ?? 0) < best * 0.92) return;
  const tied = candidates.filter((s) => (s.score ?? 0) >= best * 0.92);
  const ids = tied.map((s) => s.id);
  const coveringGroups = [...covering];
  for (const owners of coveringGroups)
    if (owners.length === 1 && ids.includes(owners[0]!.id)) return;
  const tokens = new Set<string>();
  for (const text of queryTexts) {
    for (const g of tokenizeDiscoveryQuery(text).groups) {
      for (const token of [g.primary, ...(g.subTokens ?? []), ...(g.designators ?? [])]) {
        for (const word of token.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []) tokens.add(word);
        const designator = normalizeDesignatorToken(token);
        if (designator) tokens.add(designator);
      }
      for (const token of [g.primary, g.rawToken, ...g.threeGrams, ...g.twoGrams])
        if (token && isPureCjk(token)) tokens.add(token);
    }
  }
  const tiedDocs = ids.map((id) => wiki.scenes.get(id)!);
  const [top, ...rest] = tiedDocs.map((doc) => identitySignature(doc, tokens));
  if (top) {
    const topTitle = tiedDocs[0]!.frontmatter.title.trim().toLowerCase();
    const titleParts = [
      ...(topTitle.match(/[a-z0-9]{2,}/g) ?? []),
      ...(topTitle.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) ?? []),
    ];
    const fullTitleMatched =
      coveringGroups.length > 0 &&
      titleParts.length > 0 &&
      titleParts.every((part) =>
        isPureCjk(part)
          ? [...tokens].some((t) => isPureCjk(t) && part.includes(t))
          : tokens.has(part),
      );
    const resolved = rest.every(
      (sig, idx) =>
        sig !== top ||
        (fullTitleMatched &&
          tiedDocs[idx + 1]!.frontmatter.title.trim().toLowerCase() === topTitle),
    );
    if (resolved) return;
  }
  return ids;
}
