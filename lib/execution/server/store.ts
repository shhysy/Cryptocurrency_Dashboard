import type { ServerExecutionIntent } from "../server-execution-core";

export type IntentClaimInput = {
  intentId: string;
  availableAsset: string;
  availableAmount: string;
  snapshotAt: number;
  now: number;
  leaseMs: number;
};

export type IntentClaimResult = {
  intent: ServerExecutionIntent;
  lease: { attempt: number; token: string; leaseUntil: number };
};

export type CreateIntentResult = {
  intent: ServerExecutionIntent;
  created: boolean;
};

export type MarkSubmittingInput = {
  intentId: string;
  attempt: number;
  leaseToken: string;
  clientOrderId: string;
  now: number;
};

export type MarkUnknownInput = {
  intentId: string;
  attempt: number;
  leaseToken: string;
  reason: string;
  now: number;
};

export type MarkManualReviewInput = {
  intentId: string;
  attempt: number;
  leaseToken: string;
  now: number;
  reason: string;
};

export type FinalizeReconciledOrderInput = {
  intentId: string;
  attempt: number;
  leaseToken: string;
  now: number;
  exchangeOrderId: string;
  exchangeStatus: "FILLED" | "CANCELED" | "EXPIRED" | "EXPIRED_IN_MATCH" | "REJECTED";
  executedQty: string;
  cumulativeQuoteQty: string;
  exchangeTerminalAt: number;
  schedulerLease?: {
    taskId: string;
    taskType: string;
    attempt: number;
    leaseToken: string;
  };
  fills: Array<{
    tradeId: string;
    orderId: string;
    price: string;
    qty: string;
    quoteQty: string;
    commission: string;
    commissionAsset: string;
    filledAt: number;
  }>;
};

export type ReconcileContext = {
  intent: ServerExecutionIntent;
  lease: { attempt: number; token: string; leaseUntil: number } | null;
};

export type SchedulerTask = {
  taskId: string;
  taskType: string;
  attempt: number;
  leaseToken: string;
  leaseUntil: number;
};

export type TradeLedger = {
  recordConfirmedBuyFill(input: {
    fill: FinalizeReconciledOrderInput["fills"][number];
    intentId: string;
    attempt: number;
    leaseToken: string;
    schedulerLease: SchedulerTask;
    now: number;
  }): Promise<void>;
};

export type LocalExecutionStore = {
  createIntent(intent: ServerExecutionIntent): Promise<CreateIntentResult>;
  listRunnableIntents(now: number, limit: number): Promise<ServerExecutionIntent[]>;
  claimIntent(input: IntentClaimInput): Promise<IntentClaimResult | null>;
  /** 交易所受理后释放账户总锁，允许同轮连续领取下一笔。 */
  releaseAccountLockAfterSubmit(input: {
    intentId: string;
    attempt: number;
    leaseToken: string;
    now: number;
  }): Promise<void>;
  markSubmitting(input: MarkSubmittingInput): Promise<void>;
  markUnknown(input: MarkUnknownInput): Promise<void>;
  markManualReview(input: MarkManualReviewInput): Promise<void>;
  finalizeReconciledOrder(input: FinalizeReconciledOrderInput): Promise<ServerExecutionIntent>;
  getReconcileContext(intentId: string): Promise<ReconcileContext | null>;
  renewExecutionLease(
    input: { intentId: string; attempt: number; leaseToken: string; now: number },
    leaseMs: number,
  ): Promise<boolean>;
  takeoverForReconciliation(
    input: { intentId: string; attempt: number; leaseToken: string; now: number },
    leaseMs: number,
  ): Promise<{ attempt: number; token: string; leaseUntil: number } | null>;
  tradeLedger: TradeLedger;
  scheduler: {
    recoverExpired(now: number): Promise<void>;
    claimDue(input: {
      now: number;
      leaseMs: number;
      limit: number;
      taskType: string;
    }): Promise<SchedulerTask[]>;
    renew(task: SchedulerTask, now: number, leaseMs: number): Promise<boolean>;
    defer(task: SchedulerTask, now: number, delayMs: number, reason: string): Promise<boolean>;
    retry(task: SchedulerTask, now: number, reason: string): Promise<"retried" | "manual_review">;
    ack(task: SchedulerTask, now: number): Promise<boolean>;
  };
};
