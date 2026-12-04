import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { invokeCli } from "./cli-helpers.js";
import { setup } from "./ingestion-workspace.js";

it("routes optional positional queries and JSON requests through the coverage command", async () => {
  const { wiki, docs, run } = await setup();
  for (const side of ["east", "west"]) {
    await fs.mkdir(path.join(docs, side));
    await fs.writeFile(
      path.join(docs, side, "Station.md"),
      "# Station survey\n\nMeasurements for " + side,
    );
  }
  await run("directory");
  const coverage = (...args: string[]) => invokeCli(["coverage", "--wiki", wiki, ...args]);
  for (const query of [[], ["other.pdf page 99"]]) {
    const { stdout, exitCode } = await coverage(
      ...query,
      "--requests",
      '[{"source":"east/Station.md"}]',
      "--json",
    );
    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      ok: true,
      query: query[0] ?? null,
      resolutionMode: "structured_requests",
      coveredTargets: ["east/Station.md"],
    });
  }
  const args = ["--requests", '[{"source":"Station.md"}]'];
  const item = { source: "east/Station.md", pages: [{ start: 1, end: 1 }] };
  const batch = await coverage("--requests", JSON.stringify(Array(25).fill(item)), "--json");
  expect(batch.exitCode).toBe(0);
  expect(JSON.parse(batch.stdout).coveredTargets).toEqual(Array(25).fill(item.source));
  const json = JSON.parse((await coverage(...args, "--json")).stdout);
  expect(json.ambiguousSources["Station.md"]).toHaveLength(2);
  expect(json.evidenceHandles).toEqual([]);
  const human = (await coverage(...args)).stdout;
  expect(human).toContain("Resolution Mode: structured_requests");
  expect(human).toContain("Ambiguous Sources:");
  expect(human).toContain("west/Station.md");
});

it.each([
  [],
  ["--requests", "{"],
  ["--requests", "{}"],
  ["--requests", "[]"],
  ["--requests", "[{}]"],
  ["--requests", '[{"source":"A","pages":[[3,2]]}]'],
  ["--requests", '[{"source":"A","page":1}]'],
])("rejects invalid coverage input %j", async (...args) => {
  const result = await invokeCli(["coverage", ...args, "--json"]);
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: false,
    error: expect.stringMatching(/requests/i),
  });
});

it("rejects a batch above the 100-request limit", async () => {
  const requests = JSON.stringify(Array(101).fill({ source: "A" }));
  const result = await invokeCli(["coverage", "--requests", requests, "--json"]);
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: false,
    error: expect.stringMatching(/100/),
  });
});
