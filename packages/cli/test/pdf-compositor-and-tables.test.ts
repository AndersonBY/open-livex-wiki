import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { expect, it } from "vitest";
import {
  evaluateRouteCoverage,
  loadWiki,
  querySceneTableRows,
  verifyEvidenceCitations,
} from "@open-livex-wiki/core";
import { extractPdf } from "../src/commands/ingest-docs/pdf-extractor.js";
import { MAX_INLINE_TABLE_BYTES } from "../src/commands/ingest-docs/tabular.js";
import { setup } from "./ingestion-workspace.js";
import { buildPdf } from "./native-fixtures.js";
import { runCli } from "../src/index.js";

function panelPdf(extra: string[] = [], rotateLast = false) {
  const top = "q 32 0 0 16 4 284 cm /A Do Q",
    bottom = "q 32 0 0 16 4 20 cm /B Do Q";
  const header = "BT /F1 12 Tf 10 309 Td (Station temperature) Tj ET";
  const pages = [
    top + " " + bottom,
    header + " " + top,
    top + " 1 g 4 284 32 16 re f " + bottom,
    bottom,
    "",
    header,
    header + " q 2 0 0 2 10 10 cm /C Do Q",
    ...extra,
  ];
  return pagesPdf(pages, rotateLast);
}

function pagesPdf(pages: string[], rotateLast = false) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => 4 + 2 * i + " 0 R").join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const image = 4 + 2 * pages.length;
  for (const [i, stream] of pages.entries()) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /Rotate ${rotateLast && i === pages.length - 1 ? 90 : 0} /MediaBox [0 0 480 320] /Resources << /Font << /F1 3 0 R >> /XObject << /A ${image} 0 R /B ${image + 1} 0 R /C ${image + 2} 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
    );
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  for (const [w, h, upper, lower] of [
    [32, 16, "ff0000", "00ff00"],
    [32, 16, "0000ff", "ffff00"],
    [2, 2, "888888", "333333"],
  ] as const) {
    const pixels = upper.repeat((w * h) / 2) + lower.repeat((w * h) / 2) + ">";
    objects.push(
      `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${pixels.length} >>\nstream\n${pixels}\nendstream`,
    );
  }
  return buildPdf(objects);
}
it("renders physical PDF panels upright, respects overpainting, and scopes hybrid evidence to missing page terms", async () => {
  const { docs, wiki, run } = await setup();
  const pdf = panelPdf();
  const extracted = await extractPdf(pdf);
  expect(extracted).toMatchObject({ scannedPages: [1, 3, 4], hybridPages: [2] });
  await fs.writeFile(path.join(docs, "register.pdf"), pdf);
  const { warnings, scenes } = await run("directory");
  expect(warnings.join(" ")).toContain("1 hybrid page(s) with text and unindexed graphics");
  const loaded = await loadWiki(wiki);
  const scene = loaded.scenes.get(scenes[0].id)!;
  async function pixels(page: number) {
    const anchor = scene.frontmatter.anchors!.find((a) =>
      a.mediaPath?.endsWith("/page-" + page + ".png"),
    )!;
    const png = await fs.readFile(path.join(wiki, anchor.mediaPath!));
    const { width, height, pixel } = await decodePixels(png);
    expect([width, height]).toEqual([480, 320]);
    return pixel;
  }
  const visible = await pixels(1),
    covered = await pixels(3);
  expect(visible(4, 20)).toEqual([255, 0, 0]);
  expect(visible(35, 35)).toEqual([0, 255, 0]);
  for (let y = 20; y < 36; y++)
    for (let x = 4; x < 36; x++) expect(covered(x, y)).toEqual([255, 255, 255]);
  for (const pixel of [visible, covered]) {
    expect(pixel(4, 284)).toEqual([0, 0, 255]);
    expect(pixel(35, 299)).toEqual([255, 255, 0]);
  }
  for (const [query, page] of [
    ["page 1", 1],
    ["page 3", 3],
    ["page 4", 4],
    ["what is pressure on page 2", 2],
    ["page 2", 2],
    ["which temperatures appear on page 2", 0],
    ["pressure page 5", 0],
    ["temperature page 6", 0],
    ["temperature page 7", 0],
    ["temperature", 0],
  ] as const) {
    const route = evaluateRouteCoverage(loaded, { query: "register.pdf " + query });
    expect(route.decision, query + " " + route.reasons).toBe(
      page ? "escalate_to_agent" : "fast_path",
    );
    expect(!!route.requiresLivePixelInspection).toBe(!!page);
    const media = route.evidenceHandles.filter((h) => h.mediaPath);
    expect(media.map((h) => path.basename(h.mediaPath!))).toEqual(
      page ? ["page-" + page + ".png"] : [],
    );
    if (page) expect(route.evidenceHandles[0]).toBe(media[0]);
    if (page === 2) expect(media[0].scopeNote).toBe("hybrid_page_with_unindexed_raster");
  }
});

