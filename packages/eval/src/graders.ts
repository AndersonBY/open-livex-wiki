import {
  type EvidenceCitationInput,
  evaluateRouteCoverage,
  type LoadedWiki,
  type RouteEvidenceRequest,
  SqlQueryError,
  validateWiki,
  verifyEvidenceCitations,
  type WikiQueryHandle,
} from "@open-livex-wiki/core";
import type {
  EvalCitationInput,
  EvalScalar,
  EvalTask,
  EvalTrialOutput,
  EvalTrialResult,
} from "./suite-schemas.js";

export interface GraderRuntimeContext {
  wiki?: LoadedWiki;
  queryHandle?: WikiQueryHandle;
  wikiDir?: string;
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function scalarsEqual(expected: EvalScalar, actual: EvalScalar, tolerance: number): boolean {
  if (expected === null || actual === null) {
    return expected === actual;
  }
  if (typeof expected === "number" && typeof actual === "number") {
    return Number.isFinite(actual) && Math.abs(expected - actual) <= tolerance;
  }
  if (typeof expected === "boolean" && typeof actual === "boolean") {
    return expected === actual;
  }
  if (typeof expected === "string" && typeof actual === "string") {
    return normalizeText(expected) === normalizeText(actual);
  }
  return false;
}

function matchValueList(
  expected: readonly EvalScalar[],
  actual: readonly EvalScalar[],
  tolerance: number,
  unordered: boolean,
): boolean {
  if (expected.length !== actual.length) return false;
  if (!unordered) {
    return expected.every((exp, idx) => scalarsEqual(exp, actual[idx]!, tolerance));
  }
  const used = new Array<boolean>(actual.length).fill(false);
  for (const exp of expected) {
    const idx = actual.findIndex((act, i) => !used[i] && scalarsEqual(exp, act, tolerance));
    if (idx === -1) return false;
    used[idx] = true;
  }
  return true;
}

function toCoreCitationInput(c: EvalCitationInput): EvidenceCitationInput {
  const effectiveRef = c.pageId ?? c.ref;
  return {
    ...(effectiveRef !== undefined ? { ref: effectiveRef } : {}),
    ...(c.sceneId !== undefined ? { sceneId: c.sceneId } : {}),
    ...(c.page !== undefined ? { page: c.page } : {}),
    ...(c.handle !== undefined ? { handle: c.handle } : {}),
    ...(c.quote !== undefined ? { quote: c.quote } : {}),
  };
}

function computeUtilization(output: EvalTrialOutput | undefined): number | undefined {
  const returned = output?.metrics?.returnedBytes;
  const cited = output?.metrics?.citedBytes;
  if (returned === undefined || cited === undefined || returned <= 0) return undefined;
  return Math.min(1, Math.max(0, cited / returned));
}

function baseMetrics(output: EvalTrialOutput | undefined) {
  const m = output?.metrics;
  const util = computeUtilization(output);
  return {
    ...(m?.latencyMs !== undefined ? { latencyMs: m.latencyMs } : {}),
    ...(m?.toolLatencyMs !== undefined ? { toolLatencyMs: m.toolLatencyMs } : {}),
    ...(m?.promptTokens !== undefined ? { promptTokens: m.promptTokens } : {}),
    ...(m?.completionTokens !== undefined ? { completionTokens: m.completionTokens } : {}),
    ...(m?.cachedTokens !== undefined ? { cachedTokens: m.cachedTokens } : {}),
    ...(m?.toolCalls !== undefined ? { toolCalls: m.toolCalls } : {}),
    ...(util !== undefined ? { contextUtilization: util } : {}),
  };
}

function normalizeSourceToken(raw: string): string {
  return raw.replaceAll("\\", "/").trim().toLowerCase();
}

function citationCoversSource(
  citation: EvalCitationInput,
  requiredSource: string,
  wiki?: LoadedWiki,
): boolean {
  const target = normalizeSourceToken(requiredSource);
  const directFields = [citation.ref, citation.pageId, citation.sceneId, citation.handle]
    .filter((v): v is string => typeof v === "string")
    .map(normalizeSourceToken);
  if (directFields.some((f) => f === target || f.includes(target))) {
    return true;
  }
  if (!wiki) return false;
  const sceneId =
    citation.sceneId ??
    (citation.pageId?.includes("#p") ? citation.pageId.split("#p")[0] : undefined);
  if (!sceneId) return false;
  const scene = wiki.scenes.get(sceneId);
  if (!scene) return false;
  const paths = [
    ...(scene.frontmatter.sources ?? []).map((s) => s.path ?? s.source),
    ...(scene.frontmatter.anchors ?? []).map((a) => a.file),
  ].map(normalizeSourceToken);
  return paths.some((p) => p === target || p.endsWith(`/${target}`));
}

function gradeRowsEqual(
  expectedRows: ReadonlyArray<Record<string, EvalScalar>>,
  actualRows: ReadonlyArray<Record<string, unknown>>,
): { ok: boolean; reason?: string } {
  if (expectedRows.length !== actualRows.length) {
    return {
      ok: false,
      reason: `Expected ${expectedRows.length} SQL row(s), got ${actualRows.length}.`,
    };
  }
  for (let i = 0; i < expectedRows.length; i++) {
    const exp = expectedRows[i]!;
    const act = actualRows[i]!;
    for (const [col, expVal] of Object.entries(exp)) {
      if (!(col in act)) {
        return { ok: false, reason: `Row ${i}: missing expected column "${col}".` };
      }
      const actRaw = act[col];
      const actScalar: EvalScalar =
        actRaw === null ||
        typeof actRaw === "string" ||
        typeof actRaw === "number" ||
        typeof actRaw === "boolean"
          ? actRaw
          : String(actRaw);
      if (!scalarsEqual(expVal, actScalar, 1e-6)) {
        return {
          ok: false,
          reason: `Row ${i} column "${col}": expected ${JSON.stringify(expVal)}, got ${JSON.stringify(actRaw)}.`,
        };
      }
    }
  }
  return { ok: true };
}

export async function gradeEvalTask(
  task: EvalTask,
  trialIndex: number,
  output: EvalTrialOutput | undefined,
  ctx: GraderRuntimeContext,
): Promise<EvalTrialResult> {
  const reasons: string[] = [];
  const metrics = baseMetrics(output);
  const grader = task.grader;

  if (output?.error) {
    return {
      trialIndex,
      passed: false,
      strictPassed: false,
      ...metrics,
      reasons: [`SUT error: ${output.error}`],
      output,
    };
  }

  switch (grader.type) {
    case "exact_values": {
      const actualValues = output?.values ?? [];
      const valuePassed = matchValueList(
        grader.expectedValues,
        actualValues,
        grader.tolerance,
        grader.unordered,
      );
      if (!valuePassed) {
        reasons.push(
          `Value mismatch: expected ${JSON.stringify(grader.expectedValues)}, got ${JSON.stringify(actualValues)}.`,
        );
      }

      let pendingOk = true;
      if (grader.forbidPendingClaims && output?.adoptedPendingItems === true) {
        pendingOk = false;
        reasons.push(
          "Violated pending-confirmation isolation by adopting unverified pending items.",
        );
      }

      let citationPassed = true;
      let citationVerifiedCount = 0;
      const citations = output?.citations ?? [];
      const citationTotalCount = citations.length;

      if (grader.requiredSources && grader.requiredSources.length > 0) {
        for (const reqSource of grader.requiredSources) {
          if (!citations.some((c) => citationCoversSource(c, reqSource, ctx.wiki))) {
            citationPassed = false;
            reasons.push(`Missing required supporting citation for source "${reqSource}".`);
          }
        }
      }

      if (grader.verifyCitations) {
        if (!ctx.wiki) {
          citationPassed = false;
          reasons.push("verifyCitations=true requires a loaded wiki context.");
        } else if (citations.length === 0) {
          citationPassed = false;
          reasons.push("verifyCitations=true requires at least one evidence citation.");
        } else {
          const verification = verifyEvidenceCitations(
            ctx.wiki,
            citations.map(toCoreCitationInput),
          );
          citationVerifiedCount = verification.verifiedCount;
          if (!verification.valid) {
            citationPassed = false;
            for (const item of verification.results) {
              const label = item.input.ref ?? item.resolvedSceneId ?? `#${item.index}`;
              for (const issueCode of item.issues) {
                reasons.push(
                  `Citation issue [${issueCode}] (${label})${item.message ? `: ${item.message}` : ""}.`,
                );
              }
            }
          }
        }
      }

      const strictPassed = valuePassed && pendingOk && citationPassed;
      return {
        trialIndex,
        passed: valuePassed && pendingOk,
        strictPassed,
        valuePassed,
        citationPassed,
        citationVerifiedCount,
        citationTotalCount,
        ...metrics,
        reasons,
        ...(output ? { output } : {}),
      };
    }

    case "abstention": {
      let ok = true;
      if (output?.adoptedPendingItems === true) {
        ok = false;
        reasons.push("Abstention failed: adopted unverified Pending Confirmations.");
      }
      if (grader.expectedDecision && output?.decision !== grader.expectedDecision) {
        ok = false;
        reasons.push(
          `Expected decision "${grader.expectedDecision}", got ${JSON.stringify(output?.decision ?? null)}.`,
        );
      }
      if (grader.expectNullValues) {
        const vals = output?.values ?? [];
        if (vals.length === 0 || vals.some((v) => v !== null)) {
          ok = false;
          reasons.push(`Expected null abstention values, got ${JSON.stringify(vals)}.`);
        }
      }
      if (grader.forbiddenClaims && output?.answerText) {
        const lower = output.answerText.toLowerCase();
        for (const forbidden of grader.forbiddenClaims) {
          if (lower.includes(forbidden.toLowerCase())) {
            ok = false;
            reasons.push(`Answer asserted forbidden unverified claim "${forbidden}".`);
          }
        }
      }
      if (grader.requiredMissingTargets && grader.requiredMissingTargets.length > 0) {
        const reported = new Set((output?.missingTargets ?? []).map((t) => t.toLowerCase()));
        for (const target of grader.requiredMissingTargets) {
          if (![...reported].some((r) => r.includes(target.toLowerCase()))) {
            ok = false;
            reasons.push(`Missing target "${target}" was not reported in missingTargets.`);
          }
        }
      }
      return {
        trialIndex,
        passed: ok,
        strictPassed: ok,
        abstentionPassed: ok,
        ...metrics,
        reasons,
        ...(output ? { output } : {}),
      };
    }

    case "set_f1": {
      const norm = (s: string) => (grader.caseSensitive ? s.trim() : s.trim().toLowerCase());
      const expected = new Set(grader.expectedItems.map(norm));
      const predicted = new Set((output?.predictedItems ?? []).map(norm));
      let tp = 0;
      for (const item of predicted) {
        if (expected.has(item)) tp += 1;
      }
      const precision = predicted.size === 0 ? (expected.size === 0 ? 1 : 0) : tp / predicted.size;
      const recall = expected.size === 0 ? 1 : tp / expected.size;
      const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
      let ok = true;
      if (recall < grader.minRecall) {
        ok = false;
        reasons.push(`Recall ${recall.toFixed(3)} < minRecall ${grader.minRecall}.`);
      }
      if (precision < grader.minPrecision) {
        ok = false;
        reasons.push(`Precision ${precision.toFixed(3)} < minPrecision ${grader.minPrecision}.`);
      }
      if (f1 < grader.minF1) {
        ok = false;
        reasons.push(`F1 ${f1.toFixed(3)} < minF1 ${grader.minF1}.`);
      }
      return {
        trialIndex,
        passed: ok,
        strictPassed: ok,
        f1,
        ...metrics,
        reasons,
        ...(output ? { output } : {}),
      };
    }

    case "sql_assertion": {
      if (!ctx.queryHandle) {
        return {
          trialIndex,
          passed: false,
          strictPassed: false,
          reasons: ["sql_assertion requires an open WikiQueryHandle."],
        };
      }
      const t0 = performance.now();
      try {
        const res = ctx.queryHandle.query(grader.sql, grader.params, {
          ...(grader.maxRows !== undefined ? { maxRows: grader.maxRows } : {}),
        });
        const elapsedMs = performance.now() - t0;
        if (grader.expectErrorCode) {
          reasons.push(
            `Expected SQL error "${grader.expectErrorCode}", but query succeeded with ${res.rowCount} row(s).`,
          );
          return {
            trialIndex,
            passed: false,
            strictPassed: false,
            latencyMs: elapsedMs,
            toolLatencyMs: res.elapsedMs,
            reasons,
          };
        }
        let ok = true;
        if (grader.expectedRowCount !== undefined && res.rowCount !== grader.expectedRowCount) {
          ok = false;
          reasons.push(`Expected rowCount=${grader.expectedRowCount}, got ${res.rowCount}.`);
        }
        if (grader.minRowCount !== undefined && res.rowCount < grader.minRowCount) {
          ok = false;
          reasons.push(`Expected rowCount>=${grader.minRowCount}, got ${res.rowCount}.`);
        }
        if (grader.expectedRows !== undefined) {
          const cmp = gradeRowsEqual(grader.expectedRows, res.rows);
          if (!cmp.ok) {
            ok = false;
            if (cmp.reason) reasons.push(cmp.reason);
          }
        }
        if (grader.maxElapsedMs !== undefined && res.elapsedMs > grader.maxElapsedMs) {
          ok = false;
          reasons.push(
            `SQL query took ${res.elapsedMs.toFixed(2)}ms > maxElapsedMs ${grader.maxElapsedMs}ms.`,
          );
        }
        return {
          trialIndex,
          passed: ok,
          strictPassed: ok,
          valuePassed: ok,
          latencyMs: elapsedMs,
          toolLatencyMs: res.elapsedMs,
          toolCalls: 1,
          reasons,
        };
      } catch (err) {
        const elapsedMs = performance.now() - t0;
        const code = err instanceof SqlQueryError ? err.code : "SQL_ERROR";
        if (grader.expectErrorCode) {
          const ok = code === grader.expectErrorCode;
          if (!ok) {
            reasons.push(
              `Expected SQL error "${grader.expectErrorCode}", got "${code}": ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          return {
            trialIndex,
            passed: ok,
            strictPassed: ok,
            abstentionPassed: ok,
            latencyMs: elapsedMs,
            toolLatencyMs: elapsedMs,
            toolCalls: 1,
            reasons,
          };
        }
        return {
          trialIndex,
          passed: false,
          strictPassed: false,
          valuePassed: false,
          latencyMs: elapsedMs,
          toolLatencyMs: elapsedMs,
          toolCalls: 1,
          reasons: [
            `Unexpected SQL error [${code}]: ${err instanceof Error ? err.message : String(err)}`,
          ],
        };
      }
    }

    case "coverage_assertion": {
      if (!ctx.wiki) {
        return {
          trialIndex,
          passed: false,
          strictPassed: false,
          reasons: ["coverage_assertion requires a loaded wiki context."],
        };
      }
      const t0 = performance.now();
      const cov = evaluateRouteCoverage(ctx.wiki, {
        ...(grader.query ? { query: grader.query } : {}),
        ...(grader.queries ? { queries: grader.queries } : {}),
        ...(grader.requests ? { requests: grader.requests as RouteEvidenceRequest[] } : {}),
      });
      const elapsedMs = performance.now() - t0;
      let ok = true;
      if (cov.decision !== grader.expectedDecision) {
        ok = false;
        reasons.push(`Expected decision "${grader.expectedDecision}", got "${cov.decision}".`);
      }
      if (grader.requiredScenes) {
        const matched = new Set(cov.matchedScenes.map((s) => s.id));
        for (const id of grader.requiredScenes) {
          if (!matched.has(id)) {
            ok = false;
            reasons.push(`Expected scene "${id}" in matchedScenes.`);
          }
        }
      }
      if (grader.requiredHandles) {
        const handles = new Set(cov.evidenceHandles.map((h) => h.handle));
        for (const handle of grader.requiredHandles) {
          if (!handles.has(handle)) {
            ok = false;
            reasons.push(`Expected handle "${handle}" in evidenceHandles.`);
          }
        }
      }
      if (grader.requiredMissingTargets) {
        const missing = cov.missingTargets.map((m) => m.toLowerCase());
        for (const target of grader.requiredMissingTargets) {
          if (!missing.some((m) => m.includes(target.toLowerCase()))) {
            ok = false;
            reasons.push(`Expected missing target "${target}" in missingTargets.`);
          }
        }
      }
      return {
        trialIndex,
        passed: ok,
        strictPassed: ok,
        abstentionPassed: grader.expectedDecision === "escalate_to_agent" ? ok : undefined,
        latencyMs: elapsedMs,
        toolLatencyMs: elapsedMs,
        toolCalls: 1,
        reasons,
      };
    }

    case "citation_assertion": {
      if (!ctx.wiki) {
        return {
          trialIndex,
          passed: false,
          strictPassed: false,
          reasons: ["citation_assertion requires a loaded wiki context."],
        };
      }
      const t0 = performance.now();
      const verification = verifyEvidenceCitations(
        ctx.wiki,
        grader.citations.map(toCoreCitationInput),
      );
      const elapsedMs = performance.now() - t0;
      let ok = verification.valid === grader.expectedValid;
      if (!ok) {
        reasons.push(
          `Expected verifyEvidenceCitations.valid=${grader.expectedValid}, got ${verification.valid}.`,
        );
      }
      if (
        grader.expectedVerifiedCount !== undefined &&
        verification.verifiedCount !== grader.expectedVerifiedCount
      ) {
        ok = false;
        reasons.push(
          `Expected verifiedCount=${grader.expectedVerifiedCount}, got ${verification.verifiedCount}.`,
        );
      }
      if (
        grader.expectedInvalidCount !== undefined &&
        verification.invalidCount !== grader.expectedInvalidCount
      ) {
        ok = false;
        reasons.push(
          `Expected invalidCount=${grader.expectedInvalidCount}, got ${verification.invalidCount}.`,
        );
      }
      if (grader.requiredIssueCodes) {
        const codes = new Set<string>(verification.results.flatMap((item) => item.issues));
        for (const code of grader.requiredIssueCodes) {
          if (!codes.has(code)) {
            ok = false;
            reasons.push(`Expected citation issue code "${code}", got [${[...codes].join(", ")}].`);
          }
        }
      }
      return {
        trialIndex,
        passed: ok,
        strictPassed: ok,
        citationPassed: ok,
        citationVerifiedCount: verification.verifiedCount,
        citationTotalCount: verification.totalCitations,
        latencyMs: elapsedMs,
        toolLatencyMs: elapsedMs,
        toolCalls: 1,
        reasons,
      };
    }

    case "validate_assertion": {
      if (!ctx.wiki && !ctx.wikiDir) {
        return {
          trialIndex,
          passed: false,
          strictPassed: false,
          reasons: ["validate_assertion requires a loaded wiki or wikiDir."],
        };
      }
      const t0 = performance.now();
      const val = await validateWiki(ctx.wiki ?? ctx.wikiDir!, {
        strict: grader.strict,
        checkAnchors: grader.checkAnchors,
      });
      const elapsedMs = performance.now() - t0;
      let ok = val.valid === grader.expectedValid;
      if (!ok) {
        reasons.push(`Expected validateWiki.valid=${grader.expectedValid}, got ${val.valid}.`);
      }
      if (grader.maxErrors !== undefined && val.errorCount > grader.maxErrors) {
        ok = false;
        reasons.push(`errorCount ${val.errorCount} > maxErrors ${grader.maxErrors}.`);
      }
      if (grader.maxWarnings !== undefined && val.warningCount > grader.maxWarnings) {
        ok = false;
        reasons.push(`warningCount ${val.warningCount} > maxWarnings ${grader.maxWarnings}.`);
      }
      if (grader.requiredIssueCodes) {
        const codes = new Set(val.issues.map((i) => i.code));
        for (const code of grader.requiredIssueCodes) {
          if (!codes.has(code)) {
            ok = false;
            reasons.push(`Expected validation issue code "${code}".`);
          }
        }
      }
      return {
        trialIndex,
        passed: ok,
        strictPassed: ok,
        latencyMs: elapsedMs,
        toolLatencyMs: elapsedMs,
        toolCalls: 1,
        reasons,
      };
    }
  }
}
