import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants as fsConstants,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isPathStrictlyInsideRoot } from "../loader/paths.js";
import type { LoadedWiki } from "../types.js";
import { populate, snapshotFingerprint } from "./projection.js";
import { executeQuery, type SqlBindValue, type QueryBounds } from "./query.js";
import { installGuard, SqlQueryError } from "./readonly-guard.js";
import { WIKI_SQL_SCHEMA_VERSION } from "./schema.js";

interface OpenOptions {
  dbPath?: string;
  inMemory?: boolean;
  forceRebuild?: boolean;
}
const require = createRequire(import.meta.url);
function sqlite() {
  const runtime: typeof import("node:sqlite") = require("node:sqlite");
  if (!("setAuthorizer" in runtime.DatabaseSync.prototype))
    throw new SqlQueryError(
      "UNSUPPORTED_RUNTIME",
      "SQL requires node:sqlite with setAuthorizer (e.g. Node 24.10+)",
    );
  return runtime;
}

function describe(db: DatabaseSync) {
  const count = (table: string) =>
    Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
  return {
    scenes: count("scenes"),
    pages: count("pages"),
    tableRows: count("table_rows"),
    assets: count("assets"),
    relations: count("relations"),
  };
}

function guardHandle(db: DatabaseSync, dbPath: string, fingerprint: string, rebuilt: boolean) {
  try {
    installGuard(db, sqlite().constants as unknown as Readonly<Record<string, number>>);
    return {
      dbPath,
      fingerprint,
      rebuilt,
      inMemory: dbPath === ":memory:",
      stats: describe(db),
      close: () => db.close(),
      query: (sql: string, params?: readonly SqlBindValue[], opts?: QueryBounds) =>
        executeQuery(db, sql, params, opts),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
export type WikiQueryHandle = ReturnType<typeof guardHandle>;

export function openWikiQueryHandle(wiki: LoadedWiki, options: OpenOptions = {}): WikiQueryHandle {
  const { DatabaseSync } = sqlite();
  const fingerprint = snapshotFingerprint(wiki);
  if (options.inMemory) {
    const db = new DatabaseSync(":memory:");
    try {
      populate(db, wiki, fingerprint);
    } catch (error) {
      db.close();
      throw error;
    }
    return guardHandle(db, ":memory:", fingerprint, true);
  }
  const dbPath = path.resolve(options.dbPath ?? path.join(wiki.rootDir, ".olw", "query.sqlite"));
  const dir = path.dirname(dbPath);
  mkdirSync(dir, { recursive: true });
  if (!options.dbPath && !isPathStrictlyInsideRoot(realpathSync(wiki.rootDir), realpathSync(dir)))
    throw new Error("Cache directory escapes wiki root");
  const file = lstatSync(dbPath, { throwIfNoEntry: false });
  if (file && !file.isFile()) throw new Error("Cache path must be a regular file");
  if (file && !options.forceRebuild) {
    let db: DatabaseSync | undefined;
    try {
      accessSync(dbPath, fsConstants.R_OK);
      db = new DatabaseSync(dbPath, { readOnly: true });
      const meta = db.prepare("SELECT value FROM meta WHERE key=?");
      if (
        meta.get("schema_version")?.value === WIKI_SQL_SCHEMA_VERSION &&
        meta.get("wiki_fingerprint")?.value === fingerprint
      ) {
        const reader = db;
        db = undefined;
        return guardHandle(reader, dbPath, fingerprint, false);
      }
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          "errcode" in error &&
          [1, 11, 26].includes(Number(error.errcode))
        )
      )
        throw error;
    } finally {
      db?.close();
    }
  }
  const temp = `${dbPath}.tmp-${process.pid}-${randomUUID()}`;
  closeSync(openSync(temp, "wx", 0o600));
  try {
    const writer = new DatabaseSync(temp);
    try {
      populate(writer, wiki, fingerprint);
    } finally {
      writer.close();
    }
    renameSync(temp, dbPath);
  } finally {
    rmSync(temp, { force: true });
  }
  return guardHandle(new DatabaseSync(dbPath, { readOnly: true }), dbPath, fingerprint, true);
}

export function buildWikiQueryDb(
  wiki: LoadedWiki,
  options: { dbPath?: string; inMemory: true; force?: boolean },
): WikiQueryHandle;
export function buildWikiQueryDb(
  wiki: LoadedWiki,
  options?: { dbPath?: string; inMemory?: boolean; force?: boolean },
): Pick<WikiQueryHandle, "dbPath" | "fingerprint" | "rebuilt" | "stats">;
export function buildWikiQueryDb(
  wiki: LoadedWiki,
  options: { dbPath?: string; inMemory?: boolean; force?: boolean } = {},
) {
  const handle = openWikiQueryHandle(wiki, { ...options, forceRebuild: options.force });
  if (options.inMemory) return handle;
  const { dbPath, fingerprint, rebuilt, stats } = handle;
  handle.close();
  return { dbPath, fingerprint, rebuilt, stats };
}

export interface QueryWikiSqlOptions extends OpenOptions, QueryBounds {
  handle?: WikiQueryHandle;
}
export function queryWikiSql(
  wiki: LoadedWiki,
  sql: string,
  params?: readonly SqlBindValue[],
  options: QueryWikiSqlOptions = {},
) {
  const handle = options.handle ?? openWikiQueryHandle(wiki, options);
  try {
    return handle.query(sql, params, options);
  } finally {
    if (!options.handle) handle.close();
  }
}
