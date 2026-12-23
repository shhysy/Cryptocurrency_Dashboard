/**
 * 浏览器端 Dashboard 装配：
 * - 所有币安请求由浏览器直发，走用户宽带 IP（绕开 Cloudflare 被拉黑的问题）。
 * - 缓存改为 sessionStorage（页面关闭即失效，刷新保留，避免打爆币安限流）。
 * - Yahoo 数据浏览器大概率跨域+被挡，这里直接跳过（watchlist.yahoo 的币没有周线/现价）。
 */
import manualJson from "@/data/manual-trades.json";
import { mergeTrades } from "@/strategy/cost";
import { applyTrackingStart } from "@/strategy/tracking";
import { trackingStart } from "@/project.config";
import type { Candle, Trade } from "@/strategy/types";
import { quote, watchlist } from "@/project.config";
import {
  fetchBalances,
  fetchTrades,
  fetchFearGreed,
  fetchKlines,
  fetchTickers,
  fetchFuturesKlines,
  fetchFuturesTickers,
  hasCredentials,
} from "./binance.browser";
import { buildDashboard, STABLES, type RawData } from "./dashboard";
import { normalizeManual, type ManualRow } from "./manual";
import { fetchSupplyData } from "./supply";
import type { DashboardData } from "./types";

const MIN = 60_000;
const TTL = { ticker: 1 * MIN, account: 3 * MIN, klines: 30 * MIN, trades: 15 * MIN, fearGreed: 30 * MIN };

// 极简 sessionStorage 缓存：仅在失败时回退到上次成功值，并标记 stale。
interface Entry<T> {
  value: T;
  at: number;
}

function readCache<T>(key: string): Entry<T> | null {
  try {
    const raw = sessionStorage.getItem(`bn:${key}`);
    return raw ? (JSON.parse(raw) as Entry<T>) : null;
  } catch {
    return null;
  }
}

function writeCache<T>(key: string, v: Entry<T>) {
  try {
    sessionStorage.setItem(`bn:${key}`, JSON.stringify(v));
  } catch {
    /* quota or disabled */
  }
}

interface Cached<T> {
  value: T;
  at: number;
  stale: boolean;
  error?: string;
}

async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<Cached<T>> {
  const hit = readCache<T>(key);
  if (hit && Date.now() - hit.at < ttlMs) return { value: hit.value, at: hit.at, stale: false };
  try {
    const value = await fn();
    const at = Date.now();
    writeCache(key, { value, at });
    return { value, at, stale: false };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (hit) return { value: hit.value, at: hit.at, stale: true, error: msg };
    throw e;
  }
}

export async function getBrowserDashboard(): Promise<DashboardData> {
  if (!hasCredentials()) throw new Error("浏览器端未配置币安 Key");

  // 浏览器端不支持 Yahoo（CORS+地区），这里只处理币安现货品种
  const spot = watchlist.filter((w) => !w.yahoo && w.marketType !== "futures");
  const futures = watchlist.filter((w) => w.marketType === "futures");
  const skippedOutside = watchlist.filter((w) => w.yahoo);
  const signalOnlySymbols = new Set(watchlist.filter((w) => w.signalOnly).map((w) => w.symbol));
  const pairs = spot.map((w) => (w.marketSymbol ?? w.symbol) + quote);

  const stamps: number[] = [];
  const errors: string[] = [];
  const track = <T,>(c: Cached<T>) => {
    stamps.push(c.at);
    if (c.stale && c.error) errors.push(c.error);
    return c.value;
  };

  const [tickers, balances] = await Promise.all([
    cached("tickers", TTL.ticker, async () => {
      // 单个新上市或暂不可用的交易对不能阻断全部行情。
      try { return await fetchTickers(pairs); }
      catch {
        const rows = await Promise.all(pairs.map(async (pair) => {
          try { return await fetchTickers([pair]); }
          catch (e) { errors.push(`${pair} 行情不可用：${e instanceof Error ? e.message : String(e)}`); return {}; }
        }));
        return Object.assign({}, ...rows);
      }
    }).then(track),
    cached("balances", TTL.account, fetchBalances).then(track),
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

  // Yahoo 品种：浏览器端跳过，仅给一个空数组避免 UI 崩
  for (const w of skippedOutside) { weekly[w.symbol] = []; monthly[w.symbol] = []; }

  await Promise.all(
    spot.map(async (w) => {
      const pair = (w.marketSymbol ?? w.symbol) + quote;
      // 各品种独立加载，避免一个港股交易对失败导致整页停留在示例数据。
      const load = async (interval: "1w" | "1M", limit: number) => {
        try { return await cached(`${interval}:${pair}`, TTL.klines, () => fetchKlines(pair, interval, limit)).then(track); }
        catch (e) { errors.push(`${pair} ${interval}：${e instanceof Error ? e.message : String(e)}`); return []; }
      };
      const [wk, mo] = await Promise.all([load("1w", 400), load("1M", 120)]);
      weekly[w.symbol] = wk;
      monthly[w.symbol] = mo;
      if (!w.signalOnly && tickers[w.symbol + quote]) {
        try {
          const tr = await cached(`trades:${pair}`, TTL.trades, () => fetchTrades(w.symbol, quote)).then(track);
          apiTrades.push(...tr);
        } catch (e) {
          errors.push(`${pair} 成交记录：${e instanceof Error ? e.message : String(e)}`);
        }
      }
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
    accountKnown: true,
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
    ...(skippedOutside.length
      ? [`${skippedOutside.map((w) => w.name).join("、")} 浏览器直连模式下跳过（Yahoo 跨域不可用）。`]
      : []),
    ...(signalOnlySymbols.size
      ? [`${[...signalOnlySymbols].join("、")} 仅使用行情计算信号，不读取账户余额和成交，也不计入组合净值。`]
      : []),
    `收益从 ${trackingStart} 起算，更早的买卖不计入。` +
      (synthetic.length ? `${synthetic.join("、")} 起算日前已持有，成本按起算日周线开盘价计。` : ""),
  ];

  return buildDashboard(raw, {
    source: "binance",
    updatedAt: stamps.length ? Math.min(...stamps) : Date.now(),
    stale: errors.length > 0,
    staleReasons: [...new Set(errors)],
    notes,
  });
}
