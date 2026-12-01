import path from "node:path";
import { describe, expect, it } from "vitest";
import { getGraphUiDistDir } from "../src/index.js";

describe("getGraphUiDistDir", () => {
  it("resolves to packages/graph-ui/dist", () => {
    const distDir = getGraphUiDistDir();
    expect(path.basename(distDir)).toBe("dist");
    expect(path.basename(path.dirname(distDir))).toBe("graph-ui");
  });
});
