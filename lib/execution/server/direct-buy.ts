/**
 * 纯自动直接买入：不经过意图/资金预留/对账/台账/人工复核。
 *
 * 流程：看板信号给出可买 -> 先落盘 clientOrderId -> 下限价单（返回 FULL 成交信息）
 *  -> 已成交则立刻发成交邮件并生成补仓计划；未成交则下一轮按 clientOrderId 只读查单跟踪。
 * 防重复：同一买入键在「进行中」或「刚完成的保护窗口」内不会再次下单。
 */
import { mkdir, rename, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { SpotMarketOrderResponse } from "@/lib/binance";

export interface DirectBuyCandidate {
  /** 买入键：同一键在保护窗口内只会下一次单。头仓 = 币种:head:周；补仓 = prep:行ID:计划时间。 */
  key: string;
  symbol: string; // 如 ETHUSDT
  tier: "head" | "add" | "reserve";
  /** BUY: USDT 金额；SELL: 基础币数量。 */
  amountUsdt: string;
  /** 默认 BUY。SELL 用于按计划 CSV 的止盈档卖出。 */
  side?: "BUY" | "SELL";
  baseRatio?: number;
  /** 补仓/止盈计划行 ID，成交后用于标记完成。 */
  prepOrderId?: string;
}

export interface DirectBuyRecord {
  key: string;
  clientOrderId: string;
  symbol: string;
  tier: "head" | "add" | "reserve";
  side?: "BUY" | "SELL";
  amountUsdt: string;
  prepOrderId?: string;
  status: "open" | "done";
  submittedAt: number;
  updatedAt: number;
  settled: boolean;
  exchangeOrderId?: number;
  lastError?: string;
}

export interface DirectBuyState {
  records: Record<string, DirectBuyRecord>;
}

export interface OrderSnapshot {
  status: string;
  executedQty: string;
  cumulativeQuoteQty: string;
  orderId: number | null;
}

export interface DirectBuyDeps {
  submitOrder: (input: { side: "BUY" | "SELL"; symbol: string; amount: string; clientOrderId: string }) => Promise<SpotMarketOrderResponse>;
  /** 只读按 clientOrderId 查单；未查到返回 null。 */
  lookupOrder: (symbol: string, clientOrderId: string) => Promise<OrderSnapshot | null>;
  /** 成交（含部分成交）后的副作用：发成交邮件、生成/更新补仓计划。失败不影响买入结果。 */
  onFill: (record: DirectBuyRecord, fill: { executedQty: string; cumulativeQuoteQty: string }) => Promise<void>;
  now?: () => number;
  log?: (message: string) => void;
  statePath?: string;
}

/** 提交后找不到订单超过该时间，认为请求没到交易所，允许重新下单。 */
export const DIRECT_BUY_GIVEUP_MS = 90_000;
/** 完成后的保护窗口，需长于余额(30s)与成交(60s)缓存，避免看板尚未刷新时重复开仓。 */
export const DIRECT_BUY_DONE_GUARD_MS = 120_000;
/** 限价单挂着未成交超过该时间：结束跟踪，允许重新评估下单（避免永久卡住）。 */
export const DIRECT_BUY_OPEN_TIMEOUT_MS = 180_000;
const TERMINAL = new Set(["FILLED", "CANCELED", "REJECTED", "EXPIRED", "EXPIRED_IN_MATCH"]);

function defaultStatePath(): string {
  return join(process.env.TRADER_DATA_DIR ?? "data", "direct-buy-state.json");
}

export async function loadDirectBuyState(path = defaultStatePath()): Promise<DirectBuyState> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as DirectBuyState;
    return parsed && typeof parsed.records === "object" && parsed.records ? parsed : { records: {} };
  } catch {
    return { records: {} };
  }
}

async function saveDirectBuyState(state: DirectBuyState, path = defaultStatePath()): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2), "utf8");
  await rename(tmp, path);
}

function newClientOrderId(): string {
  return `db${randomUUID().replace(/-/g, "").slice(0, 30)}`;
}

