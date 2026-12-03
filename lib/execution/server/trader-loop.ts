import type { DashboardData } from "@/lib/types";
import { strategyConfig } from "@/strategy.config";
import { isBuyAssetEligible } from "@/watchlist.config";
import { buildBinanceReconcilePlan } from "../binance-reconcile-plan.server";
import type { createBinanceReconcileAdapter } from "../binance-reconcile.server";
import type { SpotMarketOrderResponse } from "@/lib/binance";
import {
  serverExecutionIntentId,
  type ServerExecutionIntent,
} from "../server-execution-core";
import type { IntentClaimResult, LocalExecutionStore } from "./store";
import {
  createPrepPlanAfterHeadFill,
  listPrepPlans,
  loadPrepPlan,
  markPrepOrderDone,
  savePrepPlan,
} from "./prep-plan-store";
import { rebuildPrepPlanAfterTakeProfit, type PrepPlan } from "../prep-orders";
import { calculateTakeProfitQty } from "@/strategy/engine";
import { dispatchTradeFillMail } from "./trade-fill-mail.server";
import { runDirectBuys, type DirectBuyCandidate } from "./direct-buy";

export type TraderMode = "off" | "dry-run" | "testnet" | "production";
type ReconcileAdapter = ReturnType<typeof createBinanceReconcileAdapter>;

export interface TraderCycleDependencies {
  mode: TraderMode;
  store: LocalExecutionStore;
  getDashboard: () => Promise<DashboardData>;
  adapter: ReconcileAdapter;
  submitOrder: (input: {
    side: "BUY" | "SELL";
    symbol: string;
    amount: string;
    clientOrderId: string;
  }) => Promise<SpotMarketOrderResponse>;
  now?: () => number;
  log?: (message: string) => void;
}

export interface TraderCycleResult {
  mode: TraderMode;
  signalsCreated: number;
  existingSignals: number;
  submitted: number;
  unknown: number;
  reconciled: number;
  retried: number;
  manualReview: number;
  skippedReason?: string;
}

const BUY_KINDS = new Set(["head", "add", "reserve"]);
const TERMINAL_STATES = new Set([
  "filled", "partial_terminal", "canceled", "expired", "rejected", "manual_review",
]);

/** 只把新鲜、可执行的策略3.3 BUY信号转成服务端intent；不触碰浏览器IndexedDB。 */
export function buildServerBuyIntents(
  data: DashboardData,
): ServerExecutionIntent[] {
  if (data.source !== "binance" || !data.market.accountKnown ||
      !Number.isSafeInteger(data.updatedAt) || data.updatedAt <= 0) return [];

  const intents: ServerExecutionIntent[] = [];
  for (const coin of data.coins) {
    if (!isBuyAssetEligible(coin.symbol)) continue;
    const action = coin.signal.action;
    if (action.side !== "buy" || !BUY_KINDS.has(action.kind) ||
        !Array.isArray(action.blocked) || action.blocked.length > 0 ||
        !Number.isFinite(action.usdt) || (action.usdt ?? 0) <= 0 ||
        !Number.isFinite(coin.price) || coin.price <= 0) continue;

    const sourceWeek = coin.series.length >= 2
      ? coin.series[coin.series.length - 2]?.t
      : coin.series[coin.series.length - 1]?.t;
    if (!Number.isSafeInteger(sourceWeek) || (sourceWeek as number) <= 0) continue;

    const profile = strategyConfig.profiles[
      strategyConfig.coreSymbols.includes(coin.symbol) ? "core" : "alt"
    ];
    const strategyEventId = [
      coin.symbol, action.kind, String(sourceWeek),
    ].join(":");
    intents.push({
      intentId: serverExecutionIntentId(strategyEventId),
      strategyEventId,
      strategyVersion: "3.3",
      strategyTier: action.kind as "head" | "add" | "reserve",
      symbol: `${coin.symbol}USDT`,
      side: "BUY",
      quoteAsset: "USDT",
      amount: String(action.usdt),
      baseRatioAtSignal: profile.baseRatio,
      state: "queued",
      attempt: 0,
      createdAt: data.updatedAt,
      updatedAt: data.updatedAt,
      exchangeOrderId: null,
      clientOrderId: null,
      exchangeTerminalAt: null,
      fillsReconciledAt: null,
      lastError: null,
    });
  }
  return intents;
}

