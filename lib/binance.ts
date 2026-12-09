import type { Candle, Trade } from "@/strategy/types";
import { FALLBACK_BINANCE_API_KEY, FALLBACK_BINANCE_API_SECRET } from "./credentials";

const apiKey = () => process.env.BINANCE_API_KEY || FALLBACK_BINANCE_API_KEY;
const apiSecret = () => process.env.BINANCE_API_SECRET || FALLBACK_BINANCE_API_SECRET;

/**
 * 币安接口封装。
 * - 公开行情：不需要密钥。
 * - 账户 / 成交：HMAC SHA256 签名，密钥只在服务端读取（process.env），不会进入前端包。
 * - 只调用 GET 只读接口，代码里没有任何下单 / 提现请求。
 */
// 公开行情优先走只读行情域名 data-api.binance.vision（无需 Key，对云厂商 IP 更宽松），失败再回退
const PUBLIC_BASES = [
  "https://data-api.binance.vision",
  process.env.BINANCE_BASE_URL,
  "https://api.binance.com",
].filter(Boolean) as string[];

/** 账户余额 / 成交默认开启（需要主域名 + 签名）。设置 ENABLE_ACCOUNT=0 可关闭（如部署到受限的云环境）。 */
export const accountEnabled = () => process.env.ENABLE_ACCOUNT !== "0";

const SIGNED_BASE = process.env.BINANCE_BASE_URL || "https://api.binance.com";

/**
 * 代理：设置 PROXY_URL（如 http://127.0.0.1:7897）后，所有币安请求经该代理发出。
 * Node 内置 fetch 不读系统代理，且与外部 undici 的 dispatcher 版本不兼容，
 * 所以走代理时改用 undici 自带的 fetch。仅 Node 运行时可用；Cloudflare Workers 留空即可。
 */
async function doFetch(url: string, init: RequestInit): Promise<Response> {
  const proxy = process.env.PROXY_URL;
  if (!proxy) return fetch(url, init);
  const undici = await import("undici");
  const g = globalThis as { __proxyAgent?: InstanceType<typeof undici.ProxyAgent> };
  g.__proxyAgent ??= new undici.ProxyAgent(proxy);
  return (await undici.fetch(url, { ...(init as object), dispatcher: g.__proxyAgent } as never)) as unknown as Response;
}

/** 只打印主机、路径和非敏感查询参数；签名、时间戳及请求头中的 API Key 永不打印。 */
function describeBinanceUrl(raw: string): string {
  try {
    const u = new URL(raw);
    for (const key of ["signature", "timestamp"]) if (u.searchParams.has(key)) u.searchParams.set(key, "[REDACTED]");
    return `${u.host}${u.pathname}${u.search}`;
  } catch {
    return raw.split("?")[0];
  }
}

