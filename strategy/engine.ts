import { isStabilitySignalEnabled, strategyConfig, type Profile, type StrategyConfig } from "../strategy.config";
import { closedWeeklyCandles, rsi, sma } from "./indicators";
import type {
  Action,
  Candle,
  CoinInput,
  CoinSignal,
  CoinTag,
  MarketState,
  PortfolioContext,
  Reason,
  ScoreBreakdown,
  Trade,
  Verdict,
  VerdictKind,
} from "./types";

const WEEK = 7 * 864e5;
const PRIORITY: Record<VerdictKind, number> = { sell: 3, strong: 2, accumulate: 1, none: 0 };
const usd = (x: number) => `$${Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(2)}`;
const pct = (x: number, d = 0) => `${(x * 100).toFixed(d)}%`;
/** 起算日补的「期初买入」不是真实成交：参与均价和数量，但不算冷却期、不算本周新增。 */
const isSynthetic = (t: Trade) => t.id.startsWith("opening-");

export const isCore = (symbol: string, cfg: StrategyConfig = strategyConfig) => cfg.coreSymbols.includes(symbol);

/** 按本轮初始周期仓计算档位目标，同时受当前剩余周期仓约束。 */
export function calculateTakeProfitQty(
  initialCycleQty: number,
  remainingCycleQty: number,
  ratio: number,
): number {
  if (![initialCycleQty, remainingCycleQty, ratio].every(Number.isFinite) ||
      initialCycleQty <= 0 || remainingCycleQty <= 0 || ratio <= 0 || ratio > 1) {
    return 0;
  }
  return Math.min(initialCycleQty * ratio, remainingCycleQty);
}

const none = (over: Partial<Action> = {}): Action => ({
  kind: "none",
  label: "",
  side: "none",
  plannedUsdt: null,
  usdt: null,
  qty: null,
  sellPct: null,
  limits: [],
  blocked: [],
  notes: [],
  ...over,
});

export function btcMarketState(
  weekly: Candle[],
  price: number,
  cfg: StrategyConfig = strategyConfig,
  atTime = Date.now(),
): MarketState | null {
  const closed = closedWeeklyCandles(weekly, atTime);
  const closes = closed.map((candle) => candle.c);
  const currentMa = sma(closes, cfg.ma.weeklyPeriod);
  const before = sma(closes.slice(0, -cfg.ma.directionWeeks), cfg.ma.weeklyPeriod);
  if (currentMa === null || before === null) return null;
  const weeklyClose = closes.at(-1);
  if (weeklyClose === undefined) return null;
  if (weeklyClose < currentMa && currentMa < before) return "bear";
  if (weeklyClose >= currentMa && currentMa >= before) return "bull";
  return "transition";
}

export function stableItems(
  weekly: Candle[],
  price: number,
  cfg: StrategyConfig = strategyConfig,
  now = Date.now(),
): boolean[] | null {
  const closed = closedWeeklyCandles(weekly, now);
  if (closed.length < 13) return null;
  const closes = closed.map((candle) => candle.c);
  const currentRsi = rsi(closes, cfg.rsi.period);
  const before = rsi(closes.slice(0, -1), cfg.rsi.period);
  const low4 = Math.min(...closed.slice(-4).map((c) => c.l));
  const low8 = Math.min(...closed.slice(-12, -4).map((c) => c.l));
  return [
    closed[closed.length - 1].c > closed[closed.length - 2].h,
    currentRsi !== null && before !== null && currentRsi < cfg.rsi.stabilizeBelow && currentRsi > before,
    low4 >= low8,
  ];
}

export function findHead(buys: Trade[], price: number, cfg: StrategyConfig = strategyConfig): { index: number; basePrice: number } | null {
  const sorted = [...buys].sort((a, b) => a.time - b.time);
  let qty = 0;
  let cost = 0;
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i];
    qty += t.qty;
    cost += t.price * t.qty;
    if (t.price * t.qty > cfg.headMinUsdt) return { index: i, basePrice: t.price };
    if (qty * price > cfg.headMinUsdt) return { index: i, basePrice: cost / qty };
  }
  return null;
}

