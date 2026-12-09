import manualJson from "@/data/manual-trades.json";
import { mergeTrades } from "@/strategy/cost";
import { applyTrackingStart } from "@/strategy/tracking";
import { trackingStart } from "@/tracking.config";
import type { Candle, Trade } from "@/strategy/types";
import { quote, watchlist } from "@/watchlist.config";
import {
  accountEnabled,
  fetchBalances,
  fetchBuyTrades,
  fetchFearGreed,
  fetchKlines,
  fetchTickers,
  fetchFuturesKlines,
  fetchFuturesTickers,
  fetchYahooQuote,
  fetchYahooWeekly,
  fetchYahooMonthly,
  hasCredentials,
} from "./binance";
import { cached } from "./cache";
import { buildDashboard, STABLES, type RawData } from "./dashboard";
import { normalizeManual, type ManualRow } from "./manual";
import { buildMock } from "./mock";
import { fetchSupplyData } from "./supply";
import type { DashboardData } from "./types";

const MIN = 60_000;
const TTL = { ticker: 1 * MIN, account: 3 * MIN, klines: 30 * MIN, trades: 15 * MIN, fearGreed: 30 * MIN };

export async function getDashboard(opts: { scenario?: string } = {}): Promise<DashboardData> {
  const forceMock = process.env.USE_MOCK === "1";
  // 账户关闭时只读公开行情，不需要 Key；开启账户则必须有 Key
  if (forceMock || (accountEnabled() && !hasCredentials())) return buildMock_(opts.scenario);
  return buildReal();
}

async function buildMock_(scenario?: string): Promise<DashboardData> {
  const { raw, scenario: sc } = buildMock(scenario);
  raw.supply = await fetchSupplyData().catch((e) => {
    console.warn("[supply] mock mode supply load failed:", e);
    return {};
  });
  return buildDashboard(raw, { source: "mock", updatedAt: Date.now(), scenario: sc });
}

