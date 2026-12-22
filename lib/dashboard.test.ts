import { describe, expect, it } from "vitest";
import { watchlist } from "@/project.config";
import { buildDashboard, type RawData } from "./dashboard";
import type { Candle } from "@/strategy/types";

const W = 7 * 864e5;
const wk = (p: number): Candle[] => Array.from({ length: 60 }, (_, i) => ({ t: i * W, o: p, h: p, l: p, c: p, v: 1 }));
const symbols = watchlist.map((w) => w.symbol);

function raw(balances: Record<string, number>, extra: RawData["extraAssets"]): RawData {
  return {
    tickers: Object.fromEntries(symbols.map((s) => [s, { price: 10, change24h: 0 }])),
    weekly: Object.fromEntries(symbols.map((s) => [s, wk(10)])),
    trades: [],
    balances,
    extraAssets: extra,
  };
}
const meta = { source: "binance" as const, updatedAt: 0 };

describe("小额余额过滤（< 0.5 USDT 不计入）", () => {
  it("持仓折合 0.49 USDT 不计入，0.5 USDT 起计入", () => {
    const d = buildDashboard(raw({ QNT: 0.049, BNB: 0.05 }, []), meta);
    const qnt = d.coins.find((c) => c.symbol === "QNT")!;
    const link = d.coins.find((c) => c.symbol === "BNB")!;
    expect(qnt.qty).toBe(0);
    expect(link.qty).toBe(0.05);
    expect(d.summary.totalValue).toBeCloseTo(0.5, 9);
  });

  it("账户余额列表剔除不足 0.5 USDT 和查不到价格的项，现金同样过滤", () => {
    const d = buildDashboard(
      raw({}, [
        { asset: "USDT", qty: 1.1, usdt: 1.1 },
 { asset: "USDC", qty: 0.3, usdt: 0.3 },
        { asset: "LDADA", qty: 0.006, usdt: null },
        { asset: "QNT", qty: 0.76, usdt: 4.7 },
      ]),
      meta,
    );
    expect(d.account.cashUsdt).toBeCloseTo(1.1, 9);
    expect(d.account.assets.map((a) => a.asset)).toEqual(["USDT", "QNT"]);
  });

  it("总投入本金只统计当前持仓成本，卖出后再买入不累计已平仓成本", () => {
    const initial = raw({ UNI: 2 }, []);
    const d = buildDashboard({
      ...initial,
      trades: [
        { id: "buy-old", symbol: "UNI", time: 1, price: 10, qty: 10, fee: 0, side: "buy", source: "binance" },
        { id: "sell-old", symbol: "UNI", time: 2, price: 15, qty: 10, fee: 0, side: "sell", source: "binance" },
        { id: "buy-current", symbol: "UNI", time: 3, price: 20, qty: 2, fee: 0, side: "buy", source: "binance" },
      ],
    }, meta);
    const uni = d.coins.find((c) => c.symbol === "UNI")!;
    expect(uni.avgCost).toBe(20);
    expect(uni.invested).toBe(40);
    expect(d.summary.totalInvested).toBe(40);
    expect(d.summary.pnl).toBe(-20);
  });

  it("bStocks 只计算行情信号，不计入账户持仓或净值", () => {
    const d = buildDashboard(
      raw({ CRCLB: 5 }, [{ asset: "CRCLB", qty: 5, usdt: 500 }]),
      meta,
    );
    const circle = d.coins.find((c) => c.symbol === "CRCLB")!;
    expect(circle.qty).toBe(0);
    expect(circle.marketValue).toBe(0);
    expect(d.account.assets.some((a) => a.asset === "CRCLB")).toBe(false);
    expect(d.summary.totalValue).toBe(0);
  });
});
