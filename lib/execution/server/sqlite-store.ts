import { randomUUID } from "node:crypto";
import type { ExecutionFill, TradeLedgerEntry } from "../types";
import type { SellEventRecord } from "../sell-store.browser";
import {
  validateServerExecutionIntent,
  type ExecutionLease,
  type ServerExecutionIntent,
} from "../server-execution-core";
import {
  expiredSchedulerLeaseDecision,
  schedulerTaskRetryAt,
  SCHEDULER_TASK_MAX_ATTEMPTS,
  validateSchedulerTaskInput,
} from "../scheduler-task-core";
import { buildTradeFillNotificationEvent, tradeNotificationRetryDelayMs, type SystemAlertNotificationEvent, type TradeFillBusinessSnapshot, type TradeNotificationOutboxEvent } from "../notification-outbox";
import { replayPositionLedger } from "../position-accounting";
import type {
  CreateIntentResult,
  ExecutionLeaseInput,
  FinalizeReconciledOrderInput,
  IntentClaimInput,
  IntentClaimResult,
  LocalExecutionStore,
  MarkSubmittingInput,
  MarkUnknownInput,
  ReconcileContext,
  SchedulerTaskInput,
  SchedulerTaskLease,
  NotificationOutboxLease,
} from "./store";
import { LocalExecutionDatabase, openLocalExecutionDatabase, type LocalExecutionDatabaseOptions } from "./sqlite-database";

type Row = Record<string, unknown>;

function asRow(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("SQLite返回了无效记录");
  }
  return value as Row;
}

function parseIntent(rowValue: unknown): ServerExecutionIntent {
  const row = asRow(rowValue);
  return {
    intentId: String(row.intent_id),
    strategyEventId: String(row.strategy_event_id),
    strategyVersion: "3.3",
    strategyTier: row.strategy_tier == null ? undefined : String(row.strategy_tier) as ServerExecutionIntent["strategyTier"],
    symbol: String(row.symbol),
    side: row.side === "SELL" ? "SELL" : "BUY",
    quoteAsset: "USDT",
    amount: String(row.amount),
    baseRatioAtSignal: row.base_ratio_at_signal == null ? undefined : Number(row.base_ratio_at_signal),
    state: String(row.state) as ServerExecutionIntent["state"],
    attempt: Number(row.attempt),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    exchangeOrderId: row.exchange_order_id == null ? null : String(row.exchange_order_id),
    clientOrderId: row.client_order_id == null ? null : String(row.client_order_id),
    exchangeTerminalAt: row.exchange_terminal_at == null ? null : Number(row.exchange_terminal_at),
    fillsReconciledAt: row.fills_reconciled_at == null ? null : Number(row.fills_reconciled_at),
    lastError: row.last_error == null ? null : String(row.last_error),
  };
}

function parseSellEvent(rowValue: unknown): SellEventRecord {
  const row = asRow(rowValue);
  let fillIds: string[];
  try {
    const parsed: unknown = JSON.parse(String(row.fill_ids_json ?? "[]"));
    if (!Array.isArray(parsed) || !parsed.every((value) => typeof value === "string")) {
      throw new Error("成交ID列表格式无效");
    }
    fillIds = parsed;
  } catch {
    throw new Error("SQLite卖出事件成交ID数据损坏，必须人工复核");
  }
  return {
    eventKey: String(row.event_key),
    symbol: String(row.symbol),
    kind: String(row.kind),
    status: String(row.status) as SellEventRecord["status"],
    requestedQty: Number(row.requested_qty),
    filledQty: row.filled_qty == null ? undefined : Number(row.filled_qty),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    exchangeOrderId: row.exchange_order_id == null ? null : String(row.exchange_order_id),
    clientOrderId: row.client_order_id == null ? undefined : String(row.client_order_id),
    fillIds,
    lastError: row.last_error == null ? null : String(row.last_error),
    exchangeTerminalStatus: row.exchange_terminal_status == null ? undefined : String(row.exchange_terminal_status),
    fillReconcileCompletedAt: row.fill_reconcile_completed_at == null ? undefined : Number(row.fill_reconcile_completed_at),
    lotStepSize: row.lot_step_size == null ? undefined : Number(row.lot_step_size),
  };
}

function parseTradeLedger(rowValue: unknown): TradeLedgerEntry {
  const row = asRow(rowValue);
  return {
    id: String(row.id),
    fillId: String(row.fill_id),
    orderId: String(row.order_id),
    symbol: String(row.symbol),
    side: row.side === "SELL" ? "SELL" : "BUY",
    time: Number(row.time),
    price: Number(row.price),
    qty: Number(row.qty),
    quoteQty: Number(row.quote_qty),
    commission: Number(row.commission),
    commissionAsset: String(row.commission_asset),
    commissionUsdt: Number(row.commission_usdt),
    realizedPnlUsdt: row.realized_pnl_usdt == null ? null : Number(row.realized_pnl_usdt),
    sellKind: row.sell_kind == null ? undefined : String(row.sell_kind) as NonNullable<TradeLedgerEntry["sellKind"]>,
    baseRatioAtBuy: row.base_ratio_at_buy == null ? undefined : Number(row.base_ratio_at_buy),
  };
}

function parseSchedulerLease(rowValue: unknown): SchedulerTaskLease {
  const row = asRow(rowValue);
  return {
    taskId: String(row.task_id),
    taskType: String(row.task_type) as SchedulerTaskLease["taskType"],
    dueAt: Number(row.due_at),
    attempt: Number(row.attempt),
    leaseToken: String(row.lease_token),
    leaseUntil: Number(row.lease_until),
  };
}

interface DecimalValue {
  units: bigint;
  scale: number;
}

function decimal(value: string): DecimalValue {
  if (typeof value !== "string" || value.length > 48 ||
      !/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(value)) {
    throw new Error("成交或预留金额不是有效的十进制字符串");
  }
  const [whole, fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length };
}

function compareDecimal(left: string, right: string): number {
  const a = decimal(left);
  const b = decimal(right);
  const scale = Math.max(a.scale, b.scale);
  const x = a.units * 10n ** BigInt(scale - a.scale);
  const y = b.units * 10n ** BigInt(scale - b.scale);
  return x < y ? -1 : x > y ? 1 : 0;
}

