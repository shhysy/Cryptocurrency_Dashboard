import { describe, expect, it } from "vitest";
import { btcMarketState, buildVerdict, evaluateCoin, findHead, stableItems } from "./engine";
import { macd } from "./indicators";
import type { Action, Candle, CoinInput, CoinSignal, PortfolioContext, Trade } from "./types";

const WEEK = 7 * 864e5;
const candles = (closes: number[], spread = 0.02): Candle[] =>
  closes.map((c, i) => ({ t: i * WEEK, o: c, h: c * (1 + spread), l: c * (1 - spread), c, v: 1 }));
const flat = (n: number, v: number) => Array.from({ length: n }, () => v);
const ramp = (from: number, to: number, n: number) =>
  Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 1)) / n);
const macdConvergence = (initialSeed: number) => {
  let seed = initialSeed >>> 0;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const closes = [100];
  for (let i = 0; i < 100; i++) closes.push(closes.at(-1)! * (1 - 0.003 + (random() - 0.5) * 0.04));
  for (let i = 0; i < 20; i++) closes.push(closes.at(-1)! * (1 + 0.003 + (random() - 0.5) * 0.024));
  return closes;
};

/** 200 周横盘 -> 急跌 -> 前 6 周低点更低 -> 最近 4 周逐步回升：满足新企稳三项。 */
const bottoming = () => [...flat(200, 100), ...ramp(100, 40, 16), ...flat(6, 39), ...ramp(39, 43, 4)];
/** 同样的下跌，但最后一周仍在创新低：同样 75 分，但企稳 0 项。 */
const falling = () => [...flat(200, 100), ...ramp(100, 40, 22)];
/** 价格高于 MA200 约 6%，RSI 约 52：价格位置不得分。 */
const calm = () => [...flat(190, 100), ...Array.from({ length: 70 }, (_, i) => (i % 2 === 0 ? 110 : 111))];

const account = { known: true, cashUsdt: 5000, netWorthUsdt: 10000, coreCostUsdt: 0, altCostUsdt: 0, altHeldCount: 0, weeklyBuyUsdt: 0 };
const ctx = (over: Partial<PortfolioContext> = {}): PortfolioContext => ({ fearGreed: 10, btcState: "bull", account, now: 300 * WEEK, ...over });
const withAccount = (over: Partial<typeof account>) => ({ account: { ...account, ...over } });

const trade = (price: number, qty: number, weeks: number, id = `t${weeks}`): Trade => ({ id, symbol: "X", time: weeks * WEEK, price, qty, fee: 0, source: "binance" });

function coin(closes: number[], over: Partial<CoinInput> = {}): CoinInput {
  return { symbol: "BTC", price: closes.at(-1)!, weekly: candles(closes), monthly: candles(closes), qty: 0, avgCost: null, invested: 0, marketValue: 0, buys: [], ...over };
}
/** 持仓币：买入记录决定均价和数量。 */
function held(closes: number[], buys: Trade[], over: Partial<CoinInput> = {}): CoinInput {
  const qty = buys.reduce((s, t) => s + t.qty, 0);
  const invested = buys.reduce((s, t) => s + t.price * t.qty, 0);
  const price = over.price ?? closes.at(-1)!;
  return coin(closes, { qty, avgCost: invested / qty, invested, marketValue: qty * price, buys, ...over });
}

describe("BTC 市场状态", () => {
  it("收盘 >= MA200 且 MA200 不下行 -> 牛市", () => {
    expect(btcMarketState(candles([...flat(200, 100), ...ramp(100, 120, 20)]), 120)).toBe("bull");
  });
  it("收盘 < MA200 且 MA200 下行 -> 熊市", () => {
    expect(btcMarketState(candles(falling()), 40)).toBe("bear");
  });
  it("收盘 < MA200 但 MA200 仍上行 -> 过渡", () => {
    expect(btcMarketState(candles([...ramp(50, 150, 260), 60]), 60)).toBe("transition");
  });
  it("数据不足 200 周 -> null", () => {
    expect(btcMarketState(candles(flat(100, 100)), 100)).toBeNull();
  });
});

