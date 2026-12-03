import type { DomainDoc, LoadedWiki, SceneDoc } from "../types.js";
import { toPosixPath } from "../utils/paths.js";
import { normalizeDesignatorToken } from "./designators.js";
import type {
  PrecomputedCodeSpan,
  PrecomputedPathTerm,
  PreparedDomainEntry,
} from "./document-types.js";
import {
  collectDesignatorsFromStrings,
  extractInlineCodeSpans,
  SceneSearchRow,
} from "./scene-document.js";
import { CJK_CHAR_REGEX } from "./tokenizer.js";

export interface PrecomputedWikiIndex {
  domainCount: number;
  domainIdentityMap: Map<string, string[]>;
  domainRows: Map<string, number[]>;
  continuationNextRow: Int32Array;
  hasPageContinuations: boolean;
  sceneCount: number;
  scenes: SceneSearchRow[];
  sceneById: ReadonlyMap<string, SceneSearchRow>;
  domains?: PreparedDomainEntry[];
  cjkBigramPostings: Map<string, number[]>;
  designatorPostings: Map<string, Map<number, number>>;
  reversePostings: Map<string, number[]>;
  collapsedPostings: Map<string, number[]>;
  cjkCharacters: Map<string, number[]>;
  termPostings: Map<string, number[]>;
  reverseLengths: Map<string, Set<number>>;
  fieldBounds: Map<string, Uint8Array>;
}

const WIKI_INDEX_CACHE = new WeakMap<LoadedWiki, PrecomputedWikiIndex>();

