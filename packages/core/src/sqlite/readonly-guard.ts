import type { DatabaseSync, StatementSync } from "node:sqlite";

export class SqlQueryError extends Error {
  constructor(
    readonly code:
      | "READ_ONLY_VIOLATION"
      | "MULTI_STATEMENT_NOT_ALLOWED"
      | "INVALID_ARGUMENT"
      | "SQL_ERROR"
      | "UNSUPPORTED_RUNTIME",
    message: string,
  ) {
    super(message);
    this.name = "SqlQueryError";
  }
}

interface GuardedDatabase extends DatabaseSync {
  setAuthorizer?(
    callback: (
      action: number,
      arg: string | null,
      value: string | null,
      database: string | null,
    ) => number,
  ): void;
}

export function installGuard(db: GuardedDatabase, constants: Readonly<Record<string, number>>) {
  if (typeof db.setAuthorizer !== "function")
    throw new SqlQueryError(
      "UNSUPPORTED_RUNTIME",
      "SQL requires node:sqlite with setAuthorizer (e.g. Node 24.10+)",
    );
  db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;");
  db.prepare("SELECT raw_text FROM pages_fts LIMIT 0").all();
  const readActions = new Set([
    constants.SQLITE_SELECT,
    constants.SQLITE_READ,
    constants.SQLITE_FUNCTION,
    constants.SQLITE_RECURSIVE,
  ]);
  let warming = true;
  db.setAuthorizer((action, arg, value, database) => {
    if (
      warming &&
      action === constants.SQLITE_PRAGMA &&
      arg === "data_version" &&
      value === null &&
      database === "main"
    )
      return constants.SQLITE_OK;
    return readActions.has(action) ? constants.SQLITE_OK : constants.SQLITE_DENY;
  });
  // FTS5 prepares its private PRAGMA data_version on the first indexed read after authorization changes.
  try {
    db.prepare("SELECT rowid FROM pages_fts WHERE pages_fts MATCH ? LIMIT 1").get('"olw"');
  } finally {
    warming = false;
  }
}

function afterTrivia(sql: string) {
  let pos = 0;
  while (pos < sql.length) {
    if (/[ \t\r\n\f]/.test(sql[pos]!)) {
      pos++;
      continue;
    }
    if (sql.startsWith("--", pos)) {
      const end = sql.indexOf("\n", pos + 2);
      pos = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (sql.startsWith("/*", pos)) {
      const end = sql.indexOf("*/", pos + 2);
      pos = end < 0 ? sql.length : end + 2;
      continue;
    }
    break;
  }
  return sql.slice(pos);
}

export function prepareRead(db: DatabaseSync, sql: string) {
  if (sql.includes("\0") || !/^(?:SELECT|WITH)\b/i.test(afterTrivia(sql)))
    throw new SqlQueryError("READ_ONLY_VIOLATION", "Expected one SELECT or WITH statement");
  const stmt: StatementSync & { readonly?: boolean } = db.prepare(sql);
  if (stmt.readonly === false)
    throw new SqlQueryError("READ_ONLY_VIOLATION", "Statement is not read-only");
  if (!sql.startsWith(stmt.sourceSQL) || afterTrivia(sql.slice(stmt.sourceSQL.length)) !== "")
    throw new SqlQueryError("MULTI_STATEMENT_NOT_ALLOWED", "Only one statement is allowed");
  return stmt;
}
