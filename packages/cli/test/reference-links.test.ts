import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadWiki, parseFrontmatterMarkdown, stringifySafeYaml } from "@open-livex-wiki/core";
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
  { flags: ["--ref-scope", "global"], edges: 2, ambiguous: false },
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
      data: {
        linkedEdgeCount: edges,
        ambiguousReferenceCodes: ambiguous ? ["QA-123"] : [],
        skippedHubCodes: [],
      },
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
    const existing = path.join(root, "domains", "reports", "appendix", "index.md");
    const before = await fs.readFile(existing, "utf8");
    await fs.utimes(existing, 1, 1);
    await fs.writeFile(path.join(docs, "2024-d.md"), "# Memo\n\nNotes\n\nAlso see QA-123.\n");
    expect(await invoke(root, ...command)).toMatchObject({ code: 0, data: { linkedEdgeCount: 2 } });
    expect(await fs.readFile(existing, "utf8")).toBe(before);
    expect((await fs.stat(existing)).mtimeMs).toBe(1000);
    const ledger = (await loadWiki(root)).scenes.get("reports/ledger")!;
    expect(ledger.frontmatter).toMatchObject({
      dependsOn: ["reports/memo", "reports/zirconium"],
      autoDependsOn: ["reports/memo", "reports/zirconium"],
    });
    const rebuilt = path.join(root, "rebuilt");
    await fs.mkdir(rebuilt);
    await fs.writeFile(path.join(rebuilt, "wiki.config.yaml"), "name: test\ndomainsDir: domains\n");
    expect((await invoke(rebuilt, ...command)).code).toBe(0);
    expect(await dependencyState(root)).toEqual(await dependencyState(rebuilt));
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

async function dependencyState(root: string) {
  const { scenes } = await loadWiki(root);
  return Object.fromEntries(
    [...scenes].map(([id, { frontmatter }]) => [
      id,
      {
        dependsOn: frontmatter.dependsOn,
        autoDependsOn: frontmatter.autoDependsOn,
      },
    ]),
  );
}

