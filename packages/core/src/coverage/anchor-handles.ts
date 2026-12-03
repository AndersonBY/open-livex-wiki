import type { Anchor, LoadedWiki, SceneDoc } from "../types.js";
import { visualAnchor } from "./visuals.js";

export function createHandleAllocator(anchors: readonly Anchor[]) {
  const reserved = new Set(anchors.map((a) => a.handle));
  const used = new Set<string>();
  const next = { FIG: 1, SEC: 1, ANC: 1 };
  return (anchor: Anchor) => {
    let handle = anchor.handle;
    if (!handle || used.has(handle)) {
      const kind = visualAnchor(anchor, "figure")
        ? "FIG"
        : anchor.kind === "section" ||
            anchor.kind === "document" ||
            anchor.pageRange ||
            anchor.sectionTitle
          ? "SEC"
          : "ANC";
      do {
        handle = `${kind}-${next[kind]++}`;
      } while (reserved.has(handle));
    }
    used.add(handle);
    return handle;
  };
}

export interface AnchorHandleEntry {
  sceneId: string;
  anchor: Anchor;
  canonicalHandle: string;
  localHandle: string;
}

function buildHandleIndex(input: Iterable<SceneDoc>) {
  const scenes = [...input].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const freq = new Map<string, number>();
  const handles = new Map<string, string[]>();
  for (const scene of scenes) {
    const local = allocateSceneAnchorHandles(scene.frontmatter.anchors ?? []);
    handles.set(scene.id, local);
    for (const h of local) freq.set(h, (freq.get(h) ?? 0) + 1);
  }
  const entriesByHandle = new Map<string, AnchorHandleEntry[]>();
  for (const { id, frontmatter } of scenes) {
    const list = handles.get(id)!;
    for (const [idx, anchor] of (frontmatter.anchors ?? []).entries()) {
      const localHandle = list[idx]!;
      const qualified = `${id}#${localHandle}`;
      const canonicalHandle = freq.get(localHandle)! > 1 ? qualified : localHandle;
      list[idx] = canonicalHandle;
      const entry = { sceneId: id, anchor, localHandle, canonicalHandle };
      for (const key of [qualified, localHandle]) {
        const entries = entriesByHandle.get(key);
        if (entries) entries.push(entry);
        else entriesByHandle.set(key, [entry]);
      }
    }
  }
  const anchors = new Map<string, Anchor>();
  const owners = new Map<string, string>();
  for (const [key, entries] of entriesByHandle) {
    if (entries.length !== 1) continue;
    anchors.set(key, entries[0]!.anchor);
    owners.set(key, entries[0]!.sceneId);
  }
  return { entriesByHandle, handles, anchors, owners };
}

export function allocateSceneAnchorHandles(anchors: readonly Anchor[]): string[] {
  return anchors.map(createHandleAllocator(anchors));
}

const cache = new WeakMap<LoadedWiki, ReturnType<typeof buildHandleIndex>>();
export function indexAnchorHandles(
  input: LoadedWiki | Iterable<SceneDoc>,
): ReturnType<typeof buildHandleIndex> {
  if ("scenes" in input) {
    const cached = cache.get(input);
    if (cached) return cached;
    const index = indexAnchorHandles(input.scenes.values());
    cache.set(input, index);
    return index;
  }
  return buildHandleIndex(input);
}
