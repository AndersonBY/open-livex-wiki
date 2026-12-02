import { it, expect } from "vitest";
import { scene, corpus } from "./discovery-fixture.js";
import { discoverScenes, tokenizeDiscoveryQuery } from "../src/discover.js";

it("distinguishes technical identifiers from designators and ordinary hyphenated words", () => {
  for (const word of [
    "sensor_offset",
    "sensorOffset",
    "HTTPServer",
    "sensor/offset",
    "sensor.offset",
  ])
    expect(tokenizeDiscoveryQuery(word).groups[0], word).toMatchObject({
      isTechnicalIdentifier: true,
    });
  for (const word of ["state-based", "36-month", "AX-123"])
    expect(tokenizeDiscoveryQuery(word).groups[0]?.isTechnicalIdentifier, word).toBeFalsy();
});

it("keeps verbatim body matches above prose decompositions and safely prunes mixed-field results", () => {
  const exact = scene(
    "exact",
    "Field manual",
    "Read sensor_offset then retryCount for each station.",
  );
  const partial = scene("part", "Manual", "x_sensor_offset_y andretryCounter");
  const docs = Array.from({ length: 48 }, (_, i) => {
    const doc = scene(
      `page-${i}`,
      `Page ${i}`,
      "Sensor level, offset value, retry limit and count.",
    );
    if (i % 7 === 0) doc.frontmatter.aliases = ["sensor_offset"];
    if (i % 11 === 0) doc.content += " retryCount ".repeat(6);
    return doc;
  });
  const w = corpus(exact, partial, ...docs);
  const both = discoverScenes(w, { query: "sensor_offset retryCount" });
  const pos = both.findIndex((x) => x.id === exact.id);
  expect(pos).toBeGreaterThanOrEqual(0);
  expect(both[pos]?.matchedFields).toContain("code");
  for (const item of both.filter((x) => x.matchedFields?.every((field) => field === "body")))
    expect(item.score).toBeLessThan(both[pos]!.score!);
  expect(
    discoverScenes(w, { query: "sensor_offset" }).find((x) => x.id === partial.id)?.matchedFields ??
      [],
  ).not.toContain("code");
  for (const query of [
    "sensor_offset",
    "retryCount",
    "sensor_offset retryCount",
    "sensor.offset retryCount count",
    "offset retryCount sensorOffset",
  ]) {
    const full = discoverScenes(w, { query });
    for (const limit of [1, 2, 4, 8, 15])
      expect(discoverScenes(w, { query, limit })).toEqual(full.slice(0, limit));
  }
});
