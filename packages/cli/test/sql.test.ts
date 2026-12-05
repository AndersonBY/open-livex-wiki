import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { invokeCli } from "./cli-helpers.js";

it("initializes an ignored disk cache only on demand, binds explicit types, and reports errors", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-sql-cli-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  expect((await invokeCli(["init", root, "--bare"])).exitCode).toBe(0);
  expect(await fs.readFile(path.join(root, ".gitignore"), "utf8")).toContain(".olw/");
  const sql = (...args: string[]) => invokeCli(["sql", "--wiki", root, ...args]);
  expect((await sql("--schema")).stdout).toContain("tokenize='trigram'");
  const run = await sql(
    "select ? AS n, ? AS absent",
    "--params-json",
    "[42,null]",
    "--json",
    "--in-memory",
  );
  expect(run.exitCode).toBe(0);
  expect(JSON.parse(run.stdout).rows).toEqual([{ n: 42, absent: null }]);
  await expect(fs.stat(path.join(root, ".olw"))).rejects.toMatchObject({ code: "ENOENT" });
  for (const rebuilt of [true, false])
    expect(JSON.parse((await sql("--build-only", "--json")).stdout)).toMatchObject({
      rebuilt,
      stats: { pages: 0 },
    });
  expect(
    JSON.parse(
      (await sql("select ? as a, ? as b", "--param", "2", "--param", "null", "--json")).stdout,
    ).rows,
  ).toEqual([{ a: "2", b: "null" }]);
  const invalid = await sql("pragma user_version", "--json");
  expect(invalid.exitCode).toBe(1);
  expect(JSON.parse(invalid.stdout).error.code).toBe("READ_ONLY_VIOLATION");
});