describe("企稳三项", () => {
  it("本周收盘高于上周收盘、RSI低于50且回升、近4周低点不低于前6周，三项全满足", () => {
    const closes = [...flat(30, 100), ...ramp(100, 70, 14), ...ramp(70, 72, 4)];
    const weekly = candles(closes, 0.001);
    weekly[weekly.length - 1].l = 70;
    for (let i = weekly.length - 10; i < weekly.length - 4; i++) weekly[i].l = 69;
    for (let i = weekly.length - 4; i < weekly.length; i++) weekly[i].l = 70;
    expect(stableItems(weekly, 73)).toEqual([true, true, true]);
  });
  it("本周收盘不高于上周收盘，第一项不满足", () => {
    const closes = [...flat(30, 100), ...ramp(100, 70, 14), ...ramp(70, 72, 4)];
    const weekly = candles(closes, 0.001);
    weekly[weekly.length - 1].l = 70;
    for (let i = weekly.length - 10; i < weekly.length - 4; i++) weekly[i].l = 69;
    expect(stableItems(weekly, closes.at(-2)!)?.[0]).toBe(false);
  });
  it("近4周最低价低于前6周最低价，第三项不满足", () => {
    const closes = [...flat(30, 100), ...ramp(100, 70, 14), ...ramp(70, 72, 4)];
    const weekly = candles(closes, 0.001);
    weekly[weekly.length - 1].l = 60;
    for (let i = weekly.length - 10; i < weekly.length - 4; i++) weekly[i].l = 69;
    expect(stableItems(weekly, 73)?.[2]).toBe(false);
  });
  it("数据不足10根周K -> null", () => {
    expect(stableItems(candles([1, 2, 3]), 3)).toBeNull();
  });
});

