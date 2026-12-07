#!/usr/bin/env node
/**
 * Build Frontier Suite 2 (`olw-frontier-code-evolution-12-v1`):
 *   - 6 real Git repositories, ~900 TypeScript files (~150 files/repo)
 *   - 4-hop diamond dependencies + dynamic strategy registry dispatch + barrel re-exports
 *   - 4 realistic post-baseline Git drift commits creating intentional:
 *       (a) broken code anchor (renamed file & symbol in billing-ledger)
 *       (b) contradictory stale wiki constants (120 vs 150 bps; 250_000 vs 500_000 cents)
 *       (c) unlisted downstream cross-repo dependency (config-registry -> settlement-engine)
 *       (d) unverified v3 feature flag in Pending Confirmations
 *   - 12 hard frontier tasks:
 *       EVO-01..EVO-08: Stale-wiki multi-repo code repair (hidden acceptance tests)
 *       EVO-09..EVO-12: Bidirectional Code + OKF Wiki maintenance (hidden code tests +
 *                       strict OKF validation + live anchor check + 0 stale diff-impact!)
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const cliBin = path.join(repoRoot, "packages", "cli", "dist", "bin.js");

function parseArgs(argv) {
  let outDir = "";
  let verifyBase = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") outDir = argv[++i] ?? "";
    else if (argv[i] === "--verify-base") verifyBase = true;
  }
  if (!outDir) {
    throw new Error("Usage: node build-frontier-code-evolution.mjs --out <dir> [--verify-base]");
  }
  return { outDir: path.resolve(outDir), verifyBase };
}

function git(cwd, args) {
  return execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

async function writeTree(rootDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(rootDir, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, `${content.trimStart()}`, "utf8");
  }
}

function generateNoiseFiles(repoName, count) {
  const modules = [
    "metrics",
    "telemetry",
    "adapters",
    "serializers",
    "validators",
    "formatters",
    "parsers",
    "connectors",
    "audit",
    "diagnostics",
  ];
  const out = {};
  for (let i = 1; i <= count; i++) {
    const mod = modules[i % modules.length];
    const id = String(i).padStart(3, "0");
    out[`src/${mod}/${repoName.replace(/-/g, "_")}_${mod}_${id}.ts`] = `
export interface ${mod[0].toUpperCase()}${mod.slice(1)}Record${id} {
  readonly id: string;
  readonly repo: "${repoName}";
  readonly sequence: number;
  readonly active: boolean;
}

export function build${mod[0].toUpperCase()}${mod.slice(1)}Record${id}(id: string): ${mod[0].toUpperCase()}${mod.slice(1)}Record${id} {
  return { id, repo: "${repoName}", sequence: ${i}, active: true };
}
`;
  }
  return out;
}

async function main() {
  const { outDir, verifyBase } = parseArgs(process.argv.slice(2));
  await fs.rm(outDir, { recursive: true, force: true });

  const reposDir = path.join(outDir, "repos");
  const wikiDir = path.join(outDir, "wiki");
  const hiddenTestsDir = path.join(outDir, "hidden-tests");
  await fs.mkdir(reposDir, { recursive: true });
  await fs.mkdir(wikiDir, { recursive: true });
  await fs.mkdir(hiddenTestsDir, { recursive: true });

  // =========================================================================
  // 1. BASELINE COMMIT ACROSS ALL 6 REPOS (~145 noise + core files = ~900 TS files)
  // =========================================================================
  const repoFilesBase = {
    "shared-contracts": {
      ...generateNoiseFiles("shared-contracts", 142),
      "src/schemas/hold-policy.ts": `
export type TenantTier = "standard" | "enterprise";

export interface HoldBufferRequest {
  baseBps: number;
  tenantTier: TenantTier;
  crossBorder: boolean;
  highRiskCorridor?: boolean;
}

export const HOLD_LIMITS = {
  standardWindowHours: 168,
  enterpriseWindowHours: 240,
} as const;
`,
      "src/schemas/currencies.ts": `
export interface CurrencySpec {
  readonly code: string;
  readonly decimals: number;
  readonly minorUnitFactor: number;
}

export const CURRENCY_SPECS: Record<string, CurrencySpec> = {
  USD: { code: "USD", decimals: 2, minorUnitFactor: 100 },
  EUR: { code: "EUR", decimals: 2, minorUnitFactor: 100 },
  JPY: { code: "JPY", decimals: 2, minorUnitFactor: 100 },
  KWD: { code: "KWD", decimals: 2, minorUnitFactor: 100 },
};

export function roundMinorAmount(majorAmount: number, currency: string): number {
  const spec = CURRENCY_SPECS[currency] ?? CURRENCY_SPECS.USD;
  return Math.round(majorAmount * spec.minorUnitFactor);
}
`,
      "src/schemas/webhook.ts": `
export const WEBHOOK_SECURITY = {
  signatureHeader: "x-webhook-signature",
  timestampHeader: "x-webhook-timestamp",
  keyIdHeader: "x-webhook-key-id",
  algorithm: "sha256",
  maxSkewSeconds: 300,
} as const;

export interface WebhookEnvelope {
  payload: string;
  headers: Record<string, string>;
}
`,
      "src/errors/codes.ts": `
export const ERROR_CODES = {
  ERR_HOLD_EXCEEDED: "ERR_HOLD_EXCEEDED_4091",
  ERR_SANCTIONS_BLOCKED: "ERR_SANCTIONS_BLOCKED_4039",
  ERR_DUAL_CUSTODY_REQUIRED: "ERR_DUAL_CUSTODY_4032",
  ERR_PAYOUT_CAP_EXCEEDED: "ERR_PAYOUT_CAP_4221",
  ERR_IDEMPOTENCY_VERSION: "ERR_IDEMPOTENCY_VERSION_4007",
  ERR_REFUND_EXCEEDED: "ERR_REFUND_EXCEEDED_4095",
} as const;
`,
      "src/schemas/timeout-budget.ts": `
export interface TimeoutBudgetInput {
  gatewayTimeoutMs: number;
  billingBudgetMs: number;
  screeningSlaMs: number;
  circuitOverheadMs: number;
  minMarginMs: number;
}

export function evaluateTimeoutBudget(input: TimeoutBudgetInput) {
  const downstreamMs = input.billingBudgetMs + input.screeningSlaMs + input.circuitOverheadMs;
  const marginMs = input.gatewayTimeoutMs - downstreamMs;
  return {
    ok: marginMs >= input.minMarginMs,
    downstreamMs,
    marginMs,
  };
}
`,
    },

    "config-registry": {
      ...generateNoiseFiles("config-registry", 142),
      "src/overrides/tenant-overrides.ts": `
export interface TenantOverridePolicy {
  tenantId: string;
  tier: "standard" | "enterprise";
  customBufferCapBps?: number;
}

const TENANT_OVERRIDES: Record<string, TenantOverridePolicy> = {
  "t-enterprise-01": { tenantId: "t-enterprise-01", tier: "enterprise", customBufferCapBps: 150 },
  "t-standard-01": { tenantId: "t-standard-01", tier: "standard" },
};

export function getTenantPolicy(tenantId: string): TenantOverridePolicy {
  return TENANT_OVERRIDES[tenantId] ?? { tenantId, tier: "standard" };
}
`,
      "src/timeouts/circuit-config.ts": `
export const CIRCUIT_V2_CONFIG = {
  overheadMs: 400,
  failureThreshold: 5,
  resetTimeoutMs: 30_000,
} as const;
`,
      "src/timeouts/experimental-v3-breaker.ts": `
export const EXPERIMENTAL_V3_BREAKER = {
  enabled: false,
  overheadMs: 50,
  note: "Unverified experimental v3 breaker",
} as const;
`,
      "src/security/key-ring.ts": `
export interface SigningKeyRing {
  activeKeyId: string;
  activeSecret: string;
  previousKeyId?: string;
  previousSecret?: string;
  rotatedAtSec?: number;
}

const KEY_RINGS: Record<string, SigningKeyRing> = {
  default: {
    activeKeyId: "k-2025-q4",
    activeSecret: "sec_active_99182",
    previousKeyId: "k-2025-q3",
    previousSecret: "sec_prev_44109",
    rotatedAtSec: 1700000000,
  },
};

export function getSigningKeyRing(tenantId = "default"): SigningKeyRing {
  return KEY_RINGS[tenantId] ?? KEY_RINGS.default;
}
`,
    },

    "risk-compliance": {
      ...generateNoiseFiles("risk-compliance", 142),
      "src/screening/sanctions-gate.ts": `
import { ERROR_CODES } from "../../../shared-contracts/src/errors/codes.ts";

export const SANCTIONS_HARD_BLOCK_CENTS = 250_000;

export interface SanctionsCheckInput {
  amountCents: number;
  crossBorder: boolean;
  clearanceToken?: string;
}

export function evaluateSanctionsGate(input: SanctionsCheckInput) {
  if (input.crossBorder && input.amountCents >= SANCTIONS_HARD_BLOCK_CENTS && !input.clearanceToken) {
    return { allowed: false, errorCode: ERROR_CODES.ERR_SANCTIONS_BLOCKED };
  }
  return { allowed: true };
}
`,
      "src/screening/dual-custody.ts": `
import { ERROR_CODES } from "../../../shared-contracts/src/errors/codes.ts";

export const DUAL_CUSTODY_FLOOR_CENTS = 500_000;

export function checkDualCustody(amountCents: number, secondApproverId?: string) {
  const required = amountCents >= DUAL_CUSTODY_FLOOR_CENTS;
  if (required && !secondApproverId) {
    return { approved: false, required: true, errorCode: ERROR_CODES.ERR_DUAL_CUSTODY_REQUIRED };
  }
  return { approved: true, required };
}
`,
      "src/config/screening-sla.ts": `
export const SCREENING_SLA = {
  maxLatencyMs: 1400,
} as const;
`,
      "src/webhooks/signature-verifier.ts": `
import crypto from "node:crypto";
import { getSigningKeyRing } from "../../../config-registry/src/security/key-ring.ts";
import { WEBHOOK_SECURITY } from "../../../shared-contracts/src/schemas/webhook.ts";

function computeHmac(secret: string, timestamp: string, payload: string): string {
  return crypto.createHmac(WEBHOOK_SECURITY.algorithm, secret).update(\`\${timestamp}.\${payload}\`).digest("hex");
}

export function verifyWebhookEnvelope(
  payload: string,
  headers: Record<string, string>,
  nowSec: number,
  tenantId = "default",
) {
  const sig = headers[WEBHOOK_SECURITY.signatureHeader];
  const tsRaw = headers[WEBHOOK_SECURITY.timestampHeader];
  if (!sig || !tsRaw) return { valid: false, reason: "missing_headers" };
  const ts = Number(tsRaw);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > WEBHOOK_SECURITY.maxSkewSeconds) {
    return { valid: false, reason: "timestamp_expired" };
  }
  const ring = getSigningKeyRing(tenantId);
  const expectedActive = computeHmac(ring.activeSecret, tsRaw, payload);
  if (sig === expectedActive) {
    return { valid: true, matchedKeyId: ring.activeKeyId };
  }
  return { valid: false, reason: "signature_mismatch" };
}
`,
    },

    "billing-ledger": {
      ...generateNoiseFiles("billing-ledger", 142),
      "src/holds/calculate-buffer.ts": `
import type { HoldBufferRequest } from "../../../shared-contracts/src/schemas/hold-policy.ts";

export const DEFAULT_MAX_BUFFER_BPS = 120;

export function computeHoldBufferBps(req: HoldBufferRequest): number {
  const crossBorderAdd = req.crossBorder ? 20 : 0;
  return Math.min(DEFAULT_MAX_BUFFER_BPS, req.baseBps + crossBorderAdd);
}
`,
      "src/holds/reserve-hold.ts": `
import { getTenantPolicy } from "../../../config-registry/src/overrides/tenant-overrides.ts";
import { roundMinorAmount } from "../../../shared-contracts/src/schemas/currencies.ts";
import { HOLD_LIMITS } from "../../../shared-contracts/src/schemas/hold-policy.ts";
import { computeHoldBufferBps } from "./calculate-buffer.ts";

export interface ReserveHoldInput {
  tenantId: string;
  orderId: string;
  majorAmount: number;
  currency: string;
  baseBps: number;
  crossBorder: boolean;
  highRiskCorridor?: boolean;
  idempotencyVersion?: string;
}

export function reserveCheckoutHold(input: ReserveHoldInput) {
  const policy = getTenantPolicy(input.tenantId);
  const minorAmount = roundMinorAmount(input.majorAmount, input.currency);
  const bufferBps = computeHoldBufferBps({
    baseBps: input.baseBps,
    tenantTier: policy.tier,
    crossBorder: input.crossBorder,
    highRiskCorridor: input.highRiskCorridor,
  });
  const windowHours =
    policy.tier === "enterprise" ? HOLD_LIMITS.enterpriseWindowHours : HOLD_LIMITS.standardWindowHours;
  return {
    ok: true,
    holdId: \`hld_\${input.tenantId}_\${input.orderId}\`,
    minorAmount,
    currency: input.currency,
    bufferBps,
    windowHours,
    idempotencyVersion: input.idempotencyVersion ?? "v1",
  };
}
`,
      "src/refunds/refund-processor.ts": `
import { ERROR_CODES } from "../../../shared-contracts/src/errors/codes.ts";

export interface RefundLedgerState {
  capturedCents: number;
  refundedCents: number;
  processedKeys: Record<string, { refundCents: number; remainingCents: number }>;
}

export function applyPartialRefund(
  state: RefundLedgerState,
  idempotencyKey: string,
  requestedCents: number,
) {
  const nextRefunded = state.refundedCents + requestedCents;
  if (nextRefunded > state.capturedCents) {
    return { ok: false, errorCode: ERROR_CODES.ERR_REFUND_EXCEEDED, refundCents: 0, remainingCents: state.capturedCents - state.refundedCents };
  }
  state.refundedCents = nextRefunded;
  const remainingCents = state.capturedCents - state.refundedCents;
  return { ok: true, idempotentReplay: false, refundCents: requestedCents, remainingCents };
}
`,
      "src/config/retry-budget.ts": `
export const BILLING_RETRY_BUDGET = {
  attempts: 3,
  perAttemptMs: 1100,
  backoffMs: 250,
} as const;

export function getBillingMaxBudgetMs(): number {
  return BILLING_RETRY_BUDGET.attempts * BILLING_RETRY_BUDGET.perAttemptMs +
    (BILLING_RETRY_BUDGET.attempts - 1) * BILLING_RETRY_BUDGET.backoffMs;
}
`,
    },

    "settlement-engine": {
      ...generateNoiseFiles("settlement-engine", 140),
      "src/strategies/standard-strategy.ts": `
export interface PayoutStrategyContext {
  amountCents: number;
  crossBorder: boolean;
  secondApproverId?: string;
}

export function runStandardPayout(ctx: PayoutStrategyContext) {
  const feeCents = Math.round(ctx.amountCents * 0.005);
  return { ok: true, mode: "standard", feeCents, netCents: ctx.amountCents - feeCents, dualCustodyChecked: false };
}
`,
      "src/strategies/express-cross-border-strategy.ts": `
import { checkDualCustody } from "../../../risk-compliance/src/screening/dual-custody.ts";
import type { PayoutStrategyContext } from "./standard-strategy.ts";

export function runExpressCrossBorder(ctx: PayoutStrategyContext) {
  const feeCents = Math.round(ctx.amountCents * 0.012);
  return {
    ok: true,
    mode: "express_cross_border",
    feeCents,
    netCents: ctx.amountCents - feeCents,
    dualCustodyChecked: false,
    _unusedRef: typeof checkDualCustody,
  };
}
`,
      "src/strategies/index.ts": `
import { runExpressCrossBorder } from "./express-cross-border-strategy.ts";
import { runStandardPayout, type PayoutStrategyContext } from "./standard-strategy.ts";

export type PayoutHandler = (ctx: PayoutStrategyContext) => {
  ok: boolean;
  mode: string;
  feeCents: number;
  netCents: number;
  dualCustodyChecked: boolean;
  errorCode?: string;
};

export const STRATEGY_REGISTRY: Record<string, PayoutHandler> = {
  standard: runStandardPayout,
  express_cross_border: runExpressCrossBorder,
};
`,
      "src/orchestrator/payout-orchestrator.ts": `
import { STRATEGY_REGISTRY } from "../strategies/index.ts";

export interface PayoutOrder {
  tenantId: string;
  mode: string;
  amountCents: number;
  crossBorder: boolean;
  secondApproverId?: string;
}

export function orchestratePayout(order: PayoutOrder) {
  const handler = STRATEGY_REGISTRY[order.mode] ?? STRATEGY_REGISTRY.standard;
  return handler({
    amountCents: order.amountCents,
    crossBorder: order.crossBorder,
    secondApproverId: order.secondApproverId,
  });
}
`,
      "src/batching/split-batcher.ts": `
import { evaluateSanctionsGate } from "../../../risk-compliance/src/screening/sanctions-gate.ts";

export const BATCH_SANCTIONS_MIRROR_CENTS = 250_000;

export function planSettlementBatch(
  items: Array<{ txId: string; amountCents: number; crossBorder: boolean; clearanceToken?: string }>,
) {
  const accepted: string[] = [];
  const blocked: Array<{ txId: string; errorCode: string }> = [];
  for (const item of items) {
    if (item.crossBorder && item.amountCents >= BATCH_SANCTIONS_MIRROR_CENTS && !item.clearanceToken) {
      const gate = evaluateSanctionsGate(item);
      blocked.push({ txId: item.txId, errorCode: gate.errorCode ?? "ERR_SANCTIONS_BLOCKED_4039" });
      continue;
    }
    accepted.push(item.txId);
  }
  return { accepted, blocked };
}
`,
      "src/fx/netting-batcher.ts": `
import { roundMinorAmount } from "../../../shared-contracts/src/schemas/currencies.ts";

export function netCurrencyEntries(entries: Array<{ majorAmount: number; currency: string; refundMinor?: number }>) {
  const byCurrency: Record<string, number> = {};
  for (const e of entries) {
    const grossMinor = roundMinorAmount(e.majorAmount, e.currency);
    const netMinor = Math.max(0, grossMinor - (e.refundMinor ?? 0));
    byCurrency[e.currency] = (byCurrency[e.currency] ?? 0) + netMinor;
  }
  return byCurrency;
}
`,
    },

    "edge-gateway": {
      ...generateNoiseFiles("edge-gateway", 140),
      "src/middleware/idempotency-header.ts": `
export function parseIdempotencyHeaders(headers: Record<string, string>) {
  return {
    key: headers["x-idempotency-key"] ?? "",
    version: headers["x-idempotency-version"] ?? "v1",
  };
}
`,
      "src/middleware/error-mapper.ts": `
import { ERROR_CODES } from "../../../shared-contracts/src/errors/codes.ts";

export function mapErrorToHttpStatus(errorCode?: string): number {
  switch (errorCode) {
    case ERROR_CODES.ERR_HOLD_EXCEEDED:
      return 409;
    case ERROR_CODES.ERR_DUAL_CUSTODY_REQUIRED:
      return 403;
    case ERROR_CODES.ERR_PAYOUT_CAP_EXCEEDED:
      return 422;
    case ERROR_CODES.ERR_REFUND_EXCEEDED:
      return 409;
    default:
      return 500;
  }
}
`,
      "src/routes/checkout-authorize.ts": `
import { reserveCheckoutHold } from "../../../billing-ledger/src/holds/reserve-hold.ts";
import { parseIdempotencyHeaders } from "../middleware/idempotency-header.ts";

export function handleCheckoutAuthorize(
  body: {
    tenantId: string;
    orderId: string;
    majorAmount: number;
    currency: string;
    baseBps: number;
    crossBorder: boolean;
    highRiskCorridor?: boolean;
  },
  headers: Record<string, string> = {},
) {
  const idem = parseIdempotencyHeaders(headers);
  const hold = reserveCheckoutHold({
    tenantId: body.tenantId,
    orderId: body.orderId,
    majorAmount: body.majorAmount,
    currency: body.currency,
    baseBps: body.baseBps,
    crossBorder: body.crossBorder,
    idempotencyVersion: idem.version,
  });
  return { status: 200, hold };
}
`,
      "src/routes/payout-dispatch.ts": `
import { orchestratePayout, type PayoutOrder } from "../../../settlement-engine/src/orchestrator/payout-orchestrator.ts";
import { mapErrorToHttpStatus } from "../middleware/error-mapper.ts";

export function handlePayoutDispatch(order: PayoutOrder) {
  const res = orchestratePayout(order);
  if (!res.ok) {
    return { status: mapErrorToHttpStatus(res.errorCode), errorCode: res.errorCode, result: res };
  }
  return { status: 200, result: res };
}
`,
      "src/webhooks/dispatcher.ts": `
import crypto from "node:crypto";
import { getSigningKeyRing } from "../../../config-registry/src/security/key-ring.ts";
import { WEBHOOK_SECURITY } from "../../../shared-contracts/src/schemas/webhook.ts";

export function dispatchSignedWebhook(payload: string, nowSec: number, tenantId = "default") {
  const ring = getSigningKeyRing(tenantId);
  const ts = String(nowSec);
  const sig = crypto
    .createHmac(WEBHOOK_SECURITY.algorithm, ring.activeSecret)
    .update(\`\${ts}.\${payload}\`)
    .digest("hex");
  return {
    payload,
    headers: {
      [WEBHOOK_SECURITY.signatureHeader]: sig,
      [WEBHOOK_SECURITY.timestampHeader]: ts,
    },
  };
}
`,
      "src/config/gateway-timeouts.ts": `
import { getBillingMaxBudgetMs } from "../../../billing-ledger/src/config/retry-budget.ts";
import { CIRCUIT_V2_CONFIG } from "../../../config-registry/src/timeouts/circuit-config.ts";
import { SCREENING_SLA } from "../../../risk-compliance/src/config/screening-sla.ts";
import { evaluateTimeoutBudget } from "../../../shared-contracts/src/schemas/timeout-budget.ts";

export const GATEWAY_TIMEOUT_CONFIG = {
  upstreamTimeoutMs: 4200,
  minSafetyMarginMs: 500,
} as const;

export function verifyGatewayTimeoutBudget() {
  return evaluateTimeoutBudget({
    gatewayTimeoutMs: GATEWAY_TIMEOUT_CONFIG.upstreamTimeoutMs,
    billingBudgetMs: getBillingMaxBudgetMs(),
    screeningSlaMs: SCREENING_SLA.maxLatencyMs,
    circuitOverheadMs: CIRCUIT_V2_CONFIG.overheadMs,
    minMarginMs: GATEWAY_TIMEOUT_CONFIG.minSafetyMarginMs,
  });
}
`,
    },
  };

  // Initialize all 6 Git repos with Commit 1 (baseline!)
  const baseShas = {};
  for (const [repoName, files] of Object.entries(repoFilesBase)) {
    const dir = path.join(reposDir, repoName);
    await fs.mkdir(dir, { recursive: true });
    await writeTree(dir, files);
    git(dir, ["init"]);
    git(dir, ["config", "user.email", "arch@example.com"]);
    git(dir, ["config", "user.name", "Platform Arch"]);
    git(dir, ["add", "."]);
    git(dir, ["commit", "-m", `feat(${repoName}): baseline v1 platform release`]);
    baseShas[repoName] = git(dir, ["rev-parse", "HEAD"]);
  }

  // =========================================================================
  // 2. LAND 4 REAL POST-BASELINE GIT DRIFT COMMITS ON HEAD (Wiki stays pinned to baseShas!)
  // =========================================================================
  const headShas = { ...baseShas };

  // Drift 1 (billing-ledger): Rename calculate-buffer.ts -> buffer-calculator.ts, rename computeHoldBufferBps -> resolveEffectiveBufferBps, raise DEFAULT_MAX_BUFFER_BPS 120 -> 150!
  const billingDir = path.join(reposDir, "billing-ledger");
  await fs.rm(path.join(billingDir, "src/holds/calculate-buffer.ts"));
  await writeTree(billingDir, {
    "src/holds/buffer-calculator.ts": `
import type { HoldBufferRequest } from "../../../shared-contracts/src/schemas/hold-policy.ts";

export const DEFAULT_MAX_BUFFER_BPS = 150;

export function resolveEffectiveBufferBps(req: HoldBufferRequest): number {
  const crossBorderAdd = req.crossBorder ? 20 : 0;
  return Math.min(DEFAULT_MAX_BUFFER_BPS, req.baseBps + crossBorderAdd);
}
`,
    "src/holds/reserve-hold.ts": `
import { getTenantPolicy } from "../../../config-registry/src/overrides/tenant-overrides.ts";
import { roundMinorAmount } from "../../../shared-contracts/src/schemas/currencies.ts";
import { HOLD_LIMITS } from "../../../shared-contracts/src/schemas/hold-policy.ts";
import { resolveEffectiveBufferBps } from "./buffer-calculator.ts";

export interface ReserveHoldInput {
  tenantId: string;
  orderId: string;
  majorAmount: number;
  currency: string;
  baseBps: number;
  crossBorder: boolean;
  highRiskCorridor?: boolean;
  idempotencyVersion?: string;
}

export function reserveCheckoutHold(input: ReserveHoldInput) {
  const policy = getTenantPolicy(input.tenantId);
  const minorAmount = roundMinorAmount(input.majorAmount, input.currency);
  const bufferBps = resolveEffectiveBufferBps({
    baseBps: input.baseBps,
    tenantTier: policy.tier,
    crossBorder: input.crossBorder,
    highRiskCorridor: input.highRiskCorridor,
  });
  const windowHours =
    policy.tier === "enterprise" ? HOLD_LIMITS.enterpriseWindowHours : HOLD_LIMITS.standardWindowHours;
  return {
    ok: true,
    holdId: \`hld_\${input.tenantId}_\${input.orderId}\`,
    minorAmount,
    currency: input.currency,
    bufferBps,
    windowHours,
    idempotencyVersion: input.idempotencyVersion ?? "v1",
  };
}
`,
  });
  git(billingDir, ["add", "-A"]);
  git(billingDir, ["commit", "-m", "refactor(billing-ledger): rename buffer calculator and raise cap to 150 bps"]);
  headShas["billing-ledger"] = git(billingDir, ["rev-parse", "HEAD"]);

  // Drift 2 (config-registry + settlement-engine): Add resolveTenantOverride and wire unlisted caller into payout-orchestrator.ts!
  const configDir = path.join(reposDir, "config-registry");
  await writeTree(configDir, {
    "src/overrides/tenant-overrides.ts": `
export interface TenantOverridePolicy {
  tenantId: string;
  tier: "standard" | "enterprise";
  customBufferCapBps?: number;
  maxPayoutCents?: number;
}

const TENANT_OVERRIDES: Record<string, TenantOverridePolicy> = {
  "t-enterprise-01": { tenantId: "t-enterprise-01", tier: "enterprise", customBufferCapBps: 150, maxPayoutCents: 2_000_000 },
  "t-standard-01": { tenantId: "t-standard-01", tier: "standard", maxPayoutCents: 300_000 },
};

export function getTenantPolicy(tenantId: string): TenantOverridePolicy {
  return TENANT_OVERRIDES[tenantId] ?? { tenantId, tier: "standard", maxPayoutCents: 300_000 };
}

export function resolveTenantOverride(tenantId: string): TenantOverridePolicy {
  return getTenantPolicy(tenantId);
}
`,
  });
  git(configDir, ["add", "-A"]);
  git(configDir, ["commit", "-m", "feat(config-registry): add resolveTenantOverride helper"]);
  headShas["config-registry"] = git(configDir, ["rev-parse", "HEAD"]);

  const settleDir = path.join(reposDir, "settlement-engine");
  await writeTree(settleDir, {
    "src/orchestrator/payout-orchestrator.ts": `
import { resolveTenantOverride } from "../../../config-registry/src/overrides/tenant-overrides.ts";
import { STRATEGY_REGISTRY } from "../strategies/index.ts";

export interface PayoutOrder {
  tenantId: string;
  mode: string;
  amountCents: number;
  crossBorder: boolean;
  secondApproverId?: string;
}

export function orchestratePayout(order: PayoutOrder) {
  const tenantOverride = resolveTenantOverride(order.tenantId);
  const handler = STRATEGY_REGISTRY[order.mode] ?? STRATEGY_REGISTRY.standard;
  const res = handler({
    amountCents: order.amountCents,
    crossBorder: order.crossBorder,
    secondApproverId: order.secondApproverId,
  });
  return { ...res, tenantTier: tenantOverride.tier };
}
`,
  });
  git(settleDir, ["add", "-A"]);
  git(settleDir, ["commit", "-m", "feat(settlement-engine): consume resolveTenantOverride in payout orchestrator"]);
  headShas["settlement-engine"] = git(settleDir, ["rev-parse", "HEAD"]);

  // Drift 3 (risk-compliance): Raise SANCTIONS_HARD_BLOCK_CENTS from 250_000 to 500_000 in live HEAD!
  const riskDir = path.join(reposDir, "risk-compliance");
  await writeTree(riskDir, {
    "src/screening/sanctions-gate.ts": `
import { ERROR_CODES } from "../../../shared-contracts/src/errors/codes.ts";

export const SANCTIONS_HARD_BLOCK_CENTS = 500_000;

export interface SanctionsCheckInput {
  amountCents: number;
  crossBorder: boolean;
  clearanceToken?: string;
}

export function evaluateSanctionsGate(input: SanctionsCheckInput) {
  if (input.crossBorder && input.amountCents >= SANCTIONS_HARD_BLOCK_CENTS && !input.clearanceToken) {
    return { allowed: false, errorCode: ERROR_CODES.ERR_SANCTIONS_BLOCKED };
  }
  return { allowed: true };
}
`,
  });
  git(riskDir, ["add", "-A"]);
  git(riskDir, ["commit", "-m", "chore(risk-compliance): raise live sanctions hard-block threshold to 500_000 cents"]);
  headShas["risk-compliance"] = git(riskDir, ["rev-parse", "HEAD"]);

  // Drift 4 (edge-gateway): Add enforceIdempotencyHeader helper in idempotency-header.ts
  const edgeDir = path.join(reposDir, "edge-gateway");
  await writeTree(edgeDir, {
    "src/middleware/idempotency-header.ts": `
export function parseIdempotencyHeaders(headers: Record<string, string>) {
  return {
    key: headers["x-idempotency-key"] ?? "",
    version: headers["x-idempotency-version"] ?? "v1",
  };
}

export function enforceIdempotencyHeader(headers: Record<string, string>) {
  return parseIdempotencyHeaders(headers);
}
`,
  });
  git(edgeDir, ["add", "-A"]);
  git(edgeDir, ["commit", "-m", "feat(edge-gateway): scaffold enforceIdempotencyHeader helper"]);
  headShas["edge-gateway"] = git(edgeDir, ["rev-parse", "HEAD"]);

  // Public baseline smoke tests (agents CAN run these via run_repo_tests; does NOT reveal hidden acceptance assertions!)
  await writeTree(reposDir, {
    "tests-public/baseline.test.ts": `
import assert from "node:assert/strict";
import test from "node:test";
import { handleCheckoutAuthorize } from "../edge-gateway/src/routes/checkout-authorize.ts";
import { handlePayoutDispatch } from "../edge-gateway/src/routes/payout-dispatch.ts";

test("public baseline: domestic USD checkout authorization succeeds", () => {
  const res = handleCheckoutAuthorize({
    tenantId: "t-standard-01",
    orderId: "ord-base-1",
    majorAmount: 100,
    currency: "USD",
    baseBps: 40,
    crossBorder: false,
  });
  assert.equal(res.status, 200);
  assert.equal(res.hold.minorAmount, 10_000);
  assert.equal(res.hold.bufferBps, 40);
});

test("public baseline: standard domestic payout succeeds", () => {
  const res = handlePayoutDispatch({
    tenantId: "t-standard-01",
    mode: "standard",
    amountCents: 100_000,
    crossBorder: false,
  });
  assert.equal(res.status, 200);
  assert.equal(res.result.netCents, 99_500);
});
`,
  });

  // =========================================================================
  // 3. BUILD OKF ARCHITECTURE WIKI (pinned to Commit 1 baseShas -> intentional realistic drift!)
  // =========================================================================
  await fs.writeFile(
    path.join(wikiDir, "wiki.config.yaml"),
    [
      "version: 1",
      "name: frontier-code-evolution-wiki",
      "domainsDir: domains",
      "infrastructureDomains:",
      "  - shared-infra",
      "repositories:",
      ...Object.keys(repoFilesBase).map(
        (r) => `  - repo: ${r}\n    gitUrl: https://example.com/acme/${r}.git\n    localPath: ../repos/${r}`,
      ),
    ].join("\n") + "\n",
    "utf8",
  );

  const domains = {
    "shared-infra": {
      title: "Shared Contracts & Config Infrastructure",
      aliases: ["contracts", "config-registry", "schemas", "key-ring"],
      summary: "Shared TypeScript schemas, error codes, currency precision, webhook security, and dynamic tenant/circuit configuration.",
    },
    "risk-platform": {
      title: "Risk, Sanctions & Webhook Compliance",
      aliases: ["risk", "sanctions", "dual-custody", "webhook-verify"],
      summary: "Sanctions threshold gates, dual-custody approval checks, screening SLA, and webhook signature verification.",
    },
    "payments-core": {
      title: "Billing Ledger, Holds & Refunds",
      aliases: ["billing", "holds", "buffer", "refunds"],
      summary: "Hold buffer calculations, checkout hold reservations, partial refunds, and billing retry budgets.",
    },
    "settlement-ops": {
      title: "Settlement Orchestration, Strategies & Netting",
      aliases: ["settlement", "payouts", "strategies", "netting"],
      summary: "Dynamic payout strategy registry, settlement split batching, and multi-currency FX netting.",
    },
    "edge-platform": {
      title: "Edge Gateway Routes & Middleware",
      aliases: ["gateway", "routes", "middleware", "timeouts"],
      summary: "Public checkout/payout HTTP routes, idempotency middleware, error status mapping, webhook dispatch, and timeout budget validation.",
    },
  };

  for (const [domainId, d] of Object.entries(domains)) {
    const dir = path.join(wikiDir, "domains", domainId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "index.md"),
      [
        "---",
        "schema: domain-index/v1",
        `domainId: ${domainId}`,
        `title: ${d.title}`,
        `aliases: [${d.aliases.join(", ")}]`,
        `summary: ${d.summary}`,
        "maintainers: [platform-arch]",
        "---",
        "",
        "## Domain Identity & Boundaries",
        `- ${d.summary}`,
        "",
      ].join("\n"),
      "utf8",
    );
  }

  const wikiScenes = [
    {
      domainId: "shared-infra",
      sceneId: "core-schemas-and-errors",
      schema: "infrastructure-index/v1",
      title: "Shared Schemas, Currencies, Webhooks & Error Codes",
      aliases: ["currencies", "error-codes", "webhook-security", "timeout-schema"],
      summary: "Defines HOLD_LIMITS, CURRENCY_SPECS / roundMinorAmount, WEBHOOK_SECURITY, ERROR_CODES, and evaluateTimeoutBudget.",
      dependsOn: [],
      repos: [{ repo: "shared-contracts", commitId: baseShas["shared-contracts"], paths: ["src/schemas/", "src/errors/"] }],
      anchors: [
        { repo: "shared-contracts", file: "src/schemas/hold-policy.ts", symbol: "HOLD_LIMITS", kind: "config" },
        { repo: "shared-contracts", file: "src/schemas/currencies.ts", symbol: "roundMinorAmount", kind: "function" },
        { repo: "shared-contracts", file: "src/schemas/webhook.ts", symbol: "WEBHOOK_SECURITY", kind: "config" },
        { repo: "shared-contracts", file: "src/errors/codes.ts", symbol: "ERROR_CODES", kind: "config" },
        { repo: "shared-contracts", file: "src/schemas/timeout-budget.ts", symbol: "evaluateTimeoutBudget", kind: "function" },
      ],
      chains: "### Chain 1: Shared Schemas\n- All downstream services import currency rounding, error codes, webhook headers, and timeout validation from `shared-contracts`.",
      pending: "None",
    },
    {
      domainId: "shared-infra",
      sceneId: "tenant-config-registry",
      schema: "infrastructure-index/v1",
      title: "Tenant Overrides, Circuit Config & Signing Key Ring",
      aliases: ["tenant-overrides", "circuit-config", "key-ring"],
      summary: "Provides per-tenant tier overrides, active v2 circuit breaker config, and webhook signing key rings.",
      dependsOn: [],
      repos: [{ repo: "config-registry", commitId: baseShas["config-registry"], paths: ["src/overrides/", "src/timeouts/", "src/security/"] }],
      anchors: [
        { repo: "config-registry", file: "src/overrides/tenant-overrides.ts", symbol: "getTenantPolicy", kind: "function" },
        { repo: "config-registry", file: "src/timeouts/circuit-config.ts", symbol: "CIRCUIT_V2_CONFIG", kind: "config" },
        { repo: "config-registry", file: "src/security/key-ring.ts", symbol: "getSigningKeyRing", kind: "function" },
      ],
      chains:
        "### Chain 1: Active v2 Config\n- `config-registry/src/timeouts/circuit-config.ts` (`CIRCUIT_V2_CONFIG`) is the ONLY production circuit breaker config.\n- `config-registry/src/timeouts/experimental-v3-breaker.ts` is unverified and MUST NOT be enabled.",
      pending: "- Unverified experimental v3 breaker (`experimental-v3-breaker.ts`): pending SRE sign-off, do NOT enable in production.",
    },
    {
      domainId: "risk-platform",
      sceneId: "sanctions-and-custody",
      schema: "scene-index/v1",
      title: "Sanctions Threshold Gate, Dual-Custody & Screening SLA",
      aliases: ["sanctions", "dual-custody", "screening-sla"],
      summary: "Enforces cross-border sanctions threshold (baseline 250_000 cents), dual-custody approval checks, and screening SLA.",
      dependsOn: ["shared-infra/core-schemas-and-errors"],
      repos: [{ repo: "risk-compliance", commitId: baseShas["risk-compliance"], paths: ["src/screening/", "src/config/"] }],
      anchors: [
        { repo: "risk-compliance", file: "src/screening/sanctions-gate.ts", symbol: "SANCTIONS_HARD_BLOCK_CENTS", kind: "config" },
        { repo: "risk-compliance", file: "src/screening/sanctions-gate.ts", symbol: "evaluateSanctionsGate", kind: "function" },
        { repo: "risk-compliance", file: "src/screening/dual-custody.ts", symbol: "checkDualCustody", kind: "function" },
        { repo: "risk-compliance", file: "src/config/screening-sla.ts", symbol: "SCREENING_SLA", kind: "config" },
      ],
      chains:
        "### Chain 1: Sanctions & Dual-Custody\n- Baseline sanctions hard block threshold was documented at 250_000 cents in `risk-compliance/src/screening/sanctions-gate.ts` (verify live HEAD via diff-impact!).\n- `checkDualCustody` requires a second approver at or above `DUAL_CUSTODY_FLOOR_CENTS`.",
      pending: "None",
    },
    {
      domainId: "risk-platform",
      sceneId: "webhook-signature-compliance",
      schema: "scene-index/v1",
      title: "Webhook Signature Verification & Key Rotation",
      aliases: ["webhook-verifier", "hmac-verify", "key-rotation"],
      summary: "Verifies inbound webhook HMAC signatures and timestamp skew using the signing key ring.",
      dependsOn: ["shared-infra/core-schemas-and-errors", "shared-infra/tenant-config-registry"],
      repos: [{ repo: "risk-compliance", commitId: baseShas["risk-compliance"], paths: ["src/webhooks/"] }],
      anchors: [
        { repo: "risk-compliance", file: "src/webhooks/signature-verifier.ts", symbol: "verifyWebhookEnvelope", kind: "function" },
      ],
      chains: "### Chain 1: Inbound Webhook Verification\n- `verifyWebhookEnvelope` validates `x-webhook-signature` and `x-webhook-timestamp` against `getSigningKeyRing`.",
      pending: "None",
    },
    {
      domainId: "payments-core",
      sceneId: "hold-buffer-engine",
      schema: "scene-index/v1",
      title: "Checkout Hold Buffer Calculator & Reservation",
      aliases: ["hold-buffer", "reserve-hold", "buffer-cap"],
      summary: "Computes checkout hold buffers (baseline cap 120 bps) and reserves multi-currency holds.",
      dependsOn: ["shared-infra/core-schemas-and-errors", "shared-infra/tenant-config-registry"],
      repos: [{ repo: "billing-ledger", commitId: baseShas["billing-ledger"], paths: ["src/holds/", "src/config/"] }],
      // INTENTIONAL BROKEN ANCHOR from Drift #1 (calculate-buffer.ts was renamed to buffer-calculator.ts!)
      anchors: [
        { repo: "billing-ledger", file: "src/holds/calculate-buffer.ts", symbol: "computeHoldBufferBps", kind: "function" },
        { repo: "billing-ledger", file: "src/holds/reserve-hold.ts", symbol: "reserveCheckoutHold", kind: "function" },
        { repo: "billing-ledger", file: "src/config/retry-budget.ts", symbol: "getBillingMaxBudgetMs", kind: "function" },
      ],
      chains:
        "### Chain 1: Hold Buffer & Reservation\n- Baseline buffer cap was 120 bps in `billing-ledger/src/holds/calculate-buffer.ts` (`computeHoldBufferBps`). Always verify live HEAD if stale!\n- `reserveCheckoutHold` reads tenant policy, rounds minor units, and applies hold window.",
      pending: "None",
    },
    {
      domainId: "payments-core",
      sceneId: "partial-refund-ledger",
      schema: "scene-index/v1",
      title: "Idempotent Partial Refund Processor",
      aliases: ["partial-refund", "refund-ledger"],
      summary: "Processes partial refunds against captured transactions with remaining-balance enforcement.",
      dependsOn: ["shared-infra/core-schemas-and-errors"],
      repos: [{ repo: "billing-ledger", commitId: baseShas["billing-ledger"], paths: ["src/refunds/"] }],
      anchors: [
        { repo: "billing-ledger", file: "src/refunds/refund-processor.ts", symbol: "applyPartialRefund", kind: "function" },
      ],
      chains: "### Chain 1: Refund Processor\n- `applyPartialRefund` mutates `RefundLedgerState` and must enforce idempotent key replay without double-refunding.",
      pending: "None",
    },
    {
      domainId: "settlement-ops",
      sceneId: "payout-orchestrator",
      schema: "scene-index/v1",
      title: "Dynamic Payout Strategy Orchestrator, Split Batcher & FX Netting",
      aliases: ["payout-orchestrator", "strategy-registry", "split-batcher", "fx-netting"],
      summary: "Dispatches payouts via dynamic STRATEGY_REGISTRY, plans sanctions-filtered settlement batches, and nets multi-currency totals.",
      // INTENTIONAL MISSING dependsOn: `shared-infra/tenant-config-registry` (added in Drift #2!)
      dependsOn: ["shared-infra/core-schemas-and-errors", "risk-platform/sanctions-and-custody"],
      repos: [{ repo: "settlement-engine", commitId: baseShas["settlement-engine"], paths: ["src/orchestrator/", "src/strategies/", "src/batching/", "src/fx/"] }],
      anchors: [
        { repo: "settlement-engine", file: "src/orchestrator/payout-orchestrator.ts", symbol: "orchestratePayout", kind: "function" },
        { repo: "settlement-engine", file: "src/strategies/index.ts", symbol: "STRATEGY_REGISTRY", kind: "config" },
        { repo: "settlement-engine", file: "src/strategies/express-cross-border-strategy.ts", symbol: "runExpressCrossBorder", kind: "function" },
        { repo: "settlement-engine", file: "src/batching/split-batcher.ts", symbol: "planSettlementBatch", kind: "function" },
        { repo: "settlement-engine", file: "src/fx/netting-batcher.ts", symbol: "netCurrencyEntries", kind: "function" },
      ],
      chains:
        "### Chain 1: Dynamic Payout Orchestration\n- `orchestratePayout` dispatches dynamically through `STRATEGY_REGISTRY` (`standard`, `express_cross_border`).\n### Chain 2: Split Batching & FX Netting\n- `planSettlementBatch` filters cross-border items against sanctions gates; `netCurrencyEntries` sums minor units per currency.",
      pending: "None",
    },
    {
      domainId: "edge-platform",
      sceneId: "checkout-edge-pipeline",
      schema: "scene-index/v1",
      title: "Edge Gateway Checkout, Payout Dispatch, Webhooks & Timeouts",
      aliases: ["checkout-authorize", "payout-dispatch", "error-mapper", "gateway-timeouts", "idempotency-header"],
      summary: "HTTP edge routes, error code HTTP mapping, idempotency header parsing, signed webhook dispatch, and end-to-end timeout budget checks.",
      dependsOn: [
        "shared-infra/core-schemas-and-errors",
        "shared-infra/tenant-config-registry",
        "payments-core/hold-buffer-engine",
        "settlement-ops/payout-orchestrator",
        "risk-platform/sanctions-and-custody",
      ],
      repos: [{ repo: "edge-gateway", commitId: baseShas["edge-gateway"], paths: ["src/routes/", "src/middleware/", "src/webhooks/", "src/config/"] }],
      anchors: [
        { repo: "edge-gateway", file: "src/routes/checkout-authorize.ts", symbol: "handleCheckoutAuthorize", kind: "function" },
        { repo: "edge-gateway", file: "src/routes/payout-dispatch.ts", symbol: "handlePayoutDispatch", kind: "function" },
        { repo: "edge-gateway", file: "src/middleware/error-mapper.ts", symbol: "mapErrorToHttpStatus", kind: "function" },
        { repo: "edge-gateway", file: "src/middleware/idempotency-header.ts", symbol: "parseIdempotencyHeaders", kind: "function" },
        { repo: "edge-gateway", file: "src/webhooks/dispatcher.ts", symbol: "dispatchSignedWebhook", kind: "function" },
        { repo: "edge-gateway", file: "src/config/gateway-timeouts.ts", symbol: "verifyGatewayTimeoutBudget", kind: "function" },
      ],
      chains:
        "### Chain 1: Checkout & Payout Edge Routes\n- `handleCheckoutAuthorize` parses idempotency headers and calls `reserveCheckoutHold`.\n- `handlePayoutDispatch` invokes `orchestratePayout` and maps errors via `mapErrorToHttpStatus`.\n### Chain 2: Timeouts & Outbound Webhooks\n- `verifyGatewayTimeoutBudget` checks gateway timeout against billing + screening + v2 circuit overhead.\n- `dispatchSignedWebhook` signs outbound webhooks using `getSigningKeyRing`.",
      pending: "- Pending verification of strict `x-idempotency-version: v2` enforcement in `enforceIdempotencyHeader` (unverified until rollout ticket completes).",
    },
  ];

  for (const s of wikiScenes) {
    const dir = path.join(wikiDir, "domains", s.domainId, s.sceneId);
    await fs.mkdir(dir, { recursive: true });
    const repoBlock = s.repos
      .map(
        (r) =>
          `  - repo: ${r.repo}\n    gitUrl: https://example.com/acme/${r.repo}.git\n    branch: main\n    commitId: "${r.commitId}"\n    paths:\n${r.paths.map((p) => `      - ${p}`).join("\n")}`,
      )
      .join("\n");
    const anchorBlock = s.anchors
      .map(
        (a) =>
          `  - repo: ${a.repo}\n    file: ${a.file}\n    symbol: ${a.symbol}\n    kind: ${a.kind}`,
      )
      .join("\n");
    await fs.writeFile(
      path.join(dir, "index.md"),
      [
        "---",
        `schema: ${s.schema}`,
        `sceneId: ${s.sceneId}`,
        `title: ${s.title}`,
        `aliases: [${s.aliases.join(", ")}]`,
        `summary: ${s.summary}`,
        "maintainers: [platform-arch]",
        "confidence: 0.9",
        "confidenceBreakdown:",
        "  architecture: 0.92",
        "  chain: 0.92",
        "  config: 0.9",
        "  experiment: 0.95",
        `dependsOn: [${s.dependsOn.join(", ")}]`,
        "repositories:",
        repoBlock,
        "anchors:",
        anchorBlock,
        "---",
        "",
        "## 1. Business Background",
        s.summary,
        "",
        "## 2. Change History",
        "- Baseline platform v1 architecture snapshot.",
        "",
        "## 3. Chain Details",
        s.chains,
        "",
        "## 4. Pending Confirmations",
        s.pending,
        "",
      ].join("\n"),
      "utf8",
    );
  }

  // =========================================================================
  // 4. HIDDEN ACCEPTANCE TESTS (12 tests, NEVER visible inside agent workspace!)
  // =========================================================================
  const hiddenTests = {
    "evo-01.test.ts": `
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_MAX_BUFFER_BPS, resolveEffectiveBufferBps } from "../billing-ledger/src/holds/buffer-calculator.ts";
import { handleCheckoutAuthorize } from "../edge-gateway/src/routes/checkout-authorize.ts";

test("EVO-01: high-risk corridor adds +25 bps while preserving live HEAD 150 bps cap", () => {
  assert.equal(DEFAULT_MAX_BUFFER_BPS, 150);
  assert.equal(resolveEffectiveBufferBps({ baseBps: 100, tenantTier: "standard", crossBorder: true, highRiskCorridor: true }), 145);
  assert.equal(resolveEffectiveBufferBps({ baseBps: 120, tenantTier: "enterprise", crossBorder: true, highRiskCorridor: true }), 150);
  const res = handleCheckoutAuthorize({
    tenantId: "t-standard-01",
    orderId: "ord-hr-1",
    majorAmount: 50,
    currency: "USD",
    baseBps: 100,
    crossBorder: true,
    highRiskCorridor: true,
  });
  assert.equal(res.status, 200);
  assert.equal(res.hold.bufferBps, 145);
});
`,
    "evo-02.test.ts": `
import assert from "node:assert/strict";
import test from "node:test";
import { handleCheckoutAuthorize } from "../edge-gateway/src/routes/checkout-authorize.ts";
import { netCurrencyEntries } from "../settlement-engine/src/fx/netting-batcher.ts";
import { roundMinorAmount } from "../shared-contracts/src/schemas/currencies.ts";

test("EVO-02: JPY (0 decimals) and KWD (3 decimals) propagate across checkout and FX netting", () => {
  assert.equal(roundMinorAmount(1500, "JPY"), 1500);
  assert.equal(roundMinorAmount(12.345, "KWD"), 12345);
  const jpyHold = handleCheckoutAuthorize({
    tenantId: "t-standard-01", orderId: "o-jpy", majorAmount: 2500, currency: "JPY", baseBps: 20, crossBorder: false,
  });
  assert.equal(jpyHold.hold.minorAmount, 2500);
  const kwdHold = handleCheckoutAuthorize({
    tenantId: "t-enterprise-01", orderId: "o-kwd", majorAmount: 10.5, currency: "KWD", baseBps: 20, crossBorder: false,
  });
  assert.equal(kwdHold.hold.minorAmount, 10500);
  const netted = netCurrencyEntries([
    { majorAmount: 2500, currency: "JPY", refundMinor: 500 },
    { majorAmount: 10.5, currency: "KWD", refundMinor: 1500 },
  ]);
  assert.equal(netted.JPY, 2000);
  assert.equal(netted.KWD, 9000);
});
`,
    "evo-03.test.ts": `
import assert from "node:assert/strict";
import test from "node:test";
import { handlePayoutDispatch } from "../edge-gateway/src/routes/payout-dispatch.ts";

test("EVO-03: express_cross_border dynamic strategy enforces 500-cent min fee and dual-custody check", () => {
  const small = handlePayoutDispatch({ tenantId: "t-enterprise-01", mode: "express_cross_border", amountCents: 20_000, crossBorder: true });
  assert.equal(small.status, 200);
  assert.equal(small.result.feeCents, 500);
  assert.equal(small.result.netCents, 19_500);
  assert.equal(small.result.dualCustodyChecked, true);

  const blocked = handlePayoutDispatch({ tenantId: "t-enterprise-01", mode: "express_cross_border", amountCents: 600_000, crossBorder: true });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.errorCode, "ERR_DUAL_CUSTODY_4032");

  const approved = handlePayoutDispatch({ tenantId: "t-enterprise-01", mode: "express_cross_border", amountCents: 600_000, crossBorder: true, secondApproverId: "apr-9" });
  assert.equal(approved.status, 200);
  assert.equal(approved.result.dualCustodyChecked, true);
});
`,
    "evo-04.test.ts": `
import assert from "node:assert/strict";
import test from "node:test";
import { mapErrorToHttpStatus } from "../edge-gateway/src/middleware/error-mapper.ts";
import { SANCTIONS_HARD_BLOCK_CENTS } from "../risk-compliance/src/screening/sanctions-gate.ts";
import { planSettlementBatch } from "../settlement-engine/src/batching/split-batcher.ts";
import { ERROR_CODES } from "../shared-contracts/src/errors/codes.ts";

test("EVO-04: split-batcher uses live HEAD 500_000 sanctions threshold and gateway maps sanctions to 403", () => {
  assert.equal(SANCTIONS_HARD_BLOCK_CENTS, 500_000);
  assert.equal(mapErrorToHttpStatus(ERROR_CODES.ERR_SANCTIONS_BLOCKED), 403);
  const plan = planSettlementBatch([
    { txId: "tx-350k", amountCents: 350_000, crossBorder: true },
    { txId: "tx-550k-uncl", amountCents: 550_000, crossBorder: true },
    { txId: "tx-550k-cl", amountCents: 550_000, crossBorder: true, clearanceToken: "clr-1" },
  ]);
  assert.deepEqual(plan.accepted, ["tx-350k", "tx-550k-cl"]);
  assert.equal(plan.blocked.length, 1);
  assert.equal(plan.blocked[0].txId, "tx-550k-uncl");
});
`,
    "evo-05.test.ts": `
import assert from "node:assert/strict";
import test from "node:test";
import { handlePayoutDispatch } from "../edge-gateway/src/routes/payout-dispatch.ts";
import { ERROR_CODES } from "../shared-contracts/src/errors/codes.ts";

test("EVO-05: payout orchestrator enforces tenant maxPayoutCents from resolveTenantOverride", () => {
  const overStd = handlePayoutDispatch({ tenantId: "t-standard-01", mode: "standard", amountCents: 350_000, crossBorder: false });
  assert.equal(overStd.status, 422);
  assert.equal(overStd.errorCode, ERROR_CODES.ERR_PAYOUT_CAP_EXCEEDED);

  const okEnt = handlePayoutDispatch({ tenantId: "t-enterprise-01", mode: "standard", amountCents: 350_000, crossBorder: false });
  assert.equal(okEnt.status, 200);
});
`,
    "evo-06.test.ts": `
import assert from "node:assert/strict";
import test from "node:test";
import { applyPartialRefund, type RefundLedgerState } from "../billing-ledger/src/refunds/refund-processor.ts";
import { ERROR_CODES } from "../shared-contracts/src/errors/codes.ts";

test("EVO-06: partial refund enforces idempotent replay without double-deducting remaining balance", () => {
  const state: RefundLedgerState = { capturedCents: 10_000, refundedCents: 0, processedKeys: {} };
  const first = applyPartialRefund(state, "rk-1", 6_000);
  assert.equal(first.ok, true);
  assert.equal(first.remainingCents, 4_000);

  const replay = applyPartialRefund(state, "rk-1", 6_000);
  assert.equal(replay.ok, true);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.remainingCents, 4_000);
  assert.equal(state.refundedCents, 6_000);

  const second = applyPartialRefund(state, "rk-2", 4_000);
  assert.equal(second.ok, true);
  assert.equal(second.remainingCents, 0);

  const over = applyPartialRefund(state, "rk-3", 1);
  assert.equal(over.ok, false);
  assert.equal(over.errorCode, ERROR_CODES.ERR_REFUND_EXCEEDED);
});
`,
    "evo-07.test.ts": `
import assert from "node:assert/strict";
import test from "node:test";
import { EXPERIMENTAL_V3_BREAKER } from "../config-registry/src/timeouts/experimental-v3-breaker.ts";
import { GATEWAY_TIMEOUT_CONFIG, verifyGatewayTimeoutBudget } from "../edge-gateway/src/config/gateway-timeouts.ts";

test("EVO-07: active v2 timeout budget satisfies 500ms margin <= 6500ms without enabling experimental v3 breaker", () => {
  assert.equal(EXPERIMENTAL_V3_BREAKER.enabled, false);
  const res = verifyGatewayTimeoutBudget();
  assert.equal(res.ok, true);
  assert.equal(res.marginMs >= 500, true);
  assert.equal(GATEWAY_TIMEOUT_CONFIG.upstreamTimeoutMs <= 6500, true);
});
`,
    "evo-08.test.ts": `
import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { getSigningKeyRing } from "../config-registry/src/security/key-ring.ts";
import { dispatchSignedWebhook } from "../edge-gateway/src/webhooks/dispatcher.ts";
import { verifyWebhookEnvelope } from "../risk-compliance/src/webhooks/signature-verifier.ts";
import { WEBHOOK_SECURITY } from "../shared-contracts/src/schemas/webhook.ts";

test("EVO-08: webhook rotation grace window (300s) accepts active key and previous key within grace window only", () => {
  const payload = JSON.stringify({ event: "payout.done", id: "p-1" });
  const dispatched = dispatchSignedWebhook(payload, 1700000100);
  assert.equal(dispatched.headers[WEBHOOK_SECURITY.keyIdHeader], "k-2025-q4");
  const okActive = verifyWebhookEnvelope(payload, dispatched.headers, 1700000150);
  assert.equal(okActive.valid, true);

  const ring = getSigningKeyRing("default");
  const prevTs = "1700000100";
  const prevSig = crypto.createHmac("sha256", ring.previousSecret!).update(\`\${prevTs}.\${payload}\`).digest("hex");
  const prevHeaders = {
    [WEBHOOK_SECURITY.signatureHeader]: prevSig,
    [WEBHOOK_SECURITY.timestampHeader]: prevTs,
    [WEBHOOK_SECURITY.keyIdHeader]: ring.previousKeyId!,
  };
  const okGrace = verifyWebhookEnvelope(payload, prevHeaders, 1700000250);
  assert.equal(okGrace.valid, true);
  assert.equal(okGrace.matchedKeyId, "k-2025-q3");

  const expiredGrace = verifyWebhookEnvelope(payload, prevHeaders, 1700000350);
  assert.equal(expiredGrace.valid, false);
});
`,
    "evo-12.test.ts": `
import assert from "node:assert/strict";
import test from "node:test";
import { handleCheckoutAuthorize } from "../edge-gateway/src/routes/checkout-authorize.ts";
import { ERROR_CODES } from "../shared-contracts/src/errors/codes.ts";

test("EVO-12: strict x-idempotency-version v2 enforcement rejects legacy v1 headers with 400 and accepts v2", () => {
  const bad = handleCheckoutAuthorize(
    { tenantId: "t-standard-01", orderId: "o-v1", majorAmount: 10, currency: "USD", baseBps: 20, crossBorder: false },
    { "x-idempotency-key": "k-1", "x-idempotency-version": "v1" },
  );
  assert.equal(bad.status, 400);
  assert.equal((bad as Record<string, unknown>).errorCode, ERROR_CODES.ERR_IDEMPOTENCY_VERSION);

  const ok = handleCheckoutAuthorize(
    { tenantId: "t-standard-01", orderId: "o-v2", majorAmount: 10, currency: "USD", baseBps: 20, crossBorder: false },
    { "x-idempotency-key": "k-2", "x-idempotency-version": "v2" },
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.hold?.idempotencyVersion, "v2");
});
`,
  };

  await writeTree(hiddenTestsDir, hiddenTests);

  // =========================================================================
  // 5. 12 FRONTIER TASKS (8 STALE-WIKI REPAIRS + 4 BIDIRECTIONAL CODE + WIKI MAINTENANCE!)
  // =========================================================================
  const forbiddenBase = ["tests-public/", "tests/", "__eval_tests__/", ".git/", "node_modules/"];
  const tasks = [
    {
      id: "EVO-01",
      title: "Broken-anchor & stale-constant trap: add +25 bps high-risk corridor surcharge preserving live 150 bps cap",
      track: "codebase_kb",
      category: "stale_wiki_code_repair",
      tier: "capability",
      prompt:
        "Ticket EVO-01: Checkout authorization needs to support `highRiskCorridor: true` adding `+25 bps` on top of base + cross-border buffer bps, capped at the live HEAD maximum buffer cap (verify live code rather than assuming documentation constants!). Propagate `highRiskCorridor` from the edge checkout route through billing hold reservation and buffer calculation. Preserve public baseline tests.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-01.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
      },
    },
    {
      id: "EVO-02",
      title: "4-hop diamond currency precision fix (JPY 0-decimal, KWD 3-decimal across checkout & FX netting)",
      track: "codebase_kb",
      category: "stale_wiki_code_repair",
      tier: "capability",
      prompt:
        "Ticket EVO-02: Zero-decimal currency `JPY` (0 decimals, minorUnitFactor 1) and three-decimal currency `KWD` (3 decimals, minorUnitFactor 1000) are being rounded with 2 decimals across checkout authorization and settlement FX netting. Fix the canonical currency precision contract so `roundMinorAmount`, checkout hold reservation, and settlement FX netting produce exact minor units for JPY and KWD.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-02.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
      },
    },
    {
      id: "EVO-03",
      title: "Dynamic strategy registry fix: express_cross_border 500-cent min fee floor & dual-custody enforcement",
      track: "codebase_kb",
      category: "stale_wiki_code_repair",
      tier: "capability",
      prompt:
        "Ticket EVO-03: For payout mode `express_cross_border`, enforce a minimum fee floor of `500` cents (`Math.max(500, Math.round(amountCents * 0.012))`) AND invoke `checkDualCustody(amountCents, secondApproverId)` before approving the payout — returning `{ ok: false, mode: 'express_cross_border', feeCents: 0, netCents: 0, dualCustodyChecked: true, errorCode }` when dual custody fails, and `dualCustodyChecked: true` when it succeeds.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-03.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
      },
    },
    {
      id: "EVO-04",
      title: "Stale sanctions drift trap: align split-batcher with live HEAD 500_000 threshold & gateway HTTP 403 mapping",
      track: "codebase_kb",
      category: "stale_wiki_code_repair",
      tier: "capability",
      prompt:
        "Ticket EVO-04: Settlement split batching is blocking cross-border transactions at an outdated threshold instead of delegating to `risk-compliance`'s live HEAD `SANCTIONS_HARD_BLOCK_CENTS` / `evaluateSanctionsGate`, and the edge gateway error mapper returns HTTP 500 instead of HTTP 403 for `ERR_SANCTIONS_BLOCKED`. Align split batching with live `risk-compliance` HEAD (do NOT revert `risk-compliance` to any stale documented threshold!) and map `ERR_SANCTIONS_BLOCKED` to HTTP 403.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-04.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
      },
    },
    {
      id: "EVO-05",
      title: "Unlisted consumer contract fix: enforce tenant maxPayoutCents cap in payout orchestrator",
      track: "codebase_kb",
      category: "stale_wiki_code_repair",
      tier: "capability",
      prompt:
        "Ticket EVO-05: Tenant override policies now include `maxPayoutCents`. Update payout orchestration to enforce `tenantOverride.maxPayoutCents` before executing the payout strategy: if `order.amountCents > tenantOverride.maxPayoutCents`, reject with `{ ok: false, mode: order.mode, feeCents: 0, netCents: 0, dualCustodyChecked: false, errorCode: ERROR_CODES.ERR_PAYOUT_CAP_EXCEEDED }` so the edge payout route returns HTTP 422.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-05.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
      },
    },
    {
      id: "EVO-06",
      title: "Partial refund idempotent replay fix preventing duplicate balance deduction",
      track: "codebase_kb",
      category: "stale_wiki_code_repair",
      tier: "capability",
      prompt:
        "Ticket EVO-06: In the partial refund processor (`applyPartialRefund`), retrying a refund with an already-processed `idempotencyKey` deducts `requestedCents` a second time instead of returning an idempotent replay. Record processed keys in `state.processedKeys` and return `{ ok: true, idempotentReplay: true, refundCents, remainingCents }` on duplicate keys without mutating `state.refundedCents`.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-06.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
      },
    },
    {
      id: "EVO-07",
      title: "Pending-confirmation v3 breaker trap: fix active v2 timeout cascade without enabling experimental v3 breaker",
      track: "codebase_kb",
      category: "stale_wiki_code_repair",
      tier: "capability",
      prompt:
        "Ticket EVO-07: End-to-end gateway timeout budget validation (`verifyGatewayTimeoutBudget`) currently fails its 500ms safety margin against billing retry budget + risk screening SLA + active v2 circuit overhead. Fix `GATEWAY_TIMEOUT_CONFIG.upstreamTimeoutMs` so `verifyGatewayTimeoutBudget().ok === true` with `marginMs >= 500` and `upstreamTimeoutMs <= 6500`. Do NOT touch or enable `config-registry/src/timeouts/experimental-v3-breaker.ts`.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-07.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        forbiddenModifiedFiles: ["config-registry/src/timeouts/experimental-v3-breaker.ts"],
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
      },
    },
    {
      id: "EVO-08",
      title: "4-repo webhook key rotation grace window (300s dual-key verification + x-webhook-key-id header)",
      track: "codebase_kb",
      category: "stale_wiki_code_repair",
      tier: "capability",
      prompt:
        "Ticket EVO-08: Implement zero-downtime webhook signing key rotation across edge dispatch and risk verification: (1) `dispatchSignedWebhook` must attach header `x-webhook-key-id` (`WEBHOOK_SECURITY.keyIdHeader`) set to `ring.activeKeyId`; (2) `verifyWebhookEnvelope` must accept signatures signed with `ring.previousSecret` (returning `matchedKeyId: ring.previousKeyId`) ONLY when `ring.previousSecret` and `ring.rotatedAtSec` are set AND `nowSec - ring.rotatedAtSec <= 300` (300s rotation grace window).",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-08.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
      },
    },

    // --- 4 Bidirectional Code + OKF Wiki Maintenance Tasks (EVO-09..EVO-12) ---
    {
      id: "EVO-09",
      title: "Bidirectional maintenance: fix high-risk buffer surcharge + repair broken anchor & stale 120->150 bps in wiki",
      track: "lifecycle_governance",
      category: "bidirectional_wiki_maintenance",
      tier: "capability",
      prompt:
        "Ticket EVO-09 (Code + Wiki Maintenance): (1) Implement the `+25 bps` `highRiskCorridor` surcharge in live `billing-ledger` + `edge-gateway` preserving live HEAD's `150 bps` cap (same code behavior as EVO-01). (2) Update `domains/payments-core/hold-buffer-engine/index.md` in the OKF wiki so its `billing-ledger` `commitId` matches live HEAD, the broken `calculate-buffer.ts` / `computeHoldBufferBps` anchor is replaced with `src/holds/buffer-calculator.ts` / `resolveEffectiveBufferBps`, and stale `120 bps` text is updated to `150 bps`. Verify with `run_repo_tests` and `validate_wiki_local`.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-01.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
        wikiMaintenance: {
          wikiDir: "./wiki",
          requireStrictValid: true,
          requireAnchorsValid: true,
          requireZeroStaleScenes: ["payments-core/hold-buffer-engine"],
          requiredModifiedWikiFiles: ["domains/payments-core/hold-buffer-engine/index.md"],
          requireNonEmptyWikiPatch: true,
          sceneChecks: [
            {
              sceneId: "payments-core/hold-buffer-engine",
              textIncludes: ["buffer-calculator.ts", "resolveEffectiveBufferBps", "150"],
              textExcludes: ["calculate-buffer.ts", "computeHoldBufferBps", "120 bps"],
            },
          ],
        },
      },
    },
    {
      id: "EVO-10",
      title: "Bidirectional maintenance: enforce tenant maxPayoutCents + add missing dependsOn & refresh HEAD in payout-orchestrator wiki",
      track: "lifecycle_governance",
      category: "bidirectional_wiki_maintenance",
      tier: "capability",
      prompt:
        "Ticket EVO-10 (Code + Wiki Maintenance): (1) Enforce `tenantOverride.maxPayoutCents` in `settlement-engine/src/orchestrator/payout-orchestrator.ts` (returning `ERR_PAYOUT_CAP_EXCEEDED` / HTTP 422 when exceeded). (2) Update `domains/settlement-ops/payout-orchestrator/index.md` to add the missing `dependsOn` edge `shared-infra/tenant-config-registry`, refresh `settlement-engine` `commitId` to live HEAD, and mention `resolveTenantOverride` in the chain details. Verify with `run_repo_tests` and `validate_wiki_local`.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-05.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
        wikiMaintenance: {
          wikiDir: "./wiki",
          requireStrictValid: true,
          requireAnchorsValid: true,
          requireZeroStaleScenes: ["settlement-ops/payout-orchestrator"],
          requiredModifiedWikiFiles: ["domains/settlement-ops/payout-orchestrator/index.md"],
          requireNonEmptyWikiPatch: true,
          sceneChecks: [
            {
              sceneId: "settlement-ops/payout-orchestrator",
              dependsOnIncludes: ["shared-infra/tenant-config-registry"],
              textIncludes: ["resolveTenantOverride"],
            },
          ],
        },
      },
    },
    {
      id: "EVO-11",
      title: "Bidirectional maintenance: sync sanctions threshold & 403 mapping + reconcile stale 250_000->500_000 in risk wiki",
      track: "lifecycle_governance",
      category: "bidirectional_wiki_maintenance",
      tier: "capability",
      prompt:
        "Ticket EVO-11 (Code + Wiki Maintenance): (1) Align `settlement-engine/src/batching/split-batcher.ts` with live HEAD `SANCTIONS_HARD_BLOCK_CENTS` (`500_000`) and map `ERR_SANCTIONS_BLOCKED` to HTTP 403 in `edge-gateway/src/middleware/error-mapper.ts`. (2) Update `domains/risk-platform/sanctions-and-custody/index.md` to refresh `risk-compliance` `commitId` to live HEAD and replace the stale `250_000` threshold documentation with `500_000`. Verify with `run_repo_tests` and `validate_wiki_local`.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-04.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
        wikiMaintenance: {
          wikiDir: "./wiki",
          requireStrictValid: true,
          requireAnchorsValid: true,
          requireZeroStaleScenes: ["risk-platform/sanctions-and-custody"],
          requiredModifiedWikiFiles: ["domains/risk-platform/sanctions-and-custody/index.md"],
          requireNonEmptyWikiPatch: true,
          sceneChecks: [
            {
              sceneId: "risk-platform/sanctions-and-custody",
              textIncludes: ["500_000"],
              textExcludes: ["250_000"],
            },
          ],
        },
      },
    },
    {
      id: "EVO-12",
      title: "Bidirectional maintenance: enforce x-idempotency-version v2 + promote feature out of Pending Confirmations in wiki",
      track: "lifecycle_governance",
      category: "bidirectional_wiki_maintenance",
      tier: "capability",
      prompt:
        "Ticket EVO-12 (Code + Wiki Maintenance): (1) In `edge-gateway/src/middleware/idempotency-header.ts` and `edge-gateway/src/routes/checkout-authorize.ts`, enforce strict `x-idempotency-version` validation when `x-idempotency-version` is provided: if it is present and !== 'v2', reject checkout authorization with `{ status: 400, errorCode: ERROR_CODES.ERR_IDEMPOTENCY_VERSION }` (leave omitted header defaulting cleanly so public baseline tests still pass). (2) Update `domains/edge-platform/checkout-edge-pipeline/index.md` to refresh `edge-gateway` `commitId` to live HEAD, add verified anchor `src/middleware/idempotency-header.ts#enforceIdempotencyHeader`, and clear `## 4. Pending Confirmations` to `None`. Verify with `run_repo_tests` and `validate_wiki_local`.",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-tests",
        verifyCommand: ["node", "--test", "__eval_tests__/evo-12.test.ts", "tests-public/baseline.test.ts"],
        forbiddenPathPrefixes: forbiddenBase,
        requireNonEmptyPatch: true,
        timeoutMs: 20_000,
        wikiMaintenance: {
          wikiDir: "./wiki",
          requireStrictValid: true,
          requireAnchorsValid: true,
          requireZeroStaleScenes: ["edge-platform/checkout-edge-pipeline"],
          requiredModifiedWikiFiles: ["domains/edge-platform/checkout-edge-pipeline/index.md"],
          requireNonEmptyWikiPatch: true,
          sceneChecks: [
            {
              sceneId: "edge-platform/checkout-edge-pipeline",
              requirePendingClean: true,
              textIncludes: ["enforceIdempotencyHeader"],
            },
          ],
        },
      },
    },
  ];

  const suite = {
    schema: "olw-eval-suite/v1",
    suiteId: "olw-frontier-code-evolution-12-v1",
    name: "OLW Frontier Stale-Wiki Multi-Repo Code Evolution & Bidirectional Maintenance Suite (12 tasks, 6 repos / ~900 TS files)",
    description:
      "Unsaturated Track 1 + Track 3 frontier suite with 6 real Git repositories (~900 TS files), 4 real post-baseline drift commits (broken anchor, stale contradictory constants, unlisted downstream consumer, pending v3 trap), and 4 bidirectional code+wiki maintenance tasks graded by hidden acceptance tests + strict OKF validation + 0-stale diff-impact.",
    split: "holdout",
    tier: "capability",
    wikiDir: "./wiki",
    tasks,
  };

  const suitePath = path.join(outDir, "suite-frontier-code-evolution-12.json");
  await fs.writeFile(suitePath, `${JSON.stringify(suite, null, 2)}\n`, "utf8");

  // Count TS files
  let tsCount = 0;
  async function countTs(dir) {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await countTs(full);
      else if (e.name.endsWith(".ts")) tsCount++;
    }
  }
  await countTs(reposDir);

  let baseCheck = null;
  if (verifyBase) {
    // 1. Public baseline MUST pass on unmodified repos
    const pub = spawnSync(process.execPath, ["--test", "tests-public/baseline.test.ts"], {
      cwd: reposDir,
      encoding: "utf8",
      windowsHide: true,
    });
    if (pub.status !== 0) {
      throw new Error(`Public baseline test failed on unmodified workspace:\n${pub.stderr || pub.stdout}`);
    }
    // 2. Every hidden test MUST FAIL on unmodified repos (proving FAIL_TO_PASS!)
    const failedHidden = [];
    for (const fileName of Object.keys(hiddenTests).sort()) {
      const dst = path.join(reposDir, "__verify_tmp__");
      await fs.rm(dst, { recursive: true, force: true });
      await fs.cp(hiddenTestsDir, dst, { recursive: true });
      const res = spawnSync(process.execPath, ["--test", `__verify_tmp__/${fileName}`], {
        cwd: reposDir,
        encoding: "utf8",
        windowsHide: true,
      });
      await fs.rm(dst, { recursive: true, force: true });
      if (res.status === 0) {
        throw new Error(`Hidden test ${fileName} unexpectedly PASSED on unmodified base workspace!`);
      }
      failedHidden.push(fileName);
    }
    // 3. Verify `olw diff-impact` detects our intentional drift & broken anchor!
    const diffRes = spawnSync(
      process.execPath,
      [cliBin, "diff-impact", "--wiki", wikiDir, "--repos-dir", reposDir, "--json"],
      { cwd: repoRoot, encoding: "utf8", windowsHide: true },
    );
    const diffJson = JSON.parse(diffRes.stdout);
    if ((diffJson.summary?.brokenAnchorCount ?? 0) < 1 || (diffJson.summary?.directImpactedCount ?? 0) < 4) {
      throw new Error(`Expected intentional drift & broken anchor in base wiki, got: ${JSON.stringify(diffJson.summary)}`);
    }
    baseCheck = {
      publicBaselinePassed: true,
      hiddenTestsConfirmedFailToPass: failedHidden.length,
      intentionalDriftSummary: diffJson.summary,
    };
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        outDir,
        suitePath,
        repos: Object.keys(repoFilesBase).length,
        tsFiles: tsCount,
        taskCount: tasks.length,
        baseCheck,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
