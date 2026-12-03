import { createHash } from "node:crypto";
import path from "node:path";
import { type SceneDoc, computeFileSha256 } from "@open-livex-wiki/core";
import { assertTargetWithinRoot } from "../../repo-utils.js";
import { isRegularFile, stripFileExt } from "./documents.js";
import type { IngestManifestDocument, IngestManifestFigure } from "./manifest.js";
import type { PreparedDocument } from "./prepare.js";

export async function prepareMedia(
  doc: IngestManifestDocument,
  prepared: PreparedDocument,
  existing: SceneDoc | undefined,
  wikiDir: string,
  sceneDir: string,
  warnings: string[],
) {
  const assets = new Map<string, Buffer>();
  doc.sections ??= [];
  const sections = doc.sections;
  const figures = sections.flatMap((section) => section.figures ?? []);
  const sceneSlug = path.posix
    .basename(sceneDir)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-");
  const reserved = new Set(
    sections.flatMap((section) =>
      [...(section.figures ?? []), ...(section.tables ?? [])].map((asset) => asset.handle),
    ),
  );
  let sequence = 1;
  const available = new Set(figures);
  const assignments = prepared.images.map((image) => {
    const figure = [...available].find((fig) =>
      [image.fileName, stripFileExt(image.fileName)].some(
        (name) => name.toLowerCase() === fig.assetId.toLowerCase(),
      ),
    );
    if (figure) available.delete(figure);
    return figure;
  });
  const extracted = new Map<IngestManifestFigure, string>();
  for (const [index, image] of prepared.images.entries()) {
    const page = image.pageRange?.[0];
    let figure =
      assignments[index] ??
      (page === undefined
        ? available.values().next().value
        : [...available].find(
            (f) => f.pageRange && page >= f.pageRange[0] && page <= f.pageRange[1],
          ));
    if (figure) available.delete(figure);
    else {
      const section = sections.find((section) => section.title === image.section) ?? {
        title: image.section,
        pageRange: image.pageRange,
      };
      if (!sections.includes(section)) sections.push(section);
      figure = { assetId: stripFileExt(image.fileName) };
      section.figures ??= [];
      section.figures.push(figure);
      figures.push(figure);
    }
    if (!figure.handle) {
      let handle: string;
      do {
        handle = `FIG-${sceneSlug}-${sequence++}`;
      } while (reserved.has(handle));
      figure.handle = handle;
    }
    figure.pageRange ??= image.pageRange;
    figure.scopeNote ??= image.scopeNote;
    figure.mediaPath = path.posix.join(sceneDir, "assets", image.fileName);
    const prev = assets.get(figure.mediaPath);
    if (prev && !prev.equals(image.data))
      throw new Error(`Conflicting embedded image name: ${image.fileName}`);
    assets.set(figure.mediaPath, image.data);
    extracted.set(figure, image.mediaSha256);
  }
  for (const figure of figures) {
    const supplied = figure.mediaSha256;
    let actual = extracted.get(figure);
    if (!actual && supplied && figure.mediaPath) {
      const target = path.resolve(wikiDir, figure.mediaPath);
      assertTargetWithinRoot(wikiDir, target);
      if (await isRegularFile(target)) actual = await computeFileSha256(target);
    }
    const digest = actual ?? supplied;
    if (!digest) continue;
    const prior = existing?.frontmatter.anchors?.find(
      (anchor) =>
        anchor.kind === "figure" &&
        (anchor.assetId === figure.assetId || (figure.handle && anchor.handle === figure.handle)),
    );
    const captionId = createHash("sha256")
      .update(figure.caption ?? "")
      .digest("hex")
      .slice(0, 16);
    const issue = `Media SHA-256 mismatch for ${figure.assetId} (caption ${captionId})`;
    const pending = `${issue}; inspect the original image and verify the caption.`;
    const changed =
      prior?.mediaSha256 && prior.mediaSha256 !== digest && prior.caption === figure.caption;
    if (
      (actual && supplied && actual !== supplied) ||
      (figure.caption &&
        !(actual && actual === supplied) &&
        (changed || existing?.pendingItems.some((item) => item.startsWith(issue))))
    ) {
      delete figure.caption;
      prepared.pendingItems.push(pending);
      warnings.push(pending);
    }
    figure.mediaSha256 = digest;
  }
  return assets;
}
