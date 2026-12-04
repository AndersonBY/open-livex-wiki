import { sceneTableSource } from "./tabular-query.js";
import type { SceneDoc } from "./types.js";
export function catalogEntry(scene: SceneDoc) {
  const { title, sources, anchors, aliases } = scene.frontmatter;
  return {
    id: scene.id,
    title,
    file: sources?.[0]?.path ?? anchors?.[0]?.file ?? "none",
    aliases,
    figures: anchors?.filter((a) => a.kind === "figure").length ?? 0,
    rows: Boolean(sceneTableSource(scene)),
  };
}
export function catalogLine(entry: ReturnType<typeof catalogEntry>) {
  return `- ${entry.id} | ${entry.title} | file=${entry.file} | aliases=${entry.aliases.join(",") || "none"} | figures=${entry.figures} | rows=${entry.rows ? "yes" : "no"}`.replace(
    /[\r\n]+/g,
    " ",
  );
}
