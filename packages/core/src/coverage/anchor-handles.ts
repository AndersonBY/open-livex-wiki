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

function buildHandleIndex(scenes: Iterable<{ id: string; anchors?: readonly Anchor[] }>) {
  const ordered = [...scenes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const allocate = createHandleAllocator(ordered.flatMap((s) => s.anchors ?? []));
  const anchors = new Map<string, Anchor>();
  const owners = new Map<string, string>();
  const handles = new Map<string, string[]>();
  for (const scene of ordered) {
    const list = (scene.anchors ?? []).map((anchor) => {
      const handle = allocate(anchor);
      anchors.set(handle, anchor);
      owners.set(handle, scene.id);
      return handle;
    });
    handles.set(scene.id, list);
  }
  return { owners, handles, anchors };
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
  return buildHandleIndex(Array.from(input, (s) => ({ id: s.id, anchors: s.frontmatter.anchors })));
}
