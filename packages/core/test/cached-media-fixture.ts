import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import { scene } from "./discovery-fixture.js";
import { makeValidDomainMarkdown, makeValidSceneMarkdown } from "./upgrade-fixture.js";

export async function cachedMediaWiki(
  ingested = true,
  mediaPath = "domains/library/survey/plot.PNG",
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-media-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  const doc = scene("survey", "Survey");
  const directory = path.join(root, "domains", doc.id);
  await fs.mkdir(directory, { recursive: true });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGOo/w8AAgABf//RyUkAAAAASUVORK5CYII=",
    "base64",
  );
  const file = path.join(root, mediaPath);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const digest = createHash("sha256").update(png).digest("hex");
  await fs.writeFile(file, png);
  await fs.writeFile(path.join(root, "wiki.config.yaml"), "name: library\n");
  await fs.writeFile(
    path.join(directory, "../index.md"),
    makeValidDomainMarkdown("library", "Library"),
  );
  const frontmatter = {
    ...doc.frontmatter,
    sources: [
      {
        source: "survey",
        path: "Survey.pdf",
        pageCount: 3,
        ...(ingested && { ingestDigest: digest }),
      },
    ],
    anchors: (["figure", "table"] as const).map((kind) => ({
      kind,
      source: "survey",
      file: "Survey.pdf",
      pageRange: [2, 2],
      caption: "Measurements",
      mediaPath,
      mediaSha256: digest.toUpperCase(),
    })),
  };
  const background = "![Measurements](plot.PNG)\n\n| A | B |\n| --- | --- |\n| 1 | 2 |";
  await fs.writeFile(
    path.join(directory, "index.md"),
    makeValidSceneMarkdown(frontmatter, { background }),
  );
  return { root, file, mediaPath, png, directory, sceneId: doc.id };
}
