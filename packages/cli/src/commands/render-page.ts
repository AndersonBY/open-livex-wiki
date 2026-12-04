import fs from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import { loadWiki } from "@open-livex-wiki/core";
import { renderWikiPdfPage } from "@open-livex-wiki/mcp";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import { resolveCliWikiAndRepos } from "../repo-utils.js";

interface Options {
  scene?: string;
  sha256?: string;
  file?: string;
  page: string;
  scale?: string;
  out?: string;
  sourcesDir?: string;
  wiki?: string;
  json?: boolean;
}

export function registerRenderPageCommand(program: Command, ctx: CliContext) {
  program
    .command("render-page [sceneId]")
    .description("Render one physical PDF page and report its source and PNG digests")
    .option("--scene <sceneId>", "Scene ID")
    .option("--sha256 <hex>", "Expected source SHA-256")
    .option("--file <file>", "Source filename or relative path")
    .requiredOption("-p, --page <number>", "Physical page number, starting at 1")
    .option("--scale <number>", "Render scale (0.25–4)")
    .option("-o, --out <pngPath>", "Write the rendered PNG to this path")
    .option("--sources-dir <dir>", "Parent directory of source collections")
    .option("-w, --wiki <dir>", "Wiki directory")
    .option("--json", "Output JSON")
    .action(async (sceneId: string | undefined, opts: Options) => {
      function fail(error: string, message: string, pageCount?: number) {
        ctx.exitCode = 1;
        if (opts.json) writeJson(ctx.io, { ok: false, error, message, pageCount });
        else writeErrorLine(ctx.io, message);
      }
      const scale = opts.scale === undefined ? undefined : Number(opts.scale);
      if (scale !== undefined && !(scale >= 0.25 && scale <= 4))
        return fail("invalid_scale", "Scale must be between 0.25 and 4.");
      if (sceneId && opts.scene && sceneId !== opts.scene)
        return fail("unknown_scene", "Conflicting scene selectors.");
      try {
        const { wikiDir } = await resolveCliWikiAndRepos({ wiki: opts.wiki });
        const result = await renderWikiPdfPage(await loadWiki(wikiDir), {
          sceneId: sceneId ?? opts.scene,
          sourceSha256: opts.sha256,
          file: opts.file,
          page: Number(opts.page),
          scale,
          sourcesDir: opts.sourcesDir,
        });
        if (!result.ok) return fail(result.code, result.message, result.pageCount);
        const { pngBytes, ...metadata } = result;
        const outPath = opts.out && path.resolve(opts.out);
        if (outPath) {
          await fs.mkdir(path.dirname(outPath), { recursive: true });
          await fs.writeFile(outPath, pngBytes);
        }
        if (opts.json) writeJson(ctx.io, { ...metadata, outPath });
        else
          writeLine(
            ctx.io,
            `${metadata.file} page ${metadata.page}/${metadata.pageCount} (${metadata.width} × ${metadata.height})${outPath ? ` → ${outPath}` : ""}`,
          );
      } catch (error) {
        fail("io_error", error instanceof Error ? error.message : String(error));
      }
    });
}