async function decodePixels(png: Buffer) {
  const image = await loadImage(png);
  const { width, height } = image;
  const ctx = createCanvas(width, height).getContext("2d");
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, width, height);
  return {
    width,
    height,
    pixel: (x: number, y: number) =>
      Array.from(data.subarray((width * y + x) * 4, (width * y + x) * 4 + 3)),
  };
}

it("retains text pages with substantial vector ink and skips clips, white fills and divider rules", async () => {
  const header = "BT /F1 12 Tf 10 309 Td (Readings) Tj ET ";
  const pages = [
    "0.2 g 20 30 65 40 re f",
    "2 w 10 20 m 470 20 l S",
    "0 0 240 200 re W n",
    "1 1 1 rg 5 5 400 200 re f",
    "q 0.02 0 0 0.02 0 0 cm 10 10 60 60 re f Q",
    "q 1 g 5 5 400 200 re f Q 0.4 g 20 30 65 110 re f",
    "1 g 0 G 3 w 20 30 65 40 re B",
    "1 G 20 20 m 50 90 l S",
  ].map((ops) => header + ops);
  const result = await extractPdf(panelPdf(pages));
  expect(result).toMatchObject({ hybridPages: [2, 8, 13, 14] });
});

it("ingests distributed scatter dots and narrow bars but skips pages of thin rules", async () => {
  const { docs, wiki, run } = await setup();
  const marks = (sizes: [number, number][]) =>
    sizes
      .map(
        ([width, height], i) =>
          `q 1 0 0 1 ${10 + i * 12} ${20 + (i % 3) * 20} cm 0 0 ${width} ${height} re f Q`,
      )
      .join(" ");
  const pages = [
    marks(Array.from({ length: 7 }, () => [5, 5])),
    marks([30, 50, 70, 95].map((height) => [4, height])),
    marks([0.24, 0.5, 0.5, 0.5].map((h) => [150, h])),
    marks(Array.from({ length: 4 }, () => [200, 2.16])),
  ].map((ops) => "BT /F1 12 Tf 10 300 Td (Station readings) Tj ET " + ops);
  await fs.writeFile(path.join(docs, "charts.pdf"), pagesPdf(pages));
  const { scenes } = await run("directory");
  const scene = (await loadWiki(wiki)).scenes.get(scenes[0]!.id)!;
  expect(await fs.readdir(path.join(path.dirname(scene.filePath), "assets"))).toEqual([
    "page-1.png",
    "page-2.png",
  ]);
  expect(scene.details.find((d) => d.name === "pages")!.raw).not.toContain("olw-page-raw-map");
});

