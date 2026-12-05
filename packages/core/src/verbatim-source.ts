import { sceneTableSource } from "./tabular-query.js";
import type { SceneDoc } from "./types.js";

export const sourceHeader = "# Verbatim Source Document\n<!-- olw-generated-source: v1 -->\n\n";

export function singlePageText(scene: SceneDoc) {
  return (
    verbatimSourceDoc(scene)?.text ??
    sceneTableSource(scene)?.text ??
    scene.details.find((detail) => detail.name === "source")?.content ??
    scene.content
  );
}

export function verbatimSourceDoc(scene: SceneDoc) {
  const detail = scene.details.find((d) => d.name === "source");
  const framing =
    detail &&
    /^# Verbatim Source Document\r?\n<!-- olw-generated-source: v1 -->\r?\n\r?\n/.exec(detail.raw);
  if (!detail || !framing) return;
  const src = scene.frontmatter.sources?.[0];
  return {
    ...(src?.path ? { file: src.path } : {}),
    ...(src?.sha256 ? { sha256: src.sha256 } : {}),
    text: detail.raw.slice(framing[0].length),
    framing: framing[0],
  };
}
