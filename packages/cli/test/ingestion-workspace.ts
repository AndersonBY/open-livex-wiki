import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import { ingestDocs } from "../src/commands/ingest-docs.js";

export async function setup() {
  const wiki = await fs.mkdtemp(path.join(os.tmpdir(), "olw-native-"));
  onTestFinished(() => fs.rm(wiki, { recursive: true, force: true }));
  const docs = path.join(wiki, "inputs");
  await fs.mkdir(docs);
  await fs.writeFile(path.join(wiki, "wiki.config.yaml"), "name: library\ndomainsDir: domains\n");
  const manifest = path.join(docs, "manifest.json");
  return {
    docs,
    wiki,
    manifest,
    run: (mode: "directory" | "manifest") =>
      ingestDocs(mode === "directory" ? docs : manifest, {
        wiki,
        domain: "library",
        confidence: "1",
      }),
  };
}
