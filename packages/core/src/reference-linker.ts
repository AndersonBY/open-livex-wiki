import type {
  ComputeCrossSceneReferenceLinksOptions,
  CrossSceneReferenceLinksResult,
  ReferenceLinkCandidateScene,
  ReferenceNamespaceMeta,
  ReferenceScopeMode,
} from "./types.js";
import { toPosixPath } from "./utils/paths.js";

export type {
  ComputeCrossSceneReferenceLinksOptions,
  CrossSceneReferenceLinksResult,
  ExpandRelationsOption,
  ReferenceLinkCandidateScene,
  ReferenceNamespaceMeta,
  ReferenceScopeMode,
} from "./types.js";
export { discoverScenesWithRelations } from "./discover.js";

function normalizeReferenceDashes(text: string): string {
  return text.replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-");
}

const prosePrefixes = new Set(
  (
    "pre post mid early late circa non anti sub pro per via from since until through after before between during under over into onto upon within without around about near " +
    "year years page pages line lines item items part parts step steps note notes rule rules code codes port ports rfc iso iec ieee ansi utf sha md http https ftp doi isbn issn " +
    "pp fig figs sec secs tab tabs vol vols no nos ch chap eq eqs ver rel rev art par para ed eds ca cf vs est approx jan feb mar apr may jun jul aug sep sept oct nov dec"
  ).split(" "),
);

const codePattern =
  /(?<![A-Za-z0-9_/.:@-])([A-Z]{2,8}|[a-z]{2,8})[-/.](\d{3,10})(?:([-/.])([A-Za-z0-9]{1,6}))?(?![-/.][A-Za-z0-9]|[A-Za-z0-9_])/g;
const precedingYear =
  /(?:^|[^\d])(?:fy\s*)?(19[7-9]\d|20[0-4]\d)(?:\s*(?:年度|年|版))?(?:\s+[A-Za-z\u4e00-\u9fff-]{1,20}){0,3}\s*$/i;
const followingYear = /^\s*\(\s*(?:fy\s*)?(19[7-9]\d|20[0-4]\d)\s*\)/i;

function extractReferenceOccurrences(text: string): Array<{ code: string; citedYear?: string }> {
  const clean = normalizeReferenceDashes(text).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, (url) =>
    " ".repeat(url.length),
  );
  const occurrences: Array<{ code: string; citedYear?: string }> = [];
  let previousEnd = 0;
  for (const match of clean.matchAll(codePattern)) {
    const [, prefix, number, separator, suffix] = match;
    const lower = prefix === prefix!.toLowerCase();
    if (prosePrefixes.has(prefix!) || (suffix && (lower ? /[A-Z]/ : /[a-z]/).test(suffix)))
      continue;
    // A dotted file extension is syntactically indistinguishable from a dotted code suffix.
    if (separator === "." && /^(?:pdf|txt|md|csv|html?|json|xlsx?|docx?)$/i.test(suffix!)) continue;
    const start = match.index;
    const end = start + match[0].length;
    const clause = clean
      .slice(Math.max(previousEnd, start - 48), start)
      .split(/[.!?;:,\n\r|。！？；，]/)
      .pop()!;
    const citedYear = followingYear.exec(clean.slice(end))?.[1] ?? precedingYear.exec(clause)?.[1];
    const code = [prefix, number, ...(suffix ? [suffix] : [])].join("-").toUpperCase();
    occurrences.push({ code, citedYear });
    previousEnd = end;
  }
  return occurrences;
}

export function extractReferenceCodes(text: string): string[] {
  return [...new Set(extractReferenceOccurrences(text).map(({ code }) => code))];
}

/** Compact, re-scannable citations for source paragraphs omitted from an ingested outline. */
export function extractReferenceLabels(text: string): string[] {
  return [
    ...new Set(
      extractReferenceOccurrences(text).map(({ code, citedYear }) =>
        citedYear ? `${code} (${citedYear})` : code,
      ),
    ),
  ];
}

const yearPattern = /(?<!\d)(?:19[7-9]\d|20[0-4]\d)(?!\d)/;
const monthName =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi;

function isDateLabel(label: string): boolean {
  return /\d/.test(label) && /^[\d\s,./:年月至日–—-]+$/.test(label.replace(monthName, ""));
}

function namespaceParts(meta: ReferenceNamespaceMeta) {
  const title = normalizeReferenceDashes(meta.title ?? "");
  const basename = normalizeReferenceDashes(
    toPosixPath(meta.file ?? "")
      .split("/")
      .pop()!,
  ).replace(/\.[^.]+$/, "");
  const datePrefix =
    /^(19[7-9]\d|20[0-4]\d)(?:[-_.](?:0[1-9]|1[0-2])[-_.](?:0[1-9]|[12]\d|3[01])|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))[\s_-]+(.+)$/.exec(
      basename,
    );
  const year = [datePrefix?.[1], meta.file, meta.source, meta.domainId, title]
    .map((field) => field?.match(yearPattern)?.[0])
    .find(Boolean);
  const yearAt = basename.search(yearPattern);
  const titlePrefix = title.includes("|") ? title.split("|")[0]!.trim() : "";
  let issuer = "";
  if (titlePrefix && !isDateLabel(titlePrefix)) issuer = titlePrefix;
  if (!issuer && !datePrefix && yearAt > 0)
    issuer = basename.slice(0, yearAt).replace(/[\s_-]+$/, "");
  if (!issuer && datePrefix) {
    const candidate = /^([^-_]+)[-_]+.+$/.exec(datePrefix[2]!)?.[1]?.trim();
    if (candidate && /\p{L}.*\p{L}/u.test(candidate) && !isDateLabel(candidate)) issuer = candidate;
  }
  if (!issuer && !datePrefix && basename.includes("_")) {
    const prefix = basename.split("_")[0]!.trim();
    if (!isDateLabel(prefix)) issuer = prefix;
  }
  if (
    !issuer &&
    meta.source &&
    meta.source !== meta.domainId &&
    meta.source !== `${meta.domainId}-corpus`
  )
    issuer = meta.source
      .replace(/-corpus$/i, "")
      .replace(/[\s_-]*(?<!\d)(?:19[7-9]\d|20[0-4]\d)$/, "");
  return { series: issuer.trim().toLowerCase().replace(/\s+/g, " "), year };
}

