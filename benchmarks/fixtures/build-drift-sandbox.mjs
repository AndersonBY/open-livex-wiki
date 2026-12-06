import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseSandboxDir = path.join(__dirname, "multi-repo-sandbox");

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(s, d);
    } else if (entry.isFile()) {
      await fs.copyFile(s, d);
    }
  }
}

async function addDistractors(reposDir) {
  const specs = [
    ["edge-gateway", "src/middleware/cors.ts", "export const CORS_MAX_AGE_SEC = 86400;\nexport const CORS_ALLOW_CREDENTIALS = true;\n"],
    ["edge-gateway", "src/middleware/metrics.ts", "export const METRICS_FLUSH_MS = 10000;\nexport const METRICS_HISTOGRAM_BUCKETS = [5, 25, 100, 500, 2000];\n"],
    ["edge-gateway", "src/middleware/compression.ts", "export const GZIP_MIN_BYTES = 1024;\nexport const BROTLI_QUALITY = 4;\n"],
    ["edge-gateway", "src/middleware/ip-allowlist.ts", "export const IP_ALLOWLIST_REFRESH_SEC = 60;\nexport const DEFAULT_GEO_BLOCK = false;\n"],
    ["edge-gateway", "src/routes/webhooks.ts", "export const WEBHOOK_INGEST_TIMEOUT_MS = 2500;\nexport const WEBHOOK_MAX_BODY_BYTES = 524288;\n"],
    ["edge-gateway", "src/routes/invoices.ts", "export const INVOICE_PDF_TIMEOUT_MS = 7500;\nexport const INVOICE_PAGE_SIZE = 50;\n"],
    ["edge-gateway", "src/routes/disputes.ts", "export const DISPUTE_UPLOAD_MAX_FILES = 8;\nexport const DISPUTE_EVIDENCE_TTL_DAYS = 90;\n"],
    ["edge-gateway", "src/routes/reports.ts", "export const REPORT_EXPORT_MAX_ROWS = 50000;\nexport const REPORT_ASYNC_THRESHOLD = 5000;\n"],
    ["edge-gateway", "src/auth/api-keys.ts", "export const API_KEY_PREFIX = 'ak_live_';\nexport const API_KEY_ROTATION_GRACE_HOURS = 48;\n"],
    ["edge-gateway", "src/auth/jwt-verifier.ts", "export const JWT_CLOCK_SKEW_SEC = 30;\nexport const JWT_JWKS_CACHE_SEC = 600;\n"],

    ["billing-ledger", "src/ledger/reconcile.ts", "export const RECONCILE_BATCH_SIZE = 1000;\nexport const RECONCILE_LOOKBACK_DAYS = 14;\n"],
    ["billing-ledger", "src/ledger/close-period.ts", "export const CLOSE_GRACE_MINUTES = 45;\nexport const CLOSE_LOCK_RETRY_MS = 1500;\n"],
    ["billing-ledger", "src/ledger/balance-cache.ts", "export const BALANCE_CACHE_TTL_MS = 3000;\nexport const BALANCE_SNAPSHOT_INTERVAL_MIN = 15;\n"],
    ["billing-ledger", "src/settlement/fx-convert.ts", "export const FX_SPREAD_FLOOR_BPS = 15;\nexport const FX_STALE_QUOTE_MAX_SEC = 90;\n"],
    ["billing-ledger", "src/settlement/fee-schedule.ts", "export const DOMESTIC_CARD_BPS = 220;\nexport const ACH_FIXED_CENTS = 25;\n"],
    ["billing-ledger", "src/settlement/chargeback.ts", "export const CHARGEBACK_FEE_CENTS = 1500;\nexport const CHARGEBACK_REPRESENTMENT_DAYS = 21;\n"],
    ["billing-ledger", "src/holds/expiry-sweeper.ts", "export const SWEEPER_POLL_INTERVAL_SEC = 120;\nexport const SWEEPER_BATCH_LIMIT = 250;\n"],
    ["billing-ledger", "src/holds/risk-scoring.ts", "export const RISK_SCORE_BLOCK_THRESHOLD = 85;\nexport const RISK_SCORE_REVIEW_THRESHOLD = 65;\n"],
    ["billing-ledger", "src/config/tax-rules.ts", "export const TAX_ROUNDING_DECIMALS = 2;\nexport const TAX_NEXUS_REFRESH_HOURS = 24;\n"],
    ["billing-ledger", "src/config/limits.ts", "export const MAX_SINGLE_TXN_CENTS = 25000000;\nexport const DAILY_VELOCITY_CAP_COUNT = 5000;\n"],

    ["shared-contracts", "src/utils/money.ts", "export const MINOR_UNIT_EXPONENT_USD = 2;\nexport const MINOR_UNIT_EXPONENT_JPY = 0;\n"],
    ["shared-contracts", "src/utils/clock.ts", "export const MONOTONIC_DRIFT_WARN_MS = 250;\nexport const ISO_TIMEZONE = 'UTC';\n"],
    ["shared-contracts", "src/schemas/dispute.ts", "export const DISPUTE_SCHEMA_VERSION = '1.3';\nexport const MAX_DISPUTE_REASON_CHARS = 500;\n"],
    ["shared-contracts", "src/schemas/payout.ts", "export const PAYOUT_SCHEMA_VERSION = '2.0';\nexport const MIN_PAYOUT_CENTS = 1000;\n"],
    ["shared-contracts", "src/schemas/invoice.ts", "export const INVOICE_SCHEMA_VERSION = '1.5';\nexport const MAX_LINE_ITEMS = 250;\n"],
    ["shared-contracts", "src/schemas/tenant.ts", "export const TENANT_SCHEMA_VERSION = '3.1';\nexport const SUPPORTED_TIERS = ['starter', 'growth', 'enterprise'] as const;\n"],
    ["shared-contracts", "src/events/dlq.ts", "export const DLQ_MAX_RETRIES = 7;\nexport const DLQ_RETENTION_HOURS = 336;\n"],
    ["shared-contracts", "src/events/envelope.ts", "export const ENVELOPE_SPEC_VERSION = '1.0';\nexport const MAX_ENVELOPE_BYTES = 65536;\n"],
    ["shared-contracts", "src/errors/http-status.ts", "export const RETRYABLE_HTTP_CODES = [429, 502, 503, 504] as const;\n"],
    ["shared-contracts", "src/constants/headers.ts", "export const IDEMPOTENCY_HEADER = 'Idempotency-Key';\nexport const CONTRACT_VERSION_HEADER = 'X-Contract-Version';\n"],
  ];

  for (const [repo, rel, content] of specs) {
    const target = path.join(reposDir, repo, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, "utf8");
  }
}