async function getJson<T>(url: string, headers?: Record<string, string>): Promise<T> {
  const endpoint = describeBinanceUrl(url);
  let res: Response;
  try {
    res = await doFetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[binance][NETWORK_ERROR] GET ${endpoint} error=${message}`);
    throw new Error(`Binance network error: ${endpoint}: ${message}`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    console.error(`[binance][HTTP_ERROR] GET ${endpoint} status=${res.status} statusText=${res.statusText} body=${body.slice(0, 500)}`);
    throw new Error(`Binance ${res.status} ${endpoint}: ${body.slice(0, 160)}`);
  }
  return res.json() as Promise<T>;
}

async function publicGet<T>(path: string): Promise<T> {
  let lastErr: unknown;
  for (const base of PUBLIC_BASES) {
    try {
      return await getJson<T>(base + path);
    } catch (e) {
      lastErr = e;
      const host = (() => { try { return new URL(base).host; } catch { return base; } })();
      console.warn(`[binance][PUBLIC_FALLBACK] host=${host} path=${path} error=${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw lastErr;
}

export function hasCredentials() {
  return Boolean(apiKey() && apiSecret());
}

async function hmacHex(secret: string, message: string) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// 本机时钟与币安服务器的偏差（ms）。时钟不准会导致 -1021 错误，所以签名前先校时。
let clockOffset: number | null = null;
let clockSyncedAt = 0;
async function serverNow(): Promise<number> {
  if (clockOffset === null || Date.now() - clockSyncedAt > 30 * 60_000) {
    const t0 = Date.now();
    const { serverTime } = await publicGet<{ serverTime: number }>("/api/v3/time");
    const t1 = Date.now();
    clockOffset = serverTime - (t0 + t1) / 2;
    clockSyncedAt = t1;
  }
  return Date.now() + clockOffset;
}

async function signedGet<T>(path: string, params: Record<string, string | number> = {}): Promise<T> {
  const key = apiKey();
  const secret = apiSecret();
  const qs = new URLSearchParams(
    Object.entries({ ...params, recvWindow: 10000, timestamp: Math.round(await serverNow()) }).map(([k, v]) => [k, String(v)]),
  ).toString();
  const signature = await hmacHex(secret, qs);
  return getJson<T>(`${SIGNED_BASE}${path}?${qs}&signature=${signature}`, { "X-MBX-APIKEY": key });
}

// ---------- 公开行情 ----------
export interface Ticker {
  price: number;
  change24h: number; // 小数
}

export async function fetchTickers(pairs: string[]): Promise<Record<string, Ticker>> {
  const symbols = encodeURIComponent(JSON.stringify(pairs));
  // 使用 FULL 响应读取官方 priceChangePercent，避免 MINI 响应字段差异。
  const rows = await publicGet<{ symbol: string; lastPrice: string; priceChangePercent: string }[]>(
    `/api/v3/ticker/24hr?symbols=${symbols}`,
  );
  const out: Record<string, Ticker> = {};
  for (const r of rows) {
    const price = Number(r.lastPrice);
    const changePercent = Number(r.priceChangePercent);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(changePercent)) {
      throw new Error(`Binance ticker ${r.symbol}: invalid 24h ticker fields`);
    }
    out[r.symbol] = { price, change24h: changePercent / 100 };
  }
  return out;
}

export async function fetchFuturesTickers(symbols: string[]): Promise<Record<string, { price: number; change24h: number }>> {
  const rows = await publicGet<{ symbol: string; lastPrice: string; priceChangePercent: string }[]>(`/fapi/v1/ticker/24hr`);
  const wanted = new Set(symbols); const out: Record<string, { price: number; change24h: number }> = {};
  for (const r of rows) if (wanted.has(r.symbol)) { const price=Number(r.lastPrice), change=Number(r.priceChangePercent); if (!Number.isFinite(price)||price<=0||!Number.isFinite(change)) throw new Error(`Invalid futures ticker ${r.symbol}`); out[r.symbol]={price,change24h:change/100}; }
  for (const s of symbols) if (!out[s]) throw new Error(`Futures symbol unavailable: ${s}`); return out;
}
export async function fetchFuturesKlines(pair: string, interval: "1w" | "1M", limit: number): Promise<Candle[]> {
  const rows = await publicGet<(string | number)[][]>(`/fapi/v1/klines?symbol=${pair}&interval=${interval}&limit=${limit}`);
  return rows.map((r) => ({t:Number(r[0]),o:Number(r[1]),h:Number(r[2]),l:Number(r[3]),c:Number(r[4]),v:Number(r[5])}));
}

export async function fetchKlines(pair: string, interval: "1w" | "1M", limit: number): Promise<Candle[]> {
  const rows = await publicGet<(string | number)[][]>(
    `/api/v3/klines?symbol=${pair}&interval=${interval}&limit=${limit}`,
  );
  return rows.map((r) => ({
    t: Number(r[0]),
    o: Number(r[1]),
    h: Number(r[2]),
    l: Number(r[3]),
    c: Number(r[4]),
    v: Number(r[5]),
  }));
}

/**
 * 恐惧贪婪指数（alternative.me，0 = 极度恐惧，100 = 极度贪婪）。
 * 不是币安数据，所以独立于 publicGet；失败时由上层缓存兜底。
 */
export async function fetchFearGreed(): Promise<number> {
  const j = await getJson<{ data: { value: string }[] }>("https://api.alternative.me/fng/?limit=1");
  const v = Number(j.data?.[0]?.value);
  if (!Number.isFinite(v)) throw new Error("Fear&Greed: bad response");
  return v;
}

// ---------- 非币安品种（Yahoo Finance，如原油 CL=F） ----------
// Yahoo 在国内直连会被挡，需要 PROXY_URL；失败时由上层缓存兜底，不影响其他币种。
interface YahooChart {
  chart: {
    result?: {
      meta: { regularMarketPrice: number };
      timestamp?: number[];
      indicators: { quote: { open: (number | null)[]; high: (number | null)[]; low: (number | null)[]; close: (number | null)[]; volume: (number | null)[] }[] };
    }[];
  };
}
const YAHOO_HEADERS = { "User-Agent": "Mozilla/5.0" };
const yahooUrl = (sym: string, interval: string, range: string) =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=${interval}&range=${range}`;

/** 周线 K 线（约 10 年）。Yahoo 偶尔返回 null 的未完成行，直接丢掉。 */
export async function fetchYahooWeekly(sym: string): Promise<Candle[]> {
  const j = await getJson<YahooChart>(yahooUrl(sym, "1wk", "10y"), YAHOO_HEADERS);
  const r = j.chart.result?.[0];
  const q = r?.indicators.quote[0];
  if (!r?.timestamp || !q) throw new Error(`Yahoo ${sym}: no data`);
  const out: Candle[] = [];
  r.timestamp.forEach((ts, i) => {
    const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
    if (o == null || h == null || l == null || c == null) return;
    out.push({ t: ts * 1000, o, h, l, c, v: q.volume[i] ?? 0 });
  });
  if (out.length < 2) throw new Error(`Yahoo ${sym}: too few candles`);
  return out;
}

/** 月线 K 线（最多 10 年），用于月线 RSI。 */
export async function fetchYahooMonthly(sym: string): Promise<Candle[]> {
  const j = await getJson<YahooChart>(yahooUrl(sym, "1mo", "10y"), YAHOO_HEADERS);
  const r = j.chart.result?.[0];
  const q = r?.indicators.quote[0];
  if (!r?.timestamp || !q) throw new Error(`Yahoo ${sym}: no monthly data`);
  const out: Candle[] = [];
  r.timestamp.forEach((ts, i) => {
    const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
    if (o == null || h == null || l == null || c == null) return;
    out.push({ t: ts * 1000, o, h, l, c, v: q.volume[i] ?? 0 });
  });
  if (out.length < 2) throw new Error(`Yahoo ${sym}: too few monthly candles`);
  return out;
}

/** 现价和相对上一交易日收盘的涨跌幅。 */
export async function fetchYahooQuote(sym: string): Promise<Ticker> {
  const j = await getJson<YahooChart>(yahooUrl(sym, "1d", "5d"), YAHOO_HEADERS);
  const r = j.chart.result?.[0];
  const closes = (r?.indicators.quote[0].close ?? []).filter((x): x is number => x != null);
  if (!r || closes.length < 2) throw new Error(`Yahoo ${sym}: no quote`);
  const price = r.meta.regularMarketPrice;
  return { price, change24h: price / closes[closes.length - 2] - 1 };
}

// ---------- 账户（只读） ----------
export async function fetchBalances(): Promise<Record<string, number>> {
  const acc = await signedGet<{ balances: { asset: string; free: string; locked: string }[] }>("/api/v3/account", {
    omitZeroBalances: "true",
  });
  return mergeEarnBalances(acc.balances);
}

/**
 * 合并币安「活期理财」凭证：LD 开头的资产（LDUNI = 理财里的 UNI）按原币种累加，
 * 现货和理财里的同一个币合成一笔。随时可赎回，所以按资产计入。
 */
export function mergeEarnBalances(balances: { asset: string; free: string; locked: string }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const b of balances) {
    const asset = /^LD[A-Z0-9]{2,}$/.test(b.asset) ? b.asset.slice(2) : b.asset;
    out[asset] = (out[asset] ?? 0) + Number(b.free) + Number(b.locked);
  }
  return out;
}

interface RawTrade {
  id: number;
  price: string;
  qty: string;
  commission: string;
  commissionAsset: string;
  time: number;
  isBuyer: boolean;
}

/** 读取某交易对的买入成交（myTrades，每页 1000，最多翻 5 页）。 */
export async function fetchBuyTrades(base: string, quote: string): Promise<Trade[]> {
  const pair = base + quote;
  const all: RawTrade[] = [];
  let fromId: number | undefined;
  for (let page = 0; page < 5; page++) {
    const rows = await signedGet<RawTrade[]>("/api/v3/myTrades", {
      symbol: pair,
      limit: 1000,
      ...(fromId !== undefined ? { fromId } : {}),
    });
    all.push(...rows);
    if (rows.length < 1000) break;
    fromId = rows[rows.length - 1].id + 1;
  }
  return all
    .filter((t) => t.isBuyer)
    .map((t) => {
      const price = Number(t.price);
      const commission = Number(t.commission);
      // 手续费折算为 USDT：以买到的币扣费 -> 乘成交价；以 USDT 扣费 -> 原值；BNB 等其他币 -> 记 0
      const fee = t.commissionAsset === base ? commission * price : t.commissionAsset === quote ? commission : 0;
      return { id: `bn-${pair}-${t.id}`, symbol: base, time: t.time, price, qty: Number(t.qty), fee, source: "binance" as const };
    });
}
