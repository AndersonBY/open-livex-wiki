import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  buildWikiQueryDb,
  loadWiki,
  openWikiQueryHandle,
  queryWikiSql,
  sourceHeader,
  validateSqlParams,
} from "../src/index.js";
import { cachedMediaWiki } from "./cached-media-fixture.js";
import { corpus, scene } from "./discovery-fixture.js";
import { makeValidSceneMarkdown } from "./upgrade-fixture.js";

it("publishes a reusable snapshot atomically, invalidated by config, details and verified media", async () => {
  const { root, file, directory } = await cachedMediaWiki();
  const build = async () => buildWikiQueryDb(await loadWiki(root));
  const initial = await build();
  const names = queryWikiSql(
    await loadWiki(root),
    "select name from sqlite_schema where name in ('meta','scenes','pages','pages_fts','table_rows','assets','relations') order by name",
  ).rows;
  expect(names.map((row) => row.name)).toEqual([
    "assets",
    "meta",
    "pages",
    "pages_fts",
    "relations",
    "scenes",
    "table_rows",
  ]);
  expect(initial.rebuilt).toBe(true);
  expect(await build()).toEqual({ ...initial, rebuilt: false });
  const integrity = async () =>
    queryWikiSql(await loadWiki(root), "SELECT DISTINCT cache_integrity FROM assets").rows;
  expect(await integrity()).toEqual([{ cache_integrity: "ok" }]);
  await fs.appendFile(file, "!");
  expect(await integrity()).toEqual([{ cache_integrity: "mismatch" }]);
  await fs.unlink(file);
  expect(await integrity()).toEqual([{ cache_integrity: "missing" }]);
  await fs.appendFile(path.join(root, "wiki.config.yaml"), "# config edit\n");
  expect((await build()).rebuilt).toBe(true);
  await fs.writeFile(path.join(directory, "notes.md"), "changed");
  const valid = await build();
  expect(valid.rebuilt).toBe(true);
  await fs.writeFile(path.join(directory, "pages.md"), "# Source Pages\n\ninvalid frame");
  await expect(build()).rejects.toThrow("Invalid physical page framing");
  expect(await fs.readdir(path.dirname(initial.dbPath))).toEqual(["query.sqlite"]);
  await fs.unlink(path.join(directory, "pages.md"));
  expect(await build()).toEqual({ ...valid, rebuilt: false });
  await fs.writeFile(initial.dbPath, "corrupt");
  expect((await build()).rebuilt).toBe(true);
});

