import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { runCli } from "../src/index.js";

async function invoke(wiki: string, ...args: string[]) {
  let stdout = "",
    stderr = "";
  const code = await runCli([...args, "--wiki", wiki, "--json"], {
    from: "user",
    io: {
      stdout: (chunk) => {
        stdout += chunk;
      },
      stderr: (chunk) => {
        stderr += chunk;
      },
    },
  });
  expect(stderr).toBe("");
  return { code, data: JSON.parse(stdout) };
}

it.each([
  { flags: [], edges: 1, ambiguous: true },
  { flags: ["--link-refs", "--ref-scope", "series-year"], edges: 1, ambiguous: true },
  { flags: ["--no-link-refs"], edges: 0, ambiguous: false },
  { flags: ["--ref-scope", "global"], edges: 3, ambiguous: false },
])("ingests a multi-document wiki with $flags", async ({ flags, edges, ambiguous }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-link-"));
  try {
    const docs = path.join(root, "inputs");
    await fs.mkdir(docs);
    await fs.writeFile(path.join(root, "wiki.config.yaml"), "name: test\ndomainsDir: domains\n");
    for (const [name, title] of [
      ["2024-a", "Zirconium"],
      ["2024-b", "Ledger"],
      ["2025-c", "Appendix"],
    ]) {
      await fs.writeFile(
        path.join(docs, `${name}.md`),
        `# ${title}\n\nOpening paragraph.\n\nFurther evidence from QA-123.\n`,
      );
    }
    const command = ["ingest-docs", docs, "--domain", "reports"];
    const ingested = await invoke(root, ...command, ...flags);
    expect(ingested).toMatchObject({
      code: 0,
      data: { linkedEdgeCount: edges, ambiguousReferenceCodes: ambiguous ? ["QA-123"] : [] },
    });
    const validated = await invoke(root, "validate", "--strict");
    expect(validated.code, JSON.stringify(validated.data)).toBe(0);
    expect(validated.data.issues).toEqual([]);
    if (flags.length) return;
    for (const args of [
      ["discover", "--query", "Zirconium", "--expand-relations"],
      ["coverage", "Zirconium", "--expand-relations", "1"],
    ]) {
      const { code, data } = await invoke(root, ...args);
      expect(code).toBe(0);
      expect((data.scenes ?? data.matchedScenes).map((s: { id: string }) => s.id)).toEqual([
        "reports/zirconium",
        "reports/ledger",
      ]);
    }
    const existing = path.join(root, "domains", "reports", "ledger", "index.md");
    const before = await fs.readFile(existing, "utf8");
    await fs.writeFile(path.join(docs, "2024-d.md"), "# Memo\n\nNotes\n\nAlso see QA-123.\n");
    expect(await invoke(root, ...command)).toMatchObject({ code: 0, data: { linkedEdgeCount: 2 } });
    expect(await fs.readFile(existing, "utf8")).toBe(before);
    expect((await invoke(root, ...command, "--ref-scope", "invalid")).code).toBe(1);
    for (const args of [
      ["discover", "--expand-relations", "0"],
      ["coverage", "query", "--expand-relations", "6"],
    ])
      expect(await invoke(root, ...args)).toMatchObject({
        code: 1,
        data: { ok: false, error: expect.stringContaining("1 and 5") },
      });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("links reference codes found only in manifest source files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-manifest-link-"));
  try {
    await fs.writeFile(path.join(root, "wiki.config.yaml"), "name: test\ndomainsDir: domains\n");
    const documents = [{ file: "2024-a.md" }, { file: "2024-b.txt" }];
    for (const { file } of documents) {
      await fs.writeFile(path.join(root, file), "Further evidence from QA-123.\n");
    }
    const manifest = path.join(root, "manifest.json");
    await fs.writeFile(manifest, JSON.stringify({ documents }));
    expect(await invoke(root, "ingest-docs", manifest, "--domain", "reports")).toMatchObject({
      code: 0,
      data: { linkedEdgeCount: 1 },
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
