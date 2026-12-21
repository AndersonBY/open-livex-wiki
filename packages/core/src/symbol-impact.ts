import type { SymbolImpact } from "./types.js";
import type { SymbolEvidence, SymbolSpan } from "./validator/code-symbols.js";

interface Snapshot {
  source: string;
  evidence: SymbolEvidence;
}

function classify(before: Snapshot, after: Snapshot): SymbolImpact["change"] {
  const a = before.evidence,
    b = after.evidence;
  if (
    b.status === "unverified" ||
    a.status === "unverified" ||
    a.status === "lexical" ||
    b.status === "lexical"
  )
    return "unverified";
  if (b.status === "referenced_only") return "reference_only";
  if (b.status === "missing") return "spans" in a ? "removed" : "unverified";
  if (!("spans" in a)) return "added";
  if (!("spans" in b)) return "unverified";
  if (a.status !== b.status) return "entry_changed";
  const text = (source: string, s: SymbolSpan) => source.slice(s.start, s.end);
  const equal =
    a.spans.length === b.spans.length &&
    a.spans.every((s, i) => {
      const t = b.spans[i]!;
      return s.context === t.context && text(before.source, s) === text(after.source, t);
    });
  if (equal) return "unchanged";
  if (b.status === "reexported") return "entry_changed";
  if (a.spans.length !== 1 || b.spans.length !== 1) return "declaration_changed";
  const from = a.spans[0]!,
    to = b.spans[0]!;
  if (from.context !== to.context) return "declaration_changed";
  if (from.bodyStart === undefined || to.bodyStart === undefined) return "declaration_changed";
  if (
    from.bodyEnd !== undefined &&
    to.bodyEnd !== undefined &&
    before.source.slice(from.bodyEnd, from.end) !== after.source.slice(to.bodyEnd, to.end)
  )
    return "declaration_changed";
  const sameHeader =
    before.source.slice(from.start, from.bodyStart) === after.source.slice(to.start, to.bodyStart);
  if (from.initializer || to.initializer)
    return sameHeader && from.initializer && to.initializer
      ? "initializer_changed"
      : "declaration_changed";
  return sameHeader ? "implementation_changed" : "signature_changed";
}

/** Compare the declared ranges only. Other changes in the same file still count as file drift. */
export function compareSymbol(
  repo: string,
  file: string,
  symbol: string,
  before: Snapshot,
  after: Snapshot,
): Omit<SymbolImpact, "baselineCommitId"> {
  const line = (e: SymbolEvidence) =>
    "spans" in e && e.spans.length === 1 ? e.spans[0]!.line : undefined;
  return {
    repo,
    file,
    symbol,
    change: classify(before, after),
    baselineLine: line(before.evidence),
    targetLine: line(after.evidence),
  };
}