it.each(["batch", "split"])(
  "reconciles generated and manual links through %s force updates",
  async (mode) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-link-lifecycle-"));
    try {
      const manifest = path.join(root, "manifest.json");
      await fs.writeFile(path.join(root, "wiki.config.yaml"), "name: test\ndomainsDir: domains\n");
      const docs = [
        { file: "Alpha-2024-first.txt", sceneId: "a", title: "First" },
        { file: "Alpha-2025-second.txt", sceneId: "b", title: "Second" },
        { file: "Alpha-2025-third.txt", sceneId: "c", title: "Third" },
      ];
      async function ingest(selected: typeof docs, force = false) {
        await fs.writeFile(manifest, JSON.stringify({ documents: selected }));
        expect(
          await invoke(
            root,
            "ingest-docs",
            manifest,
            "--domain",
            "reports",
            ...(force ? ["--force"] : []),
          ),
        ).toMatchObject({ code: 0 });
      }
      await fs.writeFile(path.join(root, docs[0]!.file), "Accession QA-123.");
      await fs.writeFile(path.join(root, docs[1]!.file), "Correction to 2024 accession QA-123.");
      await fs.writeFile(path.join(root, docs[2]!.file), "Accession XY-321.");
      if (mode === "batch") await ingest(docs);
      else for (const doc of docs) await ingest([doc]);
      const initial = await dependencyState(root);
      expect(initial).toEqual({
        "reports/a": { dependsOn: ["reports/b"], autoDependsOn: ["reports/b"] },
        "reports/b": { dependsOn: [], autoDependsOn: undefined },
        "reports/c": { dependsOn: [], autoDependsOn: undefined },
      });
      await ingest(docs);
      expect(await dependencyState(root)).toEqual(initial);
      await ingest(docs, true);
      expect(await dependencyState(root)).toEqual(initial);

      const peerPath = path.join(root, "domains", "reports", "a", "index.md");
      const raw = await fs.readFile(peerPath, "utf8");
      const edited = `${raw.replace("dependsOn:\n", "dependsOn:\n  - reports/c\n")}\nHand-written note.  \r\n`;
      await fs.writeFile(peerPath, edited);
      await fs.writeFile(path.join(root, docs[1]!.file), "Revised accession XY-321.");
      await ingest(mode === "batch" ? docs : [docs[1]!], true);
      const revised = await dependencyState(root);
      expect(revised).toEqual({
        "reports/a": { dependsOn: ["reports/c"], autoDependsOn: [] },
        "reports/b": { dependsOn: ["reports/c"], autoDependsOn: ["reports/c"] },
        "reports/c": { dependsOn: [], autoDependsOn: undefined },
      });
      const peer = await fs.readFile(peerPath, "utf8");
      expect(peer).toContain("autoDependsOn: []");
      if (mode === "split")
        expect(parseFrontmatterMarkdown(peer).content).toBe(
          parseFrontmatterMarkdown(edited).content,
        );
      await ingest(docs, true);
      expect(await dependencyState(root)).toEqual(revised);
      expect(
        (await invoke(root, "relations", "reports/a", "--depth", "2", "--direction", "undirected"))
          .data.visited,
      ).toEqual(["reports/a", "reports/c", "reports/b"]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);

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

it("removes generated edges when an appended document makes the reference a hub", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-hub-"));
  try {
    await fs.writeFile(path.join(root, "wiki.config.yaml"), "name: test\ndomainsDir: domains\n");
    const docs = path.join(root, "inputs");
    await fs.mkdir(docs);
    const add = (id: number) =>
      fs.writeFile(path.join(docs, `record-${id}.md`), `# Record ${id}\n\nQA-123.\n`);
    for (let id = 1; id <= 8; id++) await add(id);
    const args = ["ingest-docs", docs, "--domain", "reports"];
    expect(await invoke(root, ...args)).toMatchObject({
      code: 0,
      data: { linkedEdgeCount: 7, skippedHubCodes: [] },
    });
    await add(9);
    expect(await invoke(root, ...args)).toMatchObject({
      code: 0,
      data: {
        linkedEdgeCount: 0,
        skippedHubCodes: [{ code: "QA-123", sceneCount: 9 }],
      },
    });
    for (const links of Object.values(await dependencyState(root))) {
      expect(links).toEqual({ dependsOn: [], autoDependsOn: undefined });
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it.each(["legacyDirect", "legacyRefresh", "migrate", "prune"])(
  "upgrades an unattributed wiki via %s",
  async (mode) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-provenance-"));
    try {
      const docs = ["alpha", "beta", "manual", "peer"].map((sceneId) => ({
        sceneId,
        title: sceneId,
        file: `${sceneId}.txt`,
      }));
      await fs.writeFile(path.join(root, "wiki.config.yaml"), "name: test\ndomainsDir: domains\n");
      for (const [i, d] of docs.entries())
        await fs.writeFile(path.join(root, d.file), i < 2 ? "Record QA-123." : "Separate record.");
      const manifest = path.join(root, "manifest.json");
      async function ingest(list: typeof docs) {
        await fs.writeFile(manifest, JSON.stringify({ documents: list }));
        expect(
          (await invoke(root, "ingest-docs", manifest, "--domain", "reports", "--force")).code,
        ).toBe(0);
      }
      await ingest(docs);
      const wiki = await loadWiki(root);
      for (const s of wiki.scenes.values()) {
        const { data, content } = parseFrontmatterMarkdown(s.raw);
        delete data.autoDependsOn;
        if (s.sceneId === "manual") data.dependsOn = ["reports/alpha"];
        await fs.writeFile(
          s.filePath,
          ["---", stringifySafeYaml(data).trimEnd(), "---", content].join("\n"),
        );
      }
      const unchanged = wiki.scenes.get("reports/peer")!.filePath;
      await fs.utimes(unchanged, 1, 1);
      const digest = async () =>
        createHash("sha256")
          .update(await fs.readFile(unchanged))
          .digest("hex");
      const initial = await digest();
      expect((await invoke(root, "refs", "audit")).data.summary).toMatchObject({
        unattributedDerivedCount: 1,
        legacyUnattributedCount: 1,
      });
      if (mode === "prune" || mode === "migrate") {
        const flags = mode === "prune" ? ["--prune-unattributed"] : [];
        const preview = await invoke(root, "refs", "migrate", ...flags);
        expect(preview.data.applied).toBe(false);
        expect(preview.data.updates).toHaveLength(2);
        expect((await invoke(root, "refs", "audit")).data.summary.legacyUnattributedCount).toBe(1);
        expect((await invoke(root, "refs", "migrate", "--apply", ...flags)).data).toEqual({
          ...preview.data,
          applied: true,
        });
        expect((await invoke(root, "refs", "migrate", "--apply", ...flags)).data.updates).toEqual(
          [],
        );
        expect((await invoke(root, "refs", "audit")).data.summary).toMatchObject({
          legacyUnattributedCount: 0,
          unattributedDerivedCount: 0,
          attributedManualCount: mode === "prune" ? 0 : 1,
        });
        expect((await dependencyState(root))["reports/manual"]!.dependsOn).toEqual(
          mode === "prune" ? [] : ["reports/alpha"],
        );
      } else {
        if (mode === "legacyRefresh") {
          await ingest([docs[1]!]);
          expect((await dependencyState(root))["reports/alpha"]!.autoDependsOn).toEqual([
            "reports/beta",
          ]);
        }
        await fs.writeFile(path.join(root, "beta.txt"), "New accession QB-456.");
        await ingest([docs[1]!]);
        const state = await dependencyState(root);
        expect(state["reports/alpha"]!.dependsOn).toEqual([]);
        expect(state["reports/manual"]!.dependsOn).toEqual(["reports/alpha"]);
        await ingest([docs[1]!]);
        expect(await dependencyState(root)).toEqual(state);
      }
      expect(await digest()).toBe(initial);
      expect((await fs.stat(unchanged)).mtimeMs).toBe(1000);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);

it.each([
  "reverse-direct",
  "reverse-migrate",
  "canonical-migrate",
  "canonical-keep",
  "canonical-ingest",
])(
  "preserves a hand-written coincident dependency through %s and a source change",
  async (mode) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-directed-"));
    try {
      await fs.writeFile(path.join(root, "wiki.config.yaml"), "name: test\ndomainsDir: domains\n");
      const docs = ["alpha", "beta"].map((id) => ({
        sceneId: id,
        file: `${id}.txt`,
        title: id,
        summary: "Shared QA-123.",
      }));
      const manifest = path.join(root, "manifest.json");
      const ingest = async (...flags: string[]) => {
        for (const d of docs) await fs.writeFile(path.join(root, d.file), d.summary);
        await fs.writeFile(manifest, JSON.stringify({ documents: docs }));
        expect(
          await invoke(root, "ingest-docs", manifest, "--domain", "reports", "--force", ...flags),
        ).toMatchObject({ code: 0 });
      };
      await ingest("--no-link-refs");
      const reverse = mode.startsWith("reverse");
      const from = reverse ? "reports/beta" : "reports/alpha",
        to = reverse ? "reports/alpha" : "reports/beta";
      const doc = (await loadWiki(root)).scenes.get(from)!;
      const { data, content } = parseFrontmatterMarkdown(doc.raw);
      data.dependsOn = [to];
      expect(data.autoDependsOn).toBeUndefined();
      await fs.writeFile(
        doc.filePath,
        ["---", stringifySafeYaml(data).trimEnd(), "---", content].join("\n"),
      );
      if (mode.includes("migrate") || mode.endsWith("keep")) {
        const flags = reverse
          ? []
          : mode.endsWith("keep")
            ? ["--keep-edge", `${from} -> ${to}`]
            : ["--preserve-unmarked-derived"];
        const preview = await invoke(root, "refs", "migrate", ...flags);
        expect(preview.data.unattributedDerivedEdges).toHaveLength(reverse ? 0 : 1);
        expect((await invoke(root, "refs", "migrate", "--apply", ...flags)).data).toEqual({
          ...preview.data,
          applied: true,
        });
        expect((await invoke(root, "refs", "migrate", "--apply", ...flags)).data).toMatchObject({
          updates: [],
          unattributedDerivedEdges: [],
        });
      } else if (mode === "canonical-ingest") {
        await ingest("--preserve-unmarked-derived");
        expect((await dependencyState(root))[from]?.autoDependsOn).toEqual([]);
      }
      docs[1]!.summary = "Changed QB-789.";
      await ingest();
      const state = await dependencyState(root);
      expect(state[from]?.dependsOn).toEqual([to]);
      expect(state[to]?.dependsOn).toEqual([]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);

it("checks page attribution in a file-level scene through ingest and verify-citations", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-page-grounding-"));
  try {
    await fs.writeFile(path.join(root, "wiki.config.yaml"), "name: test\ndomainsDir: domains\n");
    const manifest = path.join(root, "manifest.json");
    const file = "ledger.txt";
    await fs.writeFile(path.join(root, file), "Notes.");
    await fs.writeFile(
      manifest,
      JSON.stringify({
        documents: [
          {
            file,
            title: "Ledger",
            sceneId: "ledger",
            summary: "Unpaginated observation.",
            pageCount: 9,
            sections: [
              {
                title: "Measurements",
                summary: "Reading confirmed.",
                pageRange: [2, 2],
                figures: [
                  {
                    assetId: "sample-2",
                    handle: "PLOT-2",
                    caption: "Opening totals.",
                    pageRange: [2, 2],
                  },
                  {
                    assetId: "sample-9",
                    handle: "PLOT-9",
                    caption: "Closing totals.",
                    pageRange: [9, 9],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    expect((await invoke(root, "ingest-docs", manifest, "--domain", "reports")).code).toBe(0);
    const evidence = [
      { ref: "reports:2", quote: "Reading confirmed." },
      { ref: "reports:2", quote: "Closing totals." },
      { ref: "reports:2", quote: "Unpaginated observation." },
      { handle: "PLOT-2", ref: "reports:9", quote: "Opening totals." },
    ];
    expect(
      await invoke(
        root,
        "verify-citations",
        "-c",
        JSON.stringify(evidence),
        "--required-group",
        "reports:2",
        "--required-group",
        "reports:9",
      ),
    ).toMatchObject({
      code: 1,
      data: {
        verifiedCount: 1,
        missingRequiredGroups: [["reports:9"]],
        results: [
          { pageVerified: true, issues: [] },
          { issues: ["unverified_quote"] },
          { sceneVerified: true, pageVerified: false, issues: ["page_unverified"] },
          { issues: ["conflicting_reference"] },
        ],
      },
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("traces an unlinked chain and verifies citations through the CLI", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-trace-"));
  try {
    await fs.writeFile(path.join(root, "wiki.config.yaml"), "name: test\ndomainsDir: domains\n");
    const documents = ["QA-123", "QA-123 QB-456", "QB-456"].map((summary, i) => ({
      file: `part-${i}.txt`,
      title: `Part ${i}`,
      sceneId: `p-00${i + 1}`,
      summary,
    }));
    for (const d of documents) await fs.writeFile(path.join(root, d.file), d.summary);
    const manifest = path.join(root, "manifest.json");
    await fs.writeFile(manifest, JSON.stringify({ documents }));
    expect(
      (await invoke(root, "ingest-docs", manifest, "--domain", "reports", "--no-link-refs")).code,
    ).toBe(0);
    const ids = documents.map((d) => `reports/${d.sceneId}`);
    expect(
      (await invoke(root, "refs", "trace", "--seed", ids[0]!)).data.scenes.map(
        (s: { id: string }) => s.id,
      ),
    ).toEqual(ids);
    const evidence = [
      { ref: "reports:1", quote: "QA-123" },
      { ref: ids[1], quote: "QB-456" },
    ];
    const file = path.join(root, "quotes.json");
    await fs.writeFile(
      file,
      JSON.stringify({
        evidence,
        allowedSceneIds: ["reports:1"],
        requiredSceneGroups: [["reports:1", "reports:2"], ["reports:3"]],
      }),
    );
    expect(await invoke(root, "verify-citations", "-c", file)).toMatchObject({
      code: 1,
      data: {
        results: [{ issues: [] }, { issues: ["undelivered_scene"] }],
        missingRequiredGroups: [["reports:3"]],
      },
    });
    expect(
      await invoke(
        root,
        "verify-citations",
        "-c",
        file,
        "--allowed",
        "reports:1",
        "reports:2",
        "--required-group",
        "reports:3,reports:2",
        "--required-group",
        "reports:1",
      ),
    ).toMatchObject({ code: 0 });
    await fs.writeFile(file, JSON.stringify({ evidence }));
    expect(
      await invoke(root, "verify-citations", "-c", file, "--allowed", ids[0]!, "reports:2"),
    ).toMatchObject({ code: 0, data: { valid: true, verifiedCount: 2 } });
    expect(
      await invoke(
        root,
        "verify-citations",
        "-c",
        JSON.stringify([
          { ref: "part-0.txt", quote: "QA-123" },
          { ref: ids[1], quote: "missing words" },
        ]),
        "--allowed",
        "reports:1",
      ),
    ).toMatchObject({
      code: 1,
      data: {
        results: [
          { issues: ["filename_only_citation"] },
          { issues: ["undelivered_scene", "unverified_quote"] },
        ],
      },
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
