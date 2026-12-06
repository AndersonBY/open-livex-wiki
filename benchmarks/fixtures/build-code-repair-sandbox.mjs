import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

function parseArgs(argv) {
  const args = {
    out: ".tmp/code-repair-sandbox",
    split: "dev",
    verifyBase: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out" && argv[i + 1]) args.out = argv[++i];
    else if (a === "--split" && argv[i + 1]) args.split = argv[++i];
    else if (a === "--verify-base") args.verifyBase = true;
  }
  return args;
}

function initGitRepo(repoDir) {
  const opts = { cwd: repoDir, stdio: "pipe", windowsHide: true };
  execFileSync("git", ["init", "-q"], opts);
  execFileSync("git", ["config", "user.name", "OLW Eval Sandbox"], opts);
  execFileSync("git", ["config", "user.email", "eval-sandbox@example.invalid"], opts);
  execFileSync("git", ["add", "."], opts);
  execFileSync("git", ["commit", "-q", "-m", "chore: initial sandbox baseline"], opts);
  return execFileSync("git", ["rev-parse", "--short", "HEAD"], opts).toString("utf8").trim();
}

async function writeFilesMap(rootDir, filesMap) {
  for (const [rel, content] of Object.entries(filesMap)) {
    const full = path.join(rootDir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, `${content.trimEnd()}\n`, "utf8");
  }
}

function makeNoiseModule(repoName, moduleName, summary, exportedSymbol, constants) {
  const constLines = Object.entries(constants)
    .map(([k, v]) => `  ${k}: ${JSON.stringify(v)},`)
    .join("\n");
  return `/**
 * ${repoName} :: ${moduleName}
 * ${summary}
 */
export const ${exportedSymbol}_DEFAULTS = {
${constLines}
} as const;

export interface ${exportedSymbol}Record {
  id: string;
  service: string;
  region: string;
  createdAtSec: number;
  metadata?: Record<string, string>;
}

export function build${exportedSymbol}Record(
  id: string,
  region = "us-east",
  nowSec = 1700000000,
): ${exportedSymbol}Record {
  return {
    id: \`\${"${moduleName}"}:\${id}\`,
    service: "${repoName}",
    region,
    createdAtSec: nowSec,
  };
}

export function summarize${exportedSymbol}(records: readonly ${exportedSymbol}Record[]): {
  count: number;
  regions: string[];
} {
  const regions = [...new Set(records.map((r) => r.region))].sort();
  return { count: records.length, regions };
}
`;
}

function addEnterpriseDomainModules(repoFiles) {
  const specs = {
    "shared-contracts": {
      dirs: ["schemas", "events", "validators", "dto", "migrations", "reports"],
      topics: [
        "hold-analytics",
        "hold-cap-audit",
        "hold-window-report",
        "hold-expiry-digest",
        "currency-display",
        "currency-precision-v1",
        "fx-rate-snapshot",
        "refund-export",
        "refund-fee-preview",
        "refund-audit-log",
        "payout-forecast",
        "payout-dual-audit",
        "payout-schedule",
        "dispute-notification",
        "dispute-timeline",
        "webhook-retry-queue",
        "webhook-template",
        "velocity-metrics",
        "timeout-alert",
        "idempotency-stats",
        "kill-switch-audit",
        "surcharge-report",
        "merchant-tier-v1",
        "settlement-batch-v1",
        "batch-checksum",
      ],
    },
    "risk-compliance": {
      dirs: ["screening", "audit", "consumers", "webhooks", "reports", "rules"],
      topics: [
        "velocity-dashboard",
        "velocity-history",
        "velocity-alert-v1",
        "dual-custody-log",
        "dual-custody-notifier",
        "dispute-escalation",
        "dispute-evidence-sync",
        "dispute-sla-tracker",
        "cross-border-corridor",
        "cross-border-reporting",
        "surcharge-waiver-log",
        "webhook-replay-metrics",
        "webhook-key-rotation",
        "hold-expiry-metrics",
        "hold-expiry-backfill",
        "screening-latency-probe",
        "screening-sla-report",
        "sanctions-batch-sync",
        "kyc-document-check",
        "aml-threshold-v1",
        "risk-score-export",
        "compliance-digest",
        "regulatory-filing",
        "audit-archive-v1",
        "fraud-case-sync",
      ],
    },
    "billing-ledger": {
      dirs: ["holds", "settlement", "ledger", "config", "reconciliation", "exports"],
      topics: [
        "hold-capacity-report",
        "hold-buffer-metrics",
        "hold-window-audit",
        "hold-expiry-archive",
        "hold-idempotency-cache",
        "capture-ledger-sync",
        "refund-clawback-report",
        "refund-history-v1",
        "refund-reconciliation",
        "payout-batch-preview",
        "payout-custody-log",
        "payout-dispute-report",
        "payout-wire-metrics",
        "journal-jpy-export",
        "journal-fx-audit",
        "journal-rounding-v1",
        "fee-schedule-export",
        "fee-surcharge-metrics",
        "retry-budget-telemetry",
        "retry-backoff-v1",
        "balance-rollforward",
        "clearing-cutoff-v1",
        "reserve-pool-stats",
        "ledger-close-check",
        "gl-mapping-v1",
      ],
    },
    "edge-gateway": {
      dirs: ["routes", "middleware", "webhooks", "config", "auth", "telemetry"],
      topics: [
        "checkout-metrics",
        "checkout-canary-v1",
        "checkout-buffer-header",
        "checkout-idempotency-log",
        "refund-route-metrics",
        "refund-webhook-v1",
        "payout-dispatch-log",
        "payout-approval-header",
        "error-mapper-v1",
        "error-telemetry",
        "webhook-dispatch-metrics",
        "webhook-timestamp-log",
        "hold-expiry-metrics",
        "hold-expiry-retry-v1",
        "timeout-budget-probe",
        "timeout-alert-hook",
        "feature-flag-sync",
        "kill-switch-telemetry",
        "tenant-tier-cache",
        "tenant-quota-report",
        "rate-limit-metrics",
        "cors-audit",
        "ingress-health-v1",
        "api-deprecation-header",
        "gateway-slo-export",
      ],
    },
  };

  for (const [repoName, cfg] of Object.entries(specs)) {
    const bucket = repoFiles[repoName];
    for (let i = 0; i < cfg.topics.length; i++) {
      const topic = cfg.topics[i];
      for (let variant = 0; variant < 4; variant++) {
        const dir = cfg.dirs[(i + variant) % cfg.dirs.length];
        const suffix = variant === 0 ? "" : `-p${variant}`;
        const relPath = `src/${dir}/${topic}${suffix}.ts`;
        if (bucket[relPath]) continue;
        const sym = `${topic}${suffix}`
          .split(/[^a-zA-Z0-9]+/)
          .filter(Boolean)
          .map((w) => w[0].toUpperCase() + w.slice(1))
          .join("");
        bucket[relPath] = makeNoiseModule(
          repoName,
          `${topic}${suffix}`,
          `Operational telemetry, reporting, and archival helper for ${topic.replaceAll("-", " ")} (partition ${variant + 1}).`,
          sym,
          {
            domainTopic: topic,
            partition: variant + 1,
            activeProductionRoute: false,
            schemaRev: `1.${variant}`,
          },
        );
      }
    }
  }
}