describe("MACD 与打分", () => {
  it("MACD 使用 12/26/9，金叉持续时 DIF 高于 DEA", () => {
    const value = macd([...flat(60, 100), ...ramp(100, 150, 20)]);
    expect(value?.bullish).toBe(true);
    expect(value?.status).toBe("bullish");
    expect(value?.dif).toBeGreaterThan(value?.dea ?? Infinity);
  });
  it("本周 DIF 向上穿越 DEA，识别为新金叉并得 15 分", () => {
    const closes = [...flat(60, 100), ...ramp(100, 120, 20), ...ramp(120, 70, 5), 180];
    const value = macd(closes);
    expect(value?.status).toBe("golden");
    const signal = evaluateCoin(coin(closes), ctx());
    expect(signal.breakdown.macd).toBe(15);
  });
  it("DIF 连续两周收敛且距离在价格的0.1%以内，识别即将金叉并得20分", () => {
    const closes = macdConvergence(1066);
    expect(macd(closes)?.status).toBe("nearGolden");
    expect(evaluateCoin(coin(closes), ctx()).breakdown.macd).toBe(20);
  });
  it("DIF 连续两周收敛但距离仍较远，识别正在靠近并得15分", () => {
    const closes = macdConvergence(1385);
    expect(macd(closes)?.status).toBe("approaching");
    expect(evaluateCoin(coin(closes), ctx()).breakdown.macd).toBe(15);
  });
  it("MACD 数据不足时返回 null", () => {
    expect(macd(flat(20, 100))).toBeNull();
  });
  it("死叉持续一段时间，仍计为死叉状态", () => {
    const closes = [...flat(60, 100), ...ramp(100, 120, 20), ...ramp(120, 80, 15)];
    expect(macd(closes)?.status).toBe("death");
  });
  it("本期 DIF 从 DEA 上方向下穿越，识别为死叉", () => {
    const closes = [...flat(60, 100), ...ramp(100, 120, 20), 100, 80];
    expect(macd(closes)?.status).toBe("death");
  });
  it("DIF 和 DEA 都在 0 轴下方且处于金叉状态", () => {
    const value = macd(bottoming());
    expect(value?.dif).toBeLessThan(0);
    expect(value?.dea).toBeLessThan(0);
    expect(value?.bullish).toBe(true);
    expect(value?.status).toBe("bullish");
  });
  it("底部反弹：加密货币按新规则计分，流通率不再加分", () => {
    const s = evaluateCoin(coin(bottoming(), { supplyRatio: 1 }), ctx());
    expect(s.breakdown).toMatchObject({ macd: 10, rsi: 30, ma: 0, sentiment: 10, trend: 30 });
    expect(s.score).toBe(80);
    expect(s.metrics.circulationRate).toBe(1);
  });
  it("恐惧贪婪恰好 20 不得分，低于 20 得 10 分", () => {
    const at20 = evaluateCoin(coin(bottoming()), ctx({ fearGreed: 20 }));
    const at19 = evaluateCoin(coin(bottoming()), ctx({ fearGreed: 19 }));
    expect(at20.breakdown.sentiment).toBe(0);
    expect(at19.breakdown.sentiment).toBe(10);
    expect(at19.score - at20.score).toBe(10);
  });
  it("股票与黄金不计算恐惧贪婪，最高分为 90", () => {
    const stock = evaluateCoin(coin(bottoming(), { symbol: "MSFTB" }), ctx({ fearGreed: 0 }));
    const gold = evaluateCoin(coin(bottoming(), { symbol: "PAXG" }), ctx({ fearGreed: 0 }));
    expect(stock.breakdown.sentiment).toBe(0);
    expect(gold.breakdown.sentiment).toBe(0);
    expect(stock.score).toBe(70);
    expect(gold.score).toBe(70);
  });
  it("MA200 上方得 10 分，下方得 0 分", () => {
    const above = evaluateCoin(coin([...flat(200, 100), ...ramp(100, 120, 20)]), ctx());
    const below = evaluateCoin(coin(bottoming()), ctx());
    expect(above.breakdown.ma).toBe(10);
    expect(below.breakdown.ma).toBe(0);
  });
  it("资产自身不足 200 周数据时 MA200 记 0 分，但不因此阻止买入", () => {
    const shortHistory = bottoming().slice(-100);
    const s = evaluateCoin(coin(shortHistory), ctx());
    expect(s.metrics.ma200).toBeNull();
    expect(s.breakdown.ma).toBe(0);
    expect(s.action.side).toBe("buy");
  });
  it("评分不受账户余额影响", () => {
    const a = evaluateCoin(coin(bottoming()), ctx());
    const b = evaluateCoin(coin(bottoming()), ctx(withAccount({ cashUsdt: 0, netWorthUsdt: 1 })));
    expect(b.score).toBe(a.score);
  });
  it("积极型（BTC/PAXG）与保守型（其余）", () => {
    expect(evaluateCoin(coin(bottoming(), { symbol: "PAXG" }), ctx()).group).toBe("core");
    expect(evaluateCoin(coin(bottoming(), { symbol: "ETH" }), ctx()).group).toBe("alt");
  });
});