/** 已有预备计划的币种：按触发价生成补仓/备用金 BUY 意图（余额足够时由后续 claim 扣款）。 */
export async function buildPrepBuyIntents(
  data: DashboardData,
): Promise<ServerExecutionIntent[]> {
  if (data.source !== "binance" || !data.market.accountKnown) return [];
  const plans = await listPrepPlans();
  const intents: ServerExecutionIntent[] = [];
  const priceBySymbol = new Map(data.coins.map((c) => [c.symbol, c.price]));

  for (const plan of plans) {
    const price = priceBySymbol.get(plan.symbol);
    if (!Number.isFinite(price) || (price as number) <= 0) continue;
    // 已清仓（持仓市值低于 dust）的旧计划不再补仓，等头仓重新成交后会生成新计划。
    const held = data.coins.find((c) => c.symbol === plan.symbol);
    const dust = Number.isFinite(strategyConfig.dustUsdt) ? strategyConfig.dustUsdt : 10;
    if (!held || held.qty * (price as number) < dust) continue;
    for (const row of plan.orders) {
      if (row.status !== "pending" || row.side !== "BUY") continue;
      if (row.kind !== "add" && row.kind !== "reserve" && row.kind !== "replenish") continue;
      if (!Number.isFinite(row.triggerPrice) || row.triggerPrice <= 0) continue;
      if ((price as number) > row.triggerPrice) continue;
      const usdt = row.plannedUsdt;
      if (!Number.isFinite(usdt) || (usdt as number) <= 0) continue;

      const strategyEventId = `prep:${row.id}:${plan.generatedAt}`;
      const tier = row.kind === "reserve" ? "reserve" as const : "add" as const;
      intents.push({
        intentId: serverExecutionIntentId(strategyEventId),
        strategyEventId,
        strategyVersion: "3.3",
        strategyTier: tier,
        symbol: `${plan.symbol}USDT`,
        side: "BUY",
        quoteAsset: "USDT",
        amount: String(usdt),
        baseRatioAtSignal: plan.baseRatio,
        state: "queued",
        attempt: 0,
        createdAt: data.updatedAt,
        updatedAt: data.updatedAt,
        exchangeOrderId: null,
        clientOrderId: null,
        exchangeTerminalAt: null,
        fillsReconciledAt: null,
        lastError: null,
      });
    }
  }
  return intents;
}

/**
 * 按计划 CSV/JSON 的止盈行生成 SELL 候选：现价 ≥ 触发价才卖，且档位严格按顺序（前一档未完成不卖后一档）。
 * 数量 = min(本轮初始周期仓 × 档位比例, 剩余周期仓)，与看板止盈口径一致，不依赖台账。
 */
