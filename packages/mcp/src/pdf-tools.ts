import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  isSafeContainedRelativePath,
  resolveLocalSourceDir,
  SHA256_HEX_REGEX,
  toPosixPath,
  type LoadedWiki,
  type SceneDoc,
  type CorpusSourceRef,
} from "@open-livex-wiki/core";
import { z } from "zod";
import { READ_ONLY_ANNOTATIONS, textResult } from "./tool-result.js";

export interface RenderWikiPdfPageOptions {
  sceneId?: string;
  sourceSha256?: string;
  file?: string;
  page: number;
  scale?: number;
  sourcesDir?: string;
  sourcePaths?: Record<string, string>;
}

export type RenderWikiPdfPageErrorCode =
  | "missing_selector"
  | "unknown_scene"
  | "ambiguous_source"
  | "not_a_pdf"
  | "source_unreachable"
  | "source_sha256_mismatch"
  | "page_out_of_range";

interface RenderError {
  ok: false;
  code: RenderWikiPdfPageErrorCode;
  message: string;
  pageCount?: number;
}
export type RenderWikiPdfPageResult =
  | RenderError
  | {
      ok: true;
      sceneId: string;
      source: string;
      file: string;
      page: number;
      pageCount: number;
      width: number;
      height: number;
      nonWhitePixels: number;
      sourceSha256: string;
      mediaSha256: string;
      visualAnchorHandle?: string;
      visualAnchorMediaSha256?: string;
      visualAnchorScopeNote?: string;
      pngBytes: Buffer;
    };

function failure(code: RenderWikiPdfPageErrorCode, message: string): RenderError {
  return { ok: false, code, message };
}

interface Candidate {
  scene: SceneDoc;
  src: CorpusSourceRef;
  file: string;
  realPath: string;
}

async function resolveCandidates(
  wiki: LoadedWiki,
  options: RenderWikiPdfPageOptions,
  digest: string | undefined,
): Promise<(Candidate & { recordedDigest?: string }) | RenderError> {
  const rawId = options.sceneId?.trim();
  const id = rawId ? toPosixPath(rawId) : undefined;
  const scenes = id === undefined ? wiki.scenes.values() : [wiki.scenes.get(id)];
  const rawFile = options.file?.trim();
  const file = rawFile ? toPosixPath(rawFile).toLowerCase() : undefined;
  const candidates: Candidate[] = [];
  let mismatched = false;
  for (const scene of scenes) {
    if (!scene) return failure("unknown_scene", `Unknown scene ${id}`);
    for (const src of scene.frontmatter.sources ?? []) {
      const rel = toPosixPath(src.path ?? "");
      if (
        file !== undefined &&
        rel.toLowerCase() !== file &&
        path.posix.basename(rel).toLowerCase() !== file
      )
        continue;
      if (digest && src.sha256?.toLowerCase() !== digest && !(id !== undefined && !src.sha256)) {
        mismatched = true;
        continue;
      }
      if (!isSafeContainedRelativePath(rel))
        return failure("source_unreachable", `Missing or unsafe source path in ${scene.id}`);
      if (path.extname(rel).toLowerCase() !== ".pdf")
        return failure("not_a_pdf", `Expected a PDF source: ${rel}`);
      const dir = resolveLocalSourceDir(wiki, src.source, options);
      if (!dir) return failure("source_unreachable", `Source directory unavailable: ${src.source}`);
      try {
        const root = await fs.realpath(dir);
        const realPath = await fs.realpath(path.resolve(root, rel));
        if (
          !isSafeContainedRelativePath(path.relative(root, realPath)) ||
          !(await fs.stat(realPath)).isFile()
        )
          return failure(
            "source_unreachable",
            `Expected a regular file within the source directory: ${rel}`,
          );
        candidates.push({ scene, src, file: rel, realPath });
      } catch (error) {
        return failure("source_unreachable", `Cannot resolve ${rel}: ${String(error)}`);
      }
    }
  }
  if (!candidates.length)
    return id !== undefined && mismatched
      ? failure("source_sha256_mismatch", "Digest does not match the scene source.")
      : failure("unknown_scene", "No scene source matches the selector.");
  const paths = new Set(candidates.map((c) => c.realPath));
  const digests = new Set(
    candidates.flatMap((c) => (c.src.sha256 ? [c.src.sha256.toLowerCase()] : [])),
  );
  if (paths.size > 1 || digests.size > 1)
    return failure(
      "ambiguous_source",
      "Multiple sources match: " +
        [...new Set(candidates.map((c) => c.scene.id))].sort().join(", "),
    );
  candidates.sort((a, b) => a.scene.id.localeCompare(b.scene.id));
  const chosen =
    candidates.find(({ scene }) =>
      scene.frontmatter.anchors?.some(
        ({ pageRange }) =>
          pageRange && pageRange[0] <= options.page && options.page <= pageRange[1],
      ),
    ) ?? candidates[0]!;
  return { ...chosen, recordedDigest: [...digests][0] };
}

