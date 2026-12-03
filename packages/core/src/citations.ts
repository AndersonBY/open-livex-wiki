import { indexAnchorHandles } from "./coverage/anchor-handles.js";
import type {
  CitationVerificationItem,
  EvidenceCitationInput,
  LoadedWiki,
  SceneDoc,
  VerifyEvidenceCitationsOptions,
  VerifyEvidenceCitationsResult,
} from "./types.js";

const pageId = /^p-0*(\d+)$/i;
const pageRef = /(?<![\w/-])([a-zA-Z][\w-]*):(\d+)(?![\w/-])/;
function singlePage(scene: SceneDoc) {
  const page = pageId.exec(scene.sceneId)?.[1];
  return page === undefined ? undefined : `${scene.domainId}:${Number(page)}`;
}

export function verifyEvidenceCitations(
  wikiOrScenes: LoadedWiki | Iterable<SceneDoc>,
  citations: ReadonlyArray<EvidenceCitationInput>,
  options: VerifyEvidenceCitationsOptions = {},
): VerifyEvidenceCitationsResult {
  const wiki = "scenes" in wikiOrScenes ? wikiOrScenes : undefined;
  const scenes =
    "scenes" in wikiOrScenes
      ? wikiOrScenes.scenes
      : new Map([...wikiOrScenes].map((s) => [s.id, s]));
  const { owners } = indexAnchorHandles(wiki ?? scenes.values());
  const delivered = new Map(options.evidenceHandles?.map((h) => [h.handle, h.sceneId]));
  const pages = new Map<string, Set<string>>();
  for (const scene of scenes.values()) {
    for (const a of scene.frontmatter.anchors ?? []) {
      if (!a.pageRange || a.pageRange[0] !== a.pageRange[1]) continue;
      const key = `${scene.domainId}:${a.pageRange[0]}`;
      const ids = pages.get(key) ?? new Set<string>();
      ids.add(scene.id);
      pages.set(key, ids);
    }
  }
  const canonicalPages = new Map<string, Set<string>>();
  for (const scene of scenes.values()) {
    const key = singlePage(scene);
    if (!key) continue;
    const ids = canonicalPages.get(key) ?? new Set<string>();
    ids.add(scene.id);
    canonicalPages.set(key, ids);
  }
  function resolvePage(raw: string) {
    const match = pageRef.exec(raw.replace(/\b[\w+.-]+:\/\/\S+/g, " "));
    if (!match) return;
    const page = `${match[1]}:${Number(match[2])}`;
    const ids = canonicalPages.get(page) ?? pages.get(page);
    if (ids?.size === 1) return { page, id: [...ids][0]! };
  }
  const normalize = (s: string) =>
    options.normalizeWhitespace === false ? s : s.replace(/\s+/g, " ").trim();
  const matchesQuote = (s: SceneDoc, quote: string) =>
    [
      s.frontmatter.title,
      s.frontmatter.summary,
      s.content,
      ...s.details.map((d) => d.content),
      ...(s.frontmatter.anchors ?? []).flatMap((a) => [a.caption, a.scopeNote, a.sectionTitle]),
    ].some((field) => field && normalize(field).includes(normalize(quote)));
  const allowed =
    options.allowedSceneIds &&
    new Set([...options.allowedSceneIds].map((ref) => resolvePage(ref)?.id ?? ref));
  const covered = new Set<string>(),
    coveredPages = new Set<string>();
  const results = citations.map((input, index): CitationVerificationItem => {
    const item: CitationVerificationItem = { index, input, valid: false, issues: [] };
    const refs = [input.sceneId, input.handle, input.ref]
      .map((s) => s?.trim())
      .filter((s): s is string => !!s);
    for (const raw of refs) {
      const page = resolvePage(raw);
      const h = raw.match(/^\[([^\]]+)\]$/)?.[1] ?? raw;
      const handleOwner = delivered.get(h) ?? owners.get(h);
      const id = scenes.has(raw) ? raw : (page?.id ?? handleOwner);
      if (!id || !scenes.has(id)) continue;
      if (item.resolvedSceneId && item.resolvedSceneId !== id) {
        item.issues.push("unknown_reference");
        item.message = "Citation fields identify different scenes.";
        continue;
      }
      item.resolvedSceneId = id;
      const normalizedPage = page?.page ?? singlePage(scenes.get(id)!);
      if (normalizedPage) item.normalizedPageRef = normalizedPage;
      if (handleOwner) item.matchedHandle = h;
    }
    if (!item.resolvedSceneId && refs.length) {
      const raw = input.ref?.trim() || refs[0]!;
      const name = raw.replaceAll("\\", "/").toLowerCase();
      const candidates = [...scenes.values()].filter((s) => {
        const paths = [
          ...(s.frontmatter.sources ?? []).map((x) => x.path),
          ...(s.frontmatter.anchors ?? []).map((a) => a.file),
        ];
        return (
          wiki?.domains.get(s.domainId)?.frontmatter.title.toLowerCase() === name ||
          paths.some(
            (p) =>
              p &&
              [
                p.replaceAll("\\", "/").toLowerCase(),
                p.split(/[/\\]/).at(-1)?.toLowerCase(),
              ].includes(name),
          )
        );
      });
      if (candidates.length || /\.[a-z0-9]{1,6}$/i.test(raw)) {
        item.issues.push("filename_only_citation");
        item.candidateSceneIds = candidates
          .filter((s) => !input.quote?.trim() || matchesQuote(s, input.quote))
          .map((s) => s.id)
          .sort();
      } else item.issues.push("unknown_reference");
    }
    if (!refs.length) item.issues.push("unknown_reference");
    const scene = item.resolvedSceneId && scenes.get(item.resolvedSceneId);
    if (scene && allowed && !allowed.has(scene.id)) item.issues.push("undelivered_scene");
    if (!input.quote?.trim()) {
      if (options.requireQuote ?? true) item.issues.push("missing_quote");
    } else if (scene && !matchesQuote(scene, input.quote)) item.issues.push("unverified_quote");
    item.valid = !item.issues.length;
    if (item.valid && scene) {
      covered.add(scene.id);
      if (item.normalizedPageRef) coveredPages.add(item.normalizedPageRef);
    }
    return item;
  });
  const missingRequiredGroups = (options.requiredSceneGroups ?? [])
    .filter((group) => !group.some((ref) => covered.has(resolvePage(ref)?.id ?? ref)))
    .map((group) => [...group]);
  const verifiedCount = results.filter((r) => r.valid).length;
  return {
    valid: verifiedCount === results.length && !missingRequiredGroups.length,
    totalCitations: results.length,
    verifiedCount,
    invalidCount: results.length - verifiedCount,
    coveredSceneIds: [...covered],
    coveredPageRefs: [...coveredPages],
    missingRequiredGroups,
    results,
  };
}
