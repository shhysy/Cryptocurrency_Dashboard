import type { Candle } from "./types";

/** Wilder RSI。数据不足 period+1 根时返回 null。 */
export function rsi(closes: number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

/** 最近 period 根的简单均线，不足返回 null。 */
export function sma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  let s = 0;
  for (let i = values.length - period; i < values.length; i++) s += values[i];
  return s / period;
}

/** 把最后一根 K 线的收盘价替换成当前价（最后一根通常未收盘）。 */
export function closesWithPrice(candles: Candle[], price: number): number[] {
  const closes = candles.map((c) => c.c);
  if (closes.length) closes[closes.length - 1] = price;
  return closes;
}

/** 近 lookback 根 K 线的最高价（含当前价）。 */
export function highestHigh(candles: Candle[], lookback: number, price: number): number | null {
  if (!candles.length) return null;
  const slice = candles.slice(-lookback);
  return Math.max(price, ...slice.map((c) => c.h));
}

/** EMA 序列：前 period-1 项为 null，首个有效值使用 period 根 SMA 初始化。 */
function emaSeries(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = Array(values.length).fill(null);
  if (period < 1 || values.length < period) return out;
  let previous = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  out[period - 1] = previous;
  const alpha = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    previous = values[i] * alpha + previous * (1 - alpha);
    out[i] = previous;
  }
  return out;
}

export interface MacdValue {
  dif: number;
  dea: number;
  histogram: number;
  bullish: boolean;
  status: "golden" | "neutral" | "death";
}

/** MACD：DIF > DEA 视为金叉状态；本期由 DIF≥DEA 下穿至 DIF<DEA 视为死叉；其余非金叉状态为中性。 */
export function macd(closes: number[], fastPeriod = 12, slowPeriod = 26, signalPeriod = 9): MacdValue | null {
  if (fastPeriod < 1 || slowPeriod <= fastPeriod || signalPeriod < 1) return null;
  const fast = emaSeries(closes, fastPeriod);
  const slow = emaSeries(closes, slowPeriod);
  const difSeries = closes.map((_, i) => fast[i] === null || slow[i] === null ? null : fast[i]! - slow[i]!);
  const validDif = difSeries.filter((value): value is number => value !== null);
  const deaSeries = emaSeries(validDif, signalPeriod);
  const dif = validDif.at(-1);
  const dea = deaSeries.at(-1);
  const previousDif = validDif.at(-2);
  const previousDea = deaSeries.at(-2);
  if (dif === undefined || dea === null || dea === undefined) return null;
  const bullish = dif > dea;
  const deathCross = previousDif !== undefined && previousDea != null && previousDif >= previousDea && dif < dea;
  const status = bullish ? "golden" : deathCross ? "death" : "neutral";
  return { dif, dea, histogram: dif - dea, bullish, status };
}