/** 计算单币评分（不读账户）。 */
export function evaluateCoin(input: CoinInput, ctx: PortfolioContext, cfg: StrategyConfig = strategyConfig): CoinSignal {
  const group = isCore(input.symbol, cfg) ? "core" : "alt";
  const profile = cfg.profiles[group];
  const closedWeekly = closedWeeklyCandles(input.weekly, ctx.now);
  const price = closedWeekly.at(-1)?.c ?? input.price;
  const closes = closedWeekly.map((candle) => candle.c);
  const weeklyRsi = rsi(closes, cfg.rsi.period);
  const ma200 = sma(closes, cfg.ma.weeklyPeriod);
  const items = stableItems(closedWeekly, price, cfg, ctx.now);
  const stableCount = items ? items.filter(Boolean).length : null;
  const stabilitySignalEnabled = isStabilitySignalEnabled();

  const reasons: Reason[] = [];
  let rsiPts = 0;
  if (weeklyRsi !== null) {
    const hit = cfg.rsi.tiers.find((t) => weeklyRsi <= t.max);
    if (hit) { rsiPts = hit.points; reasons.push({ key: "rsi", text: `周线 RSI ${weeklyRsi.toFixed(0)} ≤ ${hit.max}（+${hit.points}）` }); }
  }
  let maPts = 0;
  if (ma200 !== null) {
    const ratio = price / ma200;
    const hit = cfg.ma.tiers.find((t) => ratio <= t.max);
    if (hit) { maPts = hit.points; reasons.push({ key: "ma", text: `价格 / 周线 MA200 ${ratio.toFixed(2)} ≤ ${hit.max}（+${hit.points}）` }); }
  }
  const pricePosition = Math.min(cfg.score.pricePositionCap, Math.max(rsiPts, maPts) + cfg.score.pricePositionDiscount * Math.min(rsiPts, maPts));

  let sentiment = 0;
  if (ctx.fearGreed !== null) {
    const hit = cfg.fearGreed.tiers.find((t) => ctx.fearGreed! <= t.max);
    if (hit) { sentiment = hit.points; reasons.push({ key: "fg", text: `恐惧贪婪指数 ${ctx.fearGreed} ≤ ${hit.max}（+${hit.points}）` }); }
  }

  const trend = stabilitySignalEnabled && stableCount !== null ? Math.min(cfg.score.trendPerItem * 3, stableCount * cfg.score.trendPerItem) : 0;
  if (stabilitySignalEnabled && stableCount !== null && stableCount > 0) {
    reasons.push({ key: "stable", text: `企稳 ${stableCount}/3 项（+${trend}）` });
  }

  const raw = pricePosition + sentiment + trend;
  const score = Math.round((raw / cfg.scoreRawMax) * cfg.scoreMax);
  const stabilized = stabilitySignalEnabled ? (stableCount !== null && stableCount >= profile.stabilizeMin) : true;
  const overheat = (weeklyRsi !== null && weeklyRsi > cfg.rsi.overheat) || (ctx.fearGreed !== null && ctx.fearGreed >= cfg.fearGreed.overheat);

  const c = { input: { ...input, price }, ctx, cfg, profile, group, score, stableCount, stabilized, overheat, weeklyRsi, ma200, reasons };
  const action = planAction(c);
  const { kind, tag } = tagFromAction(action, score, profile);

  const breakdown = { pricePosition: Math.round(pricePosition), sentiment, trend, rsi: rsiPts, ma: maPts };
  const returnPct = input.qty > 0 && input.avgCost ? price / input.avgCost - 1 : null;

  return {
    symbol: input.symbol,
    group,
    score,
    buyThreshold: profile.minScore,
    tag,
    kind,
    breakdown,
    reasons,
    metrics: {
      weeklyRsi,
      ma200,
      fearGreed: ctx.fearGreed,
      stableCount,
      stabilized: stableCount === null ? null : stabilized,
      stableItems: items ?? [false, false, false],
      stabilitySignalEnabled,
      btcState: ctx.btcState,
      returnPct,
    },
    action,
  };
}

function tagFromAction(a: Action, score: number, profile: Profile): { kind: VerdictKind; tag: CoinTag } {
  if (a.side === "sell") return { kind: "sell", tag: a.label as CoinTag };
  if (a.side === "buy") {
    if (a.kind === "head") return { kind: score >= profile.highScore ? "strong" : "accumulate", tag: "头仓" };
    if (a.kind === "add") return { kind: "accumulate", tag: a.label as CoinTag };
    if (a.kind === "reserve") return { kind: "accumulate", tag: "备用金" };
  }
  if (a.blocked.length) return { kind: "none", tag: "暂缓" };
  return { kind: "none", tag: "观望" };
}

function planAction(c: any): Action {
  const sell = planSell(c);
  if (sell.side === "sell") return sell;
  return planBuy(c);
}

function planSell(c: any): Action {
  const { input, ctx, cfg, profile } = c;
  if (!(input.qty > 0) || !input.avgCost) return none();
  const notes: string[] = [];
  const cycleQty = input.qty * (1 - profile.baseRatio);
  const initialCycleQty = (input.boughtQty ?? input.qty) * (1 - profile.baseRatio);

  for (let i = 0; i < profile.takeProfit.length; i++) {
    const tp = profile.takeProfit[i];
    if (input.price < input.avgCost * tp.mult) continue;
    const qty = calculateTakeProfitQty(initialCycleQty, cycleQty, tp.ratio);
    if (qty <= 0) continue;
    return { kind: "takeProfit", label: `止盈${i + 1}`, side: "sell", plannedUsdt: null, usdt: qty * input.price, qty, sellPct: qty / input.qty, limits: [], blocked: [], notes: [`价格 ≥ 均价 × ${tp.mult}`] };
  }
  return none();
}