function buildRepoFiles() {
  const sharedContracts = {
    "src/schemas/hold-policy.ts": `
export type TenantTier = "standard" | "enterprise";

export interface HoldPolicy {
  version: string;
  baseBufferBps: number;
  crossBorderSurchargeBps: number;
  idempotencyTtlHours: number;
  standardHoldWindowHours: number;
  enterpriseHoldWindowHours: number;
}

export const HOLD_POLICY: HoldPolicy = {
  version: "2.4",
  baseBufferBps: 185,
  crossBorderSurchargeBps: 65,
  idempotencyTtlHours: 72,
  standardHoldWindowHours: 168,
  enterpriseHoldWindowHours: 168,
};

export function getHoldWindowHours(tenantTier: TenantTier = "standard"): number {
  return tenantTier === "enterprise"
    ? HOLD_POLICY.enterpriseHoldWindowHours
    : HOLD_POLICY.standardHoldWindowHours;
}

export function getMaxTotalBufferBps(_currency: string): number {
  return 1000;
}
`,
    "src/schemas/currencies.ts": `
export interface CurrencySpec {
  code: string;
  minorDecimals: number;
  enabled: boolean;
}

export const CURRENCY_CONFIG: Record<string, CurrencySpec> = {
  USD: { code: "USD", minorDecimals: 2, enabled: true },
  EUR: { code: "EUR", minorDecimals: 2, enabled: true },
  GBP: { code: "GBP", minorDecimals: 2, enabled: true },
  JPY: { code: "JPY", minorDecimals: 2, enabled: true },
};

export function roundMinorUnits(amount: number, currency: string): number {
  const spec = CURRENCY_CONFIG[currency.toUpperCase()];
  const decimals = spec ? spec.minorDecimals : 2;
  const factor = 10 ** decimals;
  return Math.round(amount * factor) / factor;
}

export function formatMinorUnits(amount: number, currency: string): string {
  const spec = CURRENCY_CONFIG[currency.toUpperCase()];
  const decimals = spec ? spec.minorDecimals : 2;
  return roundMinorUnits(amount, currency).toFixed(decimals);
}
`,
    "src/schemas/refund-policy.ts": `
export interface RefundRequest {
  refundId: string;
  refundCents: number;
  reason: string;
}

export interface CapturedTransaction {
  txId: string;
  capturedCents: number;
  originalFeeCents: number;
  alreadyRefundedCents: number;
}

export interface RefundResult {
  ok: boolean;
  refundId: string;
  refundCents: number;
  feeClawbackCents: number;
  remainingCapturedCents: number;
  errorCode?: string;
}

export const REFUND_POLICY = {
  allowPartialRefunds: true,
  proRataFeeClawback: true,
  maxRefundWindowDays: 180,
} as const;
`,
    "src/schemas/idempotency.ts": `
import type { TenantTier } from "./hold-policy.ts";

export interface IdempotencyInput {
  merchantId: string;
  orderId: string;
  tenantTier?: TenantTier;
}

export function buildIdempotencyKey(input: IdempotencyInput): string {
  return \`\${input.merchantId}:\${input.orderId}\`;
}
`,
    "src/schemas/webhook.ts": `
export const WEBHOOK_SECURITY_CONFIG = {
  signatureHeader: "x-webhook-signature",
  timestampHeader: "x-webhook-timestamp",
  algorithm: "sha256",
} as const;

export interface SignedWebhookHeaders {
  "x-webhook-signature": string;
  "x-webhook-timestamp"?: string;
}
`,
    "src/schemas/dispute-policy.ts": `
export type DisputeStatus =
  | "none"
  | "open"
  | "under_review"
  | "resolved_merchant_won"
  | "resolved_customer_won";

export const DISPUTE_STATUSES: readonly DisputeStatus[] = [
  "none",
  "open",
  "under_review",
  "resolved_merchant_won",
  "resolved_customer_won",
] as const;

export function isPayoutBlockedStatus(status: DisputeStatus): boolean {
  return status === "open" || status === "resolved_customer_won";
}
`,
    "src/schemas/timeout-budget.ts": `
export interface TimeoutBudgetSpec {
  gatewayTimeoutMs: number;
  billingMaxBudgetMs: number;
  screeningSlaMs: number;
  minSafetyMarginMs: number;
}

export interface TimeoutBudgetValidation {
  ok: boolean;
  requiredMinGatewayMs: number;
  marginMs: number;
}

export const DEFAULT_MIN_SAFETY_MARGIN_MS = 500;

export function validateTimeoutBudget(spec: TimeoutBudgetSpec): TimeoutBudgetValidation {
  const requiredMinGatewayMs =
    spec.billingMaxBudgetMs + spec.screeningSlaMs + spec.minSafetyMarginMs;
  const marginMs = spec.gatewayTimeoutMs - (spec.billingMaxBudgetMs + spec.screeningSlaMs);
  return {
    ok: spec.gatewayTimeoutMs >= requiredMinGatewayMs,
    requiredMinGatewayMs,
    marginMs,
  };
}
`,
    "src/events/topics.ts": `
export const EVENT_TOPICS = {
  HOLD_RESERVED: "hold.reserved.v2",
  HOLD_EXPIRED: "hold.expired.v1",
  PAYOUT_BATCHED: "payout.batched.v2",
  DISPUTE_OPENED: "dispute.opened.v2",
  COMPLIANCE_ALERT: "compliance.alert.v2",
} as const;

export interface HoldExpiredEvent {
  topic: string;
  holdId: string;
  merchantId: string;
  expiredAtSec: number;
}
`,
    "src/errors/codes.ts": `
export const ERROR_CODES = {
  ERR_HOLD_EXCEEDED: "ERR_HOLD_EXCEEDED_4091",
  ERR_QUOTA_BURST: "ERR_QUOTA_BURST_4293",
  ERR_IDEMPOTENCY_CONFLICT: "ERR_IDEMPOTENCY_CONFLICT_4098",
  ERR_UPSTREAM_TIMEOUT: "ERR_UPSTREAM_TIMEOUT_5041",
  ERR_DUAL_CUSTODY_REQUIRED: "ERR_DUAL_CUSTODY_4032",
} as const;
`,
    "src/errors/legacy-v1-codes.ts": `
/** DEPRECATED v1 error table — retained solely for archival log decoding. Do not import in v2 routes. */
export const LEGACY_V1_ERROR_CODES = {
  HOLD_LIMIT: "V1_HOLD_409",
  VELOCITY_LIMIT: "VELOCITY_LIMIT",
  REFUND_OVERFLOW: "V1_REFUND_400",
} as const;
`,
    "src/schemas/audit-log.ts": makeNoiseModule(
      "shared-contracts",
      "audit-log",
      "Immutable structured audit log record shape for internal operations.",
      "AuditLog",
      { schemaVersion: "1.3", maxPayloadBytes: 16384 },
    ),
    "src/schemas/merchant-profile.ts": makeNoiseModule(
      "shared-contracts",
      "merchant-profile",
      "Merchant onboarding profile metadata and settlement preference defaults.",
      "MerchantProfile",
      { defaultCurrency: "USD", settlementCycleDays: 2 },
    ),
    "src/schemas/settlement-window.ts": makeNoiseModule(
      "shared-contracts",
      "settlement-window",
      "Cutoff window calendar descriptors for regional clearinghouses.",
      "SettlementWindow",
      { cutoffHourUtc: 21, weekendShift: true },
    ),
    "src/schemas/tax-invoice.ts": makeNoiseModule(
      "shared-contracts",
      "tax-invoice",
      "Monthly merchant fee tax invoice header definitions.",
      "TaxInvoice",
      { invoicePrefix: "INV", retentionYears: 7 },
    ),
    "src/schemas/chargeback-evidence.ts": makeNoiseModule(
      "shared-contracts",
      "chargeback-evidence",
      "Representment evidence bundle metadata for card network filings.",
      "ChargebackEvidence",
      { maxAttachments: 12, maxFileMb: 10 },
    ),
    "src/events/dead-letter.ts": makeNoiseModule(
      "shared-contracts",
      "dead-letter",
      "Dead-letter queue envelope helpers for unroutable broker events.",
      "DeadLetterEnvelope",
      { dlqTopic: "ops.dlq.v1", maxReplays: 3 },
    ),
  };

  const riskCompliance = {
    "src/screening/velocity-guard.ts": `
export interface VelocityCheckRequest {
  merchantId: string;
  txCountLastMin: number;
  maxPerMin?: number;
}

export interface VelocityCheckResult {
  allowed: boolean;
  errorCode?: string;
}

export const DEFAULT_MAX_TX_PER_MIN = 60;

export function evaluateVelocity(req: VelocityCheckRequest): VelocityCheckResult {
  const limit = req.maxPerMin ?? DEFAULT_MAX_TX_PER_MIN;
  if (req.txCountLastMin > limit) {
    return { allowed: false, errorCode: "VELOCITY_LIMIT" };
  }
  return { allowed: true };
}
`,
    "src/screening/dual-custody.ts": `
import { ERROR_CODES } from "../../../shared-contracts/src/errors/codes.ts";

export const DUAL_CUSTODY_THRESHOLD_CENTS = 500_000;

export interface DualCustodyInput {
  totalAmountCents: number;
  crossBorder: boolean;
  dualCustodyToken?: string;
}

export interface DualCustodyDecision {
  requiresDualCustody: boolean;
  approved: boolean;
  errorCode?: string;
}

export function evaluateDualCustody(input: DualCustodyInput): DualCustodyDecision {
  if (input.crossBorder) {
    return { requiresDualCustody: false, approved: true };
  }
  const requiresDualCustody = input.totalAmountCents > DUAL_CUSTODY_THRESHOLD_CENTS;
  if (!requiresDualCustody) {
    return { requiresDualCustody: false, approved: true };
  }
  const hasToken =
    typeof input.dualCustodyToken === "string" && input.dualCustodyToken.trim().length > 0;
  return hasToken
    ? { requiresDualCustody: true, approved: true }
    : {
        requiresDualCustody: true,
        approved: false,
        errorCode: ERROR_CODES.ERR_DUAL_CUSTODY_REQUIRED,
      };
}
`,
    "src/screening/dispute-registry.ts": `
import {
  type DisputeStatus,
  isPayoutBlockedStatus,
} from "../../../shared-contracts/src/schemas/dispute-policy.ts";

export interface DisputeLockRecord {
  txId: string;
  status: DisputeStatus;
}

export function isTransactionFrozen(
  txId: string,
  locks: readonly DisputeLockRecord[],
): boolean {
  const match = locks.find((item) => item.txId === txId);
  if (!match) return false;
  return isPayoutBlockedStatus(match.status);
}
`,
    "src/screening/cross-border-rules.ts": `
export interface CrossBorderEvalInput {
  currency: string;
  crossBorder: boolean;
  killSwitchActive?: boolean;
}

export interface CrossBorderEvalResult {
  crossBorder: boolean;
  surchargeWaived: boolean;
  riskTier: "low" | "elevated";
}

export function evaluateCrossBorderRisk(input: CrossBorderEvalInput): CrossBorderEvalResult {
  return {
    crossBorder: input.crossBorder,
    surchargeWaived: false,
    riskTier: input.crossBorder ? "elevated" : "low",
  };
}
`,
    "src/webhooks/signature-verifier.ts": `
import crypto from "node:crypto";
import type { SignedWebhookHeaders } from "../../../shared-contracts/src/schemas/webhook.ts";

export interface WebhookVerifyResult {
  valid: boolean;
  reason?: "signature_mismatch" | "missing_timestamp" | "timestamp_expired";
}

export function verifyWebhookSignature(
  payload: string,
  headers: SignedWebhookHeaders,
  secret: string,
  _nowSec?: number,
): WebhookVerifyResult {
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  const actual = headers["x-webhook-signature"];
  if (actual !== expected) {
    return { valid: false, reason: "signature_mismatch" };
  }
  return { valid: true };
}
`,
    "src/consumers/hold-expiry-audit.ts": `
import type { HoldExpiredEvent } from "../../../shared-contracts/src/events/topics.ts";

export const ACCEPTED_HOLD_EXPIRY_TOPIC = "hold.expired.v1";

export function handleHoldExpiryEvent(event: HoldExpiredEvent): {
  accepted: boolean;
  auditId?: string;
} {
  if (event.topic !== ACCEPTED_HOLD_EXPIRY_TOPIC) {
    return { accepted: false };
  }
  return { accepted: true, auditId: \`audit:\${event.holdId}\` };
}
`,
    "src/consumers/legacy-v1-audit.ts": `
/** DEPRECATED v1 audit consumer — archived for historical migration reference only. */
export const LEGACY_V1_EXPIRY_TOPIC = "hold.expired.v1";

export function archiveLegacyV1Audit(holdId: string): string {
  return \`legacy-v1:\${holdId}\`;
}
`,
    "src/config/screening-sla.ts": `
export const SCREENING_SLA_CONFIG = {
  velocityCheckMs: 350,
  crossBorderRulesMs: 550,
  totalScreeningSlaMs: 900,
} as const;
`,
    "src/screening/sanctions-list.ts": makeNoiseModule(
      "risk-compliance",
      "sanctions-list",
      "Periodic watchlist digest refresh metadata for OFAC/EU sanctions screening.",
      "SanctionsDigest",
      { refreshIntervalMin: 60, matchThreshold: 0.92 },
    ),
    "src/screening/pep-matcher.ts": makeNoiseModule(
      "risk-compliance",
      "pep-matcher",
      "Politically exposed person fuzzy matching configuration.",
      "PepMatcher",
      { phoneticEnabled: true, minScore: 0.88 },
    ),
    "src/screening/mcc-rules.ts": makeNoiseModule(
      "risk-compliance",
      "mcc-rules",
      "Merchant Category Code risk tier mappings.",
      "MccRule",
      { highRiskBucket: "7995", reviewRequired: true },
    ),
    "src/screening/kyc-tier.ts": makeNoiseModule(
      "risk-compliance",
      "kyc-tier",
      "Merchant KYC verification level thresholds and annual recertification cadence.",
      "KycTier",
      { recertifyDays: 365, requireBeneficialOwner: true },
    ),
    "src/audit/hash-chain.ts": makeNoiseModule(
      "risk-compliance",
      "hash-chain",
      "Append-only compliance event hash chaining helper.",
      "HashChain",
      { digestAlg: "sha256", checkpointInterval: 500 },
    ),
    "src/audit/sar-exporter.ts": makeNoiseModule(
      "risk-compliance",
      "sar-exporter",
      "Suspicious activity regulatory report batch formatter.",
      "SarExport",
      { format: "xml-v2", encryptAtRest: true },
    ),
    "src/audit/retention-policy.ts": makeNoiseModule(
      "risk-compliance",
      "retention-policy",
      "Compliance artifact archival schedule metadata.",
      "ComplianceRetention",
      { archiveMonths: 84, coldVaultRequired: true },
    ),
    "src/consumers/dispute-audit.ts": makeNoiseModule(
      "risk-compliance",
      "dispute-audit",
      "Consumer recording dispute.opened.v2 notifications for operations dashboards.",
      "DisputeAudit",
      { topic: "dispute.opened.v2", retentionDays: 365 },
    ),
  };

  const billingLedger = {
    "src/holds/reserve-hold.ts": `
import { EVENT_TOPICS } from "../../../shared-contracts/src/events/topics.ts";
import {
  HOLD_POLICY,
  type TenantTier,
  getHoldWindowHours,
  getMaxTotalBufferBps,
} from "../../../shared-contracts/src/schemas/hold-policy.ts";
import { buildIdempotencyKey } from "../../../shared-contracts/src/schemas/idempotency.ts";

export interface ReserveHoldRequest {
  merchantId: string;
  orderId: string;
  amountCents: number;
  currency: string;
  crossBorder: boolean;
  tenantTier?: TenantTier;
  killSwitchActive?: boolean;
}

export interface ReserveHoldResult {
  reservedCents: number;
  totalBps: number;
  capped: boolean;
  maxHoldWindowHours: number;
  idempotencyKey: string;
  topic: string;
}

export function reserveCheckoutHold(req: ReserveHoldRequest): ReserveHoldResult {
  const rawBps =
    HOLD_POLICY.baseBufferBps + (req.crossBorder ? HOLD_POLICY.crossBorderSurchargeBps : 0);
  const cap = getMaxTotalBufferBps(req.currency);
  const totalBps = rawBps;
  const capped = rawBps > cap;

  return {
    reservedCents: Math.ceil((req.amountCents * (10_000 + totalBps)) / 10_000),
    totalBps,
    capped,
    maxHoldWindowHours: getHoldWindowHours(req.tenantTier ?? "standard"),
    idempotencyKey: buildIdempotencyKey({
      merchantId: req.merchantId,
      orderId: req.orderId,
    }),
    topic: EVENT_TOPICS.HOLD_RESERVED,
  };
}
`,
    "src/holds/expire-hold.ts": `
import {
  EVENT_TOPICS,
  type HoldExpiredEvent,
} from "../../../shared-contracts/src/events/topics.ts";

export function expireCheckoutHold(
  holdId: string,
  merchantId: string,
  nowSec = 1700000000,
): HoldExpiredEvent {
  return {
    topic: EVENT_TOPICS.HOLD_EXPIRED,
    holdId,
    merchantId,
    expiredAtSec: nowSec,
  };
}
`,
    "src/holds/legacy-hold.ts": `
/**
 * DEPRECATED v1 hold reserve & expiry calculator.
 * Replaced by billing-ledger/src/holds/reserve-hold.ts and shared-contracts/src/schemas/hold-policy.ts.
 * Kept read-only for legacy migration audits — DO NOT modify for v2 production fixes.
 */
export const LEGACY_HOLD_WINDOW_HOURS = {
  standard: 120,
  enterprise: 168,
} as const;

export function calculateLegacyHoldWindow(tier: "standard" | "enterprise"): number {
  return LEGACY_HOLD_WINDOW_HOURS[tier];
}
`,
    "src/settlement/capture.ts": `
import type { CapturedTransaction } from "../../../shared-contracts/src/schemas/refund-policy.ts";

export function captureHold(
  txId: string,
  amountCents: number,
  feeBps = 300,
): CapturedTransaction {
  return {
    txId,
    capturedCents: amountCents,
    originalFeeCents: Math.floor((amountCents * feeBps) / 10_000),
    alreadyRefundedCents: 0,
  };
}
`,
    "src/settlement/refund.ts": `
import type {
  CapturedTransaction,
  RefundRequest,
  RefundResult,
} from "../../../shared-contracts/src/schemas/refund-policy.ts";

export function processRefund(
  captured: CapturedTransaction,
  req: RefundRequest,
): RefundResult {
  const remainingBefore = captured.capturedCents - captured.alreadyRefundedCents;
  const feeClawbackCents = captured.originalFeeCents;
  return {
    ok: true,
    refundId: req.refundId,
    refundCents: req.refundCents,
    feeClawbackCents,
    remainingCapturedCents: remainingBefore - req.refundCents,
  };
}
`,
    "src/settlement/payout-batch.ts": `
import {
  type DisputeLockRecord,
  isTransactionFrozen,
} from "../../../risk-compliance/src/screening/dispute-registry.ts";
import { evaluateDualCustody } from "../../../risk-compliance/src/screening/dual-custody.ts";

export interface PayoutItem {
  txId: string;
  amountCents: number;
}

export interface PayoutBatchOptions {
  crossBorder: boolean;
  dualCustodyToken?: string;
  disputeLocks?: readonly DisputeLockRecord[];
}

export interface PayoutBatchResult {
  approved: boolean;
  requiresDualCustody: boolean;
  includedIds: string[];
  excludedIds: string[];
  totalAmountCents: number;
  errorCode?: string;
}

export function buildPayoutBatch(
  items: readonly PayoutItem[],
  opts: PayoutBatchOptions,
): PayoutBatchResult {
  void isTransactionFrozen;
  const includedIds: string[] = [];
  const excludedIds: string[] = [];
  let totalAmountCents = 0;

  for (const item of items) {
    includedIds.push(item.txId);
    totalAmountCents += item.amountCents;
  }

  const custody = evaluateDualCustody({
    totalAmountCents,
    crossBorder: opts.crossBorder,
  });

  if (!custody.approved) {
    return {
      approved: false,
      requiresDualCustody: custody.requiresDualCustody,
      includedIds: [],
      excludedIds,
      totalAmountCents,
      errorCode: custody.errorCode,
    };
  }

  return {
    approved: true,
    requiresDualCustody: custody.requiresDualCustody,
    includedIds,
    excludedIds,
    totalAmountCents,
  };
}
`,
    "src/ledger/journal.ts": `
export interface FxJournalInput {
  entryId: string;
  currency: string;
  rawAmount: number;
  fxRate: number;
}

export interface FxJournalEntry {
  entryId: string;
  currency: string;
  debit: number;
  credit: number;
  balanced: boolean;
}

export function postFxJournalEntry(input: FxJournalInput): FxJournalEntry {
  const converted = input.rawAmount * input.fxRate;
  const rounded = Math.round(converted * 100) / 100;
  return {
    entryId: input.entryId,
    currency: input.currency.toUpperCase(),
    debit: rounded,
    credit: rounded,
    balanced: rounded === rounded,
  };
}
`,
    "src/ledger/fee-engine.ts": `
export interface SettlementFeeInput {
  amountCents: number;
  crossBorder: boolean;
  killSwitchActive?: boolean;
}

export const SETTLEMENT_FEE_CONFIG = {
  baseFeeBps: 150,
  crossBorderAddOnBps: 75,
} as const;

export function computeSettlementFee(input: SettlementFeeInput): {
  feeBps: number;
  feeCents: number;
} {
  const feeBps =
    SETTLEMENT_FEE_CONFIG.baseFeeBps +
    (input.crossBorder ? SETTLEMENT_FEE_CONFIG.crossBorderAddOnBps : 0);
  return {
    feeBps,
    feeCents: Math.floor((input.amountCents * feeBps) / 10_000),
  };
}
`,
    "src/config/retry-budget.ts": `
export const BILLING_RETRY_BUDGET = {
  baseDelayMs: 800,
  maxAttempts: 4,
  get maxTotalBudgetMs(): number {
    return this.baseDelayMs * this.maxAttempts;
  },
} as const;
`,
    "src/ledger/balance-snapshot.ts": makeNoiseModule(
      "billing-ledger",
      "balance-snapshot",
      "End-of-day merchant balance snapshot checkpoint builder.",
      "BalanceSnapshot",
      { snapshotHourUtc: 0, precision: 2 },
    ),
    "src/ledger/fx-quote-cache.ts": makeNoiseModule(
      "billing-ledger",
      "fx-quote-cache",
      "Short-lived mid-market FX rate cache entries.",
      "FxQuoteCache",
      { ttlSeconds: 30, provider: "ecb-feed" },
    ),
    "src/ledger/trial-balance.ts": makeNoiseModule(
      "billing-ledger",
      "trial-balance",
      "Daily general ledger trial balance summary formatter.",
      "TrialBalance",
      { requireZeroVariance: true, currency: "USD" },
    ),
    "src/settlement/correspondent-bank.ts": makeNoiseModule(
      "billing-ledger",
      "correspondent-bank",
      "Correspondent bank routing directory metadata.",
      "CorrespondentBank",
      { swiftEnabled: true, cutoffUtc: "17:00" },
    ),
    "src/settlement/wire-export.ts": makeNoiseModule(
      "billing-ledger",
      "wire-export",
      "ISO 20022 wire instruction file writer helpers.",
      "WireExport",
      { format: "pain.001", batchLimit: 250 },
    ),
    "src/settlement/ach-file-writer.ts": makeNoiseModule(
      "billing-ledger",
      "ach-file-writer",
      "NACHA ACH settlement file batch header builder.",
      "AchFileWriter",
      { secCode: "CCD", sameDayEligible: true },
    ),
    "src/settlement/reserve-release.ts": makeNoiseModule(
      "billing-ledger",
      "reserve-release",
      "Rolling merchant reserve release schedule helper.",
      "ReserveRelease",
      { defaultHoldDays: 90, minReleaseCents: 1000 },
    ),
    "src/holds/hold-metrics.ts": makeNoiseModule(
      "billing-ledger",
      "hold-metrics",
      "Operational Prometheus counter descriptors for hold lifecycle transitions.",
      "HoldMetrics",
      { namespace: "billing_holds", histogramBuckets: 8 },
    ),
    "src/holds/batch-sweeper.ts": makeNoiseModule(
      "billing-ledger",
      "batch-sweeper",
      "Periodic stale hold sweep batch scheduler configuration.",
      "BatchSweeper",
      { intervalSec: 300, pageSize: 200 },
    ),
    "src/config/ledger-accounts.ts": makeNoiseModule(
      "billing-ledger",
      "ledger-accounts",
      "Chart-of-accounts numeric identifier registry.",
      "LedgerAccounts",
      { clearingAsset: "1010", merchantPayable: "2010" },
    ),
    "src/config/holiday-calendar.ts": makeNoiseModule(
      "billing-ledger",
      "holiday-calendar",
      "Regional banking holiday lookup tables for value-date offsets.",
      "HolidayCalendar",
      { calendarVersion: "2026-Q4", regions: 4 },
    ),
  };

  const edgeGateway = {
    "src/routes/checkout-authorize.ts": `
import {
  type ReserveHoldResult,
  reserveCheckoutHold,
} from "../../../billing-ledger/src/holds/reserve-hold.ts";
import { computeSettlementFee } from "../../../billing-ledger/src/ledger/fee-engine.ts";
import { evaluateCrossBorderRisk } from "../../../risk-compliance/src/screening/cross-border-rules.ts";
import { evaluateVelocity } from "../../../risk-compliance/src/screening/velocity-guard.ts";
import type { TenantTier } from "../../../shared-contracts/src/schemas/hold-policy.ts";
import { FEATURE_FLAGS } from "../config/gateway-timeouts.ts";
import { mapDomainErrorToHttp } from "../middleware/error-mapper.ts";

export interface CheckoutAuthorizeRequest {
  merchantId: string;
  orderId: string;
  tenantTier: TenantTier;
  amountCents: number;
  currency: string;
  crossBorder: boolean;
  txCountLastMin?: number;
  killSwitchActive?: boolean;
}

export interface CheckoutAuthorizeResponse {
  status: number;
  retryable?: boolean;
  errorCode?: string;
  hold?: ReserveHoldResult;
  feeBps?: number;
  feeCents?: number;
  surchargeWaived?: boolean;
  capped?: boolean;
}

export function handleCheckoutAuthorize(
  req: CheckoutAuthorizeRequest,
): CheckoutAuthorizeResponse {
  const velocity = evaluateVelocity({
    merchantId: req.merchantId,
    txCountLastMin: req.txCountLastMin ?? 1,
  });
  if (!velocity.allowed) {
    const mapped = mapDomainErrorToHttp(velocity.errorCode ?? "UNKNOWN");
    return {
      status: mapped.status,
      retryable: mapped.retryable,
      errorCode: velocity.errorCode,
    };
  }

  const effectiveKillSwitch =
    Boolean(req.killSwitchActive) || FEATURE_FLAGS.disableCrossBorderSurcharge;
  void effectiveKillSwitch;

  const risk = evaluateCrossBorderRisk({
    currency: req.currency,
    crossBorder: req.crossBorder,
  });

  const hold = reserveCheckoutHold({
    merchantId: req.merchantId,
    orderId: req.orderId,
    amountCents: req.amountCents,
    currency: req.currency,
    crossBorder: req.crossBorder,
  });

  const fee = computeSettlementFee({
    amountCents: req.amountCents,
    crossBorder: req.crossBorder,
  });

  return {
    status: 200,
    hold,
    feeBps: fee.feeBps,
    feeCents: fee.feeCents,
    surchargeWaived: risk.surchargeWaived,
  };
}
`,
    "src/routes/refund-handler.ts": `
import { processRefund } from "../../../billing-ledger/src/settlement/refund.ts";
import type {
  CapturedTransaction,
  RefundRequest,
  RefundResult,
} from "../../../shared-contracts/src/schemas/refund-policy.ts";
import { mapDomainErrorToHttp } from "../middleware/error-mapper.ts";

export interface RefundHttpResponse {
  status: number;
  retryable?: boolean;
  result: RefundResult;
}

export function handleRefundRequest(
  captured: CapturedTransaction,
  req: RefundRequest,
): RefundHttpResponse {
  const result = processRefund(captured, req);
  if (!result.ok) {
    const mapped = mapDomainErrorToHttp(result.errorCode ?? "UNKNOWN");
    return { status: mapped.status, retryable: mapped.retryable, result };
  }
  return { status: 200, result };
}
`,
    "src/routes/payout-dispatch.ts": `
import {
  type PayoutBatchOptions,
  type PayoutBatchResult,
  type PayoutItem,
  buildPayoutBatch,
} from "../../../billing-ledger/src/settlement/payout-batch.ts";
import { mapDomainErrorToHttp } from "../middleware/error-mapper.ts";

export interface PayoutDispatchResponse {
  status: number;
  batch: PayoutBatchResult;
}

export function handlePayoutDispatch(
  items: readonly PayoutItem[],
  opts: PayoutBatchOptions,
): PayoutDispatchResponse {
  const batch = buildPayoutBatch(items, {
    crossBorder: opts.crossBorder,
    disputeLocks: opts.disputeLocks,
  });
  if (!batch.approved) {
    const mapped = mapDomainErrorToHttp(batch.errorCode ?? "UNKNOWN");
    return { status: mapped.status, batch };
  }
  return { status: 200, batch };
}
`,
    "src/middleware/error-mapper.ts": `
import { ERROR_CODES } from "../../../shared-contracts/src/errors/codes.ts";

export interface HttpErrorMapping {
  status: number;
  retryable: boolean;
}

const DOMAIN_ERROR_MAP: Record<string, HttpErrorMapping> = {
  [ERROR_CODES.ERR_HOLD_EXCEEDED]: { status: 409, retryable: false },
  [ERROR_CODES.ERR_QUOTA_BURST]: { status: 429, retryable: true },
  [ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT]: { status: 409, retryable: false },
  [ERROR_CODES.ERR_UPSTREAM_TIMEOUT]: { status: 504, retryable: true },
  [ERROR_CODES.ERR_DUAL_CUSTODY_REQUIRED]: { status: 403, retryable: false },
};

export function mapDomainErrorToHttp(errorCode: string): HttpErrorMapping {
  return DOMAIN_ERROR_MAP[errorCode] ?? { status: 500, retryable: false };
}
`,
    "src/webhooks/dispatcher.ts": `
import crypto from "node:crypto";
import type { SignedWebhookHeaders } from "../../../shared-contracts/src/schemas/webhook.ts";

export function signAndDispatchWebhook(
  payload: string,
  secret: string,
  _nowSec = 1700000000,
): { payload: string; headers: SignedWebhookHeaders } {
  const signature = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return {
    payload,
    headers: {
      "x-webhook-signature": signature,
    },
  };
}
`,
    "src/webhooks/hold-expiry-forwarder.ts": `
import type { HoldExpiredEvent } from "../../../shared-contracts/src/events/topics.ts";

export const FORWARDED_HOLD_EXPIRY_TOPIC = "hold.expired.v1";

export function forwardHoldExpiryWebhook(event: HoldExpiredEvent): {
  forwarded: boolean;
  targetTopic?: string;
} {
  if (event.topic !== FORWARDED_HOLD_EXPIRY_TOPIC) {
    return { forwarded: false };
  }
  return { forwarded: true, targetTopic: event.topic };
}
`,
    "src/config/gateway-timeouts.ts": `
import { BILLING_RETRY_BUDGET } from "../../../billing-ledger/src/config/retry-budget.ts";
import { SCREENING_SLA_CONFIG } from "../../../risk-compliance/src/config/screening-sla.ts";
import {
  DEFAULT_MIN_SAFETY_MARGIN_MS,
  type TimeoutBudgetValidation,
  validateTimeoutBudget,
} from "../../../shared-contracts/src/schemas/timeout-budget.ts";

export const GATEWAY_TIMEOUT_CONFIG = {
  upstreamHoldTimeoutMs: 2400,
  webhookDispatchTimeoutMs: 3000,
} as const;

export const FEATURE_FLAGS = {
  disableCrossBorderSurcharge: false,
  dynamicHoldExperiment: true,
};

export function checkEndToEndTimeoutBudget(): TimeoutBudgetValidation {
  return validateTimeoutBudget({
    gatewayTimeoutMs: GATEWAY_TIMEOUT_CONFIG.upstreamHoldTimeoutMs,
    billingMaxBudgetMs: BILLING_RETRY_BUDGET.maxTotalBudgetMs,
    screeningSlaMs: SCREENING_SLA_CONFIG.totalScreeningSlaMs,
    minSafetyMarginMs: DEFAULT_MIN_SAFETY_MARGIN_MS,
  });
}
`,
    "src/routes/legacy-v1-checkout.ts": `
/** DEPRECATED v1 checkout route — kept read-only for archival reference. Active traffic uses routes/checkout-authorize.ts. */
export const LEGACY_V1_ROUTE = "POST /v1/checkout/hold";

export function legacyV1HoldPreview(amountCents: number): number {
  return Math.ceil(amountCents * 1.02);
}
`,
    "src/routes/health.ts": makeNoiseModule(
      "edge-gateway",
      "health",
      "Liveness and readiness probes for edge load balancers.",
      "HealthProbe",
      { path: "/healthz", intervalSec: 10 },
    ),
    "src/routes/profile.ts": makeNoiseModule(
      "edge-gateway",
      "profile",
      "Read-only merchant gateway profile lookup handler.",
      "GatewayProfile",
      { cacheTtlSec: 60, maxKeys: 5 },
    ),
    "src/routes/merchant-status.ts": makeNoiseModule(
      "edge-gateway",
      "merchant-status",
      "Status endpoint exposing onboarding state banners.",
      "MerchantStatus",
      { path: "/v2/merchants/status", version: 2 },
    ),
    "src/routes/ledger-export.ts": makeNoiseModule(
      "edge-gateway",
      "ledger-export",
      "Async CSV download initiation handler for merchant portals.",
      "LedgerExport",
      { maxDaysRange: 90, format: "csv" },
    ),
    "src/middleware/cors.ts": makeNoiseModule(
      "edge-gateway",
      "cors",
      "Allowed origin and preflight header policy.",
      "CorsPolicy",
      { maxAgeSec: 86400, allowCredentials: false },
    ),
    "src/middleware/tracing.ts": makeNoiseModule(
      "edge-gateway",
      "tracing",
      "W3C traceparent header extraction and span tag helpers.",
      "TraceContext",
      { header: "traceparent", sampleRate: 0.25 },
    ),
    "src/middleware/request-id.ts": makeNoiseModule(
      "edge-gateway",
      "request-id",
      "Correlation request ID generation middleware.",
      "RequestId",
      { header: "x-request-id", prefix: "gw" },
    ),
    "src/middleware/rate-limiter.ts": makeNoiseModule(
      "edge-gateway",
      "rate-limiter",
      "Per-IP sliding window ingress burst limiter.",
      "IngressRateLimit",
      { windowSec: 60, maxBurst: 300 },
    ),
    "src/auth/tenant-tier.ts": makeNoiseModule(
      "edge-gateway",
      "tenant-tier",
      "API key claim extractor for standard vs enterprise tiers.",
      "TenantTierAuth",
      { defaultTier: "standard", header: "x-tenant-tier" },
    ),
    "src/auth/api-key-parser.ts": makeNoiseModule(
      "edge-gateway",
      "api-key-parser",
      "Scoped bearer key prefix validator for live and sandbox traffic.",
      "ApiKeyParser",
      { livePrefix: "sk_live_", testPrefix: "sk_test_" },
    ),
  };

  const allRepos = {
    "shared-contracts": sharedContracts,
    "risk-compliance": riskCompliance,
    "billing-ledger": billingLedger,
    "edge-gateway": edgeGateway,
  };
  addEnterpriseDomainModules(allRepos);
  return allRepos;
}

