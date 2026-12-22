import type { Trade } from "./types";

/**
 * 按时间顺序用加权平均成本法计算当前剩余持仓：
 * - 买入：增加持仓数量和成本，买入手续费计入成本。
 * - 卖出：按卖出前的平均成本扣减对应数量的成本，不把已卖出部分继续算作当前本金。
 * - 未提供 side 的旧记录和手动导入记录，兼容按买入处理。
 * includeFee = true（默认）时计入买入手续费；卖出手续费不影响剩余持仓成本。
 */
export function computeCost(trades: Trade[], includeFee = true) {
  let qty = 0;
  let invested = 0;
  const ordered = [...trades].sort((a, b) => a.time - b.time);

  for (const t of ordered) {
    if (t.side === "sell") {
      if (qty <= 0) continue;
      const soldQty = Math.min(qty, t.qty);
      const averageCost = invested / qty;
      qty -= soldQty;
      invested = Math.max(0, invested - averageCost * soldQty);
    } else {
      qty += t.qty;
      invested += t.price * t.qty + (includeFee ? t.fee : 0);
    }
  }

  if (qty <= 1e-12) {
    qty = 0;
    invested = 0;
  }
  return { qty, invested, avgCost: qty > 0 ? invested / qty : null };
}

/**
 * 合并币安接口成交与手动导入记录并去重。
 * 去重键：币种 + 方向 + 日期(UTC 天) + 价格(6 位) + 数量(6 位)。
 * 手动记录常常只有日期没有时分秒，所以只比较到天；同一天同价同量视为同一笔，保留币安数据。
 */
export function mergeTrades(apiTrades: Trade[], manualTrades: Trade[]): Trade[] {
  const key = (t: Trade) =>
    `${t.symbol}|${new Date(t.time).toISOString().slice(0, 10)}|${t.price.toFixed(6)}|${t.qty.toFixed(6)}|${t.side ?? "buy"}`;
  const seen = new Set<string>();
  const out: Trade[] = [];
  for (const t of [...apiTrades, ...manualTrades]) {
    const k = key(t);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out.sort((a, b) => a.time - b.time);
}