function planBuy(c: any): Action {
  const { input, ctx, cfg, profile, group, score, stableCount, stabilized } = c;
  const blocked: string[] = [];
  const acc = ctx.account;

  if (input.weekly.length < cfg.ma.weeklyPeriod || c.weeklyRsi === null) blocked.push("周线数据不足 200 根，无法评分");
  if (ctx.btcState === null) blocked.push("BTC 市场状态无法判断");
  if (score < profile.minScore) return none({ notes: [`分数 ${score} 低于${profile.label}买入门槛 ${profile.minScore}`] });
  if (isStabilitySignalEnabled() && !stabilized) blocked.push(`未企稳（${stableCount ?? 0}/${profile.stabilizeMin} 项）`);

  const real = input.buys.filter((t: Trade) => !isSynthetic(t)).sort((a: Trade, b: Trade) => a.time - b.time);
  const all = [...input.buys].sort((a: Trade, b: Trade) => a.time - b.time);
  const last = real.at(-1);
  const cooldown = ctx.btcState === "bear" ? profile.cooldownBearWeeks : profile.cooldownWeeks;
  const dustCfg = (cfg as { dustUsdt?: number }).dustUsdt;
  const dust = Number.isFinite(dustCfg) ? Math.max(0, Number(dustCfg)) : 10;
  const positionValue = Number.isFinite(input.qty) && Number.isFinite(input.price) ? input.qty * input.price : 0;
  const hasPosition = positionValue >= dust;
  if (hasPosition && last && (ctx.now - last.time) / WEEK < cooldown) {
    blocked.push(`冷却期未到（距上次买入 ${((ctx.now - last.time) / WEEK).toFixed(1)} 周，需 ≥ ${cooldown} 周）`);
  }

  const head = hasPosition ? findHead(all, input.price, cfg) : null;

  let kind: "head" | "add" | "reserve" = "head";
  let label = "头仓";
  let planned = score >= profile.highScore && ctx.btcState !== "bear" ? profile.headHigh : profile.headNormal;
  if (head) {
    const basePrice = head.basePrice;
    const filled = Math.min(all.length - 1 - head.index, profile.adds.length);
    if (filled < profile.adds.length) {
      const tier = profile.adds[filled];
      const trigger = basePrice * (1 - tier.drop);
      kind = "add"; label = `补仓${filled + 1}`; planned = tier.usdt;
      if (input.price > trigger) return none({ blocked, notes: [`补仓${filled + 1} 触发价 ${usd(trigger)}，当前 ${usd(input.price)} 未到`] });
    } else {
      const trigger = basePrice * (1 - profile.reserve.drop);
      kind = "reserve"; label = "备用金"; planned = profile.reserve.usdt;
      if (input.price > trigger) return none({ blocked, notes: [`备用金触发价 ${usd(trigger)}，当前未到`] });
    }
  }

  const factor = ctx.btcState === "bear" ? profile.bearFactor : ctx.btcState === "transition" ? profile.transitionFactor : 1;
  const plannedUsdt = planned * factor;
  const limits: string[] = [];
  if (factor < 1) limits.push(`BTC ${ctx.btcState === "bear" ? "熊市" : "过渡市"}，金额 × ${factor}`);
  // main 是只读建议看板：金额仅受策略单币累计投入上限约束，不受账户现金、净值或周额度影响。
  const executable = !input.signalOnly;
  if (input.signalOnly) limits.push("只给信号，不提供现货金额建议");

  let amount = plannedUsdt;
  if (executable) {
    const investedForCap = input.strategyInvested ?? input.invested;
    const remainingCap = Math.max(0, profile.capUsdt - investedForCap);
    if (remainingCap < amount) {
      amount = remainingCap;
      limits.push(`单币累计投入上限 ${usd(profile.capUsdt)}，当前策略投入 ${usd(investedForCap)}`);
    }
    if (amount < cfg.minOrderUsdt) blocked.push(`单币剩余额度建议金额 ${usd(amount)}，低于最小建议金额 ${usd(cfg.minOrderUsdt)}`);
  }

  if (blocked.length) return none({ kind, label, plannedUsdt, limits, blocked });
  return { kind, label, side: "buy", plannedUsdt, usdt: executable ? amount : null, qty: executable ? amount / input.price : null, sellPct: null, limits, blocked: [], notes: [] };
}

export function buildVerdict(signals: CoinSignal[]): Verdict {
  const actionable = (s: CoinSignal) => (s.tag === "暂缓" || s.tag === "观望" ? "none" : s.kind);
  const rank = (s: CoinSignal) => PRIORITY[actionable(s) as VerdictKind];
  const sorted = [...signals].sort((a, b) => rank(b) - rank(a) || b.score - a.score);
  const primary = sorted[0] && rank(sorted[0]) > 0 ? sorted[0] : null;
  if (!primary) return { kind: "none", primary: null, others: sorted, reasons: [] };
  const reasons: Reason[] = [
    ...primary.action.notes.map((text, i) => ({ key: `n${i}`, text })),
    ...primary.reasons,
  ];
  return { kind: primary.kind, primary, others: sorted.filter((s) => s !== primary), reasons: reasons.slice(0, 3) };
}
