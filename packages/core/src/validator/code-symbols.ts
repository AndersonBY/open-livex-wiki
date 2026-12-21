import type { Anchor } from "../types.js";
import { containsSymbol } from "../utils.js";

export interface SymbolSpan {
  start: number;
  end: number;
  line: number;
  bodyStart?: number;
  initializer?: boolean;
}

export type SymbolEvidence =
  | { status: "defined" | "reexported"; spans: SymbolSpan[] }
  | { status: "lexical" | "referenced_only" | "missing" }
  | { status: "unverified"; message: string };

export type LookupSymbol = (name: string) => SymbolEvidence;

/** Scope parsed sources to one validation or comparison, never across file revisions. */
export function createSymbolInspector() {
  const cache = new Map<string, { source: string; lookup: LookupSymbol }>();
  return async (file: string, source: string, name: string): Promise<SymbolEvidence> => {
    if (!/\.[cm]?[jt]sx?$/i.test(file)) {
      return { status: containsSymbol(source, name) ? "lexical" : "missing" };
    }
    const previous = cache.get(file);
    if (previous?.source === source) return previous.lookup(name);
    const { parseBindings } = await import("./js-bindings.js");
    const lookup = parseBindings(file, source);
    cache.set(file, { source, lookup });
    return lookup(name);
  };
}

export function symbolProblem(anchor: Anchor, evidence: SymbolEvidence) {
  const at = `Anchor symbol "${anchor.symbol}" in "${anchor.file}" (${anchor.repo})`;
  switch (evidence.status) {
    case "missing":
      return {
        reason: "symbol_missing",
        code: "BROKEN_ANCHOR_SYMBOL",
        message: `${at} not found`,
      } as const;
    case "referenced_only":
      return {
        reason: "symbol_reference_only",
        code: "ANCHOR_REFERENCE_ONLY",
        message: `${at} is only referenced. Point to a declaration or named export.`,
      } as const;
    case "unverified":
      return {
        reason: "symbol_unverified",
        code: "ANCHOR_SYMBOL_UNVERIFIED",
        message: `${at} is unverified: ${evidence.message}`,
      } as const;
    default:
      return undefined;
  }
}
