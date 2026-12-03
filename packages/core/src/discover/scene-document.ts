import { containsDate, explicitInstants } from "./timestamps.js";
import { containsShortAsciiWord, isShortAsciiTerm } from "./term-scoring.js";
import type { Anchor, DomainDoc, MatchedAnchorSummary, SceneDoc } from "../types.js";
import { toPosixPath } from "../utils/paths.js";
import { normalizeDesignatorToken, scanDesignators } from "./designators.js";
import type {
  PrecomputedAnchorEntry,
  PrecomputedChainEntry,
  PrecomputedCodeSpan,
  PrecomputedDesignatorTiers,
  PrecomputedDetailEntry,
  PrecomputedPathTerm,
  PreparedSceneEntry,
} from "./document-types.js";

export function extractInlineCodeSpans(markdown: string): string[] {
  if (!markdown.includes("`")) return [];
  const spans: string[] = [];
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (const rawLine of lines) {
    if (!inFence) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(rawLine);
      if (open?.[1] && !(open[1][0] === "`" && (open[2] ?? "").includes("`"))) {
        inFence = true;
        fenceChar = open[1][0] ?? "`";
        fenceLen = open[1].length;
        continue;
      }
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(rawLine);
      if (close?.[1] && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        inFence = false;
      }
      continue;
    }

    const matches = rawLine.matchAll(/`([^`\r\n]+)`/g);
    for (const m of matches) {
      const code = m[1]?.trim();
      if (code) {
        spans.push(code);
      }
    }
  }

  return spans;
}

function toPathTerm(raw: string): PrecomputedPathTerm {
  const lower = toPosixPath(raw).toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  return { lower, base };
}

export function collectDesignatorsFromStrings(
  strings: readonly string[],
  rawMap?: Map<string, string>,
  normalize = normalizeDesignatorToken,
  signature?: string,
): Set<string> {
  const out = new Set<string>();
  for (const s of strings) {
    if (signature ? !s.includes(signature[0]!) : !/\d/.test(s)) {
      continue;
    }
    for (const mention of scanDesignators(s, normalize, signature)) {
      for (const v of mention.variants) {
        out.add(v);
        if (rawMap && !rawMap.has(v)) {
          rawMap.set(v, mention.raw);
        }
      }
    }
  }
  return out;
}

export function formatAnchorSummaryLabel(anchor: Anchor): string {
  const owner = anchor.source ?? anchor.repo ?? "anchor";
  const pagePart = anchor.pageRange ? `#p${anchor.pageRange[0]}-${anchor.pageRange[1]}` : "";
  const symbolPart = anchor.symbol ? `#${anchor.symbol}` : "";
  const extraPart = anchor.assetId
    ? ` (${anchor.assetId})`
    : anchor.sectionTitle
      ? ` (${anchor.sectionTitle})`
      : "";
  const handlePrefix = anchor.handle ? `[${anchor.handle}] ` : "";
  return `${handlePrefix}${owner}:${toPosixPath(anchor.file)}${pagePart}${symbolPart}${extraPart}${anchor.caption ? ` — ${anchor.caption}` : ""}`;
}

export function toMatchedAnchorSummary(anchor: Anchor): MatchedAnchorSummary {
  return {
    label: formatAnchorSummaryLabel(anchor),
    ...(anchor.repo ? { repo: anchor.repo } : {}),
    ...(anchor.source ? { source: anchor.source } : {}),
    file: anchor.file,
    ...(anchor.symbol ? { symbol: anchor.symbol } : {}),
    ...(anchor.kind ? { kind: anchor.kind } : {}),
    ...(anchor.pageRange
      ? { pageRange: [anchor.pageRange[0], anchor.pageRange[1]] as [number, number] }
      : {}),
    ...(anchor.caption ? { caption: anchor.caption } : {}),
    ...(anchor.mediaPath ? { mediaPath: anchor.mediaPath } : {}),
    ...(anchor.mediaSha256 ? { mediaSha256: anchor.mediaSha256 } : {}),
    ...(anchor.sectionTitle ? { sectionTitle: anchor.sectionTitle } : {}),
    ...(anchor.assetId ? { assetId: anchor.assetId } : {}),
    ...(anchor.handle ? { handle: anchor.handle } : {}),
    ...(anchor.scopeNote ? { scopeNote: anchor.scopeNote } : {}),
  };
}