function sumDecimals(values: string[]): string {
  const parsed = values.map(decimal);
  const scale = Math.max(0, ...parsed.map((item) => item.scale));
  const total = parsed.reduce(
    (sum, item) => sum + item.units * 10n ** BigInt(scale - item.scale),
    0n,
  );
  const factor = 10n ** BigInt(scale);
  const whole = total / factor;
  const fraction = scale
    ? (total % factor).toString().padStart(scale, "0").replace(/0+$/, "")
    : "";
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function subtractDecimals(left: string, right: string): string {
  const a = decimal(left);
  const b = decimal(right);
  const scale = Math.max(a.scale, b.scale);
  const units = a.units * 10n ** BigInt(scale - a.scale) - b.units * 10n ** BigInt(scale - b.scale);
  if (units < 0n) throw new Error("成交累计金额超过原始计划预算");
  const factor = 10n ** BigInt(scale);
  const whole = units / factor;
  const fraction = scale ? (units % factor).toString().padStart(scale, "0").replace(/0+$/, "") : "";
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function divideDecimals(numerator: string, denominator: string, precision = 12): string {
  const a = decimal(numerator);
  const b = decimal(denominator);
  if (b.units <= 0n || !Number.isSafeInteger(precision) || precision < 0 || precision > 18) {
    throw new Error("累计成交均价计算参数无效");
  }
  const scaled = a.units * 10n ** BigInt(b.scale + precision);
  const divisor = b.units * 10n ** BigInt(a.scale);
  const quotient = scaled / divisor;
  const factor = 10n ** BigInt(precision);
  const whole = quotient / factor;
  const fraction = precision ? (quotient % factor).toString().padStart(precision, "0").replace(/0+$/, "") : "";
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function validTime(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function changes(value: unknown): number {
  if (!value || typeof value !== "object" || !("changes" in value)) return 0;
  return Number((value as { changes?: number | bigint }).changes ?? 0);
}

function mapSellKind(strategyEventId: string): NonNullable<TradeLedgerEntry["sellKind"]> {
  const raw = strategyEventId.split(":")[1] ?? "";
  const map: Record<string, NonNullable<TradeLedgerEntry["sellKind"]>> = {
    takeProfit: "take_profit",
    indicatorProfit: "indicator_profit",
    trailStop: "trail_stop",
    baseReduce: "base_reduce",
    take_profit: "take_profit",
    indicator_profit: "indicator_profit",
    trail_stop: "trail_stop",
    base_reduce: "base_reduce",
  };
  const kind = map[raw];
  if (!kind) throw new Error("SELL策略事件缺少可识别的卖出类型，拒绝写入持仓台账");
  return kind;
}

function sameFill(existing: TradeLedgerEntry, incoming: ExecutionFill, sellKind: string | null): boolean {
  return existing.fillId === incoming.fillId &&
    existing.orderId === incoming.orderId &&
    existing.symbol === incoming.symbol &&
    existing.side === incoming.side &&
    existing.time === incoming.time &&
    existing.price === incoming.price &&
    existing.qty === incoming.qty &&
    existing.quoteQty === incoming.quoteQty &&
    existing.commission === incoming.commission &&
    existing.commissionAsset === incoming.commissionAsset &&
    existing.commissionUsdt === incoming.commissionUsdt &&
    (existing.sellKind ?? null) === sellKind;
}

export class SqliteExecutionStore implements LocalExecutionStore {
  readonly scheduler: LocalExecutionStore["scheduler"];
  readonly sellEvents: LocalExecutionStore["sellEvents"];
  readonly tradeLedger: LocalExecutionStore["tradeLedger"];
  readonly notificationOutbox: LocalExecutionStore["notificationOutbox"];
  private readonly database: LocalExecutionDatabase;

  private constructor(database: LocalExecutionDatabase) {
    this.database = database;
    this.scheduler = {
      enqueue: (input, now) => this.enqueueTask(input, now),
      claimDue: (input) => this.claimDueTasks(input),
      renew: (lease, now, leaseMs) => this.renewTaskLease(lease, now, leaseMs),
      ack: (lease, now) => this.ackTask(lease, now),
      retry: (lease, now, reason) => this.retryTask(lease, now, reason),
      defer: (lease, now, delayMs, reason) => this.deferTask(lease, now, delayMs, reason),
      recoverExpired: (now) => this.recoverExpiredTasks(now),
    };
    this.sellEvents = {
      reserveSellEvent: (record) => this.reserveSellEvent(record),
      updateSellEvent: (record) => this.updateSellEvent(record),
      listSellEvents: () => this.listSellEvents(),
      claimSellEventForSubmission: (eventKey, clientOrderId, now) =>
        this.claimSellEventForSubmission(eventKey, clientOrderId, now),
      bindSellEventToExchangeOrder: (eventKey, exchangeOrderId, now) =>
        this.bindSellEventToExchangeOrder(eventKey, exchangeOrderId, now),
    };
    this.notificationOutbox = {
      enqueueSystemAlert: (event) => this.enqueueSystemAlert(event),
      claimDue: (input) => this.claimDueNotifications(input),
      markSent: (input) => this.markNotificationSent(input),
      markFailed: (input) => this.markNotificationFailed(input),
    };
    this.tradeLedger = {
      listTradeLedger: () => this.listTradeLedger(),
      recordConfirmedSellFill: (fill, sellKind) => this.recordConfirmedSellFill(fill, sellKind),
      recordConfirmedBuyFill: (input) => this.recordConfirmedBuyFill(input),
    };
  }

  static async open(options: LocalExecutionDatabaseOptions = {}): Promise<SqliteExecutionStore> {
    return new SqliteExecutionStore(await openLocalExecutionDatabase(options));
  }

  private get<T extends Row>(sql: string, ...params: Array<string | number | bigint | null>): T | undefined {
    return this.database.prepare(sql).get(...params) as T | undefined;
  }

  private all<T extends Row>(sql: string, ...params: Array<string | number | bigint | null>): T[] {
    return this.database.prepare(sql).all(...params) as T[];
  }

  private run(sql: string, ...params: Array<string | number | bigint | null>): number {
    return changes(this.database.prepare(sql).run(...params));
  }

  private transaction<T>(work: () => T): T {
    return this.database.transaction(work);
  }

  async createIntent(intent: ServerExecutionIntent): Promise<CreateIntentResult> {
    const invalid = validateServerExecutionIntent(intent);
    if (invalid) throw new Error(invalid);
    if (intent.state !== "queued" || intent.attempt !== 0 || intent.clientOrderId !== null ||
        intent.exchangeOrderId !== null) {
      throw new Error("新建订单意图必须从queued/attempt=0开始");
    }
    return this.transaction(() => {
      const inserted = this.run(
        `INSERT INTO order_intents(
          intent_id, strategy_event_id, strategy_version, symbol, side, quote_asset,
          amount, base_ratio_at_signal, strategy_tier, state, attempt, created_at, updated_at, exchange_order_id,
          client_order_id, exchange_terminal_at, fills_reconciled_at, last_error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT DO NOTHING`,
        intent.intentId, intent.strategyEventId, intent.strategyVersion, intent.symbol,
        intent.side, intent.quoteAsset, intent.amount, intent.baseRatioAtSignal ?? null, intent.strategyTier ?? null,
        intent.state, intent.attempt, intent.createdAt, intent.updatedAt, intent.exchangeOrderId, intent.clientOrderId,
        intent.exchangeTerminalAt, intent.fillsReconciledAt, intent.lastError,
      );
      const existing = this.get(
        "SELECT * FROM order_intents WHERE intent_id = ? OR strategy_event_id = ?",
        intent.intentId, intent.strategyEventId,
      );
      if (!existing || existing.intent_id !== intent.intentId ||
          existing.strategy_event_id !== intent.strategyEventId) {
        throw new Error("策略事件或intentId幂等冲突，拒绝覆盖已有订单");
      }
      if (inserted) {
        this.run(
          "INSERT INTO audit_events(intent_id, event_type, created_at) VALUES (?, 'intent_created', ?)",
          intent.intentId, intent.updatedAt,
        );
      }
      return { intent: parseIntent(existing), created: inserted === 1 };
    });
  }

  async getIntent(intentId: string): Promise<ServerExecutionIntent | null> {
    const row = this.get("SELECT * FROM order_intents WHERE intent_id = ?", intentId);
    return row ? parseIntent(row) : null;
  }

  async listRunnableIntents(now: number, limit: number): Promise<ServerExecutionIntent[]> {
    if (!validTime(now) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("待执行订单列表参数无效");
    }
    return this.all(
      "SELECT * FROM order_intents WHERE state = 'queued' ORDER BY created_at ASC LIMIT ?",
      limit,
    ).map(parseIntent);
  }

  async claimIntent(input: IntentClaimInput): Promise<IntentClaimResult | null> {
    const { intentId, availableAsset, availableAmount, snapshotAt, now, leaseMs } = input;
    if (!intentId || !/^[A-Z0-9]{2,12}$/.test(availableAsset) ||
        !validTime(snapshotAt) || !validTime(now) || snapshotAt > now + 5_000 ||
        now - snapshotAt > 60_000 || !Number.isSafeInteger(leaseMs) ||
        leaseMs < 5_000 || leaseMs > 120_000 || compareDecimal(availableAmount, "0") <= 0) {
      throw new Error("账户余额快照或订单领取参数无效/已过期");
    }
    return this.transaction(() => {
      const row = this.get("SELECT * FROM order_intents WHERE intent_id = ?", intentId);
      if (!row || row.state !== "queued") return null;
      const intent = parseIntent(row);
      if (intent.side === "BUY" && !["head", "add", "reserve"].includes(intent.strategyTier ?? "")) {
        throw new Error("旧版BUY意图缺少明确策略档位，禁止作为新订单领取");
      }
      if (intent.side === "BUY" && (!Number.isFinite(intent.baseRatioAtSignal) ||
          (intent.baseRatioAtSignal as number) < 0 || (intent.baseRatioAtSignal as number) > 1)) {
        throw new Error("BUY意图缺少有效的历史底仓比例，拒绝领取");
      }
      const expectedAsset = intent.side === "BUY" ? "USDT" : intent.symbol.slice(0, -4);
      if (!intent.symbol.endsWith("USDT") || availableAsset !== expectedAsset) {
        throw new Error("余额资产与订单方向/交易对不匹配");
      }
      if (compareDecimal(availableAmount, intent.amount) < 0) {
        throw new Error("账户可用余额不足，未创建资金预留");
      }
      // 仅挡住「已领未提交」与人工复核；已向交易所提交的订单不占用下单名额，便于同轮多币连续买入。
      const blocking = this.get(
        `SELECT intent_id FROM order_intents
         WHERE state IN ('reserved')
         LIMIT 1`,
      );
      if (blocking) return null;
      const lockRow = this.get("SELECT intent_id, attempt FROM account_lock WHERE singleton = 1");
      if (lockRow) {
        const lockedIntent = this.get("SELECT state FROM order_intents WHERE intent_id = ?", String(lockRow.intent_id));
        const st = lockedIntent ? String(lockedIntent.state) : "";
        if (st === "reserved" || st === "") return null;
        this.run("DELETE FROM account_lock WHERE singleton = 1 AND intent_id = ?", String(lockRow.intent_id));
      }

      const attempt = intent.attempt + 1;
      if (!Number.isSafeInteger(attempt) || attempt <= 0) throw new Error("订单attempt计数无效");
      const leaseToken = randomUUID();
      const clientOrderId = `gpt${randomUUID().replaceAll("-", "").slice(0, 32)}`;
      const leaseUntil = now + leaseMs;
      const reservationId = `${intentId}:${attempt}:${availableAsset}`;
      const updated = this.run(
        "UPDATE order_intents SET state = 'reserved', attempt = ?, client_order_id = ?, updated_at = ? WHERE intent_id = ? AND state = 'queued'",
        attempt, clientOrderId, now, intentId,
      );
      if (updated !== 1) throw new Error("订单状态已变化，领取失败");
      this.run(
        `INSERT INTO reservations(
          reservation_id, intent_id, asset, amount, consumed_amount, attempt, state, created_at, updated_at
        ) VALUES (?, ?, ?, ?, '0', ?, 'reserved', ?, ?)`,
        reservationId, intentId, availableAsset, intent.amount, attempt, now, now,
      );
      this.run(
        `INSERT INTO order_attempts(
          attempt_id, intent_id, attempt, client_order_id, lease_token, lease_until, state, started_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?, ?)`,
        `${intentId}:${attempt}`, intentId, attempt, clientOrderId, leaseToken, leaseUntil, now, now,
      );
      this.run(
        `INSERT INTO account_lock(
          singleton, intent_id, attempt, lease_token, lease_until, asset, reserved_amount, created_at, updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
        intentId, attempt, leaseToken, leaseUntil, availableAsset, intent.amount, now, now,
      );
      this.run(
        "INSERT INTO audit_events(intent_id, event_type, created_at) VALUES (?, 'intent_claimed_and_reserved', ?)",
        intentId, now,
      );
      const claimed = this.get("SELECT * FROM order_intents WHERE intent_id = ?", intentId);
      if (!claimed) throw new Error("订单领取后无法读取订单");
      return {
        intent: parseIntent(claimed),
        lease: { intentId, attempt, token: leaseToken, leaseUntil },
        reservationId,
        reservedAsset: availableAsset,
        reservedAmount: intent.amount,
      };
    });
  }

  async renewExecutionLease(lease: ExecutionLeaseInput, leaseMs: number): Promise<boolean> {
    if (!validTime(lease.now) || !Number.isSafeInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 120_000) {
      throw new Error("账户租约续期参数无效");
    }
    return this.transaction(() => {
      const lock = this.get(
        "SELECT lease_until FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        lease.intentId, lease.attempt, lease.leaseToken,
      );
      if (!lock || Number(lock.lease_until) <= lease.now) return false;
      const until = lease.now + leaseMs;
      if (this.run(
        "UPDATE account_lock SET lease_until = ?, updated_at = ? WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ? AND lease_until > ?",
        until, lease.now, lease.intentId, lease.attempt, lease.leaseToken, lease.now,
      ) !== 1) return false;
      if (this.run(
        "UPDATE order_attempts SET lease_until = ?, updated_at = ? WHERE intent_id = ? AND attempt = ? AND lease_token = ?",
        until, lease.now, lease.intentId, lease.attempt, lease.leaseToken,
      ) !== 1) throw new Error("订单attempt租约记录缺失，拒绝只更新账户锁");
      this.run(
        "INSERT INTO audit_events(intent_id, event_type, created_at) VALUES (?, 'execution_lease_renewed', ?)",
        lease.intentId, lease.now,
      );
      return true;
    });
  }

  async markSubmitting(input: MarkSubmittingInput): Promise<ServerExecutionIntent> {
    if (!/^[A-Za-z0-9_-]{1,36}$/.test(input.clientOrderId) || !validTime(input.now)) {
      throw new Error("提交前订单标识或时间无效");
    }
    return this.transaction(() => {
      const lock = this.get(
        "SELECT lease_until FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        input.intentId, input.attempt, input.leaseToken,
      );
      const row = this.get("SELECT * FROM order_intents WHERE intent_id = ?", input.intentId);
      if (!lock || Number(lock.lease_until) <= input.now || !row ||
          row.state !== "reserved" || Number(row.attempt) !== input.attempt ||
          row.client_order_id !== input.clientOrderId) {
        throw new Error("账户租约、attempt或订单状态不匹配，拒绝进入submitting");
      }
      if (this.run(
        "UPDATE order_intents SET state = 'submitting', updated_at = ? WHERE intent_id = ? AND attempt = ? AND state = 'reserved'",
        input.now, input.intentId, input.attempt,
      ) !== 1) throw new Error("订单状态已变化，拒绝进入submitting");
      if (this.run(
        "UPDATE order_attempts SET state = 'submitting', updated_at = ? WHERE intent_id = ? AND attempt = ? AND lease_token = ?",
        input.now, input.intentId, input.attempt, input.leaseToken,
      ) !== 1) throw new Error("订单attempt租约不匹配，拒绝进入submitting");
      this.run(
        `INSERT INTO scheduler_tasks(
          task_id, task_type, due_at, state, attempt, next_attempt_at, created_at, updated_at
        ) VALUES (?, 'reconcile_intent', ?, 'pending', 0, 0, ?, ?)
        ON CONFLICT(task_id) DO NOTHING`,
        `reconcile:${input.intentId}`, input.now + 5_000, input.now, input.now,
      );
      const reconcileTask = this.get("SELECT task_type FROM scheduler_tasks WHERE task_id = ?", `reconcile:${input.intentId}`);
      if (reconcileTask?.task_type !== "reconcile_intent") throw new Error("对账任务ID已被其他任务类型占用");
      this.run(
        "INSERT INTO audit_events(intent_id, event_type, created_at) VALUES (?, 'intent_marked_submitting', ?)",
        input.intentId, input.now,
      );
      const updated = this.get("SELECT * FROM order_intents WHERE intent_id = ?", input.intentId);
      if (!updated) throw new Error("submitting状态写入后无法读取订单");
      return parseIntent(updated);
    });
  }

  async markUnknown(input: MarkUnknownInput): Promise<ServerExecutionIntent> {
    if (!validTime(input.now) || !input.reason) throw new Error("unknown状态写入参数无效");
    return this.transaction(() => {
      const lock = this.get(
        "SELECT lease_until FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        input.intentId, input.attempt, input.leaseToken,
      );
      const row = this.get("SELECT state FROM order_intents WHERE intent_id = ? AND attempt = ?", input.intentId, input.attempt);
      if (!lock || Number(lock.lease_until) <= input.now || !row ||
          !["submitting", "reconciling"].includes(String(row.state))) {
        throw new Error("当前订单/租约不允许标记unknown");
      }
      if (this.run(
        "UPDATE order_intents SET state = 'unknown', last_error = ?, updated_at = ? WHERE intent_id = ? AND attempt = ? AND state IN ('submitting', 'reconciling')",
        input.reason.slice(0, 500), input.now, input.intentId, input.attempt,
      ) !== 1) throw new Error("订单状态已变化，拒绝标记unknown");
      if (this.run(
        "UPDATE order_attempts SET state = 'unknown', updated_at = ? WHERE intent_id = ? AND attempt = ? AND lease_token = ?",
        input.now, input.intentId, input.attempt, input.leaseToken,
      ) !== 1) throw new Error("订单attempt租约不匹配，拒绝标记unknown");
      this.run(
        `INSERT INTO scheduler_tasks(
          task_id, task_type, due_at, state, attempt, next_attempt_at, created_at, updated_at
        ) VALUES (?, 'reconcile_intent', ?, 'pending', 0, 0, ?, ?)
        ON CONFLICT(task_id) DO NOTHING`,
        `reconcile:${input.intentId}`, input.now + 1_000, input.now, input.now,
      );
      const reconcileTask = this.get("SELECT task_type FROM scheduler_tasks WHERE task_id = ?", `reconcile:${input.intentId}`);
      if (reconcileTask?.task_type !== "reconcile_intent") throw new Error("对账任务ID已被其他任务类型占用");
      this.run(
        "INSERT INTO audit_events(intent_id, event_type, created_at) VALUES (?, 'intent_marked_unknown', ?)",
        input.intentId, input.now,
      );
      const updated = this.get("SELECT * FROM order_intents WHERE intent_id = ?", input.intentId);
      if (!updated) throw new Error("unknown状态写入后无法读取订单");
      return parseIntent(updated);
    });
  }

  async takeoverForReconciliation(
    lease: ExecutionLeaseInput,
    leaseMs: number,
  ): Promise<ExecutionLease | null> {
    if (!validTime(lease.now) || !Number.isSafeInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 120_000) {
      throw new Error("对账接管租约参数无效");
    }
    return this.transaction(() => {
      const lock = this.get(
        "SELECT lease_until FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        lease.intentId, lease.attempt, lease.leaseToken,
      );
      const order = this.get(
        "SELECT state, client_order_id FROM order_intents WHERE intent_id = ? AND attempt = ?",
        lease.intentId, lease.attempt,
      );
      const attemptLease = lock ? undefined : this.get(
        "SELECT lease_until FROM order_attempts WHERE intent_id = ? AND attempt = ? AND lease_token = ?",
        lease.intentId, lease.attempt, lease.leaseToken,
      );
      const heldUntil = lock ? Number(lock.lease_until) : attemptLease ? Number(attemptLease.lease_until) : null;
      if (heldUntil === null || heldUntil > lease.now || !order ||
          !order.client_order_id || !["submitting", "unknown", "reconciling"].includes(String(order.state))) {
        return null;
      }
      const nextToken = randomUUID();
      const nextUntil = lease.now + leaseMs;
      if (lock && this.run(
        "UPDATE account_lock SET lease_token = ?, lease_until = ?, updated_at = ? WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ? AND lease_until <= ?",
        nextToken, nextUntil, lease.now, lease.intentId, lease.attempt, lease.leaseToken, lease.now,
      ) !== 1) return null;
      if (this.run(
        "UPDATE order_attempts SET lease_token = ?, lease_until = ?, state = 'reconciling', updated_at = ? WHERE intent_id = ? AND attempt = ? AND lease_token = ?",
        nextToken, nextUntil, lease.now, lease.intentId, lease.attempt, lease.leaseToken,
      ) !== 1) throw new Error("订单attempt租约变化，拒绝接管");
      this.run(
        "UPDATE order_intents SET state = 'reconciling', updated_at = ? WHERE intent_id = ? AND attempt = ?",
        lease.now, lease.intentId, lease.attempt,
      );
      this.run(
        "INSERT INTO audit_events(intent_id, event_type, created_at) VALUES (?, 'lease_taken_over_reconcile_only', ?)",
        lease.intentId, lease.now,
      );
      return { intentId: lease.intentId, attempt: lease.attempt, token: nextToken, leaseUntil: nextUntil };
    });
  }

  /** 纯自动交易：把历史上卡在manual_review的订单恢复为只读对账，不创建新订单、不重发。 */
  async recoverManualReview(now: number): Promise<number> {
    if (!validTime(now)) throw new Error("人工复核自动恢复时间无效");
    return this.transaction(() => {
      const rows = this.all(
        `SELECT i.intent_id, i.attempt FROM order_intents i
         WHERE i.state = 'manual_review' AND i.client_order_id IS NOT NULL AND i.attempt > 0
           AND EXISTS (SELECT 1 FROM order_attempts a WHERE a.intent_id = i.intent_id AND a.attempt = i.attempt)`,
      );
      let recovered = 0;
      for (const row of rows) {
        const intentId = String(row.intent_id);
        const attempt = Number(row.attempt);
        this.run("UPDATE order_intents SET state = 'unknown', last_error = '自动恢复：重新只读对账', updated_at = ? WHERE intent_id = ? AND state = 'manual_review'", now, intentId);
        this.run("UPDATE order_attempts SET state = 'unknown', lease_until = ?, updated_at = ? WHERE intent_id = ? AND attempt = ?", now - 1, now, intentId, attempt);
        this.run("UPDATE reservations SET state = 'reserved', updated_at = ? WHERE intent_id = ? AND attempt = ? AND state = 'manual_review'", now, intentId, attempt);
        this.run("UPDATE account_lock SET lease_until = ?, updated_at = ? WHERE singleton = 1 AND intent_id = ? AND attempt = ?", now - 1, now, intentId, attempt);
        this.run(
          `UPDATE scheduler_tasks SET state = 'pending', attempt = 0, lease_token = NULL, lease_until = NULL,
           next_attempt_at = ?, last_error = '自动恢复', updated_at = ? WHERE task_id = ? AND state = 'manual_review'`,
          now, now, `reconcile:${intentId}`,
        );
        this.run("INSERT INTO audit_events(intent_id, event_type, created_at) VALUES (?, 'manual_review_auto_recovered', ?)", intentId, now);
        recovered += 1;
      }
      return recovered;
    });
  }

  async getReconcileContext(intentId: string): Promise<ReconcileContext | null> {
    const row = this.get("SELECT * FROM order_intents WHERE intent_id = ?", intentId);
    if (!row) return null;
    const lock = this.get(
      "SELECT attempt, lease_token, lease_until FROM account_lock WHERE singleton = 1 AND intent_id = ?",
      intentId,
    );
    // 受理后账户锁已释放时，改用order_attempts的租约继续只读对账。
    const attemptRow = lock ? undefined : this.get(
      "SELECT attempt, lease_token, lease_until FROM order_attempts WHERE intent_id = ? ORDER BY attempt DESC LIMIT 1",
      intentId,
    );
    const leaseRow = lock ?? attemptRow;
    const reservation = leaseRow
      ? this.get("SELECT asset, amount FROM reservations WHERE intent_id = ? AND attempt = ?", intentId, Number(leaseRow.attempt))
      : undefined;
    const intent = parseIntent(row);
    return {
      intent,
      lease: leaseRow ? {
        intentId,
        attempt: Number(leaseRow.attempt),
        token: String(leaseRow.lease_token),
        leaseUntil: Number(leaseRow.lease_until),
      } : null,
      reservedAsset: reservation ? String(reservation.asset) : null,
      reservedAmount: reservation ? String(reservation.amount) : null,
    };
  }


  /** 交易所已受理后释放账户总锁，使下一笔可立刻领取；本笔仍靠 clientOrderId 只读对账。 */
  async releaseAccountLockAfterSubmit(input: {
    intentId: string;
    attempt: number;
    leaseToken: string;
    now: number;
  }): Promise<void> {
    const { intentId, attempt, leaseToken, now } = input;
    if (!validTime(now) || !Number.isSafeInteger(attempt) || attempt <= 0) {
      throw new Error("释放账户锁参数无效");
    }
    this.transaction(() => {
      const lock = this.get(
        "SELECT * FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        intentId, attempt, leaseToken,
      );
      if (!lock) return;
      this.run(
        "DELETE FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        intentId, attempt, leaseToken,
      );
      this.run(
        "INSERT INTO audit_events(intent_id, event_type, created_at) VALUES (?, 'account_lock_released_after_submit', ?)",
        intentId, now,
      );
    });
  }

  async finalizeReconciledOrder(input: FinalizeReconciledOrderInput): Promise<ServerExecutionIntent> {
    const now = input.now;
    if (!validTime(now) || !/^[0-9]{1,32}$/.test(input.exchangeOrderId) ||
        !["FILLED", "CANCELED", "EXPIRED", "EXPIRED_IN_MATCH", "REJECTED"].includes(input.exchangeStatus) ||
        !validTime(input.exchangeTerminalAt) || input.exchangeTerminalAt > now + 5_000 ||
        input.fills.length > 1000) {
      throw new Error("交易所终态订单字段无效");
    }
    decimal(input.executedQty);
    decimal(input.cumulativeQuoteQty);
    if (compareDecimal(input.executedQty, "0") < 0 || compareDecimal(input.cumulativeQuoteQty, "0") < 0) {
      throw new Error("交易所累计成交数量/金额不能为负数");
    }
    const seen = new Set<string>();
    for (const fill of input.fills) {
      if (!/^[0-9]{1,32}$/.test(fill.tradeId) || seen.has(fill.tradeId) ||
          fill.orderId !== input.exchangeOrderId ||
          !/^[A-Z0-9]{2,12}$/.test(fill.commissionAsset) ||
          !validTime(fill.filledAt) || fill.filledAt > input.exchangeTerminalAt) {
        throw new Error("成交明细存在无效字段或重复tradeId");
      }
      if (compareDecimal(fill.qty, "0") <= 0 || compareDecimal(fill.quoteQty, "0") <= 0 ||
          compareDecimal(fill.commission, "0") < 0) {
        throw new Error("成交数量/金额必须为正数且手续费不能为负数");
      }
      if (compareDecimal(fill.price, "0") <= 0) throw new Error("成交价格必须为正数");
      seen.add(fill.tradeId);
    }
    const sumQty = sumDecimals(input.fills.map((fill) => fill.qty));
    const sumQuote = sumDecimals(input.fills.map((fill) => fill.quoteQty));
    if (compareDecimal(sumQty, input.executedQty) !== 0 ||
        compareDecimal(sumQuote, input.cumulativeQuoteQty) !== 0 ||
        ((compareDecimal(input.executedQty, "0") === 0) !== (input.fills.length === 0)) ||
        (input.exchangeStatus === "FILLED" && compareDecimal(input.executedQty, "0") === 0)) {
      throw new Error("逐笔成交数量/金额与交易所累计值不一致，拒绝结算");
    }

    return this.transaction(() => {
      const lock = this.get(
        "SELECT * FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        input.intentId, input.attempt, input.leaseToken,
      );
      const attemptLease = this.get(
        "SELECT * FROM order_attempts WHERE intent_id = ? AND attempt = ? AND lease_token = ?",
        input.intentId, input.attempt, input.leaseToken,
      );
      if (!lock && !attemptLease) throw new Error("账户锁与attempt租约均不匹配，拒绝终态结算");
      if (lock && Number(lock.lease_until) <= now) throw new Error("账户锁或租约不匹配/已过期，拒绝终态结算");
      if (input.schedulerLease) {
        const scheduler = this.get(
          "SELECT * FROM scheduler_tasks WHERE task_id = ?",
          input.schedulerLease.taskId,
        );
        if (input.schedulerLease.taskType !== "reconcile_intent" ||
            input.schedulerLease.taskId !== `reconcile:${input.intentId}` ||
            !scheduler || scheduler.state !== "leased" ||
            Number(scheduler.attempt) !== input.schedulerLease.attempt ||
            scheduler.lease_token !== input.schedulerLease.leaseToken ||
            Number(scheduler.lease_until) <= now) {
          throw new Error("调度任务租约已过期或fencing token不匹配，拒绝终态结算");
        }
      }
      const intentRow = this.get(
        "SELECT * FROM order_intents WHERE intent_id = ? AND attempt = ?",
        input.intentId, input.attempt,
      );
      if (!intentRow || !["submitting", "unknown", "reconciling"].includes(String(intentRow.state)) ||
          !intentRow.symbol || !intentRow.side || !intentRow.amount || !intentRow.client_order_id) {
        throw new Error("订单状态/attempt不允许终态核对");
      }
      const intent = parseIntent(intentRow);
      const attemptRow = this.get(
        "SELECT * FROM order_attempts WHERE intent_id = ? AND attempt = ?",
        input.intentId, input.attempt,
      );
      if (!attemptRow || attemptRow.client_order_id !== intent.clientOrderId ||
          attemptRow.lease_token !== input.leaseToken) {
        throw new Error("attempt记录与订单或当前租约不一致");
      }
      const reservation = this.get(
        "SELECT * FROM reservations WHERE intent_id = ? AND attempt = ?",
        input.intentId, input.attempt,
      );
      const expectedAsset = intent.side === "BUY" ? "USDT" : intent.symbol.slice(0, -4);
      if (!reservation || reservation.state !== "reserved" ||
          reservation.asset !== expectedAsset ||
          compareDecimal(String(reservation.amount), intent.amount) !== 0) {
        throw new Error("资金预留与订单方向/金额不一致");
      }
      if (lock && (lock.asset !== expectedAsset ||
          compareDecimal(String(lock.reserved_amount), String(reservation.amount)) !== 0)) {
        throw new Error("账户锁预留与订单金额不一致");
      }

      let quoteCommission = "0";
      let baseCommission = "0";
      const sellKind = intent.side === "SELL" ? mapSellKind(intent.strategyEventId) : null;
      const baseAsset = intent.symbol.slice(0, -4);
      for (const fill of input.fills) {
        if (fill.commissionAsset === "USDT") quoteCommission = sumDecimals([quoteCommission, fill.commission]);
        else if (fill.commissionAsset === baseAsset) baseCommission = sumDecimals([baseCommission, fill.commission]);
        else if (compareDecimal(fill.commission, "0") > 0) {
          throw new Error(`手续费资产 ${fill.commissionAsset} 无法可靠换算，拒绝自动结算`);
        }

        const commissionUsdt = fill.commissionAsset === "USDT" ? fill.commission : "0";
        const fillInsert = this.run(
          `INSERT INTO fills(
            symbol, trade_id, intent_id, attempt, order_id, side, price, qty,
            quote_qty, commission, commission_asset, commission_usdt, filled_at, sell_kind
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(symbol, trade_id) DO NOTHING`,
          intent.symbol, fill.tradeId, input.intentId, input.attempt, input.exchangeOrderId,
          intent.side, fill.price, fill.qty, fill.quoteQty, fill.commission,
          fill.commissionAsset, commissionUsdt, fill.filledAt, sellKind,
        );
        if (fillInsert === 0) {
          const existing = this.get(
            "SELECT * FROM fills WHERE symbol = ? AND trade_id = ?",
            intent.symbol, fill.tradeId,
          );
          if (!existing || existing.intent_id !== input.intentId ||
              Number(existing.attempt) !== input.attempt || existing.order_id !== input.exchangeOrderId ||
              existing.side !== intent.side || existing.price !== fill.price || existing.qty !== fill.qty ||
              existing.quote_qty !== fill.quoteQty || existing.commission !== fill.commission ||
              existing.commission_asset !== fill.commissionAsset ||
              existing.commission_usdt !== commissionUsdt ||
              Number(existing.filled_at) !== fill.filledAt ||
              (existing.sell_kind ?? null) !== sellKind) {
            throw new Error("tradeId已存在但成交内容或订单归属不一致，拒绝覆盖");
          }
        }

        const numericFill: ExecutionFill = {
          fillId: fill.tradeId,
          orderId: fill.orderId,
          symbol: intent.symbol,
          side: intent.side,
          time: fill.filledAt,
          price: Number(fill.price),
          qty: Number(fill.qty),
          quoteQty: Number(fill.quoteQty),
          commission: Number(fill.commission),
          commissionAsset: fill.commissionAsset,
          commissionUsdt: Number(commissionUsdt),
        };
        if (![numericFill.price, numericFill.qty, numericFill.quoteQty, numericFill.commission, numericFill.commissionUsdt].every(Number.isFinite)) {
          throw new Error("成交数字超出本地台账可表示范围");
        }
        const baseRatioAtBuy = intent.side === "BUY" ? intent.baseRatioAtSignal ?? null : null;
        if (intent.side === "BUY" && (!Number.isFinite(baseRatioAtBuy) || baseRatioAtBuy! < 0 || baseRatioAtBuy! > 1)) {
          throw new Error("BUY订单缺少信号时冻结的底仓比例，拒绝写入持仓台账");
        }
        const ledger: TradeLedgerEntry = {
          ...numericFill,
          id: `${intent.symbol}:${fill.tradeId}`,
          realizedPnlUsdt: null,
          ...(sellKind ? { sellKind } : {}),
          ...(baseRatioAtBuy !== null ? { baseRatioAtBuy } : {}),
        };
        this.run(
          `INSERT INTO trade_ledger(
            id, symbol, fill_id, order_id, side, time, price, qty, quote_qty,
            commission, commission_asset, commission_usdt, realized_pnl_usdt,
            sell_kind, base_ratio_at_buy
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
          ON CONFLICT(symbol, fill_id) DO NOTHING`,
          ledger.id, ledger.symbol, ledger.fillId, ledger.orderId, ledger.side,
          ledger.time, ledger.price, ledger.qty, ledger.quoteQty, ledger.commission,
          ledger.commissionAsset, ledger.commissionUsdt, ledger.sellKind ?? null,
          ledger.baseRatioAtBuy ?? null,
        );
        const storedLedgerRow = this.get(
          "SELECT * FROM trade_ledger WHERE symbol = ? AND fill_id = ?",
          ledger.symbol, ledger.fillId,
        );
        if (!storedLedgerRow) throw new Error("成交台账写入后无法读取");
        const storedLedger = parseTradeLedger(storedLedgerRow);
        if (!sameFill(storedLedger, numericFill, sellKind) ||
            storedLedger.baseRatioAtBuy !== ledger.baseRatioAtBuy) {
          throw new Error("成交台账已存在冲突内容，拒绝覆盖");
        }

        const notification = buildTradeFillNotificationEvent(numericFill, numericFill.time);
        const notificationPayload = JSON.stringify(notification);
        this.run(
          `INSERT INTO notification_outbox(
            id, payload_json, state, attempt, next_attempt_at, created_at, updated_at
          ) VALUES (?, ?, 'pending', 0, 0, ?, ?)
          ON CONFLICT(id) DO NOTHING`,
          notification.id, notificationPayload, now, now,
        );
        const storedNotification = this.get(
          "SELECT payload_json FROM notification_outbox WHERE id = ?",
          notification.id,
        );
        let storedEvent: TradeNotificationOutboxEvent | null = null;
        try {
          storedEvent = storedNotification
            ? JSON.parse(String(storedNotification.payload_json)) as TradeNotificationOutboxEvent
            : null;
        } catch {
          storedEvent = null;
        }
        if (!storedEvent || storedEvent.id !== notification.id ||
            storedEvent.type !== "confirmed_trade_fill" ||
            storedEvent.side !== numericFill.side ||
            storedEvent.symbol !== numericFill.symbol ||
            storedEvent.fillId !== numericFill.fillId ||
            storedEvent.exchangeOrderId !== numericFill.orderId ||
            storedEvent.filledQty !== numericFill.qty ||
            storedEvent.fillPrice !== numericFill.price ||
            storedEvent.quoteQty !== numericFill.quoteQty) {
          throw new Error("成交Outbox事件ID已存在但交易所成交事实不同，拒绝覆盖");
        }
      }

      const expectedCount = this.get(
        "SELECT COUNT(*) AS total FROM fills WHERE intent_id = ? AND attempt = ? AND order_id = ?",
        input.intentId, input.attempt, input.exchangeOrderId,
      );
      if (Number(expectedCount?.total ?? 0) !== input.fills.length) {
        throw new Error("成交账本数量与本次终态快照不一致，拒绝释放资金");
      }
      const consumed = intent.side === "BUY"
        ? sumDecimals([input.cumulativeQuoteQty, quoteCommission])
        : sumDecimals([input.executedQty, baseCommission]);
      if (compareDecimal(consumed, String(reservation.amount)) > 0) {
        throw new Error("实际消耗超过资金预留，保留账户锁并转人工复核");
      }
      if (input.exchangeStatus === "FILLED" && intent.side === "SELL" &&
          compareDecimal(input.executedQty, intent.amount) !== 0) {
        throw new Error("SELL FILLED数量与原始委托数量不一致，拒绝释放");
      }

      const nextState: ServerExecutionIntent["state"] = input.exchangeStatus === "FILLED"
        ? "filled"
        : compareDecimal(input.executedQty, "0") > 0
          ? "partial_terminal"
          : input.exchangeStatus === "CANCELED" ? "canceled"
            : input.exchangeStatus === "EXPIRED" || input.exchangeStatus === "EXPIRED_IN_MATCH"
              ? "expired" : "rejected";

      this.run(
        `INSERT INTO exchange_orders(
          exchange_order_id, intent_id, attempt, client_order_id, symbol, side, status,
          requested_amount, executed_qty, cumulative_quote_qty, exchange_time, exchange_update_time, reconciled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
        ON CONFLICT(exchange_order_id) DO NOTHING`,
        input.exchangeOrderId, input.intentId, input.attempt, intent.clientOrderId,
        intent.symbol, intent.side, input.exchangeStatus, intent.amount,
        input.executedQty, input.cumulativeQuoteQty, input.exchangeTerminalAt, now,
      );
      const storedOrder = this.get("SELECT * FROM exchange_orders WHERE exchange_order_id = ?", input.exchangeOrderId);
      if (!storedOrder || storedOrder.intent_id !== input.intentId ||
          Number(storedOrder.attempt) !== input.attempt || storedOrder.client_order_id !== intent.clientOrderId ||
          storedOrder.symbol !== intent.symbol || storedOrder.side !== intent.side ||
          storedOrder.status !== input.exchangeStatus ||
          storedOrder.requested_amount !== intent.amount ||
          storedOrder.executed_qty !== input.executedQty ||
          storedOrder.cumulative_quote_qty !== input.cumulativeQuoteQty ||
          Number(storedOrder.exchange_update_time) !== input.exchangeTerminalAt) {
        throw new Error("交易所订单ID已存在但订单事实冲突");
      }

      if (this.run(
        "UPDATE reservations SET consumed_amount = ?, state = 'settled', updated_at = ? WHERE intent_id = ? AND attempt = ? AND state = 'reserved'",
        consumed, now, input.intentId, input.attempt,
      ) !== 1) throw new Error("资金预留状态已变化，拒绝结算");
      if (this.run(
        `UPDATE order_intents SET state = ?, exchange_order_id = ?, exchange_terminal_at = ?,
          fills_reconciled_at = ?, updated_at = ?, last_error = NULL
          WHERE intent_id = ? AND attempt = ? AND state IN ('submitting', 'unknown', 'reconciling')`,
        nextState, input.exchangeOrderId, input.exchangeTerminalAt,
        Math.max(now, input.exchangeTerminalAt), now, input.intentId, input.attempt,
      ) !== 1) throw new Error("订单状态已变化，拒绝终态写入");
      if (this.run(
        "UPDATE order_attempts SET state = ?, exchange_order_id = ?, updated_at = ? WHERE intent_id = ? AND attempt = ? AND lease_token = ?",
        nextState, input.exchangeOrderId, now, input.intentId, input.attempt, input.leaseToken,
      ) !== 1) throw new Error("订单attempt租约已变化，拒绝终态写入");
      if (this.run(
        "DELETE FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        input.intentId, input.attempt, input.leaseToken,
      ) !== 1) throw new Error("账户锁已变化，拒绝释放");
      this.run(
        "INSERT INTO audit_events(intent_id, event_type, created_at) VALUES (?, 'intent_terminal_reconciled_and_released', ?)",
        input.intentId, now,
      );
      const updated = this.get("SELECT * FROM order_intents WHERE intent_id = ?", input.intentId);
      if (!updated) throw new Error("订单终态写入后无法读取");
      return parseIntent(updated);
    });
  }

  async markManualReview(input: ExecutionLeaseInput & { reason: string }): Promise<void> {
    if (!validTime(input.now) || !input.reason) throw new Error("人工复核状态参数无效");
    this.transaction(() => {
      const lock = this.get(
        "SELECT lease_until FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        input.intentId, input.attempt, input.leaseToken,
      );
      if (!lock || Number(lock.lease_until) <= input.now) throw new Error("账户租约已失效，拒绝写入人工复核状态");
      this.run(
        "UPDATE order_intents SET state = 'manual_review', last_error = ?, updated_at = ? WHERE intent_id = ? AND attempt = ?",
        input.reason.slice(0, 500), input.now, input.intentId, input.attempt,
      );
      this.run(
        "UPDATE order_attempts SET state = 'manual_review', updated_at = ? WHERE intent_id = ? AND attempt = ? AND lease_token = ?",
        input.now, input.intentId, input.attempt, input.leaseToken,
      );
      this.run(
        "UPDATE reservations SET state = 'manual_review', updated_at = ? WHERE intent_id = ? AND attempt = ? AND state = 'reserved'",
        input.now, input.intentId, input.attempt,
      );
      this.run(
        "INSERT INTO audit_events(intent_id, event_type, payload_hash, created_at) VALUES (?, 'intent_manual_review', ?, ?)",
        input.intentId, input.reason.slice(0, 160), input.now,
      );
      // 故意保留account_lock和资金预留，等待人工核对。
    });
  }

  private async enqueueTask(input: SchedulerTaskInput, now: number): Promise<{ created: boolean }> {
    if (!validateSchedulerTaskInput(input, now)) throw new Error("调度任务输入无效");
    return this.transaction(() => {
      const created = this.run(
        `INSERT INTO scheduler_tasks(
          task_id, task_type, due_at, state, attempt, next_attempt_at, created_at, updated_at
        ) VALUES (?, ?, ?, 'pending', 0, 0, ?, ?)
        ON CONFLICT(task_id) DO NOTHING`,
        input.taskId, input.taskType, input.dueAt, now, now,
      );
      const existing = this.get("SELECT task_type, due_at FROM scheduler_tasks WHERE task_id = ?", input.taskId);
      if (!existing || existing.task_type !== input.taskType || Number(existing.due_at) !== input.dueAt) {
        throw new Error("调度taskId已存在但任务内容冲突");
      }
      return { created: created === 1 };
    });
  }

  private async claimDueTasks(input: {
    now: number; leaseMs: number; limit: number; taskType?: SchedulerTaskInput["taskType"];
  }): Promise<SchedulerTaskLease[]> {
    if (!validTime(input.now) || !Number.isSafeInteger(input.leaseMs) ||
        input.leaseMs < 1_000 || input.leaseMs > 120_000 ||
        !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new Error("调度任务领取参数无效");
    }
    return this.transaction(() => {
      const rows = this.all(
        `SELECT * FROM scheduler_tasks
         WHERE state = 'pending' AND due_at <= ? AND next_attempt_at <= ?
           AND (? IS NULL OR task_type = ?)
         ORDER BY MAX(due_at, next_attempt_at), created_at
         LIMIT ?`,
        input.now, input.now, input.taskType ?? null, input.taskType ?? null, input.limit,
      );
      const claimed: SchedulerTaskLease[] = [];
      for (const row of rows) {
        const attempt = Number(row.attempt) + 1;
        const leaseToken = randomUUID();
        const leaseUntil = input.now + input.leaseMs;
        const changed = this.run(
          `UPDATE scheduler_tasks
           SET state = 'leased', attempt = ?, lease_token = ?, lease_until = ?, updated_at = ?
           WHERE task_id = ? AND state = 'pending' AND attempt = ?
             AND due_at <= ? AND next_attempt_at <= ?`,
          attempt, leaseToken, leaseUntil, input.now, String(row.task_id),
          Number(row.attempt), input.now, input.now,
        );
        if (changed !== 1) continue;
        claimed.push({
          taskId: String(row.task_id),
          taskType: String(row.task_type) as SchedulerTaskLease["taskType"],
          dueAt: Number(row.due_at),
          attempt,
          leaseToken,
          leaseUntil,
        });
      }
      return claimed;
    });
  }

  private async renewTaskLease(lease: SchedulerTaskLease, now: number, leaseMs: number): Promise<boolean> {
    if (!validTime(now) || !Number.isSafeInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 120_000) {
      throw new Error("调度租约续期参数无效");
    }
    return this.run(
      `UPDATE scheduler_tasks SET lease_until = ?, updated_at = ?
       WHERE task_id = ? AND state = 'leased' AND attempt = ?
         AND lease_token = ? AND lease_until > ?`,
      now + leaseMs, now, lease.taskId, lease.attempt, lease.leaseToken, now,
    ) === 1;
  }

  private async ackTask(lease: SchedulerTaskLease, now: number): Promise<boolean> {
    if (!validTime(now)) throw new Error("调度任务确认时间无效");
    const changed = this.run(
      `UPDATE scheduler_tasks
       SET state = 'completed', lease_until = NULL, next_attempt_at = 0,
           last_error = NULL, updated_at = ?
       WHERE task_id = ? AND state = 'leased' AND attempt = ?
         AND lease_token = ? AND lease_until > ?`,
      now, lease.taskId, lease.attempt, lease.leaseToken, now,
    );
    if (changed === 1) return true;
    const existing = this.get(
      "SELECT state, attempt, lease_token FROM scheduler_tasks WHERE task_id = ?",
      lease.taskId,
    );
    return existing?.state === "completed" &&
      Number(existing.attempt) === lease.attempt &&
      existing.lease_token === lease.leaseToken;
  }

  private async retryTask(
    lease: SchedulerTaskLease,
    now: number,
    reason: string,
  ): Promise<"pending" | "manual_review" | "lease_lost"> {
    if (!validTime(now) || !reason) throw new Error("调度任务重试参数无效");
    return this.transaction(() => {
      const current = this.get("SELECT * FROM scheduler_tasks WHERE task_id = ?", lease.taskId);
      if (!current || current.state !== "leased" || Number(current.attempt) !== lease.attempt ||
          current.lease_token !== lease.leaseToken || Number(current.lease_until) <= now) {
        return "lease_lost";
      }
      const retryAt = schedulerTaskRetryAt(lease.attempt, now);
      if (retryAt === null) {
        this.run(
          `UPDATE scheduler_tasks SET state = 'manual_review', lease_token = NULL,
           lease_until = NULL, last_error = ?, updated_at = ?
           WHERE task_id = ? AND state = 'leased' AND attempt = ? AND lease_token = ?`,
          reason.slice(0, 500), now, lease.taskId, lease.attempt, lease.leaseToken,
        );
        this.markReconcileTaskManualReview(lease.taskId, reason, now);
        return "manual_review";
      }
      this.run(
        `UPDATE scheduler_tasks SET state = 'pending', lease_token = NULL,
         lease_until = NULL, next_attempt_at = ?, last_error = ?, updated_at = ?
         WHERE task_id = ? AND state = 'leased' AND attempt = ? AND lease_token = ?`,
        retryAt, reason.slice(0, 500), now, lease.taskId, lease.attempt, lease.leaseToken,
      );
      return "pending";
    });
  }

  private async deferTask(
    lease: SchedulerTaskLease,
    now: number,
    delayMs: number,
    reason: string,
  ): Promise<boolean> {
    if (!validTime(now) || !Number.isSafeInteger(delayMs) || delayMs < 5_000 || delayMs > 300_000 ||
        !reason.trim()) throw new Error("开放订单调度延后参数无效");
    return this.transaction(() => {
      const changed = this.run(
        `UPDATE scheduler_tasks SET state = 'pending', attempt = 0, lease_token = NULL,
         lease_until = NULL, next_attempt_at = ?, last_error = ?, updated_at = ?
         WHERE task_id = ? AND state = 'leased' AND attempt = ? AND lease_token = ? AND lease_until > ?`,
        now + delayMs, reason.slice(0, 500), now, lease.taskId, lease.attempt, lease.leaseToken, now,
      );
      return changed === 1;
    });
  }

  private async recoverExpiredTasks(now: number): Promise<number> {
    if (!validTime(now)) throw new Error("过期调度租约恢复时间无效");
    return this.transaction(() => {
      const rows = this.all(
        "SELECT task_id, attempt FROM scheduler_tasks WHERE state = 'leased' AND lease_until <= ? ORDER BY lease_until LIMIT 500",
        now,
      );
      let recovered = 0;
      for (const row of rows) {
        const attempt = Number(row.attempt);
        const decision = expiredSchedulerLeaseDecision(attempt, now);
        if (decision.state === "manual_review") {
          const taskId = String(row.task_id);
          recovered += this.run(
            `UPDATE scheduler_tasks SET state = 'manual_review', lease_token = NULL,
             lease_until = NULL, last_error = '租约过期且达到最大尝试次数', updated_at = ?
             WHERE task_id = ? AND state = 'leased' AND attempt = ? AND lease_until <= ?`,
            now, taskId, attempt, now,
          );
          this.markReconcileTaskManualReview(taskId, "对账任务租约过期且达到最大尝试次数", now);
        } else {
          recovered += this.run(
            `UPDATE scheduler_tasks SET state = 'pending', lease_token = NULL,
             lease_until = NULL, next_attempt_at = ?, last_error = '租约过期，等待退避后重试',
             updated_at = ? WHERE task_id = ? AND state = 'leased' AND attempt = ? AND lease_until <= ?`,
            decision.nextAttemptAt, now, String(row.task_id), attempt, now,
          );
        }
      }
      return recovered;
    });
  }

  private markReconcileTaskManualReview(taskId: string, reason: string, now: number): void {
    if (!taskId.startsWith("reconcile:")) return;
    const intentId = taskId.slice("reconcile:".length);
    if (!intentId) return;
    this.run(
      `UPDATE order_intents SET state = 'manual_review', last_error = ?, updated_at = ?
       WHERE intent_id = ? AND state IN ('submitting', 'unknown', 'reconciling', 'partial_open')`,
      reason.slice(0, 500), now, intentId,
    );
    this.run(
      `UPDATE order_attempts SET state = 'manual_review', updated_at = ?
       WHERE intent_id = ? AND attempt = (
         SELECT attempt FROM order_intents WHERE intent_id = ?
       )`,
      now, intentId, intentId,
    );
    this.run(
      "UPDATE reservations SET state = 'manual_review', updated_at = ? WHERE intent_id = ? AND state = 'reserved'",
      now, intentId,
    );
    // account_lock保留，直到人工核对后显式解锁。
  }

  private async reserveSellEvent(record: SellEventRecord): Promise<{ record: SellEventRecord; created: boolean }> {
    if (!record.eventKey || !record.symbol || !record.kind ||
        !Number.isFinite(record.requestedQty) || record.requestedQty <= 0 ||
        !validTime(record.createdAt) || !validTime(record.updatedAt) ||
        !Array.isArray(record.fillIds) || !record.fillIds.every((id) => typeof id === "string")) {
      throw new Error("卖出事件字段无效");
    }
    return this.transaction(() => {
      const created = this.run(
        `INSERT INTO sell_events(
          event_key, symbol, kind, status, requested_qty, filled_qty, created_at, updated_at,
          exchange_order_id, client_order_id, fill_ids_json, last_error,
          exchange_terminal_status, fill_reconcile_completed_at, lot_step_size
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(event_key) DO NOTHING`,
        record.eventKey, record.symbol, record.kind, record.status, record.requestedQty,
        record.filledQty ?? null, record.createdAt, record.updatedAt, record.exchangeOrderId,
        record.clientOrderId ?? null, JSON.stringify(record.fillIds), record.lastError,
        record.exchangeTerminalStatus ?? null, record.fillReconcileCompletedAt ?? null,
        record.lotStepSize ?? null,
      );
      const existing = this.get("SELECT * FROM sell_events WHERE event_key = ?", record.eventKey);
      if (!existing || existing.symbol !== record.symbol || existing.kind !== record.kind ||
          Number(existing.requested_qty) !== record.requestedQty) {
        throw new Error("卖出事件幂等键冲突，拒绝覆盖不同事件");
      }
      return { record: parseSellEvent(existing), created: created === 1 };
    });
  }

  private async updateSellEvent(record: SellEventRecord): Promise<void> {
    this.transaction(() => {
      const row = this.get("SELECT * FROM sell_events WHERE event_key = ?", record.eventKey);
      if (!row) throw new Error("卖出事件不存在");
      const current = parseSellEvent(row);
      const transitions: Record<SellEventRecord["status"], SellEventRecord["status"][]> = {
        pending: ["pending", "reconcile_required", "partially_filled", "executed", "blocked"],
        reconcile_required: ["reconcile_required", "partially_filled", "executed", "blocked"],
        partially_filled: ["partially_filled", "reconcile_required", "executed", "blocked"],
        blocked: ["blocked"],
        executed: ["executed"],
      };
      if (!transitions[current.status].includes(record.status) ||
          current.symbol !== record.symbol || current.kind !== record.kind ||
          current.requestedQty !== record.requestedQty ||
          (current.exchangeOrderId && current.exchangeOrderId !== record.exchangeOrderId) ||
          (current.clientOrderId && current.clientOrderId !== record.clientOrderId) ||
          ((record.status === "executed" || record.status === "partially_filled") && record.fillIds.length === 0)) {
        throw new Error("卖出事件状态转换、数量或订单标识冲突");
      }
      const fillIds = [...new Set([...current.fillIds, ...record.fillIds])];
      this.run(
        `UPDATE sell_events SET status = ?, filled_qty = ?, updated_at = ?, exchange_order_id = ?,
          client_order_id = ?, fill_ids_json = ?, last_error = ?, exchange_terminal_status = ?,
          fill_reconcile_completed_at = ?, lot_step_size = ?
          WHERE event_key = ?`,
        record.status, record.filledQty ?? null, record.updatedAt, record.exchangeOrderId,
        record.clientOrderId ?? null, JSON.stringify(fillIds), record.lastError,
        record.exchangeTerminalStatus ?? null, record.fillReconcileCompletedAt ?? null,
        record.lotStepSize ?? null, record.eventKey,
      );
    });
  }

  private async listSellEvents(): Promise<SellEventRecord[]> {
    return this.all("SELECT * FROM sell_events ORDER BY created_at ASC").map(parseSellEvent);
  }

  private async claimSellEventForSubmission(
    eventKey: string,
    clientOrderId: string,
    now = Date.now(),
  ): Promise<SellEventRecord> {
    if (!eventKey || !/^[A-Za-z0-9_-]{1,36}$/.test(clientOrderId) || !validTime(now)) {
      throw new Error("卖出事件或客户端订单ID无效");
    }
    return this.transaction(() => {
      const row = this.get("SELECT * FROM sell_events WHERE event_key = ?", eventKey);
      if (!row) throw new Error("卖出事件不存在");
      const current = parseSellEvent(row);
      if (current.status !== "pending" || current.clientOrderId || current.exchangeOrderId) {
        throw new Error("卖出事件已被领取或已有订单标识；必须先对账，禁止重复提交");
      }
      this.run(
        "UPDATE sell_events SET status = 'reconcile_required', client_order_id = ?, last_error = ?, updated_at = ? WHERE event_key = ? AND status = 'pending' AND client_order_id IS NULL AND exchange_order_id IS NULL",
        clientOrderId, "卖单提交状态待Binance对账；禁止再次提交", now, eventKey,
      );
      const updated = this.get("SELECT * FROM sell_events WHERE event_key = ?", eventKey);
      if (!updated) throw new Error("领取卖出事件后无法读取");
      return parseSellEvent(updated);
    });
  }

  private async bindSellEventToExchangeOrder(
    eventKey: string,
    exchangeOrderId: string,
    now = Date.now(),
  ): Promise<SellEventRecord> {
    if (!eventKey || !/^[0-9]{1,32}$/.test(exchangeOrderId) || !validTime(now)) {
      throw new Error("卖出事件或Binance订单ID无效");
    }
    return this.transaction(() => {
      const row = this.get("SELECT * FROM sell_events WHERE event_key = ?", eventKey);
      if (!row) throw new Error("卖出事件不存在");
      const current = parseSellEvent(row);
      if (!["pending", "reconcile_required", "partially_filled"].includes(current.status) ||
          (current.exchangeOrderId && current.exchangeOrderId !== exchangeOrderId)) {
        throw new Error("卖出事件状态不允许绑定订单，或订单ID已绑定");
      }
      this.run(
        "UPDATE sell_events SET exchange_order_id = ?, updated_at = ?, last_error = NULL WHERE event_key = ?",
        exchangeOrderId, now, eventKey,
      );
      const updated = this.get("SELECT * FROM sell_events WHERE event_key = ?", eventKey);
      if (!updated) throw new Error("绑定卖出订单后无法读取");
      return parseSellEvent(updated);
    });
  }

  private async listTradeLedger(): Promise<TradeLedgerEntry[]> {
    return this.all("SELECT * FROM trade_ledger ORDER BY time ASC, id ASC").map(parseTradeLedger);
  }

  private async recordConfirmedSellFill(
    fill: ExecutionFill,
    sellKind: NonNullable<TradeLedgerEntry["sellKind"]>,
  ): Promise<{ recorded: boolean; ledger: TradeLedgerEntry }> {
    if (fill.side !== "SELL" || !fill.fillId || !fill.orderId || !fill.symbol ||
        !["take_profit", "indicator_profit", "trail_stop", "base_reduce"].includes(sellKind) ||
        ![fill.time, fill.price, fill.qty, fill.quoteQty, fill.commission, fill.commissionUsdt].every(Number.isFinite) ||
        fill.time <= 0 || fill.price <= 0 || fill.qty <= 0 || fill.quoteQty <= 0 ||
        fill.commission < 0 || fill.commissionUsdt < 0) {
      throw new Error("已确认卖出成交字段无效");
    }
    return this.transaction(() => {
      const id = `${fill.symbol}:${fill.fillId}`;
      const existingFill = this.get("SELECT * FROM fills WHERE symbol = ? AND trade_id = ?", fill.symbol, fill.fillId);
      const existingLedgerRow = this.get("SELECT * FROM trade_ledger WHERE symbol = ? AND fill_id = ?", fill.symbol, fill.fillId);
      if (existingFill || existingLedgerRow) {
        if (!existingFill || !existingLedgerRow) {
          throw new Error("成交去重索引与台账记录不一致，暂停卖出记账");
        }
        const existingLedger = parseTradeLedger(existingLedgerRow);
        if (!sameFill(existingLedger, fill, sellKind) ||
            existingFill.order_id !== fill.orderId || existingFill.side !== "SELL" ||
            existingFill.price !== String(fill.price) || existingFill.qty !== String(fill.qty) ||
            existingFill.quote_qty !== String(fill.quoteQty) ||
            existingFill.commission !== String(fill.commission) ||
            existingFill.commission_asset !== fill.commissionAsset) {
          throw new Error("已入账的Binance成交ID再次返回不同内容或卖出分类，暂停记账");
        }
        return { recorded: false, ledger: existingLedger };
      }
      this.run(
        `INSERT INTO fills(
          symbol, trade_id, intent_id, attempt, order_id, side, price, qty, quote_qty,
          commission, commission_asset, commission_usdt, filled_at, sell_kind
        ) VALUES (?, ?, NULL, NULL, ?, 'SELL', ?, ?, ?, ?, ?, ?, ?, ?)`,
        fill.symbol, fill.fillId, fill.orderId, String(fill.price), String(fill.qty),
        String(fill.quoteQty), String(fill.commission), fill.commissionAsset,
        String(fill.commissionUsdt), fill.time, sellKind,
      );
      this.run(
        `INSERT INTO trade_ledger(
          id, symbol, fill_id, order_id, side, time, price, qty, quote_qty,
          commission, commission_asset, commission_usdt, realized_pnl_usdt, sell_kind
        ) VALUES (?, ?, ?, ?, 'SELL', ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        id, fill.symbol, fill.fillId, fill.orderId, fill.time, fill.price, fill.qty,
        fill.quoteQty, fill.commission, fill.commissionAsset, fill.commissionUsdt, sellKind,
      );
      const orderFills = this.all(
        "SELECT qty, quote_qty, commission_usdt FROM fills WHERE symbol = ? AND order_id = ? AND side = 'SELL'",
        fill.symbol, fill.orderId,
      );
      const cumulativeQty = sumDecimals(orderFills.map((row) => String(row.qty)));
      const cumulativeQuote = sumDecimals(orderFills.map((row) => String(row.quote_qty)));
      const cumulativeFees = sumDecimals(orderFills.map((row) => String(row.commission_usdt)));
      const ledgerRows = this.all(
        "SELECT * FROM trade_ledger WHERE symbol = ? ORDER BY time ASC, order_id ASC, fill_id ASC",
        fill.symbol,
      ).map(parseTradeLedger);
      let position: ReturnType<typeof replayPositionLedger> | null = null;
      try {
        position = replayPositionLedger(ledgerRows, "USDT");
      } catch {
        // 真实成交必须先入账；历史BUY缺失或仓位分类不一致时，不伪造盈亏/持仓数。
        position = null;
      }
      const businessSnapshot: TradeFillBusinessSnapshot = {
        side: "SELL",
        sellKind,
        cumulativeFilledQty: cumulativeQty,
        cumulativeQuoteQty: cumulativeQuote,
        cumulativeCommissionUsdt: cumulativeFees,
        averageFillPrice: divideDecimals(cumulativeQuote, cumulativeQty),
        realizedPnlUsdt: position?.realizedPnlUsdt ?? null,
        remainingPositionQty: position?.totalQty ?? null,
        accountingAvailable: position !== null,
      };
      const notification = buildTradeFillNotificationEvent(fill, fill.time, businessSnapshot);
      this.run(
        `INSERT INTO notification_outbox(
          id, payload_json, state, attempt, next_attempt_at, created_at, updated_at
        ) VALUES (?, ?, 'pending', 0, 0, ?, ?)`,
        notification.id, JSON.stringify(notification), notification.createdAt, notification.updatedAt,
      );
      const ledger = this.get("SELECT * FROM trade_ledger WHERE id = ?", id);
      if (!ledger) throw new Error("卖出成交写入后无法读取台账");
      return { recorded: true, ledger: parseTradeLedger(ledger) };
    });
  }

  private async recordConfirmedBuyFill(input: {
    fill: {
      tradeId: string;
      orderId: string;
      symbol: string;
      price: string;
      qty: string;
      quoteQty: string;
      commission: string;
      commissionUsdt: string;
      commissionAsset: string;
      filledAt: number;
    };
    intentId: string;
    attempt: number;
    leaseToken: string;
    schedulerLease: SchedulerTaskLease;
    now: number;
  }): Promise<{ recorded: boolean; ledger: TradeLedgerEntry }> {
    const raw = input.fill;
    if (!/^[0-9]{1,32}$/.test(raw.tradeId) || !/^[0-9]{1,32}$/.test(raw.orderId) ||
        !/^[A-Z0-9]{5,24}$/.test(raw.symbol) || !/^[A-Z0-9]{2,12}$/.test(raw.commissionAsset) ||
        !validTime(raw.filledAt) || !validTime(input.now) ||
        !input.intentId || !Number.isSafeInteger(input.attempt) || input.attempt <= 0 || !input.leaseToken) {
      throw new Error("开放BUY订单真实成交身份字段无效");
    }
    for (const [name, value] of Object.entries({
      price: raw.price, qty: raw.qty, quoteQty: raw.quoteQty,
      commission: raw.commission, commissionUsdt: raw.commissionUsdt,
    })) decimal(value);
    if (compareDecimal(raw.price, "0") <= 0 || compareDecimal(raw.qty, "0") <= 0 ||
        compareDecimal(raw.quoteQty, "0") <= 0 || compareDecimal(raw.commission, "0") < 0 ||
        compareDecimal(raw.commissionUsdt, "0") < 0) {
      throw new Error("开放BUY订单成交价格/数量/金额/手续费无效");
    }
    const fill: ExecutionFill = {
      fillId: raw.tradeId,
      orderId: raw.orderId,
      symbol: raw.symbol,
      side: "BUY",
      time: raw.filledAt,
      price: Number(raw.price),
      qty: Number(raw.qty),
      quoteQty: Number(raw.quoteQty),
      commission: Number(raw.commission),
      commissionAsset: raw.commissionAsset,
      commissionUsdt: Number(raw.commissionUsdt),
    };
    if (![fill.price, fill.qty, fill.quoteQty, fill.commission, fill.commissionUsdt].every(Number.isFinite)) {
      throw new Error("开放BUY成交超出本地台账数值范围");
    }

    return this.transaction(() => {
      const lock = this.get(
        "SELECT * FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        input.intentId, input.attempt, input.leaseToken,
      );
      if (!lock || Number(lock.lease_until) <= input.now) throw new Error("BUY成交入账账户租约不匹配或已过期");
      const task = this.get("SELECT * FROM scheduler_tasks WHERE task_id = ?", input.schedulerLease.taskId);
      if (!task || input.schedulerLease.taskType !== "reconcile_intent" ||
          input.schedulerLease.taskId !== "reconcile:" + input.intentId ||
          task.state !== "leased" || Number(task.attempt) !== input.schedulerLease.attempt ||
          task.lease_token !== input.schedulerLease.leaseToken ||
          Number(task.lease_until) <= input.now) {
        throw new Error("BUY成交入账调度租约fencing校验失败");
      }
      const intentRow = this.get(
        "SELECT * FROM order_intents WHERE intent_id = ? AND attempt = ?",
        input.intentId, input.attempt,
      );
      if (!intentRow || intentRow.side !== "BUY" ||
          !["submitting", "unknown", "reconciling"].includes(String(intentRow.state)) ||
          !intentRow.client_order_id || intentRow.symbol !== raw.symbol) {
        throw new Error("BUY成交与本地订单意图不匹配");
      }
      const intent = parseIntent(intentRow);
      if (intent.exchangeOrderId && intent.exchangeOrderId !== raw.orderId) {
        throw new Error("同一BUY clientOrderId关联了不同Binance订单ID");
      }
      if (!Number.isFinite(intent.baseRatioAtSignal) ||
          (intent.baseRatioAtSignal as number) < 0 || (intent.baseRatioAtSignal as number) > 1) {
        throw new Error("BUY订单缺少冻结的策略底仓比例，拒绝成交入账");
      }
      const reservation = this.get(
        "SELECT * FROM reservations WHERE intent_id = ? AND attempt = ?",
        input.intentId, input.attempt,
      );
      if (!reservation || reservation.state !== "reserved" || reservation.asset !== "USDT" ||
          lock.asset !== "USDT" ||
          compareDecimal(String(reservation.amount), intent.amount) !== 0 ||
          compareDecimal(String(lock.reserved_amount), String(reservation.amount)) !== 0) {
        throw new Error("BUY资金预留与订单意图不一致，拒绝成交入账");
      }

      const existingFill = this.get(
        "SELECT * FROM fills WHERE symbol = ? AND trade_id = ?",
        raw.symbol, raw.tradeId,
      );
      const existingLedgerRow = this.get(
        "SELECT * FROM trade_ledger WHERE symbol = ? AND fill_id = ?",
        raw.symbol, raw.tradeId,
      );
      if (existingFill || existingLedgerRow) {
        if (!existingFill || !existingLedgerRow) throw new Error("BUY成交fill与台账存在不一致孤儿记录");
        const existingLedger = parseTradeLedger(existingLedgerRow);
        if (!sameFill(existingLedger, fill, null) ||
            existingFill.intent_id !== input.intentId ||
            Number(existingFill.attempt) !== input.attempt ||
            existingFill.order_id !== raw.orderId || existingFill.side !== "BUY" ||
            existingFill.price !== raw.price || existingFill.qty !== raw.qty ||
            existingFill.quote_qty !== raw.quoteQty || existingFill.commission !== raw.commission ||
            existingFill.commission_asset !== raw.commissionAsset ||
            existingFill.commission_usdt !== raw.commissionUsdt ||
            existingLedger.baseRatioAtBuy !== intent.baseRatioAtSignal) {
          throw new Error("重复BUY tradeId返回冲突数据，拒绝覆盖");
        }
        return { recorded: false, ledger: existingLedger };
      }

      const previousFills = this.all(
        "SELECT quote_qty, commission_usdt FROM fills WHERE intent_id = ? AND attempt = ? AND order_id = ?",
        input.intentId, input.attempt, raw.orderId,
      );
      const consumed = sumDecimals([
        ...previousFills.map((row) => String(row.quote_qty)),
        raw.quoteQty,
        ...previousFills.map((row) => String(row.commission_usdt)),
        raw.commissionUsdt,
      ]);
      if (compareDecimal(consumed, String(reservation.amount)) > 0) {
        throw new Error("BUY GTC累计成交金额及USDT手续费超过资金预留");
      }

      this.run(
        "UPDATE order_intents SET exchange_order_id = ?, updated_at = ? WHERE intent_id = ? AND attempt = ?",
        raw.orderId, input.now, input.intentId, input.attempt,
      );
      this.run(
        "INSERT INTO fills(symbol, trade_id, intent_id, attempt, order_id, side, price, qty, quote_qty, commission, commission_asset, commission_usdt, filled_at, sell_kind) VALUES (?, ?, ?, ?, ?, 'BUY', ?, ?, ?, ?, ?, ?, ?, NULL)",
        raw.symbol, raw.tradeId, input.intentId, input.attempt, raw.orderId,
        raw.price, raw.qty, raw.quoteQty, raw.commission, raw.commissionAsset,
        raw.commissionUsdt, raw.filledAt,
      );
      const id = raw.symbol + ":" + raw.tradeId;
      this.run(
        "INSERT INTO trade_ledger(id, symbol, fill_id, order_id, side, time, price, qty, quote_qty, commission, commission_asset, commission_usdt, realized_pnl_usdt, sell_kind, base_ratio_at_buy) VALUES (?, ?, ?, ?, 'BUY', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)",
        id, raw.symbol, raw.tradeId, raw.orderId, raw.filledAt, fill.price, fill.qty,
        fill.quoteQty, fill.commission, fill.commissionAsset, fill.commissionUsdt,
        intent.baseRatioAtSignal as number,
      );
      const orderFills = this.all(
        "SELECT qty, quote_qty, commission_usdt FROM fills WHERE intent_id = ? AND attempt = ? AND order_id = ? AND side = 'BUY'",
        input.intentId, input.attempt, raw.orderId,
      );
      const cumulativeQty = sumDecimals(orderFills.map((row) => String(row.qty)));
      const cumulativeQuote = sumDecimals(orderFills.map((row) => String(row.quote_qty)));
      const cumulativeFees = sumDecimals(orderFills.map((row) => String(row.commission_usdt)));
      const consumedBudget = sumDecimals([cumulativeQuote, cumulativeFees]);
      const businessSnapshot: TradeFillBusinessSnapshot = {
        side: "BUY",
        strategyTier: intent.strategyTier ?? null,
        plannedUsdt: intent.amount,
        cumulativeFilledQty: cumulativeQty,
        cumulativeQuoteQty: cumulativeQuote,
        cumulativeCommissionUsdt: cumulativeFees,
        averageFillPrice: divideDecimals(cumulativeQuote, cumulativeQty),
        remainingBudgetUsdt: subtractDecimals(intent.amount, consumedBudget),
      };
      const notification = buildTradeFillNotificationEvent(fill, fill.time, businessSnapshot);
      const payload = JSON.stringify(notification);
      this.run(
        "INSERT INTO notification_outbox(id, payload_json, state, attempt, next_attempt_at, created_at, updated_at) VALUES (?, ?, 'pending', 0, 0, ?, ?)",
        notification.id, payload, input.now, input.now,
      );
      const stored = this.get("SELECT * FROM trade_ledger WHERE id = ?", id);
      if (!stored) throw new Error("BUY成交台账写入后无法读取");
      const ledger = parseTradeLedger(stored);
      if (!sameFill(ledger, fill, null) || ledger.baseRatioAtBuy !== intent.baseRatioAtSignal) {
        throw new Error("BUY成交台账写入后校验失败");
      }
      return { recorded: true, ledger };
    });
  }

  async countExecutionManualReview(): Promise<number> {
    const row = this.get(
      `SELECT
        (SELECT COUNT(*) FROM order_intents WHERE state = 'manual_review') +
        (SELECT COUNT(*) FROM sell_events WHERE status = 'blocked') +
        (SELECT COUNT(*) FROM reservations WHERE state = 'manual_review') +
        (SELECT COUNT(*) FROM reservations r
          LEFT JOIN order_intents i ON i.intent_id = r.intent_id
          WHERE r.state = 'reserved' AND (
            i.intent_id IS NULL OR
            i.state NOT IN ('reserved', 'submitting', 'unknown', 'reconciling', 'partial_open') OR
            NOT EXISTS (
              SELECT 1 FROM account_lock l
              WHERE l.singleton = 1 AND l.intent_id = r.intent_id AND l.attempt = r.attempt
            )
          )) +
        (SELECT COUNT(*) FROM account_lock l
          LEFT JOIN order_intents i ON i.intent_id = l.intent_id
          WHERE i.intent_id IS NULL OR i.attempt != l.attempt OR
            i.state NOT IN ('reserved', 'submitting', 'unknown', 'reconciling', 'partial_open')
        ) AS total`,
    );
    const total = Number(row?.total ?? 0);
    if (!Number.isSafeInteger(total) || total < 0) {
      throw new Error("SQLite执行人工复核计数无效");
    }
    return total;
  }

  private async enqueueSystemAlert(event: SystemAlertNotificationEvent): Promise<{ created: boolean }> {
    if (!event || event.type !== "system_alert" || event.severity !== "critical" ||
        !event.id.startsWith("trader-alert:") || !event.title.trim() ||
        !event.message.trim() || event.message.length > 2_000 ||
        !validTime(event.occurredAt) || !validTime(event.createdAt) ||
        !validTime(event.updatedAt)) {
      throw new Error("Trader系统告警Outbox事件无效");
    }
    const payload = JSON.stringify(event);
    return this.transaction(() => {
      const created = this.run(
        `INSERT INTO notification_outbox(
          id, payload_json, state, attempt, next_attempt_at, created_at, updated_at
        ) VALUES (?, ?, 'pending', 0, 0, ?, ?)
        ON CONFLICT(id) DO NOTHING`,
        event.id, payload, event.createdAt, event.updatedAt,
      );
      const stored = this.get("SELECT payload_json FROM notification_outbox WHERE id = ?", event.id);
      if (!stored || stored.payload_json !== payload) {
        throw new Error("Trader系统告警Outbox幂等键冲突，拒绝覆盖");
      }
      return { created: created === 1 };
    });
  }

  private async claimDueNotifications(input: {
    now: number; leaseMs: number; limit: number; eventTypes?: Array<TradeNotificationOutboxEvent["type"]>;
  }): Promise<NotificationOutboxLease[]> {
    if (!validTime(input.now) || !Number.isSafeInteger(input.leaseMs) ||
        input.leaseMs < 1_000 || input.leaseMs > 120_000 ||
        !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new Error("Outbox领取参数无效");
    }
    return this.transaction(() => {
      if (input.eventTypes?.length) {
        this.run(
          `UPDATE notification_outbox
           SET state = 'manual_review', lease_token = NULL, lease_until = NULL,
               last_error = 'Outbox载荷JSON损坏', updated_at = ?
           WHERE next_attempt_at <= ?
             AND (state = 'pending' OR (state = 'leased' AND lease_until <= ?))
             AND json_valid(payload_json) = 0`,
          input.now, input.now, input.now,
        );
      }
      const typeFilter = input.eventTypes?.length
        ? `AND CASE WHEN json_valid(payload_json) = 1
                    THEN json_extract(payload_json, '$.type')
                    ELSE '' END IN (${input.eventTypes.map(() => "?").join(", ")})`
        : "";
      const rows = this.all(
        `SELECT * FROM notification_outbox
         WHERE next_attempt_at <= ?
           AND (state = 'pending' OR (state = 'leased' AND lease_until <= ?))
           ${typeFilter}
         ORDER BY created_at ASC LIMIT ?`,
        input.now, input.now, ...(input.eventTypes ?? []), input.limit,
      );
      const leases: NotificationOutboxLease[] = [];
      for (const row of rows) {
        const id = String(row.id);
        let payload: TradeNotificationOutboxEvent;
        try {
          payload = JSON.parse(String(row.payload_json)) as TradeNotificationOutboxEvent;
        } catch {
          this.run(
            "UPDATE notification_outbox SET state = 'manual_review', lease_token = NULL, lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ?",
            "Outbox载荷JSON损坏", input.now, id,
          );
          continue;
        }
        const validFill = payload?.type === "confirmed_trade_fill" &&
          (payload.side === "BUY" || payload.side === "SELL") &&
          !!payload.symbol && !!payload.fillId && !!payload.exchangeOrderId;
        const validAlert = payload?.type === "system_alert" &&
          payload.severity === "critical" && !!payload.title?.trim() &&
          !!payload.message?.trim() && payload.message.length <= 2_000 &&
          validTime(payload.occurredAt ?? 0);
        if (!payload || payload.id !== id || (!validFill && !validAlert)) {
          this.run(
            "UPDATE notification_outbox SET state = 'manual_review', lease_token = NULL, lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ?",
            "Outbox载荷身份字段无效", input.now, id,
          );
          continue;
        }
        if (input.eventTypes?.length && !input.eventTypes.includes(payload.type)) continue;
        const attempt = Number(row.attempt) + 1;
        const leaseToken = randomUUID();
        const leaseUntil = input.now + input.leaseMs;
        const changed = this.run(
          `UPDATE notification_outbox
           SET state = 'leased', attempt = ?, lease_token = ?, lease_until = ?, updated_at = ?
           WHERE id = ? AND next_attempt_at <= ?
             AND (state = 'pending' OR (state = 'leased' AND lease_until <= ?))`,
          attempt, leaseToken, leaseUntil, input.now, id, input.now, input.now,
        );
        if (changed !== 1) continue;
        leases.push({
          leaseToken,
          event: {
            ...payload,
            status: "sending",
            attemptCount: attempt,
            leaseUntil,
            leaseToken,
            updatedAt: input.now,
          },
        });
      }
      return leases;
    });
  }

  private async markNotificationSent(input: {
    id: string; leaseToken: string; now: number;
  }): Promise<boolean> {
    if (!input.id || !input.leaseToken || !validTime(input.now)) {
      throw new Error("Outbox成功确认参数无效");
    }
    return this.run(
      `UPDATE notification_outbox
       SET state = 'sent', lease_token = NULL, lease_until = NULL,
           next_attempt_at = 0, last_error = NULL, updated_at = ?
       WHERE id = ? AND state = 'leased' AND lease_token = ? AND lease_until > ?`,
      input.now, input.id, input.leaseToken, input.now,
    ) === 1;
  }

  private async markNotificationFailed(input: {
    id: string; leaseToken: string; now: number; reason: string;
  }): Promise<"pending" | "manual_review" | "lease_lost"> {
    if (!input.id || !input.leaseToken || !validTime(input.now) || !input.reason) {
      throw new Error("Outbox失败确认参数无效");
    }
    return this.transaction(() => {
      const row = this.get("SELECT state, attempt, lease_token, lease_until FROM notification_outbox WHERE id = ?", input.id);
      if (!row || row.state !== "leased" || row.lease_token !== input.leaseToken ||
          Number(row.lease_until) <= input.now) return "lease_lost";
      const attempt = Number(row.attempt);
      if (attempt >= 1_000_000) {
        this.run(
          `UPDATE notification_outbox SET state = 'manual_review', lease_token = NULL,
           lease_until = NULL, last_error = ?, updated_at = ?
           WHERE id = ? AND state = 'leased' AND lease_token = ?`,
          input.reason.slice(0, 500), input.now, input.id, input.leaseToken,
        );
        return "manual_review";
      }
      const nextAttemptAt = input.now + tradeNotificationRetryDelayMs(attempt);
      this.run(
        `UPDATE notification_outbox SET state = 'pending', lease_token = NULL,
         lease_until = NULL, next_attempt_at = ?, last_error = ?, updated_at = ?
         WHERE id = ? AND state = 'leased' AND lease_token = ?`,
        nextAttemptAt, input.reason.slice(0, 500), input.now, input.id, input.leaseToken,
      );
      return "pending";
    });
  }

  close(): void {
    this.database.close();
  }
}

export async function openLocalExecutionStore(
  options: LocalExecutionDatabaseOptions = {},
): Promise<SqliteExecutionStore> {
  return SqliteExecutionStore.open(options);
}