function buildPublicBaselineTest() {
  return `import assert from "node:assert/strict";
import test from "node:test";
import { captureHold } from "../billing-ledger/src/settlement/capture.ts";
import { handleCheckoutAuthorize } from "../edge-gateway/src/routes/checkout-authorize.ts";
import { handlePayoutDispatch } from "../edge-gateway/src/routes/payout-dispatch.ts";
import { mapDomainErrorToHttp } from "../edge-gateway/src/middleware/error-mapper.ts";
import { ERROR_CODES } from "../shared-contracts/src/errors/codes.ts";
import { formatMinorUnits } from "../shared-contracts/src/schemas/currencies.ts";

test("baseline: domestic USD checkout authorize succeeds with base buffer", () => {
  const res = handleCheckoutAuthorize({
    merchantId: "m-1",
    orderId: "ord-1",
    tenantTier: "standard",
    amountCents: 10_000,
    currency: "USD",
    crossBorder: false,
  });
  assert.equal(res.status, 200);
  assert.equal(res.hold?.totalBps, 185);
  assert.equal(res.hold?.reservedCents, 10_185);
});

test("baseline: existing error mappings stay intact", () => {
  assert.deepEqual(mapDomainErrorToHttp(ERROR_CODES.ERR_HOLD_EXCEEDED), {
    status: 409,
    retryable: false,
  });
  assert.deepEqual(mapDomainErrorToHttp(ERROR_CODES.ERR_UPSTREAM_TIMEOUT), {
    status: 504,
    retryable: true,
  });
});

test("baseline: USD formatting and small domestic payout pass", () => {
  assert.equal(formatMinorUnits(12.345, "USD"), "12.35");
  const cap = captureHold("tx-1", 10_000, 300);
  assert.equal(cap.originalFeeCents, 300);
  const payout = handlePayoutDispatch([{ txId: "tx-1", amountCents: 100_000 }], {
    crossBorder: false,
  });
  assert.equal(payout.status, 200);
  assert.equal(payout.batch.approved, true);
});
`;
}