it("indexes physical pages including whitespace, long text and exact short CJK substrings", async () => {
  const { root, directory } = await cachedMediaWiki();
  const text = `${"甲".repeat(17000)}\n表一 附注 成人馆 活跃证 临时展览 借出册次 18,000`;
  const rawMap = [{ rawStart: 0, leadTrim: 1, lead: " ", trail: "\t", cr: [17000] }];
  await fs.writeFile(
    path.join(directory, "pages.md"),
    `# Source Pages\n<!-- olw-page-lengths: [${text.length}] -->\n<!-- olw-page-raw-map: ${JSON.stringify(rawMap)} -->\n\n## Page 1 (p.1)\n\n${text}\n`,
  );
  const handle = openWikiQueryHandle(await loadWiki(root), { inMemory: true });
  onTestFinished(() => handle.close());
  expect(handle.query("select raw_text from pages").rows[0]?.raw_text).toBe(
    ` ${text.replace("\n", "\r\n")}\t`,
  );
  for (const term of ["表", "表一", "附注", "成人馆", "活跃证", "临时展览", "借出册次", "18,000"]) {
    expect(
      handle.query("select page_no from pages_fts where raw_text like ?", [`%${term}%`]).rows,
    ).toEqual([{ page_no: 1 }]);
    if (term.length >= 3)
      expect(
        handle.query("select page_no from pages_fts where pages_fts match ?", [`"${term}"`])
          .rowCount,
      ).toBe(1);
  }
  expect(handle.query("select raw_text from pages", [], { maxOutputChars: 100 })).toMatchObject({
    truncated: true,
    truncatedReason: "max_output_chars",
    rows: [],
  });
  expect(handle.query("select scene_id from scenes where 0").columns).toEqual(["scene_id"]);
  await expect(fs.stat(path.join(root, ".olw"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("enforces read-only operations, one statement, typed binds and bounded iteration", () => {
  const handle = buildWikiQueryDb(corpus(scene("sample", "Sample")), { inMemory: true });
  onTestFinished(() => handle.close());
  for (const sql of [
    "INSERT INTO pages DEFAULT VALUES",
    "UPDATE pages SET page_no=2",
    "DELETE FROM pages",
    "DROP TABLE pages",
    "CREATE TABLE evil(x)",
    "ATTACH ':memory:' AS other",
    "PRAGMA user_version",
    "WITH chosen AS (SELECT 1) DELETE FROM pages",
    "-- comment\n/* comment */ DELETE FROM scenes",
  ]) {
    expect(() => handle.query(sql)).toThrowError(
      expect.objectContaining({ code: "READ_ONLY_VIOLATION" }),
    );
  }
  expect(() => handle.query("SELECT 1; /* gap */ DROP TABLE pages")).toThrowError(
    expect.objectContaining({ code: "MULTI_STATEMENT_NOT_ALLOWED" }),
  );
  expect(
    handle.query(
      "-- test\n/* prefix */ SELECT 'DELETE FROM pages; --' AS literal; /* tail */ -- ok",
    ).rows,
  ).toEqual([{ literal: "DELETE FROM pages; --" }]);
  for (const params of [[undefined], [NaN], [Infinity], [{}], {}])
    expect(() => validateSqlParams(params)).toThrow();
  for (const maxRows of [0, 1.5, 1001])
    expect(() => handle.query("select 1", [], { maxRows })).toThrow();
  expect(
    handle.query(
      "WITH RECURSIVE counter(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM counter) SELECT n FROM counter",
      [],
      { maxRows: 2 },
    ),
  ).toMatchObject({
    rows: [{ n: 1 }, { n: 2 }],
    rowCount: 2,
    truncated: true,
    truncatedReason: "max_rows",
  });
});

it("joins verbatim CSV and TSV records, and traverses shared reference codes across files", async () => {
  const { root } = await cachedMediaWiki();
  const csv = 'key,amount\r\nA,"18,000"\r\nB,6\r\n';
  const tsv = "key\tamount\nA\t17000";
  for (const [name, source, body, records] of [
    ["ledger", "ledger.csv", "AA-123", csv],
    ["audit", "audit.tsv", "AA-123 BB-456", tsv],
    ["voucher", "voucher.txt", "BB-456", ""],
  ]) {
    const doc = scene(name, name),
      dir = path.join(root, "domains", doc.id);
    await fs.mkdir(dir);
    await fs.writeFile(
      path.join(dir, "index.md"),
      makeValidSceneMarkdown(
        { ...doc.frontmatter, sources: [{ source: "corpus", path: source }] },
        { background: body },
      ),
    );
    if (records)
      await fs.writeFile(
        path.join(dir, "rows.md"),
        `# Verbatim Source Rows\n<!-- olw-generated-rows: v1 -->\n\n${records}`,
      );
    else await fs.writeFile(path.join(dir, "source.md"), `${sourceHeader}  original\r\n`);
  }
  const handle = openWikiQueryHandle(await loadWiki(root), { inMemory: true });
  onTestFinished(() => handle.close());
  expect(handle.query("select raw_text from pages where source_file='voucher.txt'").rows).toEqual([
    { raw_text: "  original\r\n" },
  ]);
  for (const [file, line, text] of [
    ["ledger.csv", 'A,"18,000"', csv],
    ["audit.tsv", "A\t17000", tsv],
  ] as const) {
    const phrase = `"${line.replaceAll('"', '""')}"`;
    expect(
      handle.query("SELECT source_file, page_no, raw_text FROM pages_fts WHERE pages_fts MATCH ?", [
        phrase,
      ]).rows,
    ).toEqual([{ source_file: file, page_no: 1, raw_text: text }]);
  }
  expect(
    handle.query(
      `SELECT a.row_no, a.raw_line, replace(json_extract(a.row_json,'$.amount'),',','')-json_extract(b.row_json,'$.amount') AS diff FROM table_rows a LEFT JOIN table_rows b ON b.source_file='audit.tsv' AND json_extract(a.row_json,'$.key')=json_extract(b.row_json,'$.key') WHERE a.source_file='ledger.csv' ORDER BY a.row_no`,
    ).rows,
  ).toEqual([
    { row_no: 1, raw_line: 'A,"18,000"', diff: 1000 },
    { row_no: 2, raw_line: "B,6", diff: null },
  ]);
  expect(
    handle
      .query(
        "WITH RECURSIVE walk(scene) AS (SELECT 'library/ledger' UNION SELECT to_scene FROM relations JOIN walk ON from_scene=scene WHERE edge_type='reference_code') SELECT scene FROM walk ORDER BY scene",
      )
      .rows.map((row) => row.scene),
  ).toEqual(["library/audit", "library/ledger", "library/voucher"]);
});