function collectAnchorSearchStrings(anchor: Anchor): string[] {
  const raw: string[] = [anchor.file];
  if (anchor.symbol) {
    raw.push(anchor.symbol);
  }
  if (anchor.caption) raw.push(anchor.caption);
  if (anchor.sectionTitle) {
    raw.push(anchor.sectionTitle);
  }
  if (anchor.assetId) {
    raw.push(anchor.assetId);
  }
  if (anchor.handle) {
    raw.push(anchor.handle);
  }
  if (anchor.scopeNote) {
    raw.push(anchor.scopeNote);
  }
  if (anchor.pageRange) {
    raw.push(`p.${anchor.pageRange[0]}-${anchor.pageRange[1]}`);
    raw.push(`p${anchor.pageRange[0]}-${anchor.pageRange[1]}`);
  }
  return raw;
}

export const EMPTY_LIST: never[] = [];

const EMPTY_DESIGNATORS = new Set<string>();

function chainTerms(chain: SceneDoc["chains"][number]): string[] {
  return chain.entryPoint ? [chain.id, chain.title, chain.entryPoint] : [chain.id, chain.title];
}

export class SceneSearchRow {
  readonly identity: string;
  private readonly domainPrefixLength: number;
  readonly structured: string;
  private joined?: string;
  readonly body: string;
  readonly id: string;
  readonly shortId: string;
  readonly title: string;
  readonly aliases: string[];
  readonly reverse: string[];
  readonly chains: string[];
  readonly paths: PrecomputedPathTerm[][];
  readonly repoRaw: string[];
  readonly sourceRaw: string[];
  readonly rawSources: string[];
  readonly details: string[];
  readonly hasCode: boolean;
  private prepared?: PreparedSceneEntry;
  private rawSpans?: string[];
  private spans?: PrecomputedCodeSpan[];
  private chartEvidence?: boolean;

