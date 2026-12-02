import manualJson from "@/data/manual-trades.json";
import { mergeTrades } from "@/strategy/cost";
import { applyTrackingStart } from "@/strategy/tracking";
import { trackingStart } from "@/tracking.config";
import { applyPostTakeProfitRebuy } from "@/strategy/post-take-profit-rebuy";
import { readTraderStrategyHistory } from "@/lib/execution/server/trader-status.server";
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
  fetchFuturesTicker,
  fetchYahooQuote,
  fetchYahooWeekly,
  hasCredentials,
  getBinanceCredentialStatus,
} from "./binance";
import { cached } from "./cache";
import { settleDashboardCoreSources } from "./dashboard-source-settlement";
import { buildDashboard, STABLES, type RawData } from "./dashboard";
import { normalizeManual, type ManualRow } from "./manual";
import { buildMock } from "./mock";
import type { DashboardData } from "./types";

const MIN = 60_000;
const TTL = { ticker: 1 * MIN, account: 30_000, klines: 30 * MIN, trades: 60_000, fearGreed: 30 * MIN };
// 账户诊断只展示用户指定的五种资产，避免把账户里所有币种和逐笔成交刷屏。
const DIAGNOSTIC_ASSETS = new Set(["BTC", "PAXG", "ETH", "BNB", "UNI"]);

export async function getDashboard(opts: { scenario?: string } = {}): Promise<DashboardData> {
  const forceMock = process.env.USE_MOCK === "1";
  // 只有显式 USE_MOCK=1 才强制示例数据；缺少账户 Key 不应阻断公开真实行情。
  if (forceMock) return buildMock_(opts.scenario);
  try {
    return await buildReal();
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 180) : "未知数据服务错误";
    // 真实行情不可用时仍展示明确标记的示例看板；source=mock 会阻止信号队列和自动交易。
    console.warn("[dashboard] 真实数据获取失败，已切换示例数据：", message);
    const fallback = buildMock_(opts.scenario);
    return {
      ...fallback,
      stale: true,
      staleReasons: [message],
      notes: [
        ...fallback.notes,
        "币安真实数据当前不可用；本页展示的是模拟示例数据，不代表实时行情、真实持仓或可执行交易信号。",
      ],
    };
  }
}

function buildMock_(scenario?: string): DashboardData {
  const { raw, scenario: sc } = buildMock(scenario);
  return buildDashboard(raw, { source: "mock", updatedAt: Date.now(), scenario: sc });
}