describe("头仓", () => {
  it("积极型 BTC 高分头仓 $200，牛市系数 1", () => {
    const s = evaluateCoin(coin(bottoming()), ctx());
    expect(s.tag).toBe("头仓");
    expect(s.kind).toBe("strong");
    expect(s.action.usdt).toBe(200);
  });
  it("保守型高分头仓门槛未变：UNI 当前评分未达 90，按常规头仓 $75", () => {
    const s = evaluateCoin(coin(bottoming(), { symbol: "UNI" }), ctx());
    expect(s.action.usdt).toBe(75);
  });
  it("BTC 过渡市：金额 × 0.85", () => {
    expect(evaluateCoin(coin(bottoming()), ctx({ btcState: "transition" })).action.usdt).toBeCloseTo(170, 6);
  });
  it("BTC 熊市：积极型降为常规头仓 $150 × 0.7", () => {
    expect(evaluateCoin(coin(bottoming()), ctx({ btcState: "bear" })).action.usdt).toBeCloseTo(105, 6);
  });
  it("BTC 熊市：保守型禁止新增", () => {
    const s = evaluateCoin(coin(bottoming(), { symbol: "UNI" }), ctx({ btcState: "bear" }));
    expect(s.tag).toBe("暂缓");
    expect(s.action.blocked.join()).toContain("禁止新增");
  });
  it("分数够但未企稳 -> 暂缓", () => {
    const s = evaluateCoin(coin(bottoming(), { symbol: "ETH", price: 42 }), ctx());
    expect(s.score).toBe(80);
    expect(s.tag).toBe("暂缓");
    expect(s.action.blocked.join()).toContain("未企稳");
  });
  it("分数低于买入门槛 -> 观望，并写明原因", () => {
    const s = evaluateCoin(coin(calm()), ctx());
    expect(s.tag).toBe("观望");
    expect(s.action.notes.join()).toContain("买入门槛");
  });
  it("BTC 状态无法判断 -> 暂缓", () => {
    const s = evaluateCoin(coin(bottoming()), ctx({ btcState: null }));
    expect(s.tag).toBe("暂缓");
  });
  it("山寨币已持有 3 个时不再新开", () => {
    const s = evaluateCoin(coin(bottoming(), { symbol: "UNI" }), ctx(withAccount({ altHeldCount: 3 })));
    expect(s.tag).toBe("暂缓");
    expect(s.action.blocked.join()).toContain("上限");
  });
});

describe("金额上限（读取账户）", () => {
  it("单周新增上限压低金额：净值 5% = $500，已买 $480 -> 只能买 $20", () => {
    const s = evaluateCoin(coin(bottoming()), ctx(withAccount({ weeklyBuyUsdt: 480 })));
    expect(s.action.usdt).toBeCloseTo(20, 6);
    expect(s.action.limits.join()).toContain("单周");
  });
  it("买后现金需 ≥ 净值 30%：现金 $3100 只能买 $100", () => {
    const s = evaluateCoin(coin(bottoming()), ctx(withAccount({ cashUsdt: 3100 })));
    expect(s.action.usdt).toBeCloseTo(100, 6);
    expect(s.action.limits.join()).toContain("现金");
  });
  it("核心资产合计上限：净值 25% = $2500，已占 $2400 -> 只能买 $100", () => {
    const s = evaluateCoin(coin(bottoming()), ctx(withAccount({ coreCostUsdt: 2400 })));
    expect(s.action.usdt).toBeCloseTo(100, 6);
  });
  it("山寨币合计上限：净值 10% = $1000，已占 $950 -> 只能买 $50", () => {
    const s = evaluateCoin(coin(bottoming(), { symbol: "UNI" }), ctx(withAccount({ altCostUsdt: 950 })));
    expect(s.action.usdt).toBeCloseTo(50, 6);
  });
  it("可买金额低于最小下单额 -> 暂缓", () => {
    const s = evaluateCoin(coin(bottoming()), ctx(withAccount({ weeklyBuyUsdt: 498 })));
    expect(s.tag).toBe("暂缓");
    expect(s.action.blocked.join()).toContain("最小下单额");
  });
  it("没读取账户：只给方向，不给金额", () => {
    const s = evaluateCoin(coin(bottoming()), ctx(withAccount({ known: false })));
    expect(s.action.side).toBe("buy");
    expect(s.action.usdt).toBeNull();
    expect(s.action.plannedUsdt).toBe(200);
  });
});