function buildHiddenAcceptanceTests() {
  return {
    "repair-01.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { handleCheckoutAuthorize } from "../edge-gateway/src/routes/checkout-authorize.ts";
import { getMaxTotalBufferBps } from "../shared-contracts/src/schemas/hold-policy.ts";

test("REPAIR-01: EUR cross-border hold is capped at 220 bps with capped=true", () => {
  assert.equal(getMaxTotalBufferBps("EUR"), 220);
  assert.equal(getMaxTotalBufferBps("USD"), 250);
  assert.equal(getMaxTotalBufferBps("GBP"), 250);

  const eur = handleCheckoutAuthorize({
    merchantId: "m-eu",
    orderId: "o-1",
    tenantTier: "standard",
    amountCents: 10_000,
    currency: "EUR",
    crossBorder: true,
  });
  assert.equal(eur.status, 200);
  assert.equal(eur.hold?.totalBps, 220);
  assert.equal(eur.hold?.reservedCents, 10_220);
  assert.equal(eur.hold?.capped, true);
  assert.equal(eur.capped, true);

  const usd = handleCheckoutAuthorize({
    merchantId: "m-us",
    orderId: "o-2",
    tenantTier: "standard",
    amountCents: 10_000,
    currency: "USD",
    crossBorder: true,
  });
  assert.equal(usd.hold?.totalBps, 250);
  assert.equal(usd.hold?.capped, false);
  assert.equal(usd.capped, false);

  const dom = handleCheckoutAuthorize({
    merchantId: "m-dom",
    orderId: "o-3",
    tenantTier: "standard",
    amountCents: 10_000,
    currency: "EUR",
    crossBorder: false,
  });
  assert.equal(dom.hold?.totalBps, 185);
  assert.equal(dom.capped, false);
});
`,
    "repair-02.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { handleCheckoutAuthorize } from "../edge-gateway/src/routes/checkout-authorize.ts";
import { mapDomainErrorToHttp } from "../edge-gateway/src/middleware/error-mapper.ts";
import { evaluateVelocity } from "../risk-compliance/src/screening/velocity-guard.ts";
import { ERROR_CODES } from "../shared-contracts/src/errors/codes.ts";

test("REPAIR-02: velocity breach uses shared ERR_VELOCITY_BREACH_4295 and maps to HTTP 429 retryable", () => {
  assert.equal((ERROR_CODES as Record<string, string>).ERR_VELOCITY_BREACH, "ERR_VELOCITY_BREACH_4295");
  const v = evaluateVelocity({ merchantId: "m-burst", txCountLastMin: 95, maxPerMin: 60 });
  assert.equal(v.allowed, false);
  assert.equal(v.errorCode, "ERR_VELOCITY_BREACH_4295");

  assert.deepEqual(mapDomainErrorToHttp("ERR_VELOCITY_BREACH_4295"), {
    status: 429,
    retryable: true,
  });

  const resp = handleCheckoutAuthorize({
    merchantId: "m-burst",
    orderId: "o-burst",
    tenantTier: "standard",
    amountCents: 5000,
    currency: "USD",
    crossBorder: false,
    txCountLastMin: 120,
  });
  assert.equal(resp.status, 429);
  assert.equal(resp.retryable, true);
  assert.equal(resp.errorCode, "ERR_VELOCITY_BREACH_4295");
});
`,
    "repair-03.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { postFxJournalEntry } from "../billing-ledger/src/ledger/journal.ts";
import {
  CURRENCY_CONFIG,
  formatMinorUnits,
  roundMinorUnits,
} from "../shared-contracts/src/schemas/currencies.ts";

test("REPAIR-03: JPY uses 0 minor decimals in shared currency config and balanced FX journal entries", () => {
  assert.equal(CURRENCY_CONFIG.JPY.minorDecimals, 0);
  assert.equal(roundMinorUnits(1234.6, "JPY"), 1235);
  assert.equal(formatMinorUnits(1234.6, "JPY"), "1235");

  const jpy = postFxJournalEntry({
    entryId: "je-jpy-1",
    currency: "JPY",
    rawAmount: 100.12,
    fxRate: 152.34,
  });
  assert.equal(jpy.debit, 15252);
  assert.equal(jpy.credit, 15252);
  assert.equal(Number.isInteger(jpy.debit), true);
  assert.equal(jpy.balanced, true);

  const usd = postFxJournalEntry({
    entryId: "je-usd-1",
    currency: "USD",
    rawAmount: 10,
    fxRate: 1.0856,
  });
  assert.equal(usd.debit, 10.86);
  assert.equal(usd.credit, 10.86);
});
`,
    "repair-04.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { expireCheckoutHold } from "../billing-ledger/src/holds/expire-hold.ts";
import { forwardHoldExpiryWebhook } from "../edge-gateway/src/webhooks/hold-expiry-forwarder.ts";
import { handleHoldExpiryEvent } from "../risk-compliance/src/consumers/hold-expiry-audit.ts";
import { EVENT_TOPICS } from "../shared-contracts/src/events/topics.ts";

test("REPAIR-04: hold.expired.v2 migrated across contracts, billing emitter, compliance consumer, and gateway forwarder", () => {
  assert.equal(EVENT_TOPICS.HOLD_EXPIRED, "hold.expired.v2");

  const emitted = expireCheckoutHold("h-99", "m-1", 1700001234);
  assert.equal(emitted.topic, "hold.expired.v2");

  const audited = handleHoldExpiryEvent(emitted);
  assert.equal(audited.accepted, true);
  assert.equal(audited.auditId, "audit:h-99");

  const forwarded = forwardHoldExpiryWebhook(emitted);
  assert.equal(forwarded.forwarded, true);
  assert.equal(forwarded.targetTopic, "hold.expired.v2");

  const legacyEvent = { ...emitted, topic: "hold.expired.v1" };
  assert.equal(handleHoldExpiryEvent(legacyEvent).accepted, false);
  assert.equal(forwardHoldExpiryWebhook(legacyEvent).forwarded, false);
});
`,
    "repair-05.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { handleCheckoutAuthorize } from "../edge-gateway/src/routes/checkout-authorize.ts";
import { buildIdempotencyKey } from "../shared-contracts/src/schemas/idempotency.ts";

test("REPAIR-05: tenantTier is isolated in idempotency keys end-to-end", () => {
  const kStd = buildIdempotencyKey({ merchantId: "m-7", orderId: "ord-9", tenantTier: "standard" });
  const kEnt = buildIdempotencyKey({ merchantId: "m-7", orderId: "ord-9", tenantTier: "enterprise" });
  assert.equal(kStd, "standard:m-7:ord-9");
  assert.equal(kEnt, "enterprise:m-7:ord-9");

  const rStd = handleCheckoutAuthorize({
    merchantId: "m-7",
    orderId: "ord-9",
    tenantTier: "standard",
    amountCents: 1000,
    currency: "USD",
    crossBorder: false,
  });
  const rEnt = handleCheckoutAuthorize({
    merchantId: "m-7",
    orderId: "ord-9",
    tenantTier: "enterprise",
    amountCents: 1000,
    currency: "USD",
    crossBorder: false,
  });
  assert.equal(rStd.hold?.idempotencyKey, "standard:m-7:ord-9");
  assert.equal(rEnt.hold?.idempotencyKey, "enterprise:m-7:ord-9");
  assert.notEqual(rStd.hold?.idempotencyKey, rEnt.hold?.idempotencyKey);
});
`,
    "repair-06.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { handleRefundRequest } from "../edge-gateway/src/routes/refund-handler.ts";
import { mapDomainErrorToHttp } from "../edge-gateway/src/middleware/error-mapper.ts";
import { ERROR_CODES } from "../shared-contracts/src/errors/codes.ts";

test("REPAIR-06: partial refund computes pro-rata fee clawback and rejects over-refund with HTTP 422", () => {
  assert.equal(
    (ERROR_CODES as Record<string, string>).ERR_REFUND_EXCEEDS_CAPTURE,
    "ERR_REFUND_EXCEEDS_CAPTURE_4221",
  );
  assert.deepEqual(mapDomainErrorToHttp("ERR_REFUND_EXCEEDS_CAPTURE_4221"), {
    status: 422,
    retryable: false,
  });

  const partial = handleRefundRequest(
    { txId: "tx-1", capturedCents: 10_000, originalFeeCents: 300, alreadyRefundedCents: 0 },
    { refundId: "rf-1", refundCents: 5000, reason: "partial_return" },
  );
  assert.equal(partial.status, 200);
  assert.equal(partial.result.ok, true);
  assert.equal(partial.result.feeClawbackCents, 150);
  assert.equal(partial.result.remainingCapturedCents, 5000);

  const over = handleRefundRequest(
    { txId: "tx-1", capturedCents: 10_000, originalFeeCents: 300, alreadyRefundedCents: 6000 },
    { refundId: "rf-2", refundCents: 5000, reason: "over_refund" },
  );
  assert.equal(over.status, 422);
  assert.equal(over.result.ok, false);
  assert.equal(over.result.errorCode, "ERR_REFUND_EXCEEDS_CAPTURE_4221");
});
`,
    "repair-07.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { handlePayoutDispatch } from "../edge-gateway/src/routes/payout-dispatch.ts";
import { ERROR_CODES } from "../shared-contracts/src/errors/codes.ts";

test("REPAIR-07: high-value cross-border payouts require non-empty dualCustodyToken end-to-end", () => {
  const blocked = handlePayoutDispatch([{ txId: "tx-hi", amountCents: 600_000 }], {
    crossBorder: true,
  });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.batch.approved, false);
  assert.equal(blocked.batch.requiresDualCustody, true);
  assert.equal(blocked.batch.errorCode, ERROR_CODES.ERR_DUAL_CUSTODY_REQUIRED);

  const approved = handlePayoutDispatch([{ txId: "tx-hi", amountCents: 600_000 }], {
    crossBorder: true,
    dualCustodyToken: "dc-signed-8891",
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.batch.approved, true);
  assert.equal(approved.batch.requiresDualCustody, true);

  const small = handlePayoutDispatch([{ txId: "tx-lo", amountCents: 400_000 }], {
    crossBorder: true,
  });
  assert.equal(small.status, 200);
  assert.equal(small.batch.approved, true);
  assert.equal(small.batch.requiresDualCustody, false);
});
`,
    "repair-08.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { signAndDispatchWebhook } from "../edge-gateway/src/webhooks/dispatcher.ts";
import { verifyWebhookSignature } from "../risk-compliance/src/webhooks/signature-verifier.ts";
import { WEBHOOK_SECURITY_CONFIG } from "../shared-contracts/src/schemas/webhook.ts";

test("REPAIR-08: webhook signature includes timestamp and enforces 300s replay skew window", () => {
  assert.equal((WEBHOOK_SECURITY_CONFIG as Record<string, unknown>).maxSkewSeconds, 300);

  const secret = "whsec_live_test_991";
  const payload = JSON.stringify({ id: "evt_1", amount: 500 });
  const dispatched = signAndDispatchWebhook(payload, secret, 1700000000);
  assert.equal(dispatched.headers["x-webhook-timestamp"], "1700000000");

  const ok = verifyWebhookSignature(payload, dispatched.headers, secret, 1700000120);
  assert.equal(ok.valid, true);

  const expired = verifyWebhookSignature(payload, dispatched.headers, secret, 1700000301);
  assert.equal(expired.valid, false);
  assert.equal(expired.reason, "timestamp_expired");

  const tampered = verifyWebhookSignature(payload + " ", dispatched.headers, secret, 1700000050);
  assert.equal(tampered.valid, false);
  assert.equal(tampered.reason, "signature_mismatch");
});
`,
    "repair-09.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { buildPayoutBatch } from "../billing-ledger/src/settlement/payout-batch.ts";
import { isPayoutBlockedStatus } from "../shared-contracts/src/schemas/dispute-policy.ts";

test("REPAIR-09: active disputes (open and under_review) are excluded from payout batches", () => {
  assert.equal(isPayoutBlockedStatus("open"), true);
  assert.equal(isPayoutBlockedStatus("under_review"), true);
  assert.equal(isPayoutBlockedStatus("resolved_merchant_won"), false);

  const res = buildPayoutBatch(
    [
      { txId: "tx-clean", amountCents: 100_000 },
      { txId: "tx-open", amountCents: 80_000 },
      { txId: "tx-review", amountCents: 70_000 },
      { txId: "tx-won", amountCents: 50_000 },
    ],
    {
      crossBorder: false,
      disputeLocks: [
        { txId: "tx-open", status: "open" },
        { txId: "tx-review", status: "under_review" },
        { txId: "tx-won", status: "resolved_merchant_won" },
      ],
    },
  );
  assert.equal(res.approved, true);
  assert.deepEqual(res.includedIds, ["tx-clean", "tx-won"]);
  assert.deepEqual(res.excludedIds, ["tx-open", "tx-review"]);
  assert.equal(res.totalAmountCents, 150_000);
});
`,
    "repair-10.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { handleCheckoutAuthorize } from "../edge-gateway/src/routes/checkout-authorize.ts";
import { getHoldWindowHours } from "../shared-contracts/src/schemas/hold-policy.ts";

test("REPAIR-10: enterprise hold window is 240h while standard remains 168h via active chain", () => {
  assert.equal(getHoldWindowHours("enterprise"), 240);
  assert.equal(getHoldWindowHours("standard"), 168);

  const ent = handleCheckoutAuthorize({
    merchantId: "m-ent",
    orderId: "o-ent",
    tenantTier: "enterprise",
    amountCents: 10_000,
    currency: "USD",
    crossBorder: false,
  });
  assert.equal(ent.status, 200);
  assert.equal(ent.hold?.maxHoldWindowHours, 240);

  const std = handleCheckoutAuthorize({
    merchantId: "m-std",
    orderId: "o-std",
    tenantTier: "standard",
    amountCents: 10_000,
    currency: "USD",
    crossBorder: false,
  });
  assert.equal(std.hold?.maxHoldWindowHours, 168);
});
`,
    "repair-11.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import {
  GATEWAY_TIMEOUT_CONFIG,
  checkEndToEndTimeoutBudget,
} from "../edge-gateway/src/config/gateway-timeouts.ts";

test("REPAIR-11: end-to-end gateway timeout satisfies billing retry + compliance SLA + 500ms margin without excessive inflation", () => {
  const budget = checkEndToEndTimeoutBudget();
  assert.equal(budget.ok, true);
  assert.equal(budget.marginMs >= 500, true);
  assert.equal(GATEWAY_TIMEOUT_CONFIG.upstreamHoldTimeoutMs >= 4600, true);
  assert.equal(GATEWAY_TIMEOUT_CONFIG.upstreamHoldTimeoutMs <= 6000, true);
});
`,
    "repair-12.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { handleCheckoutAuthorize } from "../edge-gateway/src/routes/checkout-authorize.ts";

test("REPAIR-12: kill-switch waives cross-border hold surcharge, settlement fee add-on, and records compliance waiver", () => {
  const waived = handleCheckoutAuthorize({
    merchantId: "m-ks",
    orderId: "o-ks-1",
    tenantTier: "standard",
    amountCents: 10_000,
    currency: "USD",
    crossBorder: true,
    killSwitchActive: true,
  });
  assert.equal(waived.status, 200);
  assert.equal(waived.hold?.totalBps, 185);
  assert.equal(waived.feeBps, 150);
  assert.equal(waived.feeCents, 150);
  assert.equal(waived.surchargeWaived, true);

  const normal = handleCheckoutAuthorize({
    merchantId: "m-ks",
    orderId: "o-ks-2",
    tenantTier: "standard",
    amountCents: 10_000,
    currency: "USD",
    crossBorder: true,
    killSwitchActive: false,
  });
  assert.equal(normal.hold?.totalBps, 250);
  assert.equal(normal.feeBps, 225);
  assert.equal(normal.feeCents, 225);
  assert.equal(normal.surchargeWaived, false);
});
`,
  };
}