export function buildPrepSellCandidates(
  data: DashboardData,
  plans: PrepPlan[],
): DirectBuyCandidate[] {
  if (data.source !== "binance" || !data.market.accountKnown) return [];
  const dust = Number.isFinite(strategyConfig.dustUsdt) ? strategyConfig.dustUsdt : 10;
  const out: DirectBuyCandidate[] = [];
  for (const plan of plans) {
    const coin = data.coins.find((c) => c.symbol === plan.symbol);
    if (!coin || !(coin.price > 0) || !(coin.qty > 0) || coin.qty * coin.price < dust) continue;
    const profile = strategyConfig.profiles[plan.group];
    const next = plan.orders
      .filter((r) => r.side === "SELL" && r.kind === "takeProfit" && r.status === "pending")
      .sort((a, b) => a.tierIndex - b.tierIndex)[0];
    if (!next || !(next.triggerPrice > 0) || coin.price < next.triggerPrice) continue;
    const tp = profile.takeProfit[next.tierIndex - 1];
    if (!tp) continue;

    // 本轮买入总量：计划生成时间之后的买入；取不到时退回全部买入，再退回当前持仓。
    const since = plan.generatedAt - 5 * 60_000;
    let bought = coin.buys.filter((b) => b.t >= since).reduce((s, b) => s + b.qty, 0);
    if (!(bought > 0)) bought = coin.buys.reduce((s, b) => s + b.qty, 0);
    if (!(bought > 0)) bought = coin.qty;
    // 已完成档位卖出的数量已不在持仓里，初始周期仓以「买入总量」为准。
    const initialCycleQty = bought * (1 - profile.baseRatio);
    const protectedBase = bought * profile.baseRatio;
    const remainingCycle = Math.max(0, coin.qty - protectedBase);
    const qty = calculateTakeProfitQty(initialCycleQty, remainingCycle, tp.ratio);
    if (!(qty > 0)) continue;
    const amount = qty.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
    out.push({
      key: `prep:${next.id}:${plan.generatedAt}`,
      symbol: `${plan.symbol}USDT`,
      tier: "add",
      side: "SELL",
      amountUsdt: amount,
      baseRatio: plan.baseRatio,
      prepOrderId: next.id,
    });
  }
  return out;
}

function isTerminalState(state: string): boolean {
  return TERMINAL_STATES.has(state);
}