describe("补仓与备用金", () => {
  it("头仓价 60，跌到 51 以下 -> 补仓1 $150", () => {
    const s = evaluateCoin(held(bottoming(), [trade(60, 2, 250)]), ctx());
    expect(s.tag).toBe("补仓");
    expect(s.action.label).toBe("补仓1");
    expect(s.action.usdt).toBe(150);
  });
  it("已补过一档 -> 下一次是补仓2", () => {
    const s = evaluateCoin(held(bottoming(), [trade(70, 2, 250), trade(60, 2, 260)]), ctx());
    expect(s.action.label).toBe("补仓2");
  });
  it("价格没跌到触发价 -> 观望，并写明触发价", () => {
    const s = evaluateCoin(held(bottoming(), [trade(50, 2, 250)]), ctx());
    expect(s.tag).toBe("观望");
    expect(s.action.notes.join()).toContain("触发价");
  });
  it("距上次真实买入不足冷却周数 -> 暂缓", () => {
    const s = evaluateCoin(held(bottoming(), [trade(60, 2, 299)]), ctx());
    expect(s.tag).toBe("暂缓");
    expect(s.action.blocked.join()).toContain("冷却");
  });
  it("起算日补的期初买入不算冷却", () => {
    const opening = trade(60, 2, 299, "opening-BTC");
    expect(evaluateCoin(held(bottoming(), [opening]), ctx()).tag).toBe("补仓");
  });
  it("4 档补仓用完后进入备用金 $200", () => {
    const buys = [110, 100, 100, 100, 100].map((p, i) => trade(p, 1, 200 + i * 10));
    const s = evaluateCoin(held(bottoming(), buys), ctx());
    expect(s.tag).toBe("备用金");
    expect(s.action.usdt).toBe(200);
  });
  it("备用金需极度恐惧：恐惧贪婪 30 -> 暂缓", () => {
    const buys = [110, 100, 100, 100, 100].map((p, i) => trade(p, 1, 200 + i * 10));
    const s = evaluateCoin(held(bottoming(), buys), ctx({ fearGreed: 30 }));
    expect(s.tag).toBe("暂缓");
    expect(s.action.blocked.join()).toContain("极度恐惧");
  });
  it("首笔金额 ≤ $80 不算头仓：继续建议头仓，而不是补仓", () => {
    const s = evaluateCoin(held(bottoming(), [trade(60, 1, 250)]), ctx());
    expect(s.tag).toBe("头仓");
  });
  it("首笔恰好 $80 不算（需 > $80）", () => {
    expect(findHead([trade(80, 1, 250)], 43)).toBeNull();
    expect(findHead([trade(80.01, 1, 250)], 43)).not.toBeNull();
  });
  it("小额试水后再买一笔 > $80：后一笔才是头仓，补仓基准价取它", () => {
    const head = findHead([trade(50, 1, 240), trade(70, 2, 250)], 43);
    expect(head).toEqual({ index: 1, basePrice: 70 });
  });
  it("小额多笔累计持有价值 > $80 也算首币，基准价取它们的加权均价", () => {
    // 每笔都 ≤ $80；当前价 60：第 1 笔时 1×60 = $60，第 2 笔时 2×60 = $120 > $80，所以第 2 笔起算首仓
    const head = findHead([trade(50, 1, 240), trade(60, 1, 245), trade(70, 1, 250)], 60);
    expect(head).toEqual({ index: 1, basePrice: 55 });
  });
  it("头仓之前的小额买入不计补仓档位", () => {
    // 先买 $50 小额，再买 $140 头仓（70×2），之后没补过：下一次应是补仓1，不是补仓2
    const s = evaluateCoin(held(bottoming(), [trade(50, 1, 230), trade(70, 2, 250)]), ctx());
    expect(s.action.label).toBe("补仓1");
  });
  it("单币成本上限：已投入 $950 时补仓 $150 只能买 $50", () => {
    const s = evaluateCoin(held(bottoming(), [trade(60, 2, 250)], { invested: 950 }), ctx());
    expect(s.action.usdt).toBeCloseTo(50, 6);
    expect(s.action.limits.join()).toContain("单币成本上限");
  });
});

