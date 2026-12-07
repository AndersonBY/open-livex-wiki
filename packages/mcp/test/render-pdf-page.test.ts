import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it, onTestFinished } from "vitest";
import { corpus, scene } from "../../core/test/discovery-fixture.js";
import { pdf } from "../../cli/test/native-fixtures.js";
import { createWikiMcpServer, renderWikiPdfPage } from "../src/index.js";

it("delivers a physical page over MCP and verifies every available source pin before rendering", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-page-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "archive");
  await fs.mkdir(dir);
  const bytes = pdf(["Front", "Notes"]);
  const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  const sha = hash(bytes),
    file = "guide.pdf";
  await fs.writeFile(path.join(dir, file), bytes);
  const first = scene("alpha", "Cover"),
    second = scene("beta", "Notes");
  const pinnedVisualSha = "d".repeat(64);
  first.frontmatter.sources = [{ source: "archive", path: file, sha256: sha }];
  second.frontmatter.sources = [{ source: "archive", path: file }];
  second.frontmatter.anchors = [
    { kind: "section", file, pageRange: [2, 2] },
    {
      kind: "figure",
      file,
      handle: "FIG-NOTES-1",
      assetId: "page-2",
      pageRange: [2, 2],
      mediaPath: "domains/archive/beta/assets/page-2.png",
      mediaSha256: pinnedVisualSha,
      scopeNote: "hybrid_page_with_unindexed_raster",
    },
  ];
  const wiki = corpus(first, second);
  const server = createWikiMcpServer({ wikiDir: root, wiki });
  const client = new Client({ name: "pdf-reader", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  onTestFinished(async () => {
    await client.close();
    await server.close();
  });
  const call = async (selectors: Record<string, string | number>) => {
    const result = await client.callTool({
      name: "render_pdf_page",
      arguments: { page: 2, sourcesDir: root, ...selectors },
    });
    const [text, image] = result.content as {
      type: string;
      text?: string;
      data?: string;
      mimeType?: string;
    }[];
    return { error: result.isError, metadata: JSON.parse(text.text!), image };
  };
  const success = await call({ file: "GUIDE.PDF", scale: 0.5 });
  expect(success.error).toBeFalsy();
  expect(success.image).toMatchObject({ type: "image", mimeType: "image/png" });
  const png = Buffer.from(success.image.data!, "base64");
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(success.metadata).toMatchObject({
    ok: true,
    sceneId: second.id,
    source: "archive",
    file,
    page: 2,
    pageCount: 2,
    width: 250,
    height: 250,
    sourceSha256: sha,
    mediaSha256: hash(png),
    visualAnchorHandle: "FIG-NOTES-1",
    visualAnchorMediaSha256: pinnedVisualSha,
    visualAnchorScopeNote: "hybrid_page_with_unindexed_raster",
  });
  expect(success.metadata.nonWhitePixels).toBeGreaterThan(0);

  // Blank optional selectors should be treated as omitted when another valid selector is given
  const blankOpt = await call({ sceneId: second.id, file: "", sourceSha256: " " });
  expect(blankOpt.error).toBeFalsy();
  expect(blankOpt.metadata.visualAnchorMediaSha256).toBe(pinnedVisualSha);

  // End-to-end visual citation verification over MCP verify_citations using visualAnchorMediaSha256
  const verifyRes = await client.callTool({
    name: "verify_citations",
    arguments: {
      citations: [
        {
          ref: `${second.id}#p2`,
          quote: "Pixel-only chart reading: 42%",
          mediaSha256: blankOpt.metadata.visualAnchorMediaSha256,
        },
      ],
    },
  });
  expect(verifyRes.isError).toBeFalsy();
  const verifyJson = JSON.parse(
    ((verifyRes.content as { type: string; text?: string }[])[0]?.text ?? "{}") as string,
  );
  expect(verifyJson.valid).toBe(true);
  expect(verifyJson.results[0]).toMatchObject({
    valid: true,
    provenanceStatus: "verified_visual_anchor",
    matchedSourceSha256: pinnedVisualSha,
  });

  for (const [input, expected] of [
    [{ sceneId: first.id, sourceSha256: "0".repeat(64) }, { error: "source_sha256_mismatch" }],
    [
      { sourceSha256: sha.toUpperCase(), page: 3 },
      { error: "page_out_of_range", pageCount: 2 },
    ],
    [{ file: "absent.pdf" }, { error: "unknown_scene" }],
    [{}, { error: "missing_selector" }],
  ] as const) {
    const reply = await call(input);
    expect(reply).toMatchObject({ error: true, metadata: { ok: false, ...expected } });
    expect(reply.image).toBeUndefined();
  }
  second.frontmatter.sources[0]!.sha256 = "1".repeat(64);
  expect((await call({ file })).metadata).toMatchObject({ error: "ambiguous_source" });
  delete second.frontmatter.sources[0]!.sha256;
  await fs.mkdir(path.join(dir, "copy"));
  await fs.writeFile(path.join(dir, "copy", file), bytes);
  second.frontmatter.sources[0]!.path = "copy/" + file;
  expect((await call({ file })).metadata).toMatchObject({ error: "ambiguous_source" });
  second.frontmatter.sources[0]!.path = file;
  await fs.appendFile(path.join(dir, file), "\n");
  expect((await call({ file })).metadata).toMatchObject({ error: "source_sha256_mismatch" });
  const outside = path.join(root, "other");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, file), bytes);
  await fs.symlink(outside, path.join(dir, "linked"), "junction");
  second.frontmatter.sources[0]!.path = "linked/" + file;
  expect(
    await renderWikiPdfPage(wiki, { sceneId: second.id, page: 1, sourcePaths: { archive: dir } }),
  ).toMatchObject({ ok: false, code: "source_unreachable" });
  await fs.writeFile(path.join(dir, "empty.pdf"), "plain text");
  second.frontmatter.sources[0]!.path = "empty.pdf";
  expect((await call({ sceneId: second.id })).metadata).toMatchObject({ error: "not_a_pdf" });
});