async function buildReal(): Promise<DashboardData> {
  const account = accountEnabled();
  const spot = watchlist.filter((w) => !w.yahoo && w.marketType !== "futures");
  const futures = watchlist.filter((w) => w.marketType === "futures"); // 币安行情品种
  const outside = watchlist.filter((w) => w.yahoo); // 非币安品种走 Yahoo
  const signalOnlySymbols = new Set(watchlist.filter((w) => w.signalOnly).map((w) => w.symbol));
  const pairs = spot.map((w) => (w.marketSymbol ?? w.symbol) + quote);
  const stamps: number[] = [];
  const errors: string[] = [];
  const track = <T,>(c: { value: T; at: number; stale: boolean; error?: string }) => {
    stamps.push(c.at);
    if (c.stale && c.error) errors.push(c.error);
    return c.value;
  };

  // 行情 + 账户并行；任一失败且无缓存会抛出，由上层 API 处理
  const [tickers, balances] = await Promise.all([
    cached("tickers", TTL.ticker, () => fetchTickers(pairs)).then(track),
    account
      ? cached("balances", TTL.account, fetchBalances).then(track)
      : Promise.resolve<Record<string, number>>({}),
  ]);

  if (futures.length) {
    const ft = await cached("futures:tickers", TTL.ticker, () => fetchFuturesTickers(futures.map((w) => w.marketSymbol ?? w.symbol))).then(track);
    for (const w of futures) { const market=w.marketSymbol ?? w.symbol; if(ft[market]) tickers[w.symbol + quote]=ft[market]; }
  }

  for (const w of spot) {
    const marketPair = (w.marketSymbol ?? w.symbol) + quote;
    const internalPair = w.symbol + quote;
    if (tickers[marketPair]) tickers[internalPair] = tickers[marketPair];
  }

  // 恐惧贪婪指数是辅助项：取不到时按「无数据」处理，不让整个看板失败
  const fearGreed = await cached("fng", TTL.fearGreed, fetchFearGreed)
    .then(track)
    .catch(() => null);
  const supply = await cached("supply", TTL.klines, fetchSupplyData)
    .then((cachedSupply) => cachedSupply.value)
    .catch((e) => {
      console.warn("[supply] no cached supply data:", e);
      return {};
    });

  const weekly: Record<string, Candle[]> = {};
  const monthly: Record<string, Candle[]> = {};
  const apiTrades: Trade[] = [];
  const outsideErrors: string[] = [];

  // Yahoo 品种：任何一步失败都只让该品种没数据，不影响其他币种
  await Promise.all(
    outside.map(async (w) => {
      const sym = w.yahoo as string;
      try {
        const [wk, mo] = await Promise.all([
          cached(`y1w:${sym}`, TTL.klines, () => fetchYahooWeekly(sym)).then(track),
          cached(`y1M:${sym}`, TTL.klines, () => fetchYahooMonthly(sym)).then(track),
        ]);
        weekly[w.symbol] = wk;
        monthly[w.symbol] = mo;
        tickers[w.symbol + quote] = await cached(`yq:${sym}`, TTL.ticker, () => fetchYahooQuote(sym)).then(track);
      } catch (e) {
        weekly[w.symbol] ??= [];
        monthly[w.symbol] ??= [];
        outsideErrors.push(`${w.name}：${e instanceof Error ? e.message.slice(0, 80) : "取数失败"}`);
      }
    }),
  );

  await Promise.all(
    spot.map(async (w) => {
      const pair = (w.marketSymbol ?? w.symbol) + quote;
      const [wk, mo] = await Promise.all([
        cached(`1w:${pair}`, TTL.klines, () => fetchKlines(pair, "1w", 400)).then(track),
        cached(`1M:${pair}`, TTL.klines, () => fetchKlines(pair, "1M", 120)).then(track),
      ]);
      const tr = account && !w.signalOnly
        ? await cached(`trades:${pair}`, TTL.trades, () => fetchBuyTrades(w.symbol, quote)).then(track)
        : [];
      weekly[w.symbol] = wk;
      monthly[w.symbol] = mo;
      apiTrades.push(...tr);
    }),
  );

  await Promise.all(futures.map(async (w) => {
    const market=w.marketSymbol ?? w.symbol;
    const [wk, mo] = await Promise.all([
      cached(`futures:1w:${market}`, TTL.klines, () => fetchFuturesKlines(market, "1w", 400)).then(track),
      cached(`futures:1M:${market}`, TTL.klines, () => fetchFuturesKlines(market, "1M", 120)).then(track),
    ]);
    weekly[w.symbol] = wk;
    monthly[w.symbol] = mo;
  }));

  const manual = normalizeManual(manualJson as ManualRow[]).trades;
  const merged = mergeTrades(apiTrades, manual);
  const heldNow = Object.fromEntries(watchlist.map((w) => [w.symbol, w.signalOnly ? 0 : balances[w.symbol] ?? 0]));
  const priceNow = Object.fromEntries(watchlist.map((w) => [w.symbol, tickers[w.symbol + quote]?.price ?? 0]));

  // 只统计起算日之后的成交；起算日前已持有的部分用期初价补一条（见 tracking.config.ts）
  const start = Date.parse(`${trackingStart}T00:00:00Z`);
  const { trades, synthetic } = applyTrackingStart({
    trades: merged,
    start,
    balances: heldNow,
    weekly,
    prices: priceNow,
    symbols: watchlist.map((w) => w.symbol),
  });

  const raw: RawData = {
    tickers: Object.fromEntries(watchlist.map((w) => [w.symbol, tickers[w.symbol + quote]]).filter(([, v]) => v)),
    weekly,
    monthly,
    fearGreed,
    accountKnown: account,
    trades,
    balances: heldNow,
    supply,
  };

  raw.extraAssets = Object.entries(balances)
    .filter(([asset, q]) => q > 0 && !signalOnlySymbols.has(asset))
    .map(([asset, qty]) => {
      const px = STABLES.includes(asset) ? 1 : tickers[asset + quote]?.price;
      return { asset, qty, usdt: px === undefined ? null : qty * px };
    })
    .sort((a, b) => (b.usdt ?? -1) - (a.usdt ?? -1));

  const notes: string[] = [
    ...(outside.length ? [`${outside.map((w) => w.name).join("、")} 的行情来自 Yahoo Finance，只出信号，不读余额和成交。`] : []),
    ...(signalOnlySymbols.size
      ? [`${[...signalOnlySymbols].join("、")} 仅使用行情计算信号，不读取账户余额和成交，也不计入组合净值。`]
      : []),
    ...outsideErrors,
    `收益从 ${trackingStart} 起算，更早的买卖不计入（见 tracking.config.ts）。` +
      (synthetic.length ? `${synthetic.join("、")} 起算日前已持有，成本按起算日周线开盘价计，想用真实成本请在 data/manual-trades.json 手动填写。` : ""),
  ];

  return buildDashboard(raw, {
    source: "binance",
    updatedAt: Math.min(...stamps),
    stale: errors.length > 0,
    staleReasons: [...new Set(errors)],
    notes,
  });
}