type Parts = ReturnType<typeof namespaceParts>;
function namespaceKey({ series, year }: Parts): string {
  if (year) return `${series || "year"}:${year}`;
  return series ? `series:${series}` : "undated";
}

export function inferReferenceNamespace(
  meta: ReferenceNamespaceMeta,
  scopeMode: ReferenceScopeMode = "auto",
): string {
  return scopeMode === "global" ? "global" : namespaceKey(namespaceParts(meta));
}

interface Occurrence {
  id: string;
  docKey: string;
  parts: Parts;
}

function addToGroup<T>(groups: Map<string, T[]>, key: string, value: T): void {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
}

function canReach(edges: Map<string, Set<string>>, from: string, target: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const next of edges.get(id) ?? []) stack.push(next);
  }
  return false;
}

export function computeCrossSceneReferenceLinks(
  scenes: Iterable<ReferenceLinkCandidateScene>,
  options: ComputeCrossSceneReferenceLinksOptions = {},
): CrossSceneReferenceLinksResult {
  const {
    scopeMode = "auto",
    maxGroupSize = 8,
    crossDocumentOnly = true,
    mutableSceneIds,
  } = options;
  const counts = new Map<string, number>();
  const occurrences = new Map<string, Occurrence[]>();
  const edges = new Map<string, Set<string>>();
  for (const scene of scenes) {
    if (edges.has(scene.id)) continue;
    edges.set(scene.id, new Set(scene.existingDependsOn));
    const docKey = scene.file ? `${scene.domainId}/${toPosixPath(scene.file)}` : scene.domainId;
    counts.set(docKey, (counts.get(docKey) ?? 0) + 1);
    const host = namespaceParts(scene);
    const seen = new Set<string>();
    for (const { code, citedYear } of extractReferenceOccurrences(scene.text)) {
      const parts = citedYear ? { ...host, year: citedYear } : host;
      const key = `${code}\0${namespaceKey(parts)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      addToGroup(occurrences, code, { id: scene.id, docKey, parts });
    }
  }

  const dependsOnByScene = new Map<string, string[]>();
  const skippedHubCounts = new Map<string, number>();
  const ambiguousCodes: string[] = [];
  let edgeCount = 0;
  function connect(from: Occurrence, to: Occurrence) {
    if (crossDocumentOnly && from.docKey === to.docKey) return;
    if (edges.get(from.id)!.has(to.id) || canReach(edges, to.id, from.id)) return;
    edges.get(from.id)!.add(to.id);
    addToGroup(dependsOnByScene, from.id, to.id);
    edgeCount++;
  }

  for (const code of [...occurrences.keys()].sort()) {
    const entries = occurrences.get(code)!;
    const frequency = new Map<string, number>();
    const countedScenes = new Set<string>();
    for (const { id, docKey } of entries) {
      if (countedScenes.has(id)) continue;
      countedScenes.add(id);
      frequency.set(docKey, (frequency.get(docKey) ?? 0) + 1);
    }
    const usable = entries.filter(({ docKey }) => {
      const count = counts.get(docKey)!;
      return count < 3 || frequency.get(docKey)! <= count / 2;
    });
    const namespaces = new Map(usable.map(({ parts }) => [namespaceKey(parts), parts]));
    const dated = [...namespaces].filter(([, parts]) => parts.year);
    const groups = new Map<string, Occurrence[]>();
    for (const entry of usable) {
      let key = namespaceKey(entry.parts);
      if (scopeMode === "global") key = "global";
      else if (scopeMode === "auto" && !entry.parts.year) {
        // An undated occurrence can join only one unambiguous edition.
        const candidates = dated.filter(
          ([, parts]) => !entry.parts.series || parts.series === entry.parts.series,
        );
        if (candidates.length === 1) key = candidates[0]![0];
      }
      addToGroup(groups, key, entry);
    }
    if (scopeMode !== "global" && groups.size - Number(groups.has("undated")) >= 2)
      ambiguousCodes.push(code);

    for (const key of [...groups.keys()].sort()) {
      const group = [...new Map(groups.get(key)!.map((entry) => [entry.id, entry])).values()];
      if (group.length > maxGroupSize) {
        skippedHubCounts.set(code, Math.max(skippedHubCounts.get(code) ?? 0, group.length));
        continue;
      }
      group.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      if (!mutableSceneIds) {
        for (const other of group.slice(1)) connect(group[0]!, other);
      } else {
        for (const from of group) {
          if (!mutableSceneIds.has(from.id)) continue;
          for (const to of group) {
            if (!mutableSceneIds.has(to.id) || from.id < to.id) connect(from, to);
          }
        }
      }
    }
  }
  for (const links of dependsOnByScene.values()) links.sort();
  return {
    dependsOnByScene,
    edgeCount,
    ambiguousCodes,
    skippedHubCodes: [...skippedHubCounts]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([code, sceneCount]) => ({ code, sceneCount })),
  };
}