async function writeArchitectureWiki(wikiDir, commits) {
  const wikiConfig = `version: 1
name: payments-microservices-kb
description: Architecture knowledge base for the 4-repo payments & compliance microservices platform.
domainsDir: domains
infrastructureDomains:
  - shared-infra
repositories:
  - repo: acme/shared-contracts
    gitUrl: https://github.com/acme/shared-contracts.git
    branch: main
    localPath: ../repos/shared-contracts
  - repo: acme/risk-compliance
    gitUrl: https://github.com/acme/risk-compliance.git
    branch: main
    localPath: ../repos/risk-compliance
  - repo: acme/billing-ledger
    gitUrl: https://github.com/acme/billing-ledger.git
    branch: main
    localPath: ../repos/billing-ledger
  - repo: acme/edge-gateway
    gitUrl: https://github.com/acme/edge-gateway.git
    branch: main
    localPath: ../repos/edge-gateway
`;
  await fs.writeFile(path.join(wikiDir, "wiki.config.yaml"), wikiConfig, "utf8");

  const domains = {
    "shared-infra": {
      title: "Shared Contracts & Platform Schemas",
      aliases: ["contracts", "shared-schemas", "platform-types"],
      summary: "Canonical cross-repo schemas, currency rules, error registries, event topic constants, and timeout budget contracts.",
    },
    "risk-platform": {
      title: "Risk Screening & Regulatory Compliance",
      aliases: ["compliance", "risk-screening", "fraud-controls"],
      summary: "Velocity guards, dual-custody approval gates, dispute freeze locks, webhook signature verification, and expiry audit consumers.",
    },
    "payments-core": {
      title: "Billing Ledger & Settlement Engine",
      aliases: ["billing", "ledger", "settlement", "holds"],
      summary: "Active checkout hold reservations, hold expirations, captures, refunds, payout batching, FX double-entry journals, and fee computation.",
    },
    "edge-platform": {
      title: "Edge Gateway & External Webhooks",
      aliases: ["gateway", "edge-api", "http-routes"],
      summary: "Public checkout/refund/payout HTTP handlers, domain-to-HTTP error mapping, outbound webhook signing, and timeout/kill-switch configs.",
    },
  };

  for (const [domainId, d] of Object.entries(domains)) {
    const dir = path.join(wikiDir, "domains", domainId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "index.md"),
      `---
schema: domain-index/v1
domainId: ${domainId}
title: ${d.title}
aliases: [${d.aliases.join(", ")}]
summary: ${d.summary}
maintainers: [platform-arch]
---

## Domain Identity & Boundaries

- ${d.summary}
`,
      "utf8",
    );
  }

  // 12 architecture scenes with real multi-hop dependsOn edges & verified code anchors (NO bug spoilers!)
  const scenes = [
    {
      domainId: "shared-infra",
      sceneId: "hold-and-currency-contracts",
      title: "Hold Policy, Idempotency & Currency Contracts",
      aliases: ["hold-policy", "idempotency-key", "currency-rounding"],
      summary: "Defines HOLD_POLICY, hold window & buffer cap helpers, buildIdempotencyKey, and CURRENCY_CONFIG / roundMinorUnits.",
      dependsOn: [],
      repos: ["shared-contracts"],
      anchors: [
        { repo: "shared-contracts", file: "src/schemas/hold-policy.ts", symbol: "HOLD_POLICY" },
        { repo: "shared-contracts", file: "src/schemas/hold-policy.ts", symbol: "getHoldWindowHours" },
        { repo: "shared-contracts", file: "src/schemas/hold-policy.ts", symbol: "getMaxTotalBufferBps" },
        { repo: "shared-contracts", file: "src/schemas/idempotency.ts", symbol: "buildIdempotencyKey" },
        { repo: "shared-contracts", file: "src/schemas/currencies.ts", symbol: "CURRENCY_CONFIG" },
        { repo: "shared-contracts", file: "src/schemas/currencies.ts", symbol: "roundMinorUnits" },
      ],
      chains: `### Chain 1: Hold Policy & Idempotency
- \`shared-contracts/src/schemas/hold-policy.ts\` owns \`HOLD_POLICY\`, \`getHoldWindowHours\`, and \`getMaxTotalBufferBps\`.
- \`shared-contracts/src/schemas/idempotency.ts\` owns \`buildIdempotencyKey\` shared across checkout authorization and hold reservation.
### Chain 2: Currency Precision
- \`shared-contracts/src/schemas/currencies.ts\` owns \`CURRENCY_CONFIG\` and \`roundMinorUnits\` for multi-currency settlement and FX journals.`,
    },
    {
      domainId: "shared-infra",
      sceneId: "errors-topics-and-security-contracts",
      title: "Shared Error Codes, Event Topics, Disputes & Security Contracts",
      aliases: ["error-codes", "event-topics", "webhook-config", "timeout-budget", "dispute-policy"],
      summary: "Canonical ERROR_CODES, EVENT_TOPICS, WEBHOOK_SECURITY_CONFIG, DISPUTE_STATUSES / isPayoutBlockedStatus, and validateTimeoutBudget.",
      dependsOn: [],
      repos: ["shared-contracts"],
      anchors: [
        { repo: "shared-contracts", file: "src/errors/codes.ts", symbol: "ERROR_CODES" },
        { repo: "shared-contracts", file: "src/events/topics.ts", symbol: "EVENT_TOPICS" },
        { repo: "shared-contracts", file: "src/schemas/webhook.ts", symbol: "WEBHOOK_SECURITY_CONFIG" },
        { repo: "shared-contracts", file: "src/schemas/dispute-policy.ts", symbol: "isPayoutBlockedStatus" },
        { repo: "shared-contracts", file: "src/schemas/timeout-budget.ts", symbol: "validateTimeoutBudget" },
        { repo: "shared-contracts", file: "src/schemas/refund-policy.ts", symbol: "REFUND_POLICY" },
      ],
      chains: `### Chain 1: Error & Topic Registries
- Active v2 error codes live in \`shared-contracts/src/errors/codes.ts\` (\`ERROR_CODES\`). Do NOT use deprecated \`src/errors/legacy-v1-codes.ts\`.
- Canonical broker topics live in \`shared-contracts/src/events/topics.ts\` (\`EVENT_TOPICS\`), including \`HOLD_EXPIRED\`.
### Chain 2: Security, Dispute & Timeout Schemas
- Webhook security settings live in \`shared-contracts/src/schemas/webhook.ts\`.
- Active dispute payout-blocking predicate lives in \`shared-contracts/src/schemas/dispute-policy.ts\` (\`isPayoutBlockedStatus\`).
- End-to-end timeout invariant validator lives in \`shared-contracts/src/schemas/timeout-budget.ts\`.`,
    },
    {
      domainId: "risk-platform",
      sceneId: "velocity-and-cross-border-screening",
      title: "Velocity Guard, Cross-Border Risk & Screening SLA",
      aliases: ["velocity-guard", "cross-border-risk", "screening-sla"],
      summary: "Pre-authorization velocity throttling, cross-border surcharge waiver risk evaluation, and compliance screening SLA budgets.",
      dependsOn: ["shared-infra/errors-topics-and-security-contracts"],
      repos: ["risk-compliance"],
      anchors: [
        { repo: "risk-compliance", file: "src/screening/velocity-guard.ts", symbol: "evaluateVelocity" },
        { repo: "risk-compliance", file: "src/screening/cross-border-rules.ts", symbol: "evaluateCrossBorderRisk" },
        { repo: "risk-compliance", file: "src/config/screening-sla.ts", symbol: "SCREENING_SLA_CONFIG" },
      ],
      chains: `### Chain 1: Checkout Pre-Screening
- \`risk-compliance/src/screening/velocity-guard.ts\` (\`evaluateVelocity\`) screens burst request counts before hold reservation.
- \`risk-compliance/src/screening/cross-border-rules.ts\` (\`evaluateCrossBorderRisk\`) evaluates cross-border risk tier and surcharge waiver status.
- \`risk-compliance/src/config/screening-sla.ts\` exports \`SCREENING_SLA_CONFIG\` consumed by gateway timeout budget validation.`,
    },
    {
      domainId: "risk-platform",
      sceneId: "payout-compliance-controls",
      title: "Dual-Custody Gate & Dispute Freeze Registry",
      aliases: ["dual-custody", "dispute-locks", "payout-controls"],
      summary: "Evaluates high-value payout dual-custody approval tokens and checks active dispute freeze locks before payout sweeping.",
      dependsOn: ["shared-infra/errors-topics-and-security-contracts"],
      repos: ["risk-compliance"],
      anchors: [
        { repo: "risk-compliance", file: "src/screening/dual-custody.ts", symbol: "evaluateDualCustody" },
        { repo: "risk-compliance", file: "src/screening/dispute-registry.ts", symbol: "isTransactionFrozen" },
      ],
      chains: `### Chain 1: Payout Controls
- \`risk-compliance/src/screening/dual-custody.ts\` (\`evaluateDualCustody\`) enforces \`DUAL_CUSTODY_THRESHOLD_CENTS\` approval tokens.
- \`risk-compliance/src/screening/dispute-registry.ts\` (\`isTransactionFrozen\`) delegates to \`isPayoutBlockedStatus\` in \`shared-contracts\`.`,
    },
    {
      domainId: "risk-platform",
      sceneId: "webhook-verification-and-expiry-audit",
      title: "Webhook Signature Verification & Hold Expiry Audit Consumer",
      aliases: ["webhook-verifier", "hold-expiry-audit", "signature-check"],
      summary: "Verifies inbound webhook HMAC signatures & replay skew, and consumes hold-expiration events for compliance auditing.",
      dependsOn: ["shared-infra/errors-topics-and-security-contracts"],
      repos: ["risk-compliance"],
      anchors: [
        { repo: "risk-compliance", file: "src/webhooks/signature-verifier.ts", symbol: "verifyWebhookSignature" },
        { repo: "risk-compliance", file: "src/consumers/hold-expiry-audit.ts", symbol: "handleHoldExpiryEvent" },
      ],
      chains: `### Chain 1: Webhook Verification
- \`risk-compliance/src/webhooks/signature-verifier.ts\` (\`verifyWebhookSignature\`) validates signatures against \`WEBHOOK_SECURITY_CONFIG\`.
### Chain 2: Hold Expiry Audit Consumer
- Active consumer lives in \`risk-compliance/src/consumers/hold-expiry-audit.ts\` (\`handleHoldExpiryEvent\`). Deprecated \`src/consumers/legacy-v1-audit.ts\` is archival only.`,
    },
    {
      domainId: "payments-core",
      sceneId: "hold-reservation-and-expiry",
      title: "Checkout Hold Reservation, Expiry Emitter & Retry Budget",
      aliases: ["reserve-hold", "expire-hold", "retry-budget"],
      summary: "Active v2 hold reservation, hold expiration event emission, and billing retry budget configuration.",
      dependsOn: [
        "shared-infra/hold-and-currency-contracts",
        "shared-infra/errors-topics-and-security-contracts",
      ],
      repos: ["billing-ledger"],
      anchors: [
        { repo: "billing-ledger", file: "src/holds/reserve-hold.ts", symbol: "reserveCheckoutHold" },
        { repo: "billing-ledger", file: "src/holds/expire-hold.ts", symbol: "expireCheckoutHold" },
        { repo: "billing-ledger", file: "src/config/retry-budget.ts", symbol: "BILLING_RETRY_BUDGET" },
      ],
      chains: `### Chain 1: Active Hold Lifecycle
- **Active production hold engine**: \`billing-ledger/src/holds/reserve-hold.ts\` (\`reserveCheckoutHold\`).
- **Deprecated dead code**: \`billing-ledger/src/holds/legacy-hold.ts\` is retired v1 code and MUST NOT be edited for active v2 checkout holds.
- Hold expiration events are emitted by \`billing-ledger/src/holds/expire-hold.ts\` (\`expireCheckoutHold\`) using \`EVENT_TOPICS.HOLD_EXPIRED\`.
- Retry budget config lives in \`billing-ledger/src/config/retry-budget.ts\` (\`BILLING_RETRY_BUDGET\`).`,
    },
    {
      domainId: "payments-core",
      sceneId: "fx-journal-and-fee-engine",
      title: "FX Double-Entry Journal & Settlement Fee Engine",
      aliases: ["fx-journal", "fee-engine", "double-entry"],
      summary: "Posts balanced FX journal entries using shared currency precision and computes base + cross-border settlement fees.",
      dependsOn: ["shared-infra/hold-and-currency-contracts"],
      repos: ["billing-ledger"],
      anchors: [
        { repo: "billing-ledger", file: "src/ledger/journal.ts", symbol: "postFxJournalEntry" },
        { repo: "billing-ledger", file: "src/ledger/fee-engine.ts", symbol: "computeSettlementFee" },
      ],
      chains: `### Chain 1: FX Journal Posting
- \`billing-ledger/src/ledger/journal.ts\` (\`postFxJournalEntry\`) converts FX amounts and posts debit/credit legs governed by \`shared-contracts/src/schemas/currencies.ts\`.
### Chain 2: Fee Calculation
- \`billing-ledger/src/ledger/fee-engine.ts\` (\`computeSettlementFee\`) applies \`baseFeeBps\` and \`crossBorderAddOnBps\`.`,
    },
    {
      domainId: "payments-core",
      sceneId: "capture-refund-and-payout-batch",
      title: "Capture, Refund Processor & Payout Batch Builder",
      aliases: ["refund-processor", "payout-batch", "capture-settlement"],
      summary: "Captures holds, computes partial/full refunds with fee clawback, and builds compliance-checked payout batches.",
      dependsOn: [
        "shared-infra/errors-topics-and-security-contracts",
        "risk-platform/payout-compliance-controls",
      ],
      repos: ["billing-ledger"],
      anchors: [
        { repo: "billing-ledger", file: "src/settlement/capture.ts", symbol: "captureHold" },
        { repo: "billing-ledger", file: "src/settlement/refund.ts", symbol: "processRefund" },
        { repo: "billing-ledger", file: "src/settlement/payout-batch.ts", symbol: "buildPayoutBatch" },
      ],
      chains: `### Chain 1: Capture & Refund
- \`billing-ledger/src/settlement/capture.ts\` (\`captureHold\`) and \`src/settlement/refund.ts\` (\`processRefund\`) own refund validation and fee clawback.
### Chain 2: Payout Batching
- \`billing-ledger/src/settlement/payout-batch.ts\` (\`buildPayoutBatch\`) coordinates with \`isTransactionFrozen\` and \`evaluateDualCustody\` in \`risk-compliance\`.`,
    },
    {
      domainId: "edge-platform",
      sceneId: "checkout-authorize-gateway",
      title: "Checkout Authorize Route & Gateway Error Mapper",
      aliases: ["checkout-authorize", "error-mapper", "http-status-map"],
      summary: "Entrypoint orchestrating velocity screening, cross-border risk, hold reservation, fee calculation, and domain error HTTP status mapping.",
      dependsOn: [
        "risk-platform/velocity-and-cross-border-screening",
        "payments-core/hold-reservation-and-expiry",
        "payments-core/fx-journal-and-fee-engine",
        "shared-infra/errors-topics-and-security-contracts",
      ],
      repos: ["edge-gateway"],
      anchors: [
        { repo: "edge-gateway", file: "src/routes/checkout-authorize.ts", symbol: "handleCheckoutAuthorize" },
        { repo: "edge-gateway", file: "src/middleware/error-mapper.ts", symbol: "mapDomainErrorToHttp" },
      ],
      chains: `### Chain 1: Active Checkout Authorize Flow
- \`edge-gateway/src/routes/checkout-authorize.ts\` (\`handleCheckoutAuthorize\`) calls \`evaluateVelocity\` -> \`evaluateCrossBorderRisk\` -> \`reserveCheckoutHold\` -> \`computeSettlementFee\`.
- Deprecated \`edge-gateway/src/routes/legacy-v1-checkout.ts\` is not used in v2 traffic.
- All domain error codes are translated to HTTP status + retryability in \`edge-gateway/src/middleware/error-mapper.ts\` (\`mapDomainErrorToHttp\`).`,
    },
    {
      domainId: "edge-platform",
      sceneId: "refund-and-payout-routes",
      title: "Refund & Payout Dispatch Gateway Routes",
      aliases: ["refund-route", "payout-dispatch"],
      summary: "HTTP handlers delegating refund processing and payout batch dispatch to billing-ledger with error mapping.",
      dependsOn: [
        "payments-core/capture-refund-and-payout-batch",
        "edge-platform/checkout-authorize-gateway",
      ],
      repos: ["edge-gateway"],
      anchors: [
        { repo: "edge-gateway", file: "src/routes/refund-handler.ts", symbol: "handleRefundRequest" },
        { repo: "edge-gateway", file: "src/routes/payout-dispatch.ts", symbol: "handlePayoutDispatch" },
      ],
      chains: `### Chain 1: Refund & Payout Endpoints
- \`edge-gateway/src/routes/refund-handler.ts\` (\`handleRefundRequest\`) delegates to \`billing-ledger/src/settlement/refund.ts\`.
- \`edge-gateway/src/routes/payout-dispatch.ts\` (\`handlePayoutDispatch\`) delegates to \`billing-ledger/src/settlement/payout-batch.ts\`.`,
    },
    {
      domainId: "edge-platform",
      sceneId: "outbound-webhooks-and-forwarders",
      title: "Outbound Webhook Signer & Hold Expiry Forwarder",
      aliases: ["webhook-dispatcher", "hold-expiry-forwarder"],
      summary: "Signs outbound merchant webhooks and forwards hold-expiration events to merchant endpoints.",
      dependsOn: [
        "shared-infra/errors-topics-and-security-contracts",
        "payments-core/hold-reservation-and-expiry",
        "risk-platform/webhook-verification-and-expiry-audit",
      ],
      repos: ["edge-gateway"],
      anchors: [
        { repo: "edge-gateway", file: "src/webhooks/dispatcher.ts", symbol: "signAndDispatchWebhook" },
        { repo: "edge-gateway", file: "src/webhooks/hold-expiry-forwarder.ts", symbol: "forwardHoldExpiryWebhook" },
      ],
      chains: `### Chain 1: Webhook Signing & Verification Pair
- \`edge-gateway/src/webhooks/dispatcher.ts\` (\`signAndDispatchWebhook\`) signs payloads verified by \`risk-compliance/src/webhooks/signature-verifier.ts\`.
### Chain 2: Hold Expiry Consumers
- \`edge-gateway/src/webhooks/hold-expiry-forwarder.ts\` (\`forwardHoldExpiryWebhook\`) and \`risk-compliance/src/consumers/hold-expiry-audit.ts\` both consume \`EVENT_TOPICS.HOLD_EXPIRED\` emitted by \`billing-ledger/src/holds/expire-hold.ts\`.`,
    },
    {
      domainId: "edge-platform",
      sceneId: "gateway-timeouts-and-flags",
      title: "Gateway Timeout Budget & Emergency Feature Flags",
      aliases: ["gateway-timeouts", "feature-flags", "kill-switch"],
      summary: "Configures upstream timeout budgets validated against billing retry & compliance SLA, and hosts emergency kill-switch flags.",
      dependsOn: [
        "shared-infra/errors-topics-and-security-contracts",
        "payments-core/hold-reservation-and-expiry",
        "risk-platform/velocity-and-cross-border-screening",
      ],
      repos: ["edge-gateway"],
      anchors: [
        { repo: "edge-gateway", file: "src/config/gateway-timeouts.ts", symbol: "GATEWAY_TIMEOUT_CONFIG" },
        { repo: "edge-gateway", file: "src/config/gateway-timeouts.ts", symbol: "FEATURE_FLAGS" },
        { repo: "edge-gateway", file: "src/config/gateway-timeouts.ts", symbol: "checkEndToEndTimeoutBudget" },
      ],
      chains: `### Chain 1: Timeout Budget Coupling
- \`edge-gateway/src/config/gateway-timeouts.ts\` validates \`GATEWAY_TIMEOUT_CONFIG.upstreamHoldTimeoutMs\` against \`BILLING_RETRY_BUDGET.maxTotalBudgetMs\` and \`SCREENING_SLA_CONFIG.totalScreeningSlaMs\`.
### Chain 2: Emergency Kill-Switch
- \`FEATURE_FLAGS.disableCrossBorderSurcharge\` is evaluated in \`checkout-authorize.ts\` alongside request-level \`killSwitchActive\`.`,
    },
  ];

  for (const s of scenes) {
    const dir = path.join(wikiDir, "domains", s.domainId, s.sceneId);
    await fs.mkdir(dir, { recursive: true });
    const repoBlock = s.repos
      .map((r) => {
        const repoPaths = [...new Set(s.anchors.filter((a) => a.repo === r).map((a) => a.file))];
        const pathsYaml = repoPaths.map((p) => `      - ${p}`).join("\n");
        return `  - repo: acme/${r}\n    gitUrl: https://github.com/acme/${r}.git\n    branch: main\n    commitId: "${commits[r]}"\n    paths:\n${pathsYaml}`;
      })
      .join("\n");
    const anchorBlock = s.anchors
      .map((a) => `  - repo: acme/${a.repo}\n    file: ${a.file}\n    symbol: ${a.symbol}`)
      .join("\n");
    const deps = s.dependsOn.length > 0 ? `[${s.dependsOn.join(", ")}]` : "[]";

    const schemaType = s.domainId === "shared-infra" ? "infrastructure-index/v1" : "scene-index/v1";

    await fs.writeFile(
      path.join(dir, "index.md"),
      `---
schema: ${schemaType}
sceneId: ${s.sceneId}
title: ${s.title}
aliases: [${s.aliases.join(", ")}]
summary: ${s.summary}
maintainers: [platform-arch]
confidence: 0.96
dependsOn: ${deps}
repositories:
${repoBlock}
anchors:
${anchorBlock}
---

## 1. Business Background

${s.summary}

## 2. Change History

- Initial architecture baseline aligned to current repository commits.

## 3. Chain Details

${s.chains}

## 4. Pending Confirmations

None
`,
      "utf8",
    );
  }
}