function buildDomainIndexedDoc(
  domain: DomainDoc,
  sceneById: ReadonlyMap<string, SceneSearchRow>,
): PreparedDomainEntry {
  const rawByDesignator = new Map<string, string>();
  const childHighTermsLower: string[] = [];
  const childAnchorTerms: PrecomputedPathTerm[] = [];
  const childRepoTerms: PrecomputedPathTerm[] = [];
  const childSourceTerms: PrecomputedPathTerm[] = [];
  const childBodySourcesLower: string[] = [];
  const rawSnippetSources: string[] = [domain.content];

  const domainRawCodeSpans = extractInlineCodeSpans(domain.content);
  const codeSpans: PrecomputedCodeSpan[] = domainRawCodeSpans.map((span) => {
    const lower = toPosixPath(span).toLowerCase();
    return {
      lower,
      parts: lower.split(/[/:.#\s]/).filter(Boolean),
    };
  });

  const sceneDesig = new Set<string>();
  const childAnchorDesig = new Set<string>();
  const childRepoDesig = new Set<string>();
  const childSourceDesig = new Set<string>();
  const childBodyDesig = new Set<string>();
  const codeDesig = collectDesignatorsFromStrings(domainRawCodeSpans, rawByDesignator);

  for (const sceneId of domain.sceneIds) {
    const prepScene = sceneById.get(sceneId);
    if (!prepScene) {
      continue;
    }
    const sDoc = prepScene.entry.doc;
    if (sDoc.shortIdLower) {
      childHighTermsLower.push(sDoc.shortIdLower);
    }
    childHighTermsLower.push(
      sDoc.titleLower,
      ...sDoc.aliasesLower,
      sDoc.summaryLower,
      ...sDoc.headingsLower,
      ...sDoc.chainTermsLower,
      ...sDoc.detailTitlesLower,
    );
    childAnchorTerms.push(...sDoc.anchorTerms);
    childRepoTerms.push(...sDoc.repoTerms);
    childSourceTerms.push(...sDoc.sourceTerms);
    codeSpans.push(...sDoc.codeSpans);
    childBodySourcesLower.push(...sDoc.bodySourcesLower, ...sDoc.detailBodySourcesLower);
    rawSnippetSources.push(...sDoc.rawSnippetSources);

    for (const d of [
      ...sDoc.designators.id,
      ...sDoc.designators.title,
      ...sDoc.designators.alias,
      ...sDoc.designators.summary,
      ...sDoc.designators.heading,
      ...sDoc.designators.chain,
      ...sDoc.designators.detail,
    ]) {
      sceneDesig.add(d);
      const raw = sDoc.designators.rawByDesignator.get(d);
      if (raw && !rawByDesignator.has(d)) {
        rawByDesignator.set(d, raw);
      }
    }
    for (const d of sDoc.designators.anchor) {
      childAnchorDesig.add(d);
      const raw = sDoc.designators.rawByDesignator.get(d);
      if (raw && !rawByDesignator.has(d)) {
        rawByDesignator.set(d, raw);
      }
    }
    for (const d of sDoc.designators.repo) {
      childRepoDesig.add(d);
    }
    for (const d of sDoc.designators.source) {
      childSourceDesig.add(d);
    }
    for (const d of sDoc.designators.code) {
      codeDesig.add(d);
      const raw = sDoc.designators.rawByDesignator.get(d);
      if (raw && !rawByDesignator.has(d)) {
        rawByDesignator.set(d, raw);
      }
    }
    for (const d of sDoc.designators.body) {
      childBodyDesig.add(d);
      const raw = sDoc.designators.rawByDesignator.get(d);
      if (raw && !rawByDesignator.has(d)) {
        rawByDesignator.set(d, raw);
      }
    }
  }

  const idLower = domain.domainId.toLowerCase();
  const titleLower = domain.frontmatter.title.toLowerCase();
  const aliasesLower = domain.frontmatter.aliases.map((a) => a.toLowerCase());
  const summaryLower = domain.frontmatter.summary.toLowerCase();
  const headingsLower = domain.headings.map((h) => h.toLowerCase());
  const domainBodyLower = domain.content.toLowerCase();

  const tier34GateLower = [
    summaryLower,
    ...headingsLower,
    ...codeSpans.map((c) => c.lower),
    domainBodyLower,
    ...childBodySourcesLower,
  ].join("\n");

  const allTextLower = [
    idLower,
    titleLower,
    ...aliasesLower,
    ...childHighTermsLower,
    ...childAnchorTerms.map((a) => a.lower),
    ...childRepoTerms.map((r) => r.lower),
    ...childSourceTerms.map((s) => s.lower),
    tier34GateLower,
  ].join("\n");

  const idDesig = collectDesignatorsFromStrings([domain.domainId], rawByDesignator);
  const titleDesig = collectDesignatorsFromStrings([domain.frontmatter.title], rawByDesignator);
  const aliasDesig = collectDesignatorsFromStrings(domain.frontmatter.aliases, rawByDesignator);
  const summaryDesig = collectDesignatorsFromStrings([domain.frontmatter.summary], rawByDesignator);
  const headingDesig = collectDesignatorsFromStrings(domain.headings, rawByDesignator);
  const domainBodyDesig = collectDesignatorsFromStrings([domain.content], rawByDesignator);
  for (const d of domainBodyDesig) {
    childBodyDesig.add(d);
  }

  const emptySet = new Set<string>();
  const allDesig = new Set<string>([
    ...idDesig,
    ...titleDesig,
    ...aliasDesig,
    ...summaryDesig,
    ...headingDesig,
    ...sceneDesig,
    ...childAnchorDesig,
    ...childRepoDesig,
    ...childSourceDesig,
    ...codeDesig,
    ...childBodyDesig,
  ]);

  const reverseCandidatesLower = Array.from(
    new Set([
      ...(titleLower.length >= 2 ? [titleLower] : []),
      ...aliasesLower.filter((a) => a.length >= 2),
      ...childHighTermsLower.filter((c) => c.length >= 2),
    ]),
  );

  return {
    domain,
    doc: {
      idLower,
      idCollapsed: idLower.replace(/[^a-z0-9]+/g, ""),
      titleLower,
      titleCollapsed: titleLower.replace(/[^a-z0-9]+/g, ""),
      aliasesLower,
      chainTermsLower: [],
      anchorTerms: [],
      repoTerms: [],
      sourceTerms: [],
      summaryLower,
      headingsLower,
      detailTitlesLower: [],
      childHighTermsLower,
      childAnchorTerms,
      childRepoTerms,
      childSourceTerms,
      childBodySourcesLower,
      codeSpans,
      bodySourcesLower: [domainBodyLower],
      detailBodySourcesLower: [],
      tier34GateLower,
      allTextLower,
      reverseCandidatesLower,
      rawSnippetSources,
      designators: {
        id: idDesig,
        title: titleDesig,
        alias: aliasDesig,
        chain: emptySet,
        anchor: childAnchorDesig,
        repo: childRepoDesig,
        source: childSourceDesig,
        summary: summaryDesig,
        heading: headingDesig,
        detail: emptySet,
        scene: sceneDesig,
        code: codeDesig,
        body: childBodyDesig,
        all: allDesig,
        rawByDesignator,
      },
    },
  };
}

function post(postings: Map<string, number[]>, key: string, row: number): void {
  const rows = postings.get(key);
  if (!rows) postings.set(key, [row]);
  else if (rows[rows.length - 1] !== row) rows.push(row);
}

function indexCjk(index: PrecomputedWikiIndex, text: string, row: number): void {
  if (!CJK_CHAR_REGEX.test(text)) return;
  for (const [run] of text.matchAll(/[\u3400-\u9fff\uf900-\ufaff]+/g)) {
    for (let offset = 0; offset < run.length; offset++) {
      post(index.cjkCharacters, run[offset]!, row);
      if (offset) post(index.cjkBigramPostings, run.slice(offset - 1, offset + 1), row);
    }
  }
}

const genericIdentityTokens = new Set(
  (
    "annual monthly weekly daily quarterly yearly table tables report reports return returns brief briefs bulletin " +
    "bulletins circular circulars summary summaries dataset datasets codebook codebooks guide guides " +
    "manual manuals handbook version versions edition release statistics statistical operations " +
    "approved decisions document documents corpus data overview index notes non one two three four " +
    "five pdf md txt json csv xml html yaml yml"
  ).split(" "),
);

function addIdentityTokens(terms: Set<string>, text: string) {
  const lower = text.toLowerCase();
  for (const [token] of lower.matchAll(/[a-z0-9]{3,}|[\u3400-\u9fff\uf900-\ufaff]+/g)) {
    if (genericIdentityTokens.has(token) || /^\d+$/.test(token)) continue;
    terms.add(token);
    if (CJK_CHAR_REGEX.test(token))
      for (let i = 1; i < token.length; i++) terms.add(token.slice(i - 1, i + 1));
  }
  for (const [compound] of lower.matchAll(/[a-z0-9]{2,}(?:-[a-z0-9]{2,})+/g)) {
    const collapsed = compound.replace(/-/g, "");
    if (genericIdentityTokens.has(collapsed) || /^\d+$/.test(collapsed)) continue;
    terms.add(compound);
    terms.add(collapsed);
  }
}

function indexPageContinuations(index: PrecomputedWikiIndex): void {
  const rawPageBody = (scene: SceneDoc) =>
    scene.chains.length === 1 ? scene.chains[0]!.markdown : scene.content;
  for (const rows of index.domainRows.values()) {
    const pages: { row: number; page: number }[] = [];
    for (const row of rows) {
      const match = /^p-0*(\d+)$/i.exec(index.scenes[row]!.scene.sceneId);
      if (match) pages.push({ row, page: Number(match[1]) });
    }
    pages.sort((left, right) => left.page - right.page);
    for (let pos = 1; pos < pages.length; pos++) {
      const prior = pages[pos - 1]!;
      const next = pages[pos]!;
      if (next.page !== prior.page + 1) continue;
      const tail = rawPageBody(index.scenes[prior.row]!.scene)
        .slice(-48)
        .replace(/\s+\d+(?:\/\d+)?\s*$/, "")
        .trimEnd();
      const head = rawPageBody(index.scenes[next.row]!.scene)
        .slice(0, 48)
        .replace(/^\s*\d+(?:\/\d+)?\s+/, "")
        .trimStart();
      if (!/(?:[a-z]{2,}|[,;—–-])$/.test(tail) || !/^[a-z]{2,}\b/.test(head)) continue;
      index.continuationNextRow[prior.row] = next.row;
      index.hasPageContinuations = true;
    }
  }
}

export function getPrecomputedWikiIndex(wiki: LoadedWiki): PrecomputedWikiIndex {
  const cached = WIKI_INDEX_CACHE.get(wiki);
  if (
    cached &&
    cached.domainCount === wiki.domains.size &&
    cached.sceneCount === wiki.scenes.size
  ) {
    return cached;
  }

  const sceneById = new Map<string, SceneSearchRow>();
  const scenes: SceneSearchRow[] = [];
  const index: PrecomputedWikiIndex = {
    domainCount: wiki.domains.size,
    sceneCount: wiki.scenes.size,
    scenes,
    sceneById,
    domainIdentityMap: new Map(),
    domainRows: new Map(),
    continuationNextRow: new Int32Array(wiki.scenes.size).fill(-1),
    hasPageContinuations: false,
    cjkBigramPostings: new Map(),
    designatorPostings: new Map(),
    reversePostings: new Map(),
    collapsedPostings: new Map(),
    cjkCharacters: new Map(),
    termPostings: new Map(),
    reverseLengths: new Map(),
    fieldBounds: new Map(),
  };
  const canonical = new Map<string, string | undefined>();
  const normalize = (raw: string) => {
    if (!canonical.has(raw)) {
      if (canonical.size >= 8192) canonical.clear();
      canonical.set(raw, normalizeDesignatorToken(raw));
    }
    return canonical.get(raw);
  };
  const identities = new Map<string, Set<string>>();
  for (const domain of wiki.domains.values()) {
    const tokens = new Set<string>();
    for (const field of [domain.domainId, domain.frontmatter.title, ...domain.frontmatter.aliases])
      addIdentityTokens(tokens, field);
    identities.set(domain.domainId, tokens);
  }
  const seenSourcePaths = new Set<string>();
  for (const scene of wiki.scenes.values()) {
    const row = scenes.length;
    const prep = new SceneSearchRow(scene, normalize, wiki.domains.get(scene.domainId));
    post(index.domainRows, scene.domainId, row);
    const path = scene.frontmatter.sources?.[0]?.path;
    const terms = identities.get(scene.domainId);
    if (path && terms) {
      const key = `${scene.domainId}\0${path}`;
      if (!seenSourcePaths.has(key)) {
        seenSourcePaths.add(key);
        addIdentityTokens(
          terms,
          toPosixPath(path)
            .split("/")
            .at(-1)!
            .replace(/\.[^.]+$/, ""),
        );
      }
    }
    scenes.push(prep);
    sceneById.set(scene.id, prep);
    indexCjk(index, prep.structured, row);
    indexCjk(index, prep.body, row);
    for (const text of prep.details) indexCjk(index, text, row);
    for (const key of prep.reverse) post(index.reversePostings, key, row);
    post(index.collapsedPostings, prep.shortId.replace(/[^a-z0-9]+/g, ""), row);
    post(index.collapsedPostings, prep.title.replace(/[^a-z0-9]+/g, ""), row);
  }
  indexPageContinuations(index);
  for (const [id, tokens] of identities)
    for (const token of tokens) {
      const domains = index.domainIdentityMap.get(token);
      if (domains) domains.push(id);
      else index.domainIdentityMap.set(token, [id]);
    }
  for (const key of index.reversePostings.keys()) {
    const first = key.slice(0, 2);
    let lengths = index.reverseLengths.get(first);
    if (!lengths) {
      lengths = new Set();
      index.reverseLengths.set(first, lengths);
    }
    lengths.add(key.length);
  }
  WIKI_INDEX_CACHE.set(wiki, index);
  return index;
}

export function getPrecomputedDomains(
  wiki: LoadedWiki,
  index: PrecomputedWikiIndex,
): PreparedDomainEntry[] {
  if (index.domains) {
    return index.domains;
  }
  const domains: PreparedDomainEntry[] = [];
  for (const domain of wiki.domains.values()) {
    domains.push(buildDomainIndexedDoc(domain, index.sceneById));
  }
  index.domains = domains;
  return domains;
}

/**
 * Returns precomputed lowercase corpus text & canonical designator set for a scene in O(N_init) / O(1_cached).
 */
export function inspectSceneCoverageData(
  wiki: LoadedWiki,
  sceneId: string,
): { allTextLower: string; designators: ReadonlySet<string> } | undefined {
  const index = getPrecomputedWikiIndex(wiki);
  const found = index.sceneById.get(sceneId);
  if (!found) {
    return undefined;
  }
  return {
    allTextLower: found.coverageText,
    designators: found.entry.doc.designators.all,
  };
}
