export const REFUND_POLICY_CONFIG = {
  maxPartialRefundSplits: 5,
  crossBorderFeeRebateRule: "non_refundable",
  emitsTopic: "refund.issued.v1",
} as const;

export function issueRefund(splitIndex: number, crossBorder: boolean) {
  if (splitIndex > REFUND_POLICY_CONFIG.maxPartialRefundSplits) {
    throw new Error("ERR_REFUND_SPLITS_4222");
  }
  return {
    splitIndex,
    feeRebate: crossBorder ? REFUND_POLICY_CONFIG.crossBorderFeeRebateRule : "pro_rata",
    topic: REFUND_POLICY_CONFIG.emitsTopic,
  };
}
