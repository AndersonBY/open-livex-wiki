import type { Anchor } from "../types.js";
import { containsSymbol } from "../utils.js";

export interface SymbolSpan {
  start: number;
  end: number;
  line: number;
  bodyStart?: number;
  bodyEnd?: number;
  initializer?: boolean;
  context?: string;
}

export type SymbolEvidence =
  | { status: "defined" | "reexported"; spans: SymbolSpan[] }
  | { status: "lexical" | "referenced_only" | "missing" }
  | { status: "unverified"; message: string };

export type LookupSymbol = (name: string) => SymbolEvidence;

export function canonicalSymbol(symbol: string) {
  return symbol.trim().replace(".prototype.", "#").replace(".", "#");
}

export function supportsSymbolAnalysis(file: string) {
  return /\.[cm]?[jt]sx?$/i.test(file);
}
/** Cache only for a single validation or comparison. */
export function createSymbolInspector() {
  const cache = new Map<string, Map<string, LookupSymbol>>();
  return async (file: string, source: string, name: string): Promise<SymbolEvidence> => {
    if (!supportsSymbolAnalysis(file)) {
      return { status: containsSymbol(source, name) ? "lexical" : "missing" };
    }
    const versions = cache.get(file) ?? new Map<string, LookupSymbol>();
    const previous = versions.get(source);
    if (previous) return previous(name);
    const { parseBindings } = await import("./js-bindings.js");
    const lookup = parseBindings(file, source);
    versions.set(source, lookup);
    cache.set(file, versions);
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
