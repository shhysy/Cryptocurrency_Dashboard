import type { ExecutionFill, TradeLedgerEntry } from "../types";
import type { SellEventRecord } from "../sell-store.browser";
import type { ExecutionLease, ServerExecutionIntent } from "../server-execution-core";
import type { SystemAlertNotificationEvent, TradeNotificationOutboxEvent } from "../notification-outbox";

/**
 * 本地常驻执行器持久化接口。实现使用Node.js node:sqlite。
 * 复合写入由实现内部单个SQLite事务完成；事务内禁止网络IO、await和交易所请求。
 */

export interface CreateIntentResult {
  intent: ServerExecutionIntent;
  created: boolean;
}

export interface IntentClaimInput {
  intentId: string;
  availableAsset: string;
  availableAmount: string;
  snapshotAt: number;
  now: number;
  leaseMs: number;
}

export interface IntentClaimResult {
  intent: ServerExecutionIntent;
  lease: ExecutionLease;
  reservationId: string;
  reservedAsset: string;
  reservedAmount: string;
}

export interface ExecutionLeaseInput {
  intentId: string;
  attempt: number;
  leaseToken: string;
  now: number;
}

export interface MarkSubmittingInput extends ExecutionLeaseInput {
  clientOrderId: string;
}

export interface MarkUnknownInput extends ExecutionLeaseInput {
  reason: string;
}

export interface ReconcileContext {
  intent: ServerExecutionIntent;
  lease: ExecutionLease | null;
}

export interface FinalizeReconciledOrderInput extends ExecutionLeaseInput {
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
}

export interface SchedulerTaskInput {
  now: number;
  leaseMs: number;
  limit: number;
  taskType: string;
}

export interface SchedulerTaskLease {
  taskId: string;
  taskType: string;
  attempt: number;
  leaseToken: string;
  leaseUntil: number;
}

export interface SchedulerTaskRepository {
  recoverExpired(now: number): Promise<void>;
  claimDue(input: SchedulerTaskInput): Promise<SchedulerTaskLease[]>;
  renew(task: SchedulerTaskLease, now: number, leaseMs: number): Promise<boolean>;
  defer(task: SchedulerTaskLease, now: number, delayMs: number, reason: string): Promise<boolean>;
  retry(task: SchedulerTaskLease, now: number, reason: string): Promise<"retried" | "manual_review">;
  ack(task: SchedulerTaskLease, now: number): Promise<boolean>;
}

export interface SellEventRepository {
  // 占位：与浏览器卖出事件存储对齐的服务端接口
  listPending?(limit: number): Promise<SellEventRecord[]>;
}

export interface TradeLedgerRepository {
  recordConfirmedBuyFill(input: {
    fill: FinalizeReconciledOrderInput["fills"][number];
    intentId: string;
    attempt: number;
    leaseToken: string;
    schedulerLease: SchedulerTaskLease;
    now: number;
  }): Promise<void>;
}

export interface NotificationOutboxLease {
  id: string;
  leaseToken: string;
  leaseUntil: number;
}

export interface NotificationOutboxRepository {
  // 占位接口，具体实现见 sqlite-store
}

export interface LocalExecutionStore {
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
  markManualReview(input: ExecutionLeaseInput & { reason: string }): Promise<void>;
  finalizeReconciledOrder(input: FinalizeReconciledOrderInput): Promise<ServerExecutionIntent>;
  getReconcileContext(intentId: string): Promise<ReconcileContext | null>;
  getIntent?(intentId: string): Promise<ServerExecutionIntent | null>;
  renewExecutionLease(input: ExecutionLeaseInput, leaseMs: number): Promise<boolean>;
  takeoverForReconciliation(
    input: ExecutionLeaseInput,
    leaseMs: number,
  ): Promise<ExecutionLease | null>;
  tradeLedger: TradeLedgerRepository;
  scheduler: SchedulerTaskRepository;
}