describe("卖出", () => {
  // BTC 止盈倍数：2 / 3 / 5。构造一段上涨走势，持仓均价低
  const rising = () => [...flat(200, 100), ...ramp(100, 250, 20)];
  it("价格 ≥ 均价 × 2：止盈1", () => {
    const s = evaluateCoin(held(rising(), [trade(100, 1, 200)]), ctx());
    expect(s.tag).toBe("止盈");
    expect(s.action.label).toBe("止盈1");
    expect(s.action.sellPct).toBeGreaterThan(0);
  });
  it("价格到达 ×3 只给最高一档（止盈2），不同时触发多个", () => {
    const closes = [...flat(200, 100), ...ramp(100, 340, 20)];
    const s = evaluateCoin(held(closes, [trade(100, 1, 200)], { price: 340 }), ctx());
    expect(s.action.label).toBe("止盈2");
  });
  it("指标止盈：价格高于均价 + RSI 过热 -> 卖周期仓的 25%", () => {
    const closes = [...flat(40, 100), ...ramp(100, 180, 20)];
    const s = evaluateCoin(held(closes, [trade(100, 1, 40)], { price: 180 }), ctx());
    expect(s.tag).toBe("指标止盈");
    expect(s.action.sellPct).toBeCloseTo(0.25 * (1 - 0.4), 2);
  });
  it("追踪止损：曾达均价 × 1.3，回撤 30%", () => {
    const closes = [...flat(190, 100), ...flat(10, 180), 180, 180, 120];
    const s = evaluateCoin(held(closes, [trade(100, 1, 180)], { price: 120 }), ctx());
    expect(s.tag).toBe("追踪止损");
    expect(s.action.notes.join()).toContain("追踪线");
  });
  it("峰值只看持仓之后：买入前的历史高位不触发止损", () => {
    const closes = [...flat(10, 100), ...ramp(100, 500, 20), ...ramp(500, 100, 20), ...flat(170, 100), 100];
    const s = evaluateCoin(held(closes, [trade(100, 1, 250)], { price: 100 }), ctx());
    expect(s.tag).not.toBe("追踪止损");
  });
  it("持仓浮亏 ≥ 50% 且 BTC 熊市：提示复核但不自动卖", () => {
    const closes = [...flat(200, 100), ...ramp(100, 30, 22)];
    const s = evaluateCoin(held(closes, [trade(100, 1, 250)], { price: 30 }), ctx({ btcState: "bear" }));
    expect(s.action.side).not.toBe("sell");
    expect(s.action.notes.join()).toContain("复核基本面");
  });
});

describe("今日结论", () => {
  const sig = (symbol: string, kind: CoinSignal["kind"], tag: CoinSignal["tag"], score: number): CoinSignal => ({
    symbol, group: "alt", kind, tag, score,
    breakdown: { macd: 0, sentiment: 0, trend: 0, rsi: 0, ma: 0 },
    reasons: [], action: { kind: "none", label: "", side: "none", plannedUsdt: null, usdt: null, qty: null, sellPct: null, limits: [], blocked: [], notes: [] },
    metrics: { weeklyRsi: null, monthlyRsi: null, macdBullish: null, macdStatus: null, ma200: null, fearGreed: null, stableCount: null, stabilized: null, stableItems: [false, false, false], btcState: null, returnPct: null, circulationRate: null },
  });
  it("都没触发 -> none", () => {
    expect(buildVerdict([sig("A", "none", "观望", 0)]).kind).toBe("none");
  });
  it("优先级：sell > strong > accumulate；暂缓不算触发", () => {
    const v = buildVerdict([
      sig("A", "accumulate", "补仓", 55),
      sig("B", "strong", "头仓", 85),
      sig("C", "none", "暂缓", 70),
      sig("D", "sell", "止盈", 0),
    ]);
    expect(v.primary?.symbol).toBe("D");
  });
  it("同级别按分数排序", () => {
    const v = buildVerdict([sig("A", "accumulate", "补仓", 60), sig("B", "accumulate", "补仓", 80)]);
    expect(v.primary?.symbol).toBe("B");
  });
});