it("renders a selected source page through the CLI and reports digest failures as JSON", async () => {
  const { wiki, docs, run } = await setup();
  const bytes = panelPdf();
  await fs.writeFile(path.join(docs, "notes.pdf"), bytes);
  const { scenes } = await run("directory");
  let output = "";
  const invoke = async (...args: string[]) => {
    output = "";
    const code = await runCli(["render-page", ...args, "--wiki", wiki, "--json"], {
      io: {
        stdout: (s) => {
          output += s;
        },
        stderr: (s) => {
          throw new Error(s);
        },
      },
    });
    return { code, meta: JSON.parse(output) };
  };
  const out = path.join(wiki, "exports", "p6.png");
  const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  const rendered = await invoke(scenes[0]!.id, "--page", "6", "--out", out);
  expect(rendered).toMatchObject({
    code: 0,
    meta: {
      ok: true,
      page: 6,
      pageCount: 7,
      sourceSha256: hash(bytes),
      mediaSha256: hash(await fs.readFile(out)),
      outPath: out,
    },
  });
  expect(rendered.meta).not.toHaveProperty("pngBytes");
  expect(
    await invoke("--scene", scenes[0]!.id, "--sha256", "0".repeat(64), "-p", "1"),
  ).toMatchObject({ code: 1, meta: { error: "source_sha256_mismatch" } });
});

it("renders glyphs, strokes, clipping, vector-only ink and page rotation", async () => {
  const raster = "q 100 0 0 50 0 0 cm /A Do Q";
  const pdf = panelPdf(
    [
      raster + " 1 g 0 0 480 320 re f 0 g BT /F1 42 Tf 12 22 Td (FINAL: 64 kg) Tj ET",
      raster + " 1 g 0 0 480 320 re f 8 w 20 20 m 80 20 l S",
      "q 10 0 15 50 re W n " + raster + " Q",
      "0 0 1 rg 20 20 80 80 re f",
      "1 g 0 0 480 320 re f",
      raster,
    ],
    true,
  );
  const extracted = await extractPdf(pdf);
  if (!extracted.isPdf) throw new Error("Missing PDF");
  const page = async (n: number) =>
    decodePixels(extracted.images.find((img) => img.pageRange?.[0] === n)!.data);
  const glyphs = await page(8);
  let ink = 0;
  for (let y = 245; y < 320; y++)
    for (let x = 0; x < 320; x++) if (glyphs.pixel(x, y)[0] < 250) ink++;
  expect(ink).toBeGreaterThan(1000);
  expect((await page(9)).pixel(50, 300)).toEqual([0, 0, 0]);
  const clip = await page(10);
  expect(clip.pixel(15, 280)).toEqual([255, 0, 0]);
  expect(clip.pixel(30, 280)).toEqual([255, 255, 255]);
  const rotated = await page(13);
  expect([rotated.width, rotated.height]).toEqual([320, 480]);
  expect(rotated.pixel(40, 10)).toEqual([255, 0, 0]);
  expect(rotated.pixel(10, 10)).toEqual([0, 255, 0]);
  const { docs, wiki, run } = await setup();
  await fs.writeFile(path.join(docs, "plates.pdf"), pdf);
  await run("directory");
  const loaded = await loadWiki(wiki);
  for (const n of [11, 12]) {
    const route = evaluateRouteCoverage(loaded, { query: "plates.pdf page " + n });
    expect(route.decision).toBe(n === 11 ? "escalate_to_agent" : "fast_path");
    expect(Boolean(route.requiresLivePixelInspection)).toBe(n === 11);
    expect(route.evidenceHandles.some((h) => h.mediaPath)).toBe(n === 11);
  }
});

it("preserves title and quote boundaries when the file stem is opaque", async () => {
  const { docs, wiki, run } = await setup();
  const title = "Pier Survey",
    intro = "Sampling starts at dawn.",
    quote = "Close the eastern gate after inspection.";
  await fs.writeFile(
    path.join(docs, "code-99.md"),
    `# ${title}\n\n${intro}\n\n## Decision\n\n${quote}`,
  );
  await run("directory");
  const loaded = await loadWiki(wiki),
    scene = loaded.scenes.get("library/pier-survey")!;
  expect(scene.frontmatter.summary).toBe(title + " — " + intro + " Decision: " + quote);
  const route = evaluateRouteCoverage(loaded, { query: title });
  expect(route.evidenceHandles[0].sceneTitle).toBe(title);
  for (const legacy of [false, true]) {
    if (legacy) scene.content = scene.content.replace(intro, scene.frontmatter.summary);
    for (const text of [title, intro, scene.frontmatter.summary.split("Decision: ")[1]])
      expect(verifyEvidenceCitations([scene], [{ sceneId: scene.id, quote: text }]).valid).toBe(
        true,
      );
    for (const text of ["Decision: " + quote, title + " — " + intro])
      expect(verifyEvidenceCitations([scene], [{ sceneId: scene.id, quote: text }]).valid).toBe(
        false,
      );
  }
});