  constructor(
    readonly row: number,
    readonly scene: SceneDoc,
    readonly normalize: typeof normalizeDesignatorToken,
    parentDomain?: DomainDoc,
  ) {
    const meta = scene.frontmatter;
    this.id = scene.id.toLowerCase();
    this.shortId = scene.sceneId.toLowerCase();
    this.title = meta.title.toLowerCase();
    this.aliases = meta.aliases.map((alias) => alias.toLowerCase());
    this.chains =
      scene.chains.length === 1 ? chainTerms(scene.chains[0]!) : scene.chains.flatMap(chainTerms);
    const anchors = meta.anchors ?? EMPTY_LIST;
    this.repoRaw = meta.repositories.length
      ? meta.repositories.map((repo) => repo.repo)
      : anchors.length
        ? []
        : EMPTY_LIST;
    this.sourceRaw =
      meta.sources?.flatMap((source) =>
        source.path ? [source.source, source.path] : [source.source],
      ) ?? (anchors.length ? [] : EMPTY_LIST);
    for (const anchor of anchors) {
      if (anchor.repo) this.repoRaw.push(anchor.repo);
      if (anchor.source) this.sourceRaw.push(anchor.source);
    }
    const domainLexicalTerms = parentDomain
      ? [
          ...(parentDomain.frontmatter.title.toLowerCase() === scene.domainId.toLowerCase()
            ? []
            : [parentDomain.frontmatter.title]),
          ...parentDomain.frontmatter.aliases,
        ]
      : EMPTY_LIST;
    this.paths =
      anchors.length || this.repoRaw.length || this.sourceRaw.length || domainLexicalTerms.length
        ? [
            anchors.flatMap(collectAnchorSearchStrings).map(toPathTerm),
            [...new Set(this.repoRaw)].map(toPathTerm),
            [...new Set(this.sourceRaw)].map(toPathTerm),
          ]
        : EMPTY_LIST;
    const chainLower = this.chains.map((term) => term.toLowerCase());
    this.reverse = [this.shortId, this.title, ...this.aliases].filter(
      (term, idx) => term.length >= (idx ? 2 : 3),
    );
    for (const term of chainLower) if (term.length >= 3) this.reverse.push(term);
    const identity = [this.id, this.shortId, this.title, ...this.aliases, ...chainLower];
    for (const paths of this.paths)
      for (const path of paths) {
        identity.push(path.lower);
        if (path.base.length >= 3) this.reverse.push(path.base);
      }
    const domainPaths = domainLexicalTerms.map(toPathTerm);
    const prefix = domainPaths.map((term) => `${term.lower}\n`).join("");
    if (domainPaths.length) {
      this.paths[2]!.push(...domainPaths);
      this.reverse.push(
        ...domainPaths.map((term) => term.lower).filter((term) => term.length >= 2),
      );
    }
    this.identity = prefix + identity.join("\n");
    this.domainPrefixLength = prefix.length;
    this.details = scene.details.length
      ? scene.details.map((detail) => detail.content.toLowerCase())
      : EMPTY_LIST;
    this.rawSources = scene.details.length
      ? [scene.content, ...scene.details.map((detail) => detail.content)]
      : [scene.content];
    this.hasCode = this.rawSources.some((text) => text.includes("`"));
    const summary = meta.summary === meta.title ? this.title : meta.summary.toLowerCase();
    const other = scene.details.length
      ? [...scene.headings, ...scene.details.flatMap((detail) => [detail.name, detail.title])]
      : scene.headings;
    const support = other.length ? `${summary}\n${other.join("\n").toLowerCase()}` : summary;
    this.structured = `${this.identity}\n${support}`;
    this.body = scene.content.toLowerCase();
    const sceneStructured = this.structured.slice(this.domainPrefixLength);
    if (containsDate(sceneStructured) || this.rawSources.some(containsDate)) {
      const keys = new Set<string>();
      for (const source of [sceneStructured, ...this.rawSources])
        for (const { key } of explicitInstants(source)) keys.add(key);
      if (keys.size) this.body = [this.body, ...keys].join("\n");
    }
  }

  get text(): string {
    this.joined ??= [
      this.structured,
      ...this.codeSpans.map((span) => span.lower),
      this.body,
      ...this.details,
    ].join("\n");
    return this.joined;
  }

  // Domain metadata routes discovery but is not evidence supplied by this scene.
  get coverageText(): string {
    return this.text.slice(this.domainPrefixLength);
  }

  contains(term: string): boolean {
    if (isShortAsciiTerm(term))
      return (
        this.id.startsWith(term) ||
        this.shortId.startsWith(term) ||
        this.paths.some((list) =>
          list.some((path) => path.base.startsWith(term) || path.lower.startsWith(term)),
        ) ||
        containsShortAsciiWord(this.structured, term) ||
        containsShortAsciiWord(this.body, term) ||
        this.details.some((text) => containsShortAsciiWord(text, term)) ||
        (this.hasCode &&
          this.codeSpans.some(
            (span) => span.parts.includes(term) || containsShortAsciiWord(span.lower, term),
          ))
      );
    return term.includes("\n")
      ? this.text.includes(term)
      : this.structured.includes(term) ||
          this.body.includes(term) ||
          this.details.some((text) => text.includes(term)) ||
          (this.hasCode && this.codeSpans.some((span) => span.lower.includes(term)));
  }