async function buildReal(): Promise<DashboardData> {
  const accountConfigured = accountEnabled();
  const credentialStatus = getBinanceCredentialStatus();
  const account = accountConfigured && hasCredentials();
  console.info("[dashboard-auth] Binance凭证检查", {
    environment: credentialStatus.environment,
    accountEnabled: credentialStatus.accountEnabled,
    apiKey: credentialStatus.apiKeyPresent ? "已读取" : "未读取",
    apiSecret: credentialStatus.apiSecretPresent ? "已读取" : "未读取",
    source: credentialStatus.credentialSource,
    signedAccountRequest: account ? "将发起" : "不会发起",
  });
  const spot = watchlist.filter((w) => !w.futures && !w.yahoo); // 币安现货
  const futures = watchlist.filter((w) => w.futures); // U 本位永续（如 CLUSDT），只出信号
  const outside = watchlist.filter((w) => w.yahoo && !w.futures); // Yahoo 备用
  const pairs = spot.map((w) => w.symbol + quote);
  const stamps: number[] = [];
  const errors: string[] = [];
  const track = <T,>(c: { value: T; at: number; stale: boolean; error?: string }) => {
    stamps.push(c.at);
    if (c.stale && c.error) errors.push(c.error);
    return c.value;
  };

  // 公开行情是看板核心数据；账户读取是可选数据源。
  // 账户测试网 5xx/网络故障不得连带丢弃已成功取得的正式市场行情。
  const core = await settleDashboardCoreSources(
    cached("tickers", TTL.ticker, () => fetchTickers(pairs)),
    account
      ? cached("balances", TTL.account, fetchBalances)
      : Promise.resolve({ value: {} as Record<string, number>, at: Date.now(), stale: false }),
  );
  const tickers = track(core.market);
  let balances: Record<string, number> = {};
  let accountDataAvailable = false;
  const accountErrors: string[] = [];
  if (account && core.account.available) {
    balances = track(core.account.value);
    accountDataAvailable = true;
  } else if (account && !core.account.available) {
    console.error("[dashboard-account] 真实账户余额读取失败", core.account.error);
    accountErrors.push(
      `账户数据暂不可用（${core.account.error}）；已保留真实市场行情，但不会显示或推断账户余额。`,
    );
  } else if (!accountConfigured) {
    console.warn("[dashboard-account] 账户读取已关闭；仅显示公开行情。");
    accountErrors.push("账户读取已关闭；当前只显示公开真实行情。");
  } else {
    console.error("[dashboard-account] 未检测到账户 API Key/Secret；账户余额和成交记录不可用。");
    accountErrors.push("未检测到账户 API Key；当前只显示公开真实行情，账户余额与成交记录不可用。");
  }
  if (accountDataAvailable) {
    const diagnosticBalances = Object.fromEntries(
      Object.entries(balances).filter(([asset, amount]) => DIAGNOSTIC_ASSETS.has(asset) && amount > 0),
    );
    console.info("[dashboard-account] 指定币种余额读取成功", {
      balances: diagnosticBalances,
      readAt: new Date().toISOString(),
    });
  }

  // 恐惧贪婪指数是辅助项：取不到时按「无数据」处理，不让整个看板失败
  const fearGreed = await cached("fng", TTL.fearGreed, fetchFearGreed)
    .then(track)
    .catch(() => null);

  const weekly: Record<string, Candle[]> = {};
  const apiTrades: Trade[] = [];
  const outsideErrors: string[] = [];

  // Yahoo 品种：任何一步失败都只让该品种没数据，不影响其他币种
  await Promise.all(
    outside.map(async (w) => {
      const sym = w.yahoo as string;
      try {
        weekly[w.symbol] = await cached(`y1w:${sym}`, TTL.klines, () => fetchYahooWeekly(sym)).then(track);
        tickers[w.symbol + quote] = await cached(`yq:${sym}`, TTL.ticker, () => fetchYahooQuote(sym)).then(track);
      } catch (e) {
        weekly[w.symbol] ??= [];
        outsideErrors.push(`${w.name}：${e instanceof Error ? e.message.slice(0, 80) : "取数失败"}`);
      }
    }),
  );

  // 合约品种：公开行情，失败只影响该品种
  await Promise.all(
    futures.map(async (w) => {
      const pair = w.symbol + quote;
      try {
        const [wk, tk] = await Promise.all([
          cached(`f1w:${pair}`, TTL.klines, () => fetchFuturesKlines(pair, "1w", 400)).then(track),
          cached(`ftk:${pair}`, TTL.ticker, () => fetchFuturesTicker(pair)).then(track),
        ]);
        weekly[w.symbol] = wk;
        tickers[pair] = tk;
      } catch (e) {
        weekly[w.symbol] ??= [];
        outsideErrors.push(`${w.name}：${e instanceof Error ? e.message.slice(0, 80) : "合约行情失败"}`);
      }
    }),
  );

  await Promise.all(
    spot.map(async (w) => {
      const pair = w.symbol + quote;
      const wk = await cached(`1w:${pair}`, TTL.klines, () => fetchKlines(pair, "1w", 400)).then(track);
      weekly[w.symbol] = wk;
      // 只有用户指定的五种资产才输出成交诊断；其他品种仍正常读取并参与看板计算。
      if (account && accountDataAvailable && DIAGNOSTIC_ASSETS.has(w.symbol)) {
        try {
          const tr = await cached(`trades:${pair}`, TTL.trades, () => fetchBuyTrades(w.symbol, quote)).then(track);
          apiTrades.push(...tr);
          console.info("[dashboard-trades] 指定币种买入成交读取成功", {
            symbol: w.symbol,
            count: tr.length,
          });
        } catch (error) {
          console.error("[dashboard-trades] " + w.symbol + " 买入成交读取失败", error instanceof Error ? error.message : String(error));
          accountDataAvailable = false;
          accountErrors.push(
            `${w.symbol} 成交记录暂不可用：${error instanceof Error ? error.message.slice(0, 100) : String(error).slice(0, 100)}`,
          );
        }
      } else if (account && accountDataAvailable) {
        try {
          const tr = await cached(`trades:${pair}`, TTL.trades, () => fetchBuyTrades(w.symbol, quote)).then(track);
          apiTrades.push(...tr);
        } catch (error) {
          accountDataAvailable = false;
          accountErrors.push(
            `${w.symbol} 成交记录暂不可用：${error instanceof Error ? error.message.slice(0, 100) : String(error).slice(0, 100)}`,
          );
        }
      }
    }),
  );

  const manual = normalizeManual(manualJson as ManualRow[]).trades;
  const merged = mergeTrades(apiTrades, manual);
  const heldNow = Object.fromEntries(watchlist.map((w) => [w.symbol, balances[w.symbol] ?? 0]));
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
    fearGreed,
    accountKnown: account && accountDataAvailable,
    trades,
    balances: heldNow,
  };

  raw.extraAssets = Object.entries(balances)
    .filter(([, q]) => q > 0)
    .map(([asset, qty]) => {
      const px = STABLES.includes(asset) ? 1 : tickers[asset + quote]?.price;
      return { asset, qty, usdt: px === undefined ? null : qty * px };
    })
    .sort((a, b) => (b.usdt ?? -1) - (a.usdt ?? -1));

  const notes: string[] = [
    ...(futures.length
      ? [`${futures.map((w) => w.name).join("、")} 行情来自币安 U 本位永续（公开接口），只出信号，不读现货余额和成交。`]
      : []),
    ...(outside.length ? [`${outside.map((w) => w.name).join("、")} 的行情来自 Yahoo Finance，只出信号，不读余额和成交；币安现货没有该品种。`] : []),
    ...outsideErrors,
    ...accountErrors,
    `收益从 ${trackingStart} 起算，更早的买卖不计入（见 tracking.config.ts）。` +
      (synthetic.length ? `${synthetic.join("、")} 起算日前已持有，成本按起算日周线开盘价计，想用真实成本请在 data/manual-trades.json 手动填写。` : ""),
  ];

  const dashboard = buildDashboard(raw, {
    source: "binance",
    updatedAt: Math.min(...stamps),
    stale: errors.length > 0,
    staleReasons: [...new Set(errors)],
    notes,
  });
  // 服务端看板与本地Trader统一使用SQLite确认成交；绝不读取浏览器IndexedDB作为执行依据。
  const history = await readTraderStrategyHistory();
  return applyPostTakeProfitRebuy(
    dashboard,
    history?.sellEvents ?? [],
    history?.tradeLedger ?? [],
  );
}