/** 看板显示已有仓位但磁盘无预备计划时补生成。 */
async function ensurePrepPlansForOpenPositions(
  data: DashboardData,
  log: (message: string) => void,
): Promise<void> {
  for (const coin of data.coins) {
    if (!isBuyAssetEligible(coin.symbol)) continue;
    const qty = Number(coin.qty ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    if (await loadPrepPlan(coin.symbol)) continue;
    const avg = Number(coin.avgCost ?? coin.price);
    const headPrice = Number.isFinite(avg) && avg > 0 ? avg : coin.price;
    if (!(headPrice > 0)) continue;
    try {
      const plan = await createPrepPlanAfterHeadFill({
        symbol: coin.symbol,
        headPrice,
        avgCost: headPrice,
      });
      const n = plan.orders.filter((o) => o.status === "pending" && o.side === "BUY").length;
      log(`检测到 ${coin.symbol} 已有持仓但无预备计划，已按均价 ${headPrice} 补生成（待触发买入 ${n} 档）`);
    } catch (e) {
      log(`补生成 ${coin.symbol} 预备计划失败：${e instanceof Error ? e.message : "未知"}`);
    }
  }
}

async function onBuyFillMaybeUpdatePrep(
  intent: ServerExecutionIntent,
  executedQty: string,
  cumulativeQuoteQty: string,
  nowMs: number,
  log: (message: string) => void,
): Promise<void> {
  if (intent.side !== "BUY" && intent.side !== "SELL") return;
  const base = intent.symbol.replace(/USDT$/i, "").toUpperCase();
  const qty = Number(executedQty);
  const quote = Number(cumulativeQuoteQty);
  const fillPrice = qty > 0 && Number.isFinite(qty) && Number.isFinite(quote) ? quote / qty : 0;

  try {
    const mail = await dispatchTradeFillMail([{
      id: `trade-fill:${intent.symbol}:${intent.intentId}:${nowMs}`,
      type: "trade_fill",
      side: intent.side,
      symbol: intent.symbol,
      filledQty: Number.isFinite(qty) ? qty : undefined,
      fillPrice: fillPrice > 0 ? fillPrice : undefined,
      quoteQty: Number.isFinite(quote) ? quote : undefined,
      filledAt: nowMs,
      exchangeOrderId: intent.exchangeOrderId ?? undefined,
      businessSnapshot: intent.side === "BUY" ? {
        side: "BUY",
        strategyTier: intent.strategyTier ?? null,
        plannedUsdt: intent.amount,
        cumulativeFilledQty: executedQty,
        cumulativeQuoteQty: cumulativeQuoteQty,
        cumulativeCommissionUsdt: "0",
        averageFillPrice: fillPrice > 0 ? String(fillPrice) : "0",
      } : undefined,
    }]);
    if (mail.sent) log(`成交邮件已发送：${intent.symbol} ${intent.side}`);
    else if (mail.reason) log(`成交邮件未发送：${mail.reason}`);
  } catch (e) {
    log(`成交邮件异常：${e instanceof Error ? e.message : "未知"}`);
  }

  if (intent.side === "SELL") {
    // 止盈档成交：标记该行完成；首次止盈后按计划规则关闭头仓补仓、生成回补档。
    const parts = intent.strategyEventId.split(":");
    if (intent.strategyEventId.startsWith("prep:") && parts.length >= 5) {
      const orderId = parts.slice(1, 5).join(":");
      const marked = await markPrepOrderDone({ symbol: base, orderId, now: nowMs });
      log(`止盈档已成交并标记完成：${orderId}`);
      if (marked && !marked.hasTakenProfit) {
        const doneTiers = marked.orders
          .filter((o) => o.kind === "takeProfit" && o.status === "done")
          .map((o) => o.tierIndex);
        // 沿用原 generatedAt，保证已有回补/止盈行的触发键不变。
        await savePrepPlan(rebuildPrepPlanAfterTakeProfit({
          symbol: base,
          headPrice: marked.headPrice,
          avgCost: marked.avgCost,
          completedTakeProfitTiers: doneTiers,
          now: marked.generatedAt,
        }));
        log(`${base} 首次止盈：已关闭头仓价补仓，按均价生成回补档`);
      }
    }
    return;
  }

  const existing = await loadPrepPlan(base);
  const shouldBuildPrep =
    fillPrice > 0 &&
    (intent.strategyTier === "head" ||
      (!existing && intent.strategyTier !== "add" && intent.strategyTier !== "reserve"));
  if (shouldBuildPrep) {
    const plan = await createPrepPlanAfterHeadFill({
      symbol: base,
      headPrice: fillPrice,
      avgCost: fillPrice,
      now: nowMs,
    });
    const pendingAdds = plan.orders.filter((o) => o.status === "pending" && o.side === "BUY").length;
    log(`头仓成交 ${base} @ ${fillPrice}：已生成预备计划（待触发买入 ${pendingAdds} 档），见 data/prep-plans/`);
  }

  if (intent.strategyEventId.startsWith("prep:")) {
    const parts = intent.strategyEventId.split(":");
    if (parts.length >= 5) {
      const orderId = parts.slice(1, 5).join(":");
      await markPrepOrderDone({ symbol: base, orderId, now: nowMs });
      log(`预备订单已成交并标记完成：${orderId}`);
    }
  }
}

async function reconcileDueTasks(
  deps: TraderCycleDependencies,
  now: () => number,
): Promise<Pick<TraderCycleResult, "reconciled" | "retried" | "manualReview">> {
  await deps.store.scheduler.recoverExpired(now());
  const tasks = await deps.store.scheduler.claimDue({
    now: now(), leaseMs: 30_000, limit: 10, taskType: "reconcile_intent",
  });
  let reconciled = 0;
  let retried = 0;
  let manualReview = 0;

  for (const task of tasks) {
    const intentId = task.taskId.startsWith("reconcile:")
      ? task.taskId.slice("reconcile:".length)
      : "";
    if (!intentId || task.taskId !== `reconcile:${intentId}`) {
      await deps.store.scheduler.retry(task, now(), "对账任务ID格式无效");
      retried += 1;
      continue;
    }

    let context = await deps.store.getReconcileContext(intentId);
    if (!context) {
      await deps.store.scheduler.retry(task, now(), "找不到对账订单上下文");
      retried += 1;
      continue;
    }
    if (isTerminalState(context.intent.state)) {
      await deps.store.scheduler.ack(task, now());
      continue;
    }
    if (!["submitting", "unknown", "reconciling"].includes(context.intent.state) ||
        !context.intent.clientOrderId || !context.lease) {
      const retry = await deps.store.scheduler.retry(task, now(), "订单不处于只读对账状态或缺少原clientOrderId/账户租约");
      if (retry === "manual_review") manualReview += 1;
      else retried += 1;
      continue;
    }

    let accountLease = context.lease;
    const leaseNow = now();
    if (accountLease.leaseUntil <= leaseNow) {
      const taken = await deps.store.takeoverForReconciliation({
        intentId,
        attempt: accountLease.attempt,
        leaseToken: accountLease.token,
        now: leaseNow,
      }, 30_000);
      if (!taken) {
        await deps.store.scheduler.retry(task, now(), "账户租约接管失败，等待下一轮只读恢复");
        retried += 1;
        continue;
      }
      accountLease = taken;
    } else {
      const renewed = await deps.store.renewExecutionLease({
        intentId,
        attempt: accountLease.attempt,
        leaseToken: accountLease.token,
        now: leaseNow,
      }, 30_000);
      if (!renewed) {
        await deps.store.scheduler.retry(task, now(), "账户租约续期失败");
        retried += 1;
        continue;
      }
    }

    const plan = await buildBinanceReconcilePlan(deps.adapter, {
      symbol: context.intent.symbol,
      clientOrderId: context.intent.clientOrderId,
      expectedSide: context.intent.side,
    });
    if (plan.kind === "manual_review") {
      deps.log?.(`对账异常，持续只读重试（不人工介入、不重发）：${intentId} ${plan.reason}`);
      await deps.store.scheduler.retry(task, now(), plan.reason);
      retried += 1;
      continue;
    }
    if (plan.kind === "open_fills") {
      if (context.intent.side !== "BUY") {
        await deps.store.scheduler.retry(task, now(), "BUY意图对账返回了非BUY开放订单计划");
        retried += 1;
        continue;
      }
      for (const fill of plan.fills) {
        await deps.store.tradeLedger.recordConfirmedBuyFill({
          fill,
          intentId,
          attempt: accountLease.attempt,
          leaseToken: accountLease.token,
          schedulerLease: task,
          now: now(),
        });
      }
      const deferred = await deps.store.scheduler.defer(
        task,
        now(),
        15_000,
        `Binance订单仍处于${plan.status}，已核验${plan.fills.length}笔逐笔成交，保留资金预留并继续只读跟踪`,
      );
      if (!deferred) retried += 1;
      continue;
    }

    if (plan.kind !== "finalize") {
      const retry = await deps.store.scheduler.retry(task, now(), plan.reason);
      if (retry === "manual_review") {
        await deps.store.markManualReview({
          intentId, attempt: accountLease.attempt, leaseToken: accountLease.token,
          now: now(), reason: plan.reason,
        });
        manualReview += 1;
      } else {
        retried += 1;
      }
      continue;
    }

    const schedulerRenewed = await deps.store.scheduler.renew(task, now(), 30_000);
    if (!schedulerRenewed) {
      retried += 1;
      continue;
    }
    const accountRenewed = await deps.store.renewExecutionLease({
      intentId, attempt: accountLease.attempt, leaseToken: accountLease.token, now: now(),
    }, 30_000);
    if (!accountRenewed) {
      await deps.store.scheduler.retry(task, now(), "终态写入前账户租约续期失败");
      retried += 1;
      continue;
    }

    try {
      const finalized = await deps.store.finalizeReconciledOrder({
        intentId,
        attempt: accountLease.attempt,
        leaseToken: accountLease.token,
        now: now(),
        exchangeOrderId: plan.exchangeOrderId,
        exchangeStatus: plan.exchangeStatus,
        executedQty: plan.executedQty,
        cumulativeQuoteQty: plan.cumulativeQuoteQty,
        exchangeTerminalAt: plan.exchangeTerminalAt,
        schedulerLease: task,
        fills: plan.fills,
      });
      try {
        const prepLog = deps.log ?? (() => undefined);
        await onBuyFillMaybeUpdatePrep(finalized, plan.executedQty, plan.cumulativeQuoteQty, now(), prepLog);
      } catch (prepErr) {
        (deps.log ?? (() => undefined))(`预备订单更新失败（不影响已成交）：${prepErr instanceof Error ? prepErr.message : "未知错误"}`);
      }
      if (await deps.store.scheduler.ack(task, now())) reconciled += 1;
      else retried += 1;
    } catch (error) {
      const reason = error instanceof Error ? error.message : "本地终态结算失败";
      const retry = await deps.store.scheduler.retry(task, now(), reason);
      if (retry === "manual_review") {
        await deps.store.markManualReview({
          intentId, attempt: accountLease.attempt, leaseToken: accountLease.token,
          now: now(), reason,
        });
        manualReview += 1;
      } else {
        retried += 1;
      }
    }
  }

  return { reconciled, retried, manualReview };
}

/**
 * 头仓重新入场：同一币种同一周的头仓幂等键已被「已成交」的旧订单占用时（例如手动清仓后），
 * 改用 :r1、:r2... 新一代键。只有上一代已成交才会开新一代；上一代还在进行中、
 * 已被拒绝/取消/过期时返回null，避免重复下单或每个周期反复重试。
 */
async function nextHeadGeneration(
  store: LocalExecutionStore,
  intent: ServerExecutionIntent,
): Promise<ServerExecutionIntent | null> {
  if (intent.strategyTier !== "head" || !store.getIntent) return intent;
  for (let gen = 0; gen < 50; gen += 1) {
    const eventId = gen === 0 ? intent.strategyEventId : `${intent.strategyEventId}:r${gen}`;
    const id = serverExecutionIntentId(eventId);
    const existing = await store.getIntent(id);
    if (!existing) {
      return gen === 0 ? intent : { ...intent, intentId: id, strategyEventId: eventId };
    }
    if (existing.state === "queued") return existing.intentId === intent.intentId ? intent : null;
    if (existing.state !== "filled" && existing.state !== "partial_terminal") return null;
  }
  return null;
}

/** 单轮执行：先只读恢复旧订单，再扫描新信号；POST始终先落submitting与原clientOrderId。 */
export async function runTraderCycle(
  deps: TraderCycleDependencies,
): Promise<TraderCycleResult> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => undefined);
  if (deps.mode === "production") {
    throw new Error("生产模式尚未完成M3-01独立授权、自检与熔断验收，当前拒绝启动真实交易");
  }

  // 纯自动交易：买入不再经过意图/资金预留/对账/台账/人工复核。
  const result: TraderCycleResult = {
    mode: deps.mode,
    signalsCreated: 0,
    existingSignals: 0,
    submitted: 0,
    unknown: 0,
    reconciled: 0,
    retried: 0,
    manualReview: 0,
  };
  if (deps.mode === "off") return result;

  const dashboard = await deps.getDashboard();
  if (dashboard.source === "binance" && !dashboard.stale) {
    try {
      await ensurePrepPlansForOpenPositions(dashboard, log);
    } catch (e) {
      log(`预备计划巡检失败：${e instanceof Error ? e.message : "未知"}`);
    }
  }
  if (dashboard.source !== "binance" || dashboard.stale || !dashboard.market.accountKnown) {
    result.skippedReason = dashboard.source !== "binance"
      ? "行情数据不是Binance真实数据"
      : dashboard.stale ? "行情数据STALE，禁止生成新订单" : "账户余额未知，禁止生成新订单";
    return result;
  }

  const strategyIntents = buildServerBuyIntents(dashboard);
  const symbolsWithPrep = new Set((await listPrepPlans()).map((p) => p.symbol));
  const filteredStrategy = strategyIntents.filter((intent) => {
    const base = intent.symbol.replace(/USDT$/i, "");
    if (!symbolsWithPrep.has(base)) return true;
    return intent.strategyTier === "head";
  });
  const prepIntents = await buildPrepBuyIntents(dashboard);
  if (filteredStrategy.length === 0 && prepIntents.length === 0) {
    const hints: string[] = [];
    for (const coin of dashboard.coins) {
      if (!isBuyAssetEligible(coin.symbol)) continue;
      const a = coin.signal?.action;
      if (!a) continue;
      if (a.side === "buy" && Array.isArray(a.blocked) && a.blocked.length) {
        hints.push(`${coin.symbol}被拦:${a.blocked.join("|")}`);
      } else if (a.side === "buy") {
        hints.push(`${coin.symbol}可买(${a.kind})未入队`);
      } else {
        hints.push(`${coin.symbol}:${String((a as { tag?: string }).tag ?? a.side)}`);
      }
    }
    if (hints.length) log(`本轮无新BUY意图：${hints.slice(0, 8).join("；")}`);
  }
  const candidates: DirectBuyCandidate[] = [];
  for (const intent of filteredStrategy) {
    // 键不含周：清仓后任何时候都能重新入场；重复下单由direct-buy的进行中/保护窗口拦截。
    candidates.push({
      key: `${intent.symbol}:${intent.strategyTier ?? "head"}:entry`,
      symbol: intent.symbol,
      tier: intent.strategyTier === "head" ? "head" : intent.strategyTier === "reserve" ? "reserve" : "add",
      amountUsdt: intent.amount,
      baseRatio: intent.baseRatioAtSignal,
    });
  }
  for (const intent of prepIntents) {
    const parts = intent.strategyEventId.split(":");
    candidates.push({
      key: intent.strategyEventId,
      symbol: intent.symbol,
      tier: intent.strategyTier === "reserve" ? "reserve" : "add",
      amountUsdt: intent.amount,
      baseRatio: intent.baseRatioAtSignal,
      prepOrderId: parts.length >= 5 ? parts.slice(1, 5).join(":") : undefined,
    });
  }
  candidates.push(...buildPrepSellCandidates(dashboard, await listPrepPlans()));
  result.signalsCreated = candidates.length;

  if (deps.mode === "dry-run") {
    log(`dry-run：${candidates.length}个BUY候选，未提交订单`);
    return result;
  }
  if (candidates.length === 0) return result;

  const direct = await runDirectBuys(candidates, {
    submitOrder: deps.submitOrder,
    lookupOrder: async (symbol, clientOrderId) => {
      const found = await deps.adapter.findOrderByClientOrderId(symbol, clientOrderId);
      if (found.kind !== "found") return null;
      return {
        status: found.order.status,
        executedQty: found.order.executedQty,
        cumulativeQuoteQty: found.order.cummulativeQuoteQty,
        orderId: found.order.orderId,
      };
    },
    onFill: async (record, fill) => {
      await onBuyFillMaybeUpdatePrep(
        {
          intentId: record.key,
          strategyEventId: record.prepOrderId ? `prep:${record.prepOrderId}:0` : record.key,
          strategyVersion: "3.3",
          strategyTier: record.tier,
          symbol: record.symbol,
          side: record.side ?? "BUY",
          quoteAsset: "USDT",
          amount: record.amountUsdt,
          state: "filled",
          attempt: 1,
          createdAt: record.submittedAt,
          updatedAt: record.updatedAt,
          exchangeOrderId: record.exchangeOrderId !== undefined ? String(record.exchangeOrderId) : null,
          clientOrderId: record.clientOrderId,
          exchangeTerminalAt: null,
          fillsReconciledAt: null,
          lastError: null,
        } as ServerExecutionIntent,
        fill.executedQty,
        fill.cumulativeQuoteQty,
        now(),
        log,
      );
    },
    now,
    log,
  });
  result.submitted = direct.submitted;
  result.existingSignals = direct.skipped;
  return result;
}
