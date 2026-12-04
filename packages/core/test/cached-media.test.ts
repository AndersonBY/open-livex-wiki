import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { evaluateRouteCoverage, loadWiki } from "../src/index.js";
import { cachedMediaWiki } from "./cached-media-fixture.js";

it("verifies cached bytes on load and excludes overwritten and missing ingested media", async () => {
  const { root, file, mediaPath, sceneId } = await cachedMediaWiki();
  const read = () => loadWiki(root, { strict: true });
  const original = await read();
  expect(original.scenes.get(sceneId)?.hasPendingConfirmations).toBe(false);
  const route = (wiki: typeof original, modality: "figure" | "table") =>
    evaluateRouteCoverage(wiki, { query: "Survey", requireModality: [modality] });
  expect(route(original, "figure")).toMatchObject({
    decision: "fast_path",
    satisfiedModalities: ["figure"],
    evidenceHandles: expect.arrayContaining([expect.objectContaining({ mediaPath })]),
  });
  await fs.writeFile(file, "changed");
  async function expectMismatch() {
    const wiki = await read();
    expect(wiki.scenes.get(sceneId)).toMatchObject({
      tamperedMediaAnchorIndices: [0, 1],
      hasPendingConfirmations: true,
      pendingItems: [`Cached media SHA-256 mismatch for ${mediaPath}`],
    });
    for (const modality of ["figure", "table"] as const)
      expect(route(wiki, modality)).toMatchObject({
        satisfiedModalities: [],
        missingModalities: [modality],
        evidenceHandles: [],
        decision: "escalate_to_agent",
        requiresLivePixelInspection: true,
      });
  }
  await expectMismatch();
  await fs.unlink(file);
  await expectMismatch();
});

it("allows absent media in a non-ingested scene but flags existing invalid entries", async () => {
  const { root, file, sceneId } = await cachedMediaWiki(false);
  await fs.unlink(file);
  const doc = async () => (await loadWiki(root, { strict: true })).scenes.get(sceneId)!;
  expect((await doc()).hasPendingConfirmations).toBe(false);
  await fs.mkdir(file);
  expect((await doc()).tamperedMediaAnchorIndices).toEqual([0, 1]);
});

it("rejects media reached through a directory link outside the wiki even when its digest matches", async () => {
  const { root, file, sceneId } = await cachedMediaWiki(false, "shared/plot.png");
  const other = await cachedMediaWiki(false, "shared/plot.png");
  await fs.unlink(file);
  await fs.rmdir(path.dirname(file));
  await fs.symlink(path.dirname(other.file), path.dirname(file), "junction");
  const wiki = await loadWiki(root, { strict: true });
  expect(wiki.scenes.get(sceneId)?.tamperedMediaAnchorIndices).toEqual([0, 1]);
});