  get rawCodeSpans(): string[] {
    if (!this.hasCode) return EMPTY_LIST;
    this.rawSpans ??= this.rawSources.flatMap(extractInlineCodeSpans);
    return this.rawSpans;
  }
  get codeSpans(): PrecomputedCodeSpan[] {
    if (!this.hasCode) return EMPTY_LIST;
    this.spans ??= this.rawCodeSpans.map((span) => {
      const lower = toPosixPath(span).toLowerCase();
      return { lower, parts: lower.split(/[/:.#\s]/).filter(Boolean) };
    });
    return this.spans;
  }
  get entry(): PreparedSceneEntry {
    this.prepared ??= buildSceneIndexedDoc(this);
    return this.prepared;
  }

  get hasChartEvidence(): boolean {
    this.chartEvidence ??=
      !!this.scene.frontmatter.anchors?.some((anchor) => anchor.kind === "figure") ||
      /\b(?:dollars?|units?) in (?:millions?|billions?|thousands?)\b/.test(
        this.entry.doc.tier34GateLower,
      );
    return this.chartEvidence;
  }
}

function buildSceneIndexedDoc(row: SceneSearchRow): PreparedSceneEntry {
  const {
    scene,
    normalize,
    id: idLower,
    shortId: shortIdLower,
    title: titleLower,
    aliases: aliasesLower,
    body: bodyLower,
    rawSources: rawSnippetSources,
    details: detailBodySourcesLower,
    chains: chainTermsRaw,
    repoRaw: repoTermsRaw,
    sourceRaw: sourceTermsAllRaw,
  } = row;
  const repoNames = scene.frontmatter.repositories.map((repo) => repo.repo);
  const sourceNames = scene.frontmatter.sources?.map((source) => source.source) ?? EMPTY_LIST;
  const chainEntries: PrecomputedChainEntry[] = scene.chains.map((chain) => {
    const terms = chainTerms(chain);
    let keys: Set<string> | undefined;
    let body: string | undefined;
    return {
      title: chain.title,
      termsLower: terms.map((term) => term.toLowerCase()),
      get bodyLower() {
        body ??= chain.markdown.toLowerCase();
        return body;
      },
      get designators() {
        keys ??= collectDesignatorsFromStrings([...terms, chain.markdown]);
        return keys;
      },
    };
  });
  const detailEntries: PrecomputedDetailEntry[] = scene.details.map((detail, idx) => {
    let keys: Set<string> | undefined;
    return {
      name: detail.name,
      nameLower: detail.name.toLowerCase(),
      titleLower: detail.title.toLowerCase(),
      contentLower: row.details[idx]!,
      get designators() {
        keys ??= collectDesignatorsFromStrings([detail.content, detail.name, detail.title]);
        return keys;
      },
    };
  });
  const anchorEntries: PrecomputedAnchorEntry[] = (scene.frontmatter.anchors ?? EMPTY_LIST).map(
    (anchor) => {
      let keys: Set<string> | undefined;
      const raw = collectAnchorSearchStrings(anchor);
      return {
        anchor,
        summary: toMatchedAnchorSummary(anchor),
        terms: raw.map(toPathTerm),
        get designators() {
          keys ??= collectDesignatorsFromStrings(raw);
          return keys;
        },
      };
    },
  );
  const detailTitlesRaw = scene.details.flatMap((detail) => [detail.name, detail.title]);
  const [anchorTerms = EMPTY_LIST, repoTerms = EMPTY_LIST, sourceTerms = EMPTY_LIST] = row.paths;
  let tiers: PrecomputedDesignatorTiers | undefined;
  const signatures = new Map<string, PrecomputedDesignatorTiers>();
  function readDesignators(signature?: string): PrecomputedDesignatorTiers {
    const rawByDesignator = new Map<string, string>();
    const collect = (strings: readonly string[]) =>
      strings.length
        ? collectDesignatorsFromStrings(strings, rawByDesignator, normalize, signature)
        : EMPTY_DESIGNATORS;
    const bodyDesig = collect([scene.content]);
    const anchorDesig = anchorEntries.length ? new Set<string>() : EMPTY_DESIGNATORS;
    for (const detail of scene.details) {
      const keys = collect([detail.content]);
      for (const key of keys) bodyDesig.add(key);
      collect([detail.name, detail.title]);
    }
    for (const entry of anchorEntries) {
      const keys = collect(collectAnchorSearchStrings(entry.anchor));
      for (const key of keys) anchorDesig.add(key);
    }
    const idDesig = collect([scene.id, scene.sceneId]);
    const titleDesig = collect([scene.frontmatter.title]);
    const aliasDesig = collect(scene.frontmatter.aliases);
    const chainDesig = collect(chainTermsRaw);
    const repoDesig = collect(repoTermsRaw);
    const sourceDesig = collect(sourceTermsAllRaw);
    const summaryDesig =
      scene.frontmatter.title === scene.frontmatter.summary
        ? titleDesig
        : collect([scene.frontmatter.summary]);
    const headingDesig = collect(scene.headings);
    const detailTitleDesig = collect(detailTitlesRaw);
    const codeDesig = collect(row.rawCodeSpans);

    const allDesig = new Set<string>([
      ...idDesig,
      ...titleDesig,
      ...aliasDesig,
      ...chainDesig,
      ...anchorDesig,
      ...repoDesig,
      ...sourceDesig,
      ...summaryDesig,
      ...headingDesig,
      ...detailTitleDesig,
      ...codeDesig,
      ...bodyDesig,
    ]);

    return {
      id: idDesig,
      title: titleDesig,
      alias: aliasDesig,
      chain: chainDesig,
      anchor: anchorDesig,
      repo: repoDesig,
      source: sourceDesig,
      summary: summaryDesig,
      heading: headingDesig,
      detail: detailTitleDesig,
      scene: EMPTY_DESIGNATORS,
      code: codeDesig,
      body: bodyDesig,
      all: allDesig,
      rawByDesignator,
    };
  }
  return {
    scene,
    repoNames,
    sourceNames,
    chainNames: chainEntries.map((chain) => chain.title),
    doc: {
      idLower,
      idCollapsed: idLower.replace(/[^a-z0-9]+/g, ""),
      shortIdLower,
      shortIdCollapsed: shortIdLower.replace(/[^a-z0-9]+/g, ""),
      titleLower,
      titleCollapsed: titleLower.replace(/[^a-z0-9]+/g, ""),
      aliasesLower,
      chainTermsLower: chainEntries.flatMap((chain) => chain.termsLower),
      anchorTerms,
      repoTerms,
      sourceTerms,
      summaryLower: scene.frontmatter.summary.toLowerCase(),
      headingsLower: scene.headings.map((heading) => heading.toLowerCase()),
      detailTitlesLower: detailTitlesRaw.map((title) => title.toLowerCase()),
      childHighTermsLower: EMPTY_LIST,
      childAnchorTerms: EMPTY_LIST,
      childRepoTerms: EMPTY_LIST,
      childSourceTerms: EMPTY_LIST,
      childBodySourcesLower: EMPTY_LIST,
      get codeSpans() {
        return row.codeSpans;
      },
      bodySourcesLower: [bodyLower],
      detailBodySourcesLower,
      tier34GateLower: row.text.slice(row.identity.length + 1),
      allTextLower: row.text,
      reverseCandidatesLower: row.reverse,
      rawSnippetSources,
      designatorsFor(key) {
        if (tiers) return tiers;
        const signature = key.replace(/\D/g, "");
        const cached = signatures.get(signature);
        if (cached) return cached;
        if (signatures.size >= 3) return this.designators;
        const bucket = readDesignators(signature);
        signatures.set(signature, bucket);
        return bucket;
      },
      get designators() {
        tiers ??= readDesignators();
        signatures.clear();
        return tiers;
      },
      chainEntries,
      detailEntries,
      anchorEntries,
    },
  };
}
