import type { EvidenceHandleItem, SceneDiscoveryItem, SceneDoc } from "../types.js";
export function ambiguousVisualCandidates(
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
  if (
    tied.some((s) =>
      s.matchedFields?.some(
        (f) => f === "id" || f === "title" || f === "alias" || f === "source" || f === "repo",
      ),
    )
  )
    return;
  const ids = tied.map((s) => s.id);
  for (const owners of covering) if (owners.length === 1 && ids.includes(owners[0]!.id)) return;
  return ids;
}
