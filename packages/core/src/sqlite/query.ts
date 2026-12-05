import type { DatabaseSync } from "node:sqlite";
import { prepareRead, SqlQueryError } from "./readonly-guard.js";

export type SqlBindValue = string | number | null;
export interface QueryBounds {
  maxRows?: number;
  maxOutputChars?: number;
}
function scalar(value: unknown): value is SqlBindValue {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}
export function validateParams(values: unknown): asserts values is SqlBindValue[] {
  if (!Array.isArray(values) || !Array.from(values).every(scalar))
    throw new SqlQueryError(
      "INVALID_ARGUMENT",
      "Parameters must be an array of strings, finite numbers or null",
    );
}
function bound(value: number, max: number, name: string) {
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new SqlQueryError("INVALID_ARGUMENT", `${name} must be an integer from 1 to ${max}`);
  return value;
}
export function executeQuery(
  db: DatabaseSync,
  sql: string,
  params: readonly SqlBindValue[] = [],
  options: QueryBounds = {},
) {
  const start = performance.now();
  const maxRows = bound(options.maxRows ?? 200, 1000, "maxRows"),
    maxChars = bound(options.maxOutputChars ?? 24000, 64000, "maxOutputChars");
  validateParams(params);
  try {
    const stmt = prepareRead(db, sql);
    const columns = stmt.columns().map((col) => col.name);
    if (new Set(columns).size !== columns.length)
      throw new SqlQueryError("INVALID_ARGUMENT", "Use unique aliases for duplicate column names");
    const rows: Record<string, SqlBindValue>[] = [];
    let truncatedReason: "max_output_chars" | "max_rows" | undefined;
    let size = JSON.stringify(columns).length + 2;
    if (size > maxChars)
      return {
        columns: [],
        rows,
        rowCount: 0,
        truncated: true,
        truncatedReason: "max_output_chars" as const,
        elapsedMs: performance.now() - start,
      };
    for (const record of stmt.iterate(...params)) {
      if (rows.length === maxRows) {
        truncatedReason = "max_rows";
        break;
      }
      const row: Record<string, SqlBindValue> = Object.create(null);
      for (const [key, value] of Object.entries(record)) {
        if (!scalar(value))
          throw new SqlQueryError(
            "SQL_ERROR",
            "Result is not JSON scalar data; cast it to TEXT or use hex()",
          );
        if (typeof value === "string" && value.length > maxChars - size) {
          truncatedReason = "max_output_chars";
          break;
        }
        row[key] = value;
      }
      if (truncatedReason) break;
      size += JSON.stringify(row).length + Number(rows.length > 0);
      if (size > maxChars) {
        truncatedReason = "max_output_chars";
        break;
      }
      rows.push(row);
    }
    return {
      columns,
      rows,
      rowCount: rows.length,
      truncated: Boolean(truncatedReason),
      ...(truncatedReason && { truncatedReason }),
      elapsedMs: performance.now() - start,
    };
  } catch (error) {
    if (!(error instanceof Error) || error instanceof SqlQueryError) throw error;
    throw new SqlQueryError(
      ("errcode" in error && error.errcode === 23) ||
        /not authorized|authorization denied/i.test(error.message)
        ? "READ_ONLY_VIOLATION"
        : "SQL_ERROR",
      error.message,
    );
  }
}