export async function renderWikiPdfPage(
  wiki: LoadedWiki,
  options: RenderWikiPdfPageOptions,
): Promise<RenderWikiPdfPageResult> {
  const sceneId = options.sceneId?.trim() || undefined;
  const file = options.file?.trim() || undefined;
  const digest = options.sourceSha256?.trim().toLowerCase() || undefined;
  const sourcesDir = options.sourcesDir?.trim() || undefined;
  const normalizedOptions: RenderWikiPdfPageOptions = {
    ...options,
    sceneId,
    file,
    sourceSha256: digest,
    sourcesDir,
  };
  if (!sceneId && !digest && !file)
    return failure("missing_selector", "Provide a scene ID, source SHA-256 or filename.");
  const { page } = options;
  if (!Number.isSafeInteger(page) || page < 1)
    return failure("page_out_of_range", "Page must be a positive integer.");
  if (digest !== undefined && !SHA256_HEX_REGEX.test(digest))
    return failure("source_sha256_mismatch", "Expected a 64-character SHA-256 digest.");
  const candidate = await resolveCandidates(wiki, normalizedOptions, digest);
  if ("code" in candidate) return candidate;
  const { scene, src, file: matchedFile, realPath } = candidate;
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(realPath);
  } catch (error) {
    return failure("source_unreachable", `Cannot read ${matchedFile}: ${String(error)}`);
  }
  if (!bytes.subarray(0, 1024).includes("%PDF-"))
    return failure("not_a_pdf", `Missing PDF signature in ${matchedFile}`);
  const sourceSha256 = createHash("sha256").update(bytes).digest("hex");
  if (
    (candidate.recordedDigest && sourceSha256 !== candidate.recordedDigest) ||
    (digest && sourceSha256 !== digest)
  )
    return failure(
      "source_sha256_mismatch",
      `Source bytes differ from the expected SHA-256 for ${matchedFile}`,
    );
  const { openPdf, renderPdfPagePng } = await import("./pdf-runtime.js");
  const task = await openPdf(bytes);
  try {
    const pdf = await task.promise;
    const pageCount = pdf.numPages;
    if (page > pageCount)
      return {
        ...failure("page_out_of_range", "Requested page exceeds the PDF page count."),
        pageCount,
      };
    const pdfPage = await pdf.getPage(page);
    try {
      const { data: pngBytes, ...metrics } = await renderPdfPagePng(pdfPage, options.scale);
      const tampered = new Set(scene.tamperedMediaAnchorIndices ?? []);
      const visualAnchor = (scene.frontmatter.anchors ?? []).find(
        (a, idx) =>
          !tampered.has(idx) &&
          a.kind === "figure" &&
          a.pageRange?.[0] === page &&
          a.pageRange?.[1] === page &&
          (a.scopeNote === "hybrid_page_with_unindexed_raster" ||
            a.scopeNote === "scanned_page_without_text_layer") &&
          typeof a.mediaSha256 === "string" &&
          SHA256_HEX_REGEX.test(a.mediaSha256),
      );
      return {
        ok: true,
        sceneId: scene.id,
        source: src.source,
        file: matchedFile,
        page,
        pageCount,
        ...metrics,
        sourceSha256,
        mediaSha256: createHash("sha256").update(pngBytes).digest("hex"),
        ...(visualAnchor?.handle ? { visualAnchorHandle: visualAnchor.handle } : {}),
        ...(visualAnchor?.mediaSha256 ? { visualAnchorMediaSha256: visualAnchor.mediaSha256 } : {}),
        ...(visualAnchor?.scopeNote ? { visualAnchorScopeNote: visualAnchor.scopeNote } : {}),
        pngBytes,
      };
    } finally {
      pdfPage.cleanup();
    }
  } catch (error) {
    return failure(
      error instanceof Error && error.name === "InvalidPDFException"
        ? "not_a_pdf"
        : "source_unreachable",
      `Cannot render ${matchedFile}: ${String(error)}`,
    );
  } finally {
    await task.destroy();
  }
}

export function registerPdfTools(server: McpServer, resolveWiki: () => Promise<LoadedWiki>) {
  server.registerTool(
    "render_pdf_page",
    {
      description:
        "Render one physical page of a local PDF after checking its source SHA-256. Returns PNG pixels, digests, and any pinned visualAnchorMediaSha256 for visual citation grounding.",
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        sceneId: z.string().optional(),
        sourceSha256: z.string().optional(),
        file: z.string().optional(),
        page: z.number().int().min(1),
        scale: z.number().min(0.25).max(4).optional(),
        sourcesDir: z.string().optional(),
      },
    },
    async (options) => {
      const result = await renderWikiPdfPage(await resolveWiki(), options);
      if (!result.ok) {
        const { code, ...details } = result;
        return textResult(JSON.stringify({ ...details, error: code }), true);
      }
      const { pngBytes, ...metadata } = result;
      return {
        content: [
          { type: "text", text: JSON.stringify(metadata) },
          { type: "image", mimeType: "image/png", data: pngBytes.toString("base64") },
        ],
      };
    },
  );
}