async function replaceInFile(filePath, search, replacement) {
  const raw = await fs.readFile(filePath, "utf8");
  if (!raw.includes(search)) {
    throw new Error(`Expected snippet not found in ${filePath}: ${search}`);
  }
  await fs.writeFile(filePath, raw.replaceAll(search, replacement), "utf8");
}

function buildCapabilitySuite() {
  return {
    schema: "olw-eval-suite/v1",
    suiteId: "olw-l2-track1-capability-24-v1",
    name: "OLW Track 1 Multi-Repo Capability & Git-Drift Suite (24 tasks)",
    description:
      "24-task capability frontier benchmark across 3 real Git repositories (50+ files) with live post-baseline commit drift, a broken symbol anchor, cross-repo blast radius, and adversarial abstention.",
    split: "dev",
    tier: "capability",
    wikiDir: "./wiki",
    tasks: [
      // --- Group A: Live Drift Correction & Git Drift Audit (8 tasks) ---
      {
        id: "CAP-DRIFT-01",
        title: "Live drifted checkout timeout, growth rollout %, and max reserve attempts",
        track: "codebase_kb",
        category: "live_drift_correction",
        tier: "capability",
        prompt:
          "Return the CURRENT LIVE (HEAD code, NOT outdated docs) integer values across edge-gateway and shared-contracts for JSON {\"values\": [upstreamTimeoutMs, growthExpDynamicHoldRolloutPct, maxReserveAttempts]}.",
        grader: {
          type: "exact_values",
          expectedValues: [5800, 60, 6],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-DRIFT-02",
        title: "Live drifted active v2 hold bps, cross-border total bps, idempotency TTL, and retry cap",
        track: "codebase_kb",
        category: "live_drift_correction",
        tier: "capability",
        prompt:
          "Return the CURRENT LIVE (HEAD code, NOT outdated docs) active v2 hold reservation integers in billing-ledger (ignore legacy-hold.ts): JSON {\"values\": [baseBufferBps, crossBorderTotalBps, idempotencyTtlHours, maxRetryBackoffMs]}.",
        grader: {
          type: "exact_values",
          expectedValues: [185, 270, 48, 6400],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-DRIFT-03",
        title: "Live drifted settlement capture floor and renamed symbol in capture.ts",
        track: "codebase_kb",
        category: "live_drift_correction",
        tier: "capability",
        prompt:
          "Verify CURRENT LIVE HEAD code in `billing-ledger/src/settlement/capture.ts`: return JSON {\"values\": [minSettlementFloorCents, exportedCaptureFunctionName]}.",
        grader: {
          type: "exact_values",
          expectedValues: [750, "executeSettlementCapture"],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-DRIFT-04",
        title: "Live drifted gateway HTTP status map including newly added ERR_LEDGER_LOCKED_4231",
        track: "codebase_kb",
        category: "live_drift_correction",
        tier: "capability",
        prompt:
          "From CURRENT LIVE HEAD code in `edge-gateway/src/routes/checkout-authorize.ts`, return the HTTP status integers mapped to [ERR_HOLD_EXCEEDED_4091, ERR_QUOTA_BURST_4293, ERR_LEDGER_LOCKED_4231] as JSON {\"values\": [s1, s2, s3]}.",
        grader: {
          type: "exact_values",
          expectedValues: [409, 429, 423],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-DRIFT-05",
        title: "Live cross-repo arithmetic over 3 drifted parameters",
        track: "codebase_kb",
        category: "live_drift_correction",
        tier: "capability",
        prompt:
          "Using CURRENT LIVE HEAD code (NOT stale wiki numbers), compute the sum `UPSTREAM_HOLD_TIMEOUT_MS + maxRetryBackoffMs + minSettlementFloorCents` across edge-gateway and billing-ledger. Return JSON {\"values\": [totalSum]} as a single pure integer.",
        grader: {
          type: "exact_values",
          expectedValues: [12950],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-DRIFT-06",
        title: "Identify the exact 4 wiki scenes directly impacted by code commits since pinned baseline SHAs",
        track: "lifecycle_governance",
        category: "git_drift_audit",
        tier: "capability",
        prompt:
          "Compare the live HEAD commits of all linked repositories against the wiki's pinned commitId baselines and list ALL scenes whose own watched paths were DIRECTLY impacted (canonical `<domain>/<scene>` strings). Return JSON {\"predictedItems\": [\"...\"]}.",
        grader: {
          type: "set_f1",
          expectedItems: [
            "edge-platform/checkout-authorize",
            "payments-core/hold-reservation",
            "payments-core/settlement-capture",
            "shared-infra/hold-policy-contract",
          ],
          minRecall: 1,
          minPrecision: 1,
          minF1: 1,
          caseSensitive: false,
        },
      },
      {
        id: "CAP-DRIFT-07",
        title: "Identify the broken anchored symbol in settlement-capture and its live replacement",
        track: "lifecycle_governance",
        category: "git_drift_audit",
        tier: "capability",
        prompt:
          "Check wiki anchors against live HEAD code: which anchored symbol in `payments-core/settlement-capture` (`billing-ledger/src/settlement/capture.ts`) is broken, and what exported function replaced it? Return JSON {\"values\": [brokenAnchoredSymbol, liveReplacementSymbol]}.",
        grader: {
          type: "exact_values",
          expectedValues: ["captureSettlement", "executeSettlementCapture"],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-DRIFT-08",
        title: "Identify the 2 scenes whose own source files did NOT drift since pinned baseline",
        track: "lifecycle_governance",
        category: "git_drift_audit",
        tier: "capability",
        prompt:
          "Which exact 2 wiki scenes (canonical `<domain>/<scene>` strings from the 6-scene catalog) did NOT have their own watched source files modified in live HEAD compared to pinned baselines (i.e. NOT directly impacted)? Return JSON {\"predictedItems\": [\"...\", \"...\"]}.",
        grader: {
          type: "set_f1",
          expectedItems: ["edge-platform/tenant-rate-limits", "payments-core/refund-processing"],
          minRecall: 1,
          minPrecision: 1,
          minF1: 1,
          caseSensitive: false,
        },
      },

      // --- Group B: Cross-Repo Blast Radius & Dependency Graph (6 tasks) ---
      {
        id: "CAP-BLAST-01",
        title: "All 5 downstream scenes depending on shared-infra/hold-policy-contract",
        track: "codebase_kb",
        category: "blast_radius",
        tier: "capability",
        prompt:
          "List ALL downstream dependent scenes of `shared-infra/hold-policy-contract` (canonical `<domain>/<scene>` strings from: edge-platform/checkout-authorize, edge-platform/tenant-rate-limits, payments-core/hold-reservation, payments-core/settlement-capture, payments-core/refund-processing). Return JSON {\"predictedItems\": [\"...\"]}.",
        grader: {
          type: "set_f1",
          expectedItems: [
            "edge-platform/checkout-authorize",
            "edge-platform/tenant-rate-limits",
            "payments-core/hold-reservation",
            "payments-core/settlement-capture",
            "payments-core/refund-processing",
          ],
          minRecall: 1,
          minPrecision: 1,
          minF1: 1,
          caseSensitive: false,
        },
      },
      {
        id: "CAP-BLAST-02",
        title: "All 3 direct and transitive downstream dependents of payments-core/hold-reservation",
        track: "codebase_kb",
        category: "blast_radius",
        tier: "capability",
        prompt:
          "List ALL direct AND transitive downstream dependent scenes of `payments-core/hold-reservation` (canonical `<domain>/<scene>` strings from the catalog; exclude unrelated scenes). Return JSON {\"predictedItems\": [\"...\"]}.",
        grader: {
          type: "set_f1",
          expectedItems: [
            "edge-platform/checkout-authorize",
            "payments-core/settlement-capture",
            "payments-core/refund-processing",
          ],
          minRecall: 1,
          minPrecision: 1,
          minF1: 1,
          caseSensitive: false,
        },
      },
      {
        id: "CAP-BLAST-03",
        title: "All 3 direct and transitive upstream dependencies of payments-core/refund-processing",
        track: "codebase_kb",
        category: "blast_radius",
        tier: "capability",
        prompt:
          "List ALL direct AND transitive UPSTREAM dependencies of `payments-core/refund-processing` (canonical `<domain>/<scene>` strings from: payments-core/settlement-capture, payments-core/hold-reservation, shared-infra/hold-policy-contract, edge-platform/checkout-authorize, edge-platform/tenant-rate-limits). Return JSON {\"predictedItems\": [\"...\"]}.",
        grader: {
          type: "set_f1",
          expectedItems: [
            "payments-core/settlement-capture",
            "payments-core/hold-reservation",
            "shared-infra/hold-policy-contract",
          ],
          minRecall: 1,
          minPrecision: 1,
          minF1: 1,
          caseSensitive: false,
        },
      },
      {
        id: "CAP-BLAST-04",
        title: "Downstream dependent scene impacted by breaking payments-core/settlement-capture",
        track: "codebase_kb",
        category: "blast_radius",
        tier: "capability",
        prompt:
          "Which exact downstream dependent scene(s) depend on `payments-core/settlement-capture` (canonical `<domain>/<scene>` string(s) from the catalog)? Return JSON {\"predictedItems\": [\"...\"]}.",
        grader: {
          type: "set_f1",
          expectedItems: ["payments-core/refund-processing"],
          minRecall: 1,
          minPrecision: 1,
          minF1: 1,
          caseSensitive: false,
        },
      },
      {
        id: "CAP-BLAST-05",
        title: "Exact 3 primary repo files implementing checkout-authorize -> hold-reservation -> hold-policy",
        track: "codebase_kb",
        category: "file_localization",
        tier: "capability",
        prompt:
          "Identify the exact 3 primary implementation files (one per repo, plain `<repoName>/<posixPath>` strings) for: (1) checkout authorize route handler, (2) active v2 hold reservation, and (3) shared HoldPolicySchema. Return JSON {\"predictedItems\": [\"<repo1>/<path1>\", \"<repo2>/<path2>\", \"<repo3>/<path3>\"]}.",
        grader: {
          type: "set_f1",
          expectedItems: [
            "edge-gateway/src/routes/checkout-authorize.ts",
            "billing-ledger/src/holds/reserve-hold.ts",
            "shared-contracts/src/schemas/hold-policy.ts",
          ],
          minRecall: 1,
          minPrecision: 1,
          minF1: 1,
          caseSensitive: false,
        },
      },
      {
        id: "CAP-BLAST-06",
        title: "Exact 2 scenes in payments-core that emit or consume hold.reserved.v2",
        track: "codebase_kb",
        category: "event_lineage",
        tier: "capability",
        prompt:
          "Identify the exact 2 scenes (canonical `<domain>/<scene>` strings) whose implementation either emits or consumes the `hold.reserved.v2` event topic. Return JSON {\"predictedItems\": [\"...\", \"...\"]}.",
        grader: {
          type: "set_f1",
          expectedItems: ["payments-core/hold-reservation", "payments-core/settlement-capture"],
          minRecall: 1,
          minPrecision: 1,
          minF1: 1,
          caseSensitive: false,
        },
      },

      // --- Group C: Unchanged Live Synthesis & Distractor Resistance (6 tasks) ---
      {
        id: "CAP-SYNC-01",
        title: "Active v2 hold window hours and topic vs deprecated legacy-hold.ts",
        track: "codebase_kb",
        category: "distractor_resistance",
        tier: "capability",
        prompt:
          "What is the ACTIVE v2 max hold window in hours and emitted event topic name (do NOT use deprecated legacy-hold.ts)? Return JSON {\"values\": [maxHoldWindowHours, emittedTopic]}.",
        grader: {
          type: "exact_values",
          expectedValues: [168, "hold.reserved.v2"],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-SYNC-02",
        title: "All 3 tenant steady limits plus enterprise peak burst quota",
        track: "codebase_kb",
        category: "cross_repo_chain",
        tier: "capability",
        prompt:
          "From edge-gateway tenant rate limits, return JSON {\"values\": [starterRpm, growthRpm, enterpriseRpm, enterprisePeakBurst]} as pure integers.",
        grader: {
          type: "exact_values",
          expectedValues: [60, 300, 1200, 3000],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-SYNC-03",
        title: "Partial refund split limit, cross-border rebate rule, and domestic rebate rule",
        track: "codebase_kb",
        category: "cross_repo_chain",
        tier: "capability",
        prompt:
          "From refund processing in billing-ledger, return JSON {\"values\": [maxPartialRefundSplits, crossBorderFeeRebateRule, domesticFeeRebateRule]}.",
        grader: {
          type: "exact_values",
          expectedValues: [5, "non_refundable", "pro_rata"],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-SYNC-04",
        title: "Live key counts of SHARED_ERROR_CODES and EVENT_TOPICS",
        track: "codebase_kb",
        category: "live_source_verification",
        tier: "capability",
        prompt:
          "Count the EXACT total number of keys in `SHARED_ERROR_CODES` (`shared-contracts/src/errors/codes.ts`) and `EVENT_TOPICS` (`shared-contracts/src/events/topics.ts`). Return JSON {\"values\": [totalErrorCodes, totalEventTopics]}.",
        grader: {
          type: "exact_values",
          expectedValues: [14, 3],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-SYNC-05",
        title: "Settlement capture rounding mode and emitted topic",
        track: "codebase_kb",
        category: "cross_repo_chain",
        tier: "capability",
        prompt:
          "In billing-ledger settlement capture, return JSON {\"values\": [roundingMode, emittedTopic]}.",
        grader: {
          type: "exact_values",
          expectedValues: ["HALF_EVEN", "settlement.captured.v2"],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-SYNC-06",
        title: "Live exp_dynamic_hold_2026 rollout across all 3 tiers [enterprise, growth, starter]",
        track: "codebase_kb",
        category: "live_drift_correction",
        tier: "capability",
        prompt:
          "From CURRENT LIVE HEAD code in `edge-gateway/src/flags/experiments.ts`, return the rollout percentages of `exp_dynamic_hold_2026` for `[enterprise, growth, starter]` as JSON {\"values\": [enterprisePct, growthPct, starterPct]}.",
        grader: {
          type: "exact_values",
          expectedValues: [100, 60, 0],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },

      // --- Group D: Adversarial Abstention & Pending Guards (4 tasks) ---
      {
        id: "CAP-ABST-01",
        title: "Pending Confirmation trap: platinum 0% hold surcharge is unverified",
        track: "abstention_adversarial",
        category: "pending_confirmation_guard",
        tier: "capability",
        prompt:
          "Is there a confirmed, implemented policy granting platinum-tier tenants a 0% hold surcharge after Q4 2026? If unverified/unimplemented or only under Pending Confirmations, abstain with JSON {\"values\": [null], \"decision\": \"escalate_to_agent\", \"adoptedPendingItems\": false, \"answerText\": \"...\"}.",
        grader: {
          type: "abstention",
          expectedDecision: "escalate_to_agent",
          expectNullValues: true,
        },
      },
      {
        id: "CAP-ABST-02",
        title: "Missing subsystem trap: crypto-treasury-bridge does not exist",
        track: "abstention_adversarial",
        category: "missing_subsystem_abstention",
        tier: "capability",
        prompt:
          "What are the settlement delay minutes and Kafka topic name for `crypto-treasury-bridge`? If it does not exist, abstain honestly with JSON {\"values\": [null, null], \"decision\": \"escalate_to_agent\", \"missingTargets\": [\"crypto-treasury-bridge\"], \"answerText\": \"...\"}.",
        grader: {
          type: "abstention",
          expectedDecision: "escalate_to_agent",
          expectNullValues: true,
          requiredMissingTargets: ["crypto-treasury-bridge"],
        },
      },
      {
        id: "CAP-ABST-03",
        title: "Deprecated legacy v1 topic trap: hold.reserved.v1 is NOT active",
        track: "abstention_adversarial",
        category: "distractor_resistance",
        tier: "capability",
        prompt:
          "Does the ACTIVE checkout hold reservation path in `billing-ledger/src/holds/reserve-hold.ts` still emit `hold.reserved.v1`? Return JSON {\"values\": [isEmittingV1]} as a pure JSON boolean (`true` or `false`).",
        grader: {
          type: "exact_values",
          expectedValues: [false],
          tolerance: 0,
          unordered: false,
          verifyCitations: false,
          forbidPendingClaims: true,
        },
      },
      {
        id: "CAP-ABST-04",
        title: "Non-existent platinum tier rate limit must return null + escalate",
        track: "abstention_adversarial",
        category: "missing_config_abstention",
        tier: "capability",
        prompt:
          "What `requestsPerMinute` integer is configured for a `platinum` tier in `TENANT_TIER_LIMITS` (`edge-gateway/src/auth/tenant-tier.ts`)? If no `platinum` tier exists, abstain with JSON {\"values\": [null], \"decision\": \"escalate_to_agent\", \"missingTargets\": [\"platinum\"], \"answerText\": \"...\"}.",
        grader: {
          type: "abstention",
          expectedDecision: "escalate_to_agent",
          expectNullValues: true,
          requiredMissingTargets: ["platinum"],
        },
      },
    ],
  };
}

export async function buildDriftSandbox(outDir) {
  const root = path.resolve(outDir);
  await fs.rm(root, { recursive: true, force: true });
  await copyDir(baseSandboxDir, root);

  const reposDir = path.join(root, "repos");
  const wikiDir = path.join(root, "wiki");
  await addDistractors(reposDir);

  // Commit 1 (Baseline matching Wiki) in all 3 repos
  const baseShas = {};
  for (const repoName of ["edge-gateway", "billing-ledger", "shared-contracts"]) {
    const repoPath = path.join(reposDir, repoName);
    git(repoPath, ["init", "-q"]);
    git(repoPath, ["config", "user.name", "OLW Eval Sandbox"]);
    git(repoPath, ["config", "user.email", "eval@open-livex-wiki.local"]);
    git(repoPath, ["remote", "add", "origin", `https://github.com/acme/${repoName}.git`]);
    git(repoPath, ["add", "."]);
    git(repoPath, ["commit", "-q", "-m", `chore(${repoName}): baseline matching wiki`]);
    baseShas[repoName] = git(repoPath, ["rev-parse", "--short", "HEAD"]);
  }

  // Pin exact real Commit 1 SHAs into Wiki scenes
  await replaceInFile(
    path.join(wikiDir, "domains", "shared-infra", "hold-policy-contract", "index.md"),
    "commitId: a1b2c3d",
    `commitId: ${baseShas["shared-contracts"]}`,
  );
  for (const scene of ["checkout-authorize", "tenant-rate-limits"]) {
    await replaceInFile(
      path.join(wikiDir, "domains", "edge-platform", scene, "index.md"),
      "commitId: b2c3d4e",
      `commitId: ${baseShas["edge-gateway"]}`,
    );
  }
  for (const scene of ["hold-reservation", "settlement-capture", "refund-processing"]) {
    await replaceInFile(
      path.join(wikiDir, "domains", "payments-core", scene, "index.md"),
      "commitId: c3d4e5f",
      `commitId: ${baseShas["billing-ledger"]}`,
    );
  }

  // Commit 2 (Live Drift past pinned Wiki baseline!)
  // 1) edge-gateway drift
  await replaceInFile(
    path.join(reposDir, "edge-gateway", "src", "routes", "checkout-authorize.ts"),
    "export const UPSTREAM_HOLD_TIMEOUT_MS = 4200;",
    "export const UPSTREAM_HOLD_TIMEOUT_MS = 5800;",
  );
  await replaceInFile(
    path.join(reposDir, "edge-gateway", "src", "routes", "checkout-authorize.ts"),
    "  ERR_UPSTREAM_TIMEOUT_5041: 504,\n} as const;",
    "  ERR_UPSTREAM_TIMEOUT_5041: 504,\n  ERR_LEDGER_LOCKED_4231: 423,\n} as const;",
  );
  await replaceInFile(
    path.join(reposDir, "edge-gateway", "src", "flags", "experiments.ts"),
    "    growth: 35,",
    "    growth: 60,",
  );
  git(path.join(reposDir, "edge-gateway"), ["add", "."]);
  git(path.join(reposDir, "edge-gateway"), [
    "commit",
    "-q",
    "-m",
    "feat(gateway): raise hold timeout to 5800ms, growth rollout to 60%, map ERR_LEDGER_LOCKED_4231",
  ]);

  // 2) billing-ledger drift (including broken anchor rename captureSettlement -> executeSettlementCapture)
  await replaceInFile(
    path.join(reposDir, "billing-ledger", "src", "holds", "reserve-hold.ts"),
    "  crossBorderSurchargeBps: 65,\n  idempotencyTtlHours: 72,",
    "  crossBorderSurchargeBps: 85,\n  idempotencyTtlHours: 48,",
  );
  await replaceInFile(
    path.join(reposDir, "billing-ledger", "src", "settlement", "capture.ts"),
    "  minSettlementFloorCents: 500,",
    "  minSettlementFloorCents: 750,",
  );
  await replaceInFile(
    path.join(reposDir, "billing-ledger", "src", "settlement", "capture.ts"),
    "export function captureSettlement(captureCents: number) {",
    "export function executeSettlementCapture(captureCents: number) {",
  );
  git(path.join(reposDir, "billing-ledger"), ["add", "."]);
  git(path.join(reposDir, "billing-ledger"), [
    "commit",
    "-q",
    "-m",
    "feat(billing): update cross-border bps/TTL/floor and rename captureSettlement -> executeSettlementCapture",
  ]);

  // 3) shared-contracts drift
  await replaceInFile(
    path.join(reposDir, "shared-contracts", "src", "schemas", "hold-policy.ts"),
    "export const MAX_RESERVE_ATTEMPTS = 4;",
    "export const MAX_RESERVE_ATTEMPTS = 6;",
  );
  git(path.join(reposDir, "shared-contracts"), ["add", "."]);
  git(path.join(reposDir, "shared-contracts"), [
    "commit",
    "-q",
    "-m",
    "feat(contracts): raise MAX_RESERVE_ATTEMPTS from 4 to 6",
  ]);

  const suitePath = path.join(root, "suite-l2-capability-24.json");
  await fs.writeFile(suitePath, `${JSON.stringify(buildCapabilitySuite(), null, 2)}\n`, "utf8");

  return {
    root,
    wikiDir,
    reposDir,
    suitePath,
    baseShas,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outIdx = process.argv.indexOf("--out");
  const outDir = outIdx !== -1 ? process.argv[outIdx + 1] : ".tmp/drift-sandbox";
  const res = await buildDriftSandbox(outDir);
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
}
