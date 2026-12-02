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

export function extractReferenceCodes(text: string): string[] {
  return [...new Set(text.match(/\b[A-Z]{2,8}-\d{3,10}(?:-[A-Z0-9]{1,6})?\b/g) ?? [])];
}

const yearPattern = /(?<!\d)(?:19[7-9]\d|20[0-4]\d)(?!\d)/;
const monthName =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi;

function isDateLabel(label: string): boolean {
  return /\d/.test(label) && /^[\d\s,./:年月至日–—-]+$/.test(label.replace(monthName, ""));
}

function namespaceParts(meta: ReferenceNamespaceMeta) {
  const year = [meta.file, meta.source, meta.domainId, meta.title]
    .map((field) => field?.match(yearPattern)?.[0])
    .find(Boolean);
  const basename = toPosixPath(meta.file ?? "")
    .split("/")
    .pop()!
    .replace(/\.[^.]+$/, "");
  const yearAt = basename.search(yearPattern);
  const titlePrefix = meta.title?.includes("|") ? meta.title.split("|")[0]!.trim() : "";
  let issuer = "";
  if (titlePrefix && !isDateLabel(titlePrefix)) issuer = titlePrefix;
  if (!issuer && yearAt > 0) issuer = basename.slice(0, yearAt).replace(/[\s_-]+$/, "");
  if (!issuer && basename.includes("_")) {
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
    maxGroupSize = 4,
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
    const occurrence = { id: scene.id, docKey, parts: namespaceParts(scene) };
    for (const code of extractReferenceCodes(scene.text)) addToGroup(occurrences, code, occurrence);
  }

  const dependsOnByScene = new Map<string, string[]>();
  const skippedHubCodes = new Set<string>();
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
    for (const { docKey } of entries) frequency.set(docKey, (frequency.get(docKey) ?? 0) + 1);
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

    for (const group of groups.values()) {
      if (group.length > maxGroupSize) {
        skippedHubCodes.add(code);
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
    skippedHubCodes: [...skippedHubCodes].sort(),
  };
}