async function settleIfFilled(
  record: DirectBuyRecord,
  executedQty: string,
  cumulativeQuoteQty: string,
  deps: DirectBuyDeps,
): Promise<void> {
  if (record.settled || !(Number(executedQty) > 0)) return;
  record.settled = true;
  try {
    await deps.onFill(record, { executedQty, cumulativeQuoteQty });
  } catch (error) {
    deps.log?.(`成交后处理失败（不影响已成交）：${record.symbol} ${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 跟踪所有进行中的订单，成交即处理；终态后进入保护窗口。 */
async function trackOpenOrders(state: DirectBuyState, deps: DirectBuyDeps, now: number): Promise<void> {
  for (const record of Object.values(state.records)) {
    if (record.status !== "open") continue;
    let snap: OrderSnapshot | null;
    try {
      snap = await deps.lookupOrder(record.symbol, record.clientOrderId);
    } catch (error) {
      deps.log?.(`查单失败，下一轮继续：${record.symbol} ${error instanceof Error ? error.message : "未知错误"}`);
      continue;
    }
    if (!snap) {
      if (now - record.submittedAt > DIRECT_BUY_GIVEUP_MS) {
        record.status = "done";
        record.updatedAt = now;
        record.lastError = "交易所未查到该订单，视为未送达，允许重新下单";
        deps.log?.(`${record.symbol} 订单未送达交易所，已放行重新下单`);
      }
      continue;
    }
    record.exchangeOrderId = snap.orderId ?? record.exchangeOrderId;
    await settleIfFilled(record, snap.executedQty, snap.cumulativeQuoteQty, deps);
    if (TERMINAL.has(snap.status)) {
      record.status = "done";
      record.updatedAt = now;
      continue;
    }
    // NEW / PARTIALLY_FILLED 等非终态：超时后结束跟踪，避免头仓信号永久被跳过
    if (now - record.submittedAt > DIRECT_BUY_OPEN_TIMEOUT_MS) {
      record.status = "done";
      record.updatedAt = now;
      record.lastError = `限价单跟踪超时（状态 ${snap.status}），已放行重新下单；若交易所仍有挂单请手动取消`;
      deps.log?.(
        `${record.symbol} 限价单跟踪超时 status=${snap.status}，已放行；请在币安取消未成交挂单以免重复`,
      );
    }
  }
}

export interface DirectBuyResult {
  submitted: number;
  skipped: number;
  failed: number;
}

export async function runDirectBuys(
  candidates: DirectBuyCandidate[],
  deps: DirectBuyDeps,
): Promise<DirectBuyResult> {
  const now = (deps.now ?? Date.now)();
  const path = deps.statePath ?? defaultStatePath();
  const state = await loadDirectBuyState(path);
  const result: DirectBuyResult = { submitted: 0, skipped: 0, failed: 0 };

  await trackOpenOrders(state, deps, now);
  await saveDirectBuyState(state, path);

  for (const candidate of candidates) {
    const existing = state.records[candidate.key];
    if (existing) {
      const guarded = existing.status === "open" ||
        now - existing.updatedAt < DIRECT_BUY_DONE_GUARD_MS ||
        ((candidate.tier !== "head" || candidate.side === "SELL") && existing.settled);
      if (guarded) {
        result.skipped += 1;
        const why = existing.status === "open"
          ? "进行中订单跟踪中"
          : now - existing.updatedAt < DIRECT_BUY_DONE_GUARD_MS
            ? "完成保护窗口内"
            : "补仓行已成交";
        deps.log?.(`BUY跳过 ${candidate.symbol}：${why}${existing.lastError ? `（${existing.lastError.slice(0, 80)}）` : ""}`);
        continue;
      }
    }

    const clientOrderId = newClientOrderId();
    const record: DirectBuyRecord = {
      key: candidate.key,
      clientOrderId,
      symbol: candidate.symbol,
      tier: candidate.tier,
      side: candidate.side ?? "BUY",
      amountUsdt: candidate.amountUsdt,
      prepOrderId: candidate.prepOrderId,
      status: "open",
      submittedAt: now,
      updatedAt: now,
      settled: false,
    };
    state.records[candidate.key] = record;
    await saveDirectBuyState(state, path);

    try {
      const response = await deps.submitOrder({
        side: record.side ?? "BUY",
        symbol: candidate.symbol,
        amount: candidate.amountUsdt,
        clientOrderId,
      });
      record.exchangeOrderId = response.orderId;
      result.submitted += 1;
      deps.log?.(`${record.side}已提交 ${candidate.symbol} ${candidate.tier} ${candidate.amountUsdt}${record.side === "SELL" ? "个" : "USDT"} status=${response.status}`);
      await settleIfFilled(record, response.executedQty, response.cummulativeQuoteQty, deps);
      if (TERMINAL.has(response.status)) {
        record.status = "done";
        record.updatedAt = (deps.now ?? Date.now)();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "下单失败";
      record.lastError = message.slice(0, 300);
      const definite = /LIMIT order 4\d\d|已阻止|无效|不足|未开放|缺少|不符合|超出|低于|超过|未授权|未开启/.test(message);
      if (definite) {
        record.status = "done";
        record.updatedAt = (deps.now ?? Date.now)();
      }
      result.failed += 1;
      deps.log?.(`${record.side}提交失败 ${candidate.symbol}：${message.slice(0, 200)}${definite ? "" : "（结果不明，按clientOrderId跟踪）"}`);
    }
    await saveDirectBuyState(state, path);
  }
  return result;
}
