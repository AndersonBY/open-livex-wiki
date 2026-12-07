import { isMultiPageScene } from "./source-pages.js";
import { findQuoteSpan } from "./citation-provenance.js";
import { type AnchorHandleEntry, indexAnchorHandles } from "./coverage/anchor-handles.js";
import {
  findVerifiedVisualAnchor,
  matchesPhysicalPage,
  matchesWholeScene,
  singlePage,
  soleScenePageRef,
  verifyScopedQuote,
  verifyVisualAnchorCitation,
} from "./citation-grounding.js";
import { SHA256_HEX_REGEX } from "./utils.js";
import type {
  Anchor,
  CitationIssueCode,
  CitationVerificationItem,
  EvidenceCitationInput,
  LoadedWiki,
  SceneDoc,
  VerifyEvidenceCitationsOptions,
  VerifyEvidenceCitationsResult,
} from "./types.js";

const urls = /\b[\w+.-]+:\/\/\S+/g;
const pageToken = /(?<![\w/-])([a-zA-Z][\w-]*):(\d+)(?![\w/-])/g;
const sqlPageId = /^([^\s/#]+\/[^\s/#]+)#p([1-9]\d*)$/;
function extractPageTokens(raw: string): string[] {
  const matches = raw.replace(urls, " ").matchAll(pageToken);
  return [...new Set(Array.from(matches, (m) => `${m[1]}:${Number(m[2])}`))];
}
const unwrap = (s: string) => s.match(/^\[([^\]]+)\]$/)?.[1] ?? s;

function indexPages(scenes: Iterable<SceneDoc>) {
  type Pages = Map<string, Set<string>>;
  const canonical: Pages = new Map(),
    specific: Pages = new Map(),
    documents: Pages = new Map();
  const add = (pages: Pages, key: string, id: string) => {
    const ids = pages.get(key);
    if (ids) ids.add(id);
    else pages.set(key, new Set([id]));
  };
  for (const scene of scenes) {
    const key = singlePage(scene);
    if (key) add(canonical, key, scene.id);
    const range = (pages: Pages, start: number, end: number, limit: number) => {
      for (let i = 0; i < Math.min(end - start + 1, limit); i++)
        add(pages, `${scene.domainId}:${start + i}`, scene.id);
    };
    for (const { kind, pageRange } of scene.frontmatter.anchors ?? []) {
      if (!pageRange) continue;
      if (kind === "document") range(documents, ...pageRange, 5000);
      else if (pageRange[1] - pageRange[0] <= 200) range(specific, ...pageRange, 201);
    }
    for (const s of scene.frontmatter.sources ?? [])
      if (s.pageCount) range(documents, 1, s.pageCount, 5000);
  }
  return {
    tiered: (key: string) => canonical.get(key) ?? specific.get(key) ?? documents.get(key),
    all: (key: string) =>
      new Set([
        ...(canonical.get(key) ?? []),
        ...(specific.get(key) ?? []),
        ...(documents.get(key) ?? []),
      ]),
  };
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
  const { entriesByHandle } = indexAnchorHandles(wiki ?? scenes.values());
  const delivered = new Map(options.evidenceHandles?.map((h) => [h.handle, h]));
  const hasHandle = (h: string) => delivered.has(h) || entriesByHandle.has(h);
  const pageOwners = indexPages(scenes.values());
  function filenameCandidates(raw: string) {
    const name = raw.replaceAll("\\", "/").toLowerCase();
    return [...scenes.values()].filter((s) => {
      const paths = [
        ...(s.frontmatter.sources ?? []).map((x) => x.path),
        ...(s.frontmatter.anchors ?? []).map((a) => a.file),
      ];
      return (
        wiki?.domains.get(s.domainId)?.frontmatter.title.toLowerCase() === name ||
        paths.some((path) => {
          const p = path?.replaceAll("\\", "/").toLowerCase();
          return p === name || p?.split("/").at(-1) === name;
        })
      );
    });
  }
  const canonicalHandles = new Map<CitationVerificationItem, string>();
  function matchesEntry(raw: string, item: CitationVerificationItem) {
    const entry = raw.trim(),
      h = unwrap(entry);
    if (hasHandle(h)) {
      const entries = entriesByHandle.get(h);
      return (
        item.matchedHandle === h ||
        (entries?.length === 1 && canonicalHandles.get(item) === entries[0]!.canonicalHandle)
      );
    }
    if (/^[a-zA-Z][\w-]*:\d+$/.test(entry)) {
      const key = extractPageTokens(entry)[0];
      if (key === item.normalizedPageRef) return true;
      const ids = key && pageOwners.tiered(key);
      const scene = item.resolvedSceneId && scenes.get(item.resolvedSceneId);
      return !!(
        scene &&
        ids &&
        ids.size === 1 &&
        ids.has(scene.id) &&
        !isMultiPageScene(scene) &&
        soleScenePageRef(scene) === key
      );
    }
    return entry === item.resolvedSceneId;
  }
  const allowed = options.allowedSceneIds && [...options.allowedSceneIds];
  const results = citations.map((input, index): CitationVerificationItem => {
    const item: CitationVerificationItem = { index, input, valid: false, issues: [] };
    const issue = (code: CitationIssueCode) => {
      if (!item.issues.includes(code)) item.issues.push(code);
    };
    let handleCandidates: AnchorHandleEntry[] | undefined;
    let anchor: Anchor | undefined;
    const constraints: Set<string>[] = [];
    let pageKey: string | undefined;
    let physicalPage = input.page;
    if (physicalPage !== undefined && (!Number.isSafeInteger(physicalPage) || physicalPage < 1))
      issue("unknown_reference");
    function identify(id: string | undefined) {
      if (!id || !scenes.has(id)) issue("unknown_reference");
      else constraints.push(new Set([id]));
    }
    function resolveHandle(h: string) {
      const metadata = delivered.get(h);
      const candidates = metadata
        ? [
            {
              sceneId: metadata.sceneId,
              anchor: metadata,
              canonicalHandle: metadata.handle,
              localHandle: metadata.handle,
            },
          ]
        : entriesByHandle.get(h);
      if (!candidates?.length || candidates.some((c) => !scenes.has(c.sceneId)))
        return issue("unknown_reference");
      constraints.push(new Set(candidates.map((c) => c.sceneId)));
      handleCandidates = candidates;
      if (item.matchedHandle && item.matchedHandle !== h) issue("conflicting_reference");
      item.matchedHandle = h;
    }
    function resolvePage(key: string, constrained = false) {
      if (physicalPage !== undefined && Number(key.split(":")[1]) !== physicalPage)
        issue("conflicting_reference");
      const ids = constrained ? pageOwners.all(key) : pageOwners.tiered(key);
      if (!ids?.size) issue("unknown_reference");
      else {
        if (pageKey && pageKey !== key) issue("conflicting_reference");
        pageKey = key;
        constraints.push(ids);
      }
    }
    const quote = input.quote?.trim() ? input.quote : undefined;
    const mediaSha256 = input.mediaSha256?.trim() || undefined;
    if (mediaSha256 !== undefined && !SHA256_HEX_REGEX.test(mediaSha256))
      issue("conflicting_reference");
    const locate = (field: string, carrier?: "normalized_pages") =>
      quote === undefined ||
      (carrier === "normalized_pages" && options.normalizeWhitespace === false)
        ? undefined
        : findQuoteSpan(field, quote, options);
    const match = (fields: (string | undefined)[]) =>
      fields.some((field) => field !== undefined && locate(field) !== undefined);
    const sceneId = input.sceneId?.trim(),
      handle = input.handle?.trim(),
      ref = input.ref?.trim();
    if (sceneId) {
      const tokens = extractPageTokens(sceneId);
      if (scenes.has(sceneId)) identify(sceneId);
      else if (tokens.length > 1) issue("ambiguous_reference");
      else if (tokens[0]) resolvePage(tokens[0]);
      else issue("unknown_reference");
    }
    if (handle) resolveHandle(unwrap(handle));
    const pageId = ref && sqlPageId.exec(ref);
    if (pageId) {
      identify(pageId[1]);
      const page = Number(pageId[2]);
      if (!Number.isSafeInteger(page)) issue("unknown_reference");
      if (physicalPage !== undefined && physicalPage !== page) issue("conflicting_reference");
      physicalPage = page;
      if (hasHandle(pageId[0])) issue("ambiguous_reference");
    } else if (ref) {
      const tokens = extractPageTokens(ref);
      const clean = ref.replace(urls, " ").replace(pageToken, " ");
      const mentions = new Set(
        Array.from(clean.matchAll(/\[([^\]]+)\]/g), (m) => m[1]!.trim()).filter(Boolean),
      );
      let mentionsScene = false;
      for (const [word] of clean.matchAll(/[\w/#-]+/g)) {
        if (hasHandle(word)) mentions.add(word);
        else if (sqlPageId.test(word)) issue("ambiguous_reference");
        else if (scenes.has(word)) mentionsScene = true;
        else for (const part of word.split("/")) if (hasHandle(part)) mentions.add(part);
      }
      if (
        tokens.length > 1 ||
        mentions.size > 1 ||
        (tokens.length && (mentions.size || mentionsScene))
      )
        issue("ambiguous_reference");
      else if (scenes.has(ref)) identify(ref);
      else if (hasHandle(unwrap(ref))) resolveHandle(unwrap(ref));
      else if (tokens[0]) resolvePage(tokens[0], !!handle || (!!sceneId && scenes.has(sceneId)));
      else {
        const candidates = filenameCandidates(ref);
        if (sceneId || handle) {
          if (!candidates.length) issue("unknown_reference");
          else constraints.push(new Set(candidates.map((s) => s.id)));
        } else if (
          candidates.length ||
          (!/\b[\w+.-]+:\/\//.test(ref) && /\.[a-z0-9]{1,6}$/i.test(ref))
        ) {
          issue("filename_only_citation");
          item.candidateSceneIds = candidates
            .filter((s) => !quote || matchesWholeScene(s, match, quote, locate))
            .map((s) => s.id)
            .sort();
        } else issue("unknown_reference");
      }
    }
    if (!sceneId && !handle && !ref) issue("unknown_reference");
    if (!item.issues.length && constraints[0]) {
      const ids = [...constraints[0]].filter((id) => constraints.every((set) => set.has(id)));
      if (!ids.length) issue("conflicting_reference");
      else if (ids.length > 1) issue("ambiguous_reference");
      else {
        item.resolvedSceneId = ids[0];
        const resolvedEntry = handleCandidates?.find((entry) => entry.sceneId === ids[0]);
        if (resolvedEntry) {
          anchor = resolvedEntry.anchor;
          canonicalHandles.set(item, resolvedEntry.canonicalHandle);
        }
        if (pageKey) item.normalizedPageRef = pageKey;
      }
    }
    const scene = item.resolvedSceneId && scenes.get(item.resolvedSceneId);
    if (scene && !item.issues.length) {
      if (physicalPage !== undefined) {
        const key = `${scene.domainId}:${physicalPage}`;
        if (pageKey && pageKey !== key) issue("conflicting_reference");
        item.normalizedPageRef = key;
      }
      const sole = soleScenePageRef(scene);
      const range = anchor?.pageRange;
      if (item.normalizedPageRef && anchor) {
        const p = Number(item.normalizedPageRef.split(":")[1]);
        if (range ? p < range[0] || p > range[1] : sole && sole !== item.normalizedPageRef)
          issue("conflicting_reference");
      } else if (!item.normalizedPageRef) {
        const key = range
          ? range[0] === range[1]
            ? `${scene.domainId}:${range[0]}`
            : undefined
          : sole;
        if (key) item.normalizedPageRef = key;
      }
      if (!item.issues.length) {
        if (allowed && !allowed.some((entry) => matchesEntry(entry, item)))
          issue("undelivered_scene");
        const effectivePage =
          physicalPage ??
          (item.normalizedPageRef ? Number(item.normalizedPageRef.split(":")[1]) : undefined);
        if (mediaSha256 !== undefined) {
          const visualAnchor =
            effectivePage !== undefined
              ? findVerifiedVisualAnchor(scene, effectivePage, mediaSha256, anchor)
              : undefined;
          if (!visualAnchor) {
            item.pageVerified = false;
            issue("conflicting_reference");
          } else {
            verifyVisualAnchorCitation(scene, item, visualAnchor, effectivePage!, anchor, locate);
            if (physicalPage !== undefined && item.sceneVerified && !item.pageVerified)
              issue("page_unverified");
          }
        } else if (
          physicalPage !== undefined &&
          !matchesPhysicalPage(scene, physicalPage, quote, locate)
        ) {
          item.pageVerified = false;
          issue("page_unverified");
        } else if (quote !== undefined) {
          verifyScopedQuote(scene, item, anchor, locate);
          if (physicalPage !== undefined && item.sceneVerified && !item.pageVerified)
            issue("page_unverified");
        }
      }
    }
    if (quote === undefined && (options.requireQuote ?? true)) issue("missing_quote");
    item.valid = !item.issues.length;
    return item;
  });
  const verified = results.filter((r) => r.valid);
  const missingRequiredGroups = (options.requiredSceneGroups ?? [])
    .filter((group) => !group.some((ref) => verified.some((item) => matchesEntry(ref, item))))
    .map((group) => [...group]);
  return {
    valid: verified.length === results.length && !missingRequiredGroups.length,
    totalCitations: results.length,
    verifiedCount: verified.length,
    invalidCount: results.length - verified.length,
    coveredSceneIds: [...new Set(verified.map((r) => r.resolvedSceneId!))],
    coveredPageRefs: [
      ...new Set(verified.flatMap((r) => (r.normalizedPageRef ? [r.normalizedPageRef] : []))),
    ],
    missingRequiredGroups,
    results,
  };
}
