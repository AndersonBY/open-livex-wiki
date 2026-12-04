import { createHash } from "node:crypto";
import path from "node:path";
import type { Anchor, CorpusSourceRef, SceneDoc } from "@open-livex-wiki/core";
import { assertTargetWithinRoot } from "../../repo-utils.js";
import {
  isGeneratedPageDetail,
  isGeneratedRowsDetail,
  isGeneratedSourceDetail,
  isRegularFile,
  oneLine,
} from "./documents.js";
import type { IngestManifestDocument } from "./manifest.js";

export function ingestDigest(
  source: string,
  doc: IngestManifestDocument,
  sha256: string | undefined,
  title: string,
  summary: string,
  aliases: string[],
  anchors: Anchor[],
  pendingItems: string[],
  pagesMarkdown?: string,
  rowsMarkdown?: string,
  sourceMarkdown?: string,
) {
  const sectionSummaries = (doc.sections ?? []).map((section) =>
    section.summary ? oneLine(section.summary, 600) : undefined,
  );
  let sectionIndex = 0;
  const anchorsWithoutSourceDigest = anchors.map((anchor) =>
    anchor.kind === "section" ? { ...anchor, summary: sectionSummaries[sectionIndex++] } : anchor,
  );
  return createHash("sha256")
    .update(
      JSON.stringify({
        v: 5,
        sourceDigest: sourceMarkdown && createHash("sha256").update(sourceMarkdown).digest("hex"),
        intro: doc.intro,
        sectionBodies: doc.sections?.map((section) => section.body),
        rowsDigest: rowsMarkdown && createHash("sha256").update(rowsMarkdown).digest("hex"),
        source,
        file: doc.file,
        sourceSha256: sha256 ?? null,
        title: oneLine(title, 200),
        summary: oneLine(summary, 640),
        aliases,
        pageCount: doc.pageCount ?? null,
        anchorsWithoutSourceDigest,
        pendingItems,
        pageFramingVersion: pagesMarkdown !== undefined ? 2 : 0,
      }),
    )
    .digest("hex");
}

export async function isCurrent(
  scene: SceneDoc,
  source: CorpusSourceRef,
  title: string,
  summary: string,
  anchors: Anchor[],
  pendingItems: string[],
  wikiDir: string,
  pagesMarkdown?: string,
  rowsMarkdown?: string,
  sourceMarkdown?: string,
) {
  const previous = scene.frontmatter.sources![0]!;
  if (previous.sha256 !== source.sha256 || previous.pageCount !== source.pageCount) return false;
  const pages = scene.details.find((detail) => detail.name === "pages");
  if (
    pagesMarkdown !== undefined
      ? pages?.raw !== pagesMarkdown
      : pages && isGeneratedPageDetail(pages)
  )
    return false;
  const rows = scene.details.find((detail) => detail.name === "rows");
  if (rowsMarkdown !== undefined ? rowsMarkdown !== rows?.raw : rows && isGeneratedRowsDetail(rows))
    return false;
  const src = scene.details.find((d) => d.name === "source");
  if (
    sourceMarkdown !== undefined ? src?.raw !== sourceMarkdown : src && isGeneratedSourceDetail(src)
  )
    return false;
  if (!previous.ingestDigest)
    return (
      scene.frontmatter.title === oneLine(title, 200) &&
      scene.frontmatter.summary === oneLine(summary, 640) &&
      JSON.stringify(scene.frontmatter.anchors ?? []) === JSON.stringify(anchors) &&
      scene.hasPendingConfirmations === Boolean(pendingItems.length)
    );
  if (previous.ingestDigest !== source.ingestDigest) return false;
  for (const anchor of anchors)
    if (anchor.mediaPath) {
      const target = path.resolve(wikiDir, anchor.mediaPath);
      assertTargetWithinRoot(wikiDir, target);
      if (!(await isRegularFile(target))) return false;
    }
  return true;
}
