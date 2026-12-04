import fs from "node:fs/promises";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import {
  evaluateRouteCoverage,
  loadWiki,
  querySceneTableRows,
  verifyEvidenceCitations,
} from "@open-livex-wiki/core";
import { compositePdfPageSurface } from "../src/commands/ingest-docs/pdf-compositor.js";
import { extractPdf } from "../src/commands/ingest-docs/pdf-extractor.js";
import { MAX_INLINE_TABLE_BYTES } from "../src/commands/ingest-docs/tabular.js";
import { setup } from "./ingestion-workspace.js";
import { buildPdf } from "./native-fixtures.js";
import { runCli } from "../src/index.js";

function panelPdf() {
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
  ];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => 4 + 2 * i + " 0 R").join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const image = 4 + 2 * pages.length;
  for (const stream of pages) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 320] /Resources << /Font << /F1 3 0 R >> /XObject << /A ${image} 0 R /B ${image + 1} 0 R /C ${image + 2} 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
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
  expect(warnings.join(" ")).toContain("1 hybrid text+raster page(s)");
  const loaded = await loadWiki(wiki);
  const scene = loaded.scenes.get(scenes[0].id)!;
  async function pixels(page: number) {
    const anchor = scene.frontmatter.anchors!.find((a) =>
      a.mediaPath?.endsWith("/page-" + page + ".png"),
    )!;
    const png = await fs.readFile(path.join(wiki, anchor.mediaPath!));
    expect([png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([480, 320, 2]);
    const offset = png.indexOf("IDAT");
    const data = inflateSync(png.subarray(offset + 4, offset + 4 + png.readUInt32BE(offset - 4)));
    return (x: number, y: number) =>
      Array.from(data.subarray(y * 1441 + 1 + x * 3, y * 1441 + 4 + x * 3));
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

it("interpolates scaled RGBA samples with premultiplied opacity and applies transforms to repeated stencils", async () => {
  const ops = {
    save: 1,
    restore: 2,
    transform: 3,
    paintInlineImageXObject: 4,
    setFillRGBColor: 5,
    paintImageMaskXObjectRepeat: 6,
  };
  const image = {
    width: 2,
    height: 1,
    kind: 3,
    data: Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 0]),
  };
  const mask = { width: 2, height: 1, kind: 1, data: Uint8Array.of(0x40) };
  const result = await compositePdfPageSurface({
    viewport: { width: 4, height: 2, transform: [1, 0, 0, -1, 0, 2] },
    ops,
    fnArray: [1, 3, 4, 2, 5, 6],
    argsArray: [
      [],
      [4, 0, 0, 1, 0, 1],
      [image],
      [],
      ["#123"],
      [{ data: "mask" }, 2, 0, 0, 1, new Float32Array([0, 0, 2, 0])],
    ],
    resolveRaster: async (ref) => (ref === "mask" ? mask : undefined),
  });
  expect([...result.data]).toEqual([
    255, 0, 0, 255, 64, 64, 255, 191, 191, 255, 255, 255, 17, 34, 51, 255, 255, 255, 17, 34, 51,
    255, 255, 255,
  ]);
});

it("distinguishes winding rules on nested paths and blends with saved fill color", async () => {
  const ops = { constructPath: 1, rectangle: 2, fill: 3, eoFill: 4, setFillRGBColor: 5 };
  for (const paint of [3, 4]) {
    const result = await compositePdfPageSurface({
      viewport: { width: 4, height: 4, transform: [1, 0, 0, 1, 0, 0] },
      ops,
      fnArray: [5, 1, paint],
      argsArray: [
        ["rgba(0,0,0,0.5)"],
        [
          [2, 2],
          [0, 0, 4, 4, 1, 1, 2, 2],
        ],
        [],
      ],
      resolveRaster: async () => undefined,
    });
    expect(result.data[0]).toBe(128);
    expect(result.data[15]).toBe(paint === 3 ? 128 : 255);
  }
});

it("rotates grayscale pixels and places repeated images using the current transform", async () => {
  const image = { width: 2, height: 2, data: Uint8Array.of(10, 20, 30, 40) };
  const result = await compositePdfPageSurface({
    viewport: { width: 4, height: 2, transform: [0, 1, 1, 0, 0, 0] },
    ops: { paintImageXObjectRepeat: 1 },
    fnArray: [1],
    argsArray: [["panel", 2, 2, Float32Array.of(0, 0, 0, 2)]],
    resolveRaster: async (ref) => (ref === "panel" ? image : undefined),
  });
  expect([...result.data]).toEqual([30, 10, 30, 10, 40, 20, 40, 20].flatMap((v) => [v, v, v]));
});

it("flattens packed curves and restores color and opacity across paint operations", async () => {
  const ops = {
    setFillColor: 1,
    constructPath: 2,
    fill: 3,
    save: 4,
    restore: 5,
    setFillTransparent: 6,
    rectangle: 7,
    stroke: 8,
    paintSolidColorImageMask: 9,
  };
  const shape = Float32Array.of(0, 0, 4, 2, 0, 0, 4, 0, 4, 4, 3, 2, 8, 0, 4, 4, 4);
  const canvas = await compositePdfPageSurface({
    viewport: { width: 6, height: 7, transform: [1, 0, 0, 1, 0, 0] },
    ops,
    fnArray: [1, 2, 4, 6, 7, 3, 5, 7, 8, 3, 9],
    argsArray: [
      [[0, 0.5, 1]],
      [ops.fill, [shape]],
      [],
      [],
      [0, 0, 6, 7],
      [],
      [],
      [0, 0, 6, 7],
      [],
      [],
      [],
    ],
    resolveRaster: async () => undefined,
  });
  const pixel = (x: number, y: number) => [
    ...canvas.data.slice((y * 6 + x) * 3, (y * 6 + x + 1) * 3),
  ];
  for (const [x, y] of [
    [0, 0],
    [2, 2],
    [2, 5],
  ])
    expect(pixel(x, y)).toEqual([0, 128, 255]);
  for (const [x, y] of [
    [0, 1],
    [2, 6],
    [5, 4],
  ])
    expect(pixel(x, y)).toEqual([255, 255, 255]);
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