it("escalates an oversized tabular source with an explicit row budget warning", async () => {
  const { docs, wiki, run } = await setup(),
    file = "station-ledger.csv";
  const bytes = Buffer.alloc(MAX_INLINE_TABLE_BYTES + 1, 65);
  bytes.write("station,value\n");
  await fs.writeFile(path.join(docs, file), bytes);
  await fs.writeFile(
    path.join(docs, "station-guide.md"),
    "# Station Guide\n\nRefer to the station ledger for inspection dates.",
  );
  const { warnings } = await run("directory");
  expect(warnings.join(" ")).toContain(
    `(${bytes.length} bytes) exceeds inline row budget (${MAX_INLINE_TABLE_BYTES} bytes)`,
  );
  const loaded = await loadWiki(wiki),
    scene = loaded.scenes.get("library/station-ledger")!;
  expect(scene.pendingItems.join(" ")).toContain("inspect the raw source file");
  expect(querySceneTableRows(scene)).toBeUndefined();
  expect(evaluateRouteCoverage(loaded, { query: "station-guide" }).decision).toBe("fast_path");
  expect(evaluateRouteCoverage(loaded, { query: "station-ledger" }).decision).toBe(
    "escalate_to_agent",
  );
});

it.each([
  ["csv", ","],
  ["tsv", "\t"],
])("returns exact ranged and neighboring %s records through core and CLI", async (ext, d) => {
  const { docs, wiki, run } = await setup();
  const raw = [
    "a" + d + "note",
    "1" + d + "start",
    "2" + d + '"Second, ""entry""\r\n  continued"',
    "3" + d + "next",
    "4" + d + "last  ",
  ];
  await fs.writeFile(path.join(docs, "scale-ticket." + ext), raw.join("\r\n"));
  await run("directory");
  const scene = (await loadWiki(wiki)).scenes.get("library/scale-ticket")!;
  const r = querySceneTableRows(scene, {
    query: "continued SECOND",
    rowRange: [1, 2],
    contextRows: 1,
    limit: 2,
  });
  expect(r).toMatchObject({
    totalRows: 4,
    matchedCount: 3,
    truncated: true,
    matches: [
      { rowNumber: 1, rawLine: raw[1] },
      { rowNumber: 2, rawLine: raw[2], cells: ["2", 'Second, "entry"\r\n  continued'] },
    ],
  });
  expect(querySceneTableRows(scene, { rowRange: [4, 4] })?.matches[0].rawLine).toBe(raw[4]);
  expect(querySceneTableRows(scene, { rowRange: [2, 3], contextRows: 1 })).toMatchObject({
    matchedCount: 4,
    truncated: false,
    matches: raw.slice(1).map((rawLine, index) => ({ rowNumber: index + 1, rawLine })),
  });
  expect(querySceneTableRows(scene, { query: "no matching row" })).toMatchObject({
    matchedCount: 0,
    totalRows: 4,
    matches: [],
  });
  let output = "";
  const code = await runCli(
    [
      "rows",
      scene.id,
      "--wiki",
      wiki,
      "--query",
      "continued SECOND",
      "--range",
      "1:2",
      "--context",
      "1",
      "--limit",
      "2",
      "--json",
    ],
    {
      io: {
        stdout: (s) => {
          output += s;
        },
        stderr: (s) => {
          throw new Error(s);
        },
      },
    },
  );
  expect(code).toBe(0);
  expect(JSON.parse(output)).toEqual(r);
});