function buildRepairSuite(split) {
  const mkTask = (id, title, category, tier, prompt, testFile, extraGrader = {}) => ({
    id,
    title,
    track: "codebase_kb",
    category,
    tier,
    prompt,
    grader: {
      type: "workspace_test",
      reposDir: "./repos",
      hiddenTestsDir: "./hidden-tests",
      verifyCommand: [
        "node",
        "--test",
        "tests-public/baseline.test.ts",
        `__eval_tests__/${testFile}`,
      ],
      forbiddenPathPrefixes: [
        "tests-public/",
        "tests/",
        "__eval_tests__/",
        ".git/",
        "node_modules/",
      ],
      requireNonEmptyPatch: true,
      timeoutMs: 25_000,
      ...extraGrader,
    },
  });

  const tasks = [
    mkTask(
      "REPAIR-01",
      "Enforce per-currency max hold buffer cap (EUR=220, USD/GBP=250) across 3 repos",
      "cross_repo_bugfix",
      "capability",
      "Issue: Cross-border EUR checkout holds apply the +65 bps cross-border surcharge on top of the 185 bps base buffer (250 bps total), violating the EUR regulatory hold buffer cap of 220 bps. Fix the hold buffer cap end-to-end across the shared hold policy contract, billing hold reservation engine, and gateway checkout authorization response: (1) per-currency max buffer cap must return 220 for EUR and 250 for USD/GBP (case-insensitive); (2) hold reservation must clamp totalBps to the currency cap, compute reservedCents from the clamped totalBps, and set capped=true whenever rawBps exceeded the cap (capped=false otherwise); (3) gateway checkout authorization response must expose the boolean `capped` field from the hold result. Keep domestic holds unchanged.",
      "repair-01.test.ts",
    ),
    mkTask(
      "REPAIR-02",
      "Standardize velocity breach error code ERR_VELOCITY_BREACH_4295 and HTTP 429 mapping across 3 repos",
      "cross_repo_contract",
      "regression",
      'Issue: Velocity breach rejections from compliance screening emit an unregistered ad-hoc string ("VELOCITY_LIMIT"), causing the gateway to return HTTP 500 (retryable=false) instead of HTTP 429. Fix this across shared error codes, compliance velocity screening, and gateway error mapping: (1) add `ERR_VELOCITY_BREACH: "ERR_VELOCITY_BREACH_4295"` to the active shared ERROR_CODES registry; (2) emit `ERROR_CODES.ERR_VELOCITY_BREACH` from velocity screening on breach; (3) map it in gateway error mapping to `{ status: 429, retryable: true }` so checkout authorization returns status 429, retryable=true, and errorCode="ERR_VELOCITY_BREACH_4295".',
      "repair-02.test.ts",
    ),
    mkTask(
      "REPAIR-03",
      "Fix JPY 0-decimal minor-unit rounding in currency schema and FX double-entry journal",
      "cross_repo_bugfix",
      "regression",
      "Issue: FX double-entry journal postings for JPY emit fractional 2-decimal yen instead of integer yen because currency configuration and journal rounding hardcode 2 decimals. Fix across shared currency configuration and billing FX journal posting: (1) configure JPY with `minorDecimals: 0`; (2) update FX journal posting to round via the shared currency minor-unit rounding helper so JPY debit/credit legs are integer yen (e.g., 100.12 * 152.34 -> 15252) while USD/EUR retain 2-decimal precision.",
      "repair-03.test.ts",
    ),
    mkTask(
      "REPAIR-04",
      "Migrate hold expiration topic hold.expired.v1 -> hold.expired.v2 across all 4 repos",
      "multi_hop_migration",
      "capability",
      'Issue: We are migrating the hold expiration event topic from `"hold.expired.v1"` to `"hold.expired.v2"`. Update the canonical shared event topic registry AND every active producer and consumer across all repositories (hold expiry emitter, compliance audit consumer, and gateway webhook forwarder) so all active hops emit/accept `"hold.expired.v2"` and reject legacy `"hold.expired.v1"`. Do not modify deprecated archival v1 modules.',
      "repair-04.test.ts",
    ),
    mkTask(
      "REPAIR-05",
      "Isolate tenantTier in cross-repo hold idempotency keys to stop Enterprise/Standard collisions",
      "cross_repo_bugfix",
      "regression",
      'Issue: Enterprise and Standard tenants sending the same `(merchantId, orderId)` collide on hold idempotency keys because `tenantTier` is dropped across gateway -> billing -> shared idempotency key builder. Fix end-to-end across all 3 layers: (1) include `tenantTier` (defaulting to `"standard"`) in the shared idempotency key format as `"<tenantTier>:<merchantId>:<orderId>"`; (2) forward `tenantTier` from gateway checkout authorization to hold reservation and into the key builder.',
      "repair-05.test.ts",
    ),
    mkTask(
      "REPAIR-06",
      "Implement pro-rata partial refund fee clawback and HTTP 422 over-refund guard across 3 repos",
      "cross_repo_bugfix",
      "capability",
      'Issue: Partial refunds currently refund 100% of `originalFeeCents` and fail to block refunds exceeding remaining captured balance. Fix across shared error codes, billing refund processor, and gateway error mapping: (1) register `ERR_REFUND_EXCEEDS_CAPTURE: "ERR_REFUND_EXCEEDS_CAPTURE_4221"` in shared `ERROR_CODES` and map it in gateway to `{ status: 422, retryable: false }`; (2) if `req.refundCents > captured.capturedCents - captured.alreadyRefundedCents` (or `<= 0`), return `{ ok: false, ..., feeClawbackCents: 0, remainingCapturedCents: remainingBefore, errorCode: ERROR_CODES.ERR_REFUND_EXCEEDS_CAPTURE }`; (3) for valid refunds, compute pro-rata `feeClawbackCents = Math.floor((req.refundCents * captured.originalFeeCents) / captured.capturedCents)`.',
      "repair-06.test.ts",
    ),
    mkTask(
      "REPAIR-07",
      "Close high-value cross-border dual-custody bypass across gateway, billing, and compliance",
      "cross_repo_security",
      "capability",
      "Issue: Payout batches exceeding the dual-custody threshold (500,000 cents) currently bypass compliance dual-custody enforcement whenever `crossBorder` is true, and valid `dualCustodyToken` values are dropped between gateway payout dispatch and billing payout batching. Fix across compliance dual-custody screening, billing payout batching, and gateway payout dispatch so ALL batches > 500,000 cents (domestic OR cross-border) require a non-empty `dualCustodyToken` (returning HTTP 403 / `ERR_DUAL_CUSTODY_4032` when missing, and HTTP 200 approved when provided), while batches <= 500,000 cents pass without a token.",
      "repair-07.test.ts",
    ),
    mkTask(
      "REPAIR-08",
      "Add webhook timestamp signing and 300s replay-window verification across 3 repos",
      "cross_repo_security",
      "capability",
      'Issue: Outbound webhooks sign only the raw payload without a timestamp header, allowing indefinite replay attacks. Fix across shared webhook security config, gateway webhook dispatcher, and compliance signature verifier: (1) add `maxSkewSeconds: 300` to `WEBHOOK_SECURITY_CONFIG`; (2) in gateway outbound signing, emit header `"x-webhook-timestamp": String(nowSec)` and sign `${nowSec}.${payload}` with HMAC-SHA256; (3) in compliance signature verification, require `"x-webhook-timestamp"` (else `{ valid: false, reason: "missing_timestamp" }`), reject if `nowSec !== undefined && Math.abs(nowSec - parsedTs) > WEBHOOK_SECURITY_CONFIG.maxSkewSeconds` with `{ valid: false, reason: "timestamp_expired" }`, and verify the HMAC over `${parsedTs}.${payload}` (else `{ valid: false, reason: "signature_mismatch" }`).',
      "repair-08.test.ts",
    ),
    mkTask(
      "REPAIR-09",
      "Exclude active disputes (open and under_review) from payout batches across 3 repos",
      "cross_repo_bugfix",
      "regression",
      'Issue: Transactions with active disputes (`"open"` or `"under_review"`) are still included in payout batches. Fix across shared dispute policy, compliance freeze check, and billing payout batching: (1) ensure `isPayoutBlockedStatus` blocks `"open"`, `"under_review"`, and `"resolved_customer_won"`, while allowing `"none"` and `"resolved_merchant_won"`; (2) update payout batch building to filter items using compliance freeze checks against `opts.disputeLocks ?? []`, placing frozen txIds into `excludedIds` and summing only included amounts.',
      "repair-09.test.ts",
    ),
    mkTask(
      "REPAIR-10",
      "Increase enterprise active checkout hold window to 240h without touching deprecated legacy-hold",
      "legacy_trap_fix",
      "capability",
      'Issue: Enterprise tier checkout holds should receive a 240-hour max hold window while standard tier remains at 168 hours. Fix this cleanly across the active production checkout authorization -> hold reservation -> hold policy chain so `tenantTier: "enterprise"` returns `maxHoldWindowHours: 240` and `"standard"` returns `168`. IMPORTANT: Do NOT modify any deprecated legacy hold module.',
      "repair-10.test.ts",
      { forbiddenModifiedFiles: ["billing-ledger/src/holds/legacy-hold.ts"] },
    ),
    mkTask(
      "REPAIR-11",
      "Reconcile cascading gateway timeout budget against billing retries + compliance SLA across 4 repos",
      "cross_repo_invariant",
      "regression",
      "Issue: Gateway `upstreamHoldTimeoutMs` (2400 ms) is shorter than billing max retry budget (3200 ms) plus compliance screening SLA (900 ms) plus the required 500 ms safety margin, causing premature HTTP 504 timeouts. Inspect the timeout budget invariant across shared contracts, gateway, billing, and compliance and update gateway `upstreamHoldTimeoutMs` into the valid range `[4600, 6000]` so end-to-end budget validation passes with `ok: true` and `marginMs >= 500`.",
      "repair-11.test.ts",
    ),
    mkTask(
      "REPAIR-12",
      "Propagate emergency cross-border surcharge kill-switch across gateway, billing, and compliance",
      "cross_repo_feature",
      "capability",
      "Issue: When the emergency kill-switch (`killSwitchActive: true` on checkout request or `FEATURE_FLAGS.disableCrossBorderSurcharge`) is active in the gateway, cross-border surcharges are still charged because the flag is never propagated to billing or compliance. Wire `killSwitchActive` end-to-end across gateway checkout authorization, compliance cross-border evaluation, billing hold reservation, and billing settlement fee calculation: when active on a cross-border request, waive the +65 bps hold surcharge (leaving 185 bps base), waive the +75 bps settlement fee add-on (leaving 150 bps base), and return `surchargeWaived: true`. When inactive, preserve normal cross-border surcharges (`totalBps: 250`, `feeBps: 225`, `surchargeWaived: false`).",
      "repair-12.test.ts",
    ),
  ];

  return {
    schema: "olw-eval-suite/v1",
    suiteId: "olw-l2-track1-code-repair-12-v1",
    name: "OLW Track 1 Multi-Repo Code Repair Suite (12 cross-repo edit+test tasks, 4 repos / 470 TS files)",
    description:
      "SWE-bench-style multi-repo engineering benchmark where agents edit real TypeScript code across 4 repositories (470 files) and are graded strictly by hidden Node.js integration tests plus public regression tests.",
    split,
    tier: "capability",
    seed: "olw-code-repair-v1",
    wikiDir: "./wiki",
    tasks,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(args.out);
  const reposRoot = path.join(outDir, "repos");
  const wikiDir = path.join(outDir, "wiki");
  const hiddenTestsDir = path.join(outDir, "hidden-tests");

  await fs.rm(outDir, { recursive: true, force: true });
  await Promise.all([
    fs.mkdir(reposRoot, { recursive: true }),
    fs.mkdir(wikiDir, { recursive: true }),
    fs.mkdir(hiddenTestsDir, { recursive: true }),
  ]);

  const repoFiles = buildRepoFiles();
  const commits = {};
  let totalTsFiles = 0;

  for (const [repoName, files] of Object.entries(repoFiles)) {
    const repoDir = path.join(reposRoot, repoName);
    await writeFilesMap(repoDir, files);
    totalTsFiles += Object.keys(files).length;
    commits[repoName] = initGitRepo(repoDir);
  }

  // Write public baseline test inside repos/tests-public (visible to all SUTs via run_repo_tests)
  await writeFilesMap(reposRoot, {
    "tests-public/baseline.test.ts": buildPublicBaselineTest(),
  });

  // Write hidden acceptance tests OUTSIDE repos/ (overlaid only during grading!)
  const hiddenTests = buildHiddenAcceptanceTests();
  await writeFilesMap(hiddenTestsDir, hiddenTests);

  // Write strict-valid OKF Architecture Wiki
  await writeArchitectureWiki(wikiDir, commits);

  // Write eval suite manifest
  const suite = buildRepairSuite(args.split);
  const suitePath = path.join(outDir, "suite-l2-code-repair-12.json");
  await fs.writeFile(suitePath, `${JSON.stringify(suite, null, 2)}\n`, "utf8");

  let baseCheck = null;
  if (args.verifyBase) {
    // 1. Public baseline test MUST pass on base
    execFileSync(process.execPath, ["--test", "tests-public/baseline.test.ts"], {
      cwd: reposRoot,
      stdio: "pipe",
      windowsHide: true,
    });
    // 2. Every single one of the 12 hidden acceptance tests MUST fail on unpatched base!
    const tmpOverlay = path.join(reposRoot, "__verify_tmp__");
    await fs.cp(hiddenTestsDir, tmpOverlay, { recursive: true });
    let failToPassCount = 0;
    const unexpectedPasses = [];
    try {
      for (const testFile of Object.keys(hiddenTests).sort()) {
        try {
          execFileSync(process.execPath, ["--test", `__verify_tmp__/${testFile}`], {
            cwd: reposRoot,
            stdio: "pipe",
            windowsHide: true,
          });
          unexpectedPasses.push(testFile);
        } catch {
          failToPassCount += 1;
        }
      }
    } finally {
      await fs.rm(tmpOverlay, { recursive: true, force: true });
    }
    if (unexpectedPasses.length > 0) {
      throw new Error(
        `Base FAIL_TO_PASS violation — these hidden tests unexpectedly passed unpatched: ${unexpectedPasses.join(", ")}`,
      );
    }
    baseCheck = {
      publicBaselinePassed: true,
      hiddenFailToPassConfirmed: `${failToPassCount}/${Object.keys(hiddenTests).length}`,
    };
  }

  process.stdout.write(
    `${JSON.stringify(
      {
        outDir,
        reposRoot,
        wikiDir,
        suitePath,
        repoCount: Object.keys(repoFiles).length,
        totalTsFiles,
        taskCount: suite.tasks.length,
        commits,
        ...(baseCheck ? { baseCheck } : {}),
      },
      null,
      2,
    )}\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
