import { describe, expect, it, vi } from "vitest";
import { btcMarketState, buildVerdict, calculateTakeProfitQty, evaluateCoin, findHead, stableItems } from "./engine";
import type { Action, Candle, CoinInput, CoinSignal, PortfolioContext, Trade } from "./types";

const WEEK = 7 * 864e5;
const candles = (closes: number[], spread = 0.02): Candle[] =>
  closes.map((c, i) => ({ t: i * WEEK, o: c, h: c * (1 + spread), l: c * (1 - spread), c, v: 1 }));
const flat = (n: number, v: number) => Array.from({ length: n }, () => v);
const ramp = (from: number, to: number, n: number) =>
  Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 1)) / n);

/** 200 周横盘 -> 急跌到 40 -> 横盘 -> 小幅回升：RSI 很低、价格低于 MA200、企稳 3 项全满足。满分 90。 */
const bottoming = () => [...flat(200, 100), ...ramp(100, 40, 16), ...flat(8, 40), 40.5, 41, 41.5, 43];
/** 同样的下跌，但最后一周仍在创新低：同样 75 分，但企稳 0 项。 */
const falling = () => [...flat(200, 100), ...ramp(100, 40, 22)];
/** 价格高于 MA200 约 6%，RSI 约 52：价格位置不得分。 */
const calm = () => [...flat(190, 100), ...Array.from({ length: 70 }, (_, i) => (i % 2 === 0 ? 110 : 111))];

const account = { known: true, cashUsdt: 5000, netWorthUsdt: 10000, coreCostUsdt: 0, altCostUsdt: 0, altHeldCount: 0, weeklyBuyUsdt: 0 };
const ctx = (over: Partial<PortfolioContext> = {}): PortfolioContext => ({ fearGreed: 20, btcState: "bull", account, now: 300 * WEEK, ...over });
const withAccount = (over: Partial<typeof account>) => ({ account: { ...account, ...over } });

const trade = (price: number, qty: number, weeks: number, id = `t${weeks}`): Trade => ({ id, symbol: "X", time: weeks * WEEK, price, qty, fee: 0, source: "binance" });

function coin(closes: number[], over: Partial<CoinInput> = {}): CoinInput {
  const weekly = candles(closes);
  // 模拟策略输入中的最后一根已收盘周线；另有专门用例覆盖当前未收盘周线。
  const timedWeekly = weekly.map((candle, index) => ({
    ...candle,
    // 将最后一根周线放在当前周开始前一周，确保默认测试快照只含已收盘周线。
    t: index === weekly.length - 1 ? 299 * WEEK : index * WEEK,
  }));
  return { symbol: "BTC", price: closes.at(-1)!, weekly: timedWeekly, qty: 0, avgCost: null, invested: 0, marketValue: 0, buys: [], ...over };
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
  it("未收盘周线不参与 BTC MA200 和趋势状态", () => {
    const now = 204 * WEEK + 24 * 60 * 60 * 1000;
    const weekly = [...candles(flat(204, 100)), { t: 204 * WEEK, o: 100, h: 110, l: 40, c: 40 }];
    // 周内现价跌破MA200不提前改变市场状态；仍按最后一根已收盘周线的收盘价判断。
    expect(btcMarketState(weekly, 50, undefined, now)).toBe("bull");
  });
});

describe("企稳三项", () => {
  it("底部回升：三项全满足", () => {
    const weekly = candles(bottoming());
    const currentWeekOpen = weekly.at(-1)!.t;
    expect(stableItems(weekly, 43, undefined, currentWeekOpen + WEEK + 1)).toEqual([true, true, true]);
  });
  it("仍在创新低：三项全不满足", () => {
    const weekly = candles(falling());
    const currentWeekOpen = weekly.at(-1)!.t;
    expect(stableItems(weekly, 40, undefined, currentWeekOpen + WEEK + 1)).toEqual([false, false, false]);
  });
  it("数据太少 -> null", () => {
    expect(stableItems(candles([1, 2, 3]), 3)).toBeNull();
  });
});

describe("打分", () => {
  it("满分 90：价格位置 45（RSI 与 MA 折减合并）+ 情绪 30 + 企稳 15", () => {
    const s = evaluateCoin(coin(bottoming()), ctx({ fearGreed: 10 }));
    expect(s.breakdown).toMatchObject({ rsi: 30, ma: 30, pricePosition: 45, sentiment: 30, trend: 15 });
    expect(s.score).toBe(100);
  });
  it("配置关闭时不计入企稳分数，其他评分仍按原口径计算", () => {
    vi.stubEnv("STABILITY_SIGNAL_ENABLED", "false");
    try {
      const signal = evaluateCoin(coin(bottoming()), ctx({ fearGreed: 10 }));
      expect(signal.metrics.stabilitySignalEnabled).toBe(false);
      expect(signal.metrics.stableCount).toBe(3);
      expect(signal.breakdown.trend).toBe(0);
      expect(signal.score).toBe(83);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("RSI 与 MA 同为 30 分时不会加到 60，而是 30 + 30×0.5 = 45", () => {
    expect(evaluateCoin(coin(falling()), ctx()).breakdown.pricePosition).toBe(45);
  });
  it("MA200五档分值与策略3.3工作簿一致", () => {
    const closes = [...flat(199, 100), 95];
    const signal = evaluateCoin(coin(closes), ctx({ fearGreed: null }));
    expect(signal.breakdown.ma).toBe(12); // 价格/MA200约0.95，命中≤1.00档（C2）
  });
  it("恐惧贪婪五档分值与策略3.3工作簿一致", () => {
    const atForty = evaluateCoin(coin(flat(200, 100)), ctx({ fearGreed: 40 }));
    const aboveForty = evaluateCoin(coin(flat(200, 100)), ctx({ fearGreed: 41 }));
    expect(atForty.breakdown.sentiment).toBe(5);
    expect(aboveForty.breakdown.sentiment).toBe(0);
  });
  it("策略评分不受周内实时现价影响，只使用最后已收盘周线", () => {
    const closes = bottoming();
    const baseline = evaluateCoin(coin(closes, { price: 43 }), ctx({ fearGreed: 10 }));
    const intradaySpike = evaluateCoin(coin(closes, { price: 100 }), ctx({ fearGreed: 10 }));
    expect(intradaySpike.score).toBe(baseline.score);
    expect(intradaySpike.breakdown).toEqual(baseline.breakdown);
  });

  it("取不到恐惧贪婪：情绪项为 0，不崩溃", () => {
    const s = evaluateCoin(coin(bottoming()), ctx({ fearGreed: null }));
    expect(s.breakdown.sentiment).toBe(0);
    expect(s.score).toBe(67);
  });
  it("未收盘周线不参与 RSI 和 MA200 计算", () => {
    const now = 200 * WEEK + 24 * 60 * 60 * 1000;
    const weekly = candles([...flat(200, 100), 200]);
    const s = evaluateCoin(coin([...flat(200, 100), 200], { price: 200, weekly }), ctx({ now }));
    expect(s.metrics.weeklyRsi).toBe(50);
    expect(s.metrics.ma200).toBe(100);
  });
  it("评分不受账户影响", () => {
    const a = evaluateCoin(coin(bottoming()), ctx());
    const b = evaluateCoin(coin(bottoming()), ctx(withAccount({ cashUsdt: 0, netWorthUsdt: 1 })));
    expect(b.score).toBe(a.score);
  });
  it("积极型（BTC/PAXG）与保守型（其余）", () => {
    expect(evaluateCoin(coin(calm(), { symbol: "PAXG" }), ctx()).group).toBe("core");
    expect(evaluateCoin(coin(calm(), { symbol: "ETH" }), ctx()).group).toBe("alt");
  });
});

describe("头仓", () => {
  it("积极型 BTC 高分头仓 $200，牛市系数 1", () => {
    const s = evaluateCoin(coin(bottoming()), ctx());
    expect(s.tag).toBe("头仓");
    expect(s.kind).toBe("strong");
    expect(s.action.usdt).toBe(200);
  });
  it("保守型 100 分才是高分头仓：UNI $100", () => {
    const s = evaluateCoin(coin(bottoming(), { symbol: "UNI" }), ctx({ fearGreed: 10 }));
    expect(s.action.usdt).toBe(100);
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
    const s = evaluateCoin(coin(falling()), ctx({ fearGreed: 10 }));
    expect(s.score).toBe(83);
    expect(s.tag).toBe("暂缓");
    expect(s.action.blocked.join()).toContain("未企稳");
  });
  it("关闭企稳评分后，不再因常规企稳项不足而阻止买入", () => {
    vi.stubEnv("STABILITY_SIGNAL_ENABLED", "false");
    try {
      const s = evaluateCoin(coin(falling()), ctx({ fearGreed: 10 }));
      expect(s.score).toBe(83);
      expect(s.metrics.stabilitySignalEnabled).toBe(false);
      expect(s.tag).toBe("头仓");
      expect(s.action.side).toBe("buy");
      expect(s.action.blocked.join()).not.toContain("未企稳");
    } finally {
      vi.unstubAllEnvs();
    }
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

  it("已有小额山寨持仓时，补足该币头仓不重复占用新币名额", () => {
    const s = evaluateCoin(
      held(bottoming(), [trade(60, 1, 250)], { symbol: "UNI" }),
      ctx(withAccount({ altHeldCount: 3 })),
    );
    expect(s.action.side).toBe("buy");
    expect(s.action.label).toBe("头仓");
    expect(s.action.blocked.join()).not.toContain("上限");
  });
});

describe("固定额度（不依赖账户规模）", () => {
  it("账户现金很少、单周买入很多，也不缩减策略计划；余额由执行队列处理", () => {
    const s = evaluateCoin(coin(bottoming()), ctx(withAccount({ cashUsdt: 6, netWorthUsdt: 6, weeklyBuyUsdt: 9999 })));
    expect(s.action.usdt).toBe(200);
  });
  it("账户数据未知时仍给出固定计划金额", () => {
    const s = evaluateCoin(coin(bottoming()), ctx(withAccount({ known: false, cashUsdt: 0 })));
    expect(s.action.side).toBe("buy");
    expect(s.action.usdt).toBe(200);
  });
  it("BTC/PAXG 使用 1000 USDT 上限；ETH/其他币使用 500 USDT 上限", () => {
    expect(evaluateCoin(coin(bottoming(), { symbol: "BTC" }), ctx()).action.usdt).toBe(200);
    expect(evaluateCoin(coin(bottoming(), { symbol: "PAXG" }), ctx()).action.usdt).toBe(200);
    expect(evaluateCoin(coin(bottoming(), { symbol: "ETH" }), ctx({ fearGreed: 10 })).action.usdt).toBe(100);
  });
  it("单币累计成本上限：已投入 950 USDT 时核心币最多计划 50 USDT", () => {
    const s = evaluateCoin(coin(bottoming(), { invested: 950 }), ctx());
    expect(s.action.usdt).toBeCloseTo(50, 6);
    expect(s.action.limits.join()).toContain("单币累计成本上限");
  });
  it("单币额度剩余低于最小下单额时暂缓", () => {
    const s = evaluateCoin(coin(bottoming(), { invested: 997 }), ctx());
    expect(s.tag).toBe("暂缓");
    expect(s.action.blocked.join()).toContain("最小下单额");
  });

  it("期初导入的历史持仓成本不占用策略3.3自动买入额度", () => {
    const opening = trade(74851, 1, 299, "opening-BTC");
    const s = evaluateCoin(
      held(bottoming(), [opening], { strategyInvested: 0 }),
      ctx(),
    );
    expect(s.action.side).toBe("buy");
    expect(s.action.usdt).toBe(150);
  });

  it("单币额度按策略起算后的真实投入计算，不按历史总成本计算", () => {
    const s = evaluateCoin(
      coin(bottoming(), { invested: 74851, strategyInvested: 950 }),
      ctx(),
    );
    expect(s.action.usdt).toBeCloseTo(50, 6);
    expect(s.action.limits.join()).toContain("策略期已投入");
  });
});

describe("补仓与备用金", () => {
  it("头仓价 60，跌到 51 以下 -> 补仓1 $150", () => {
    const s = evaluateCoin(held(bottoming(), [trade(60, 2, 250)]), ctx());
    expect(s.tag).toBe("补仓");
    expect(s.action.label).toBe("补仓1");
    expect(s.action.usdt).toBe(150);
  });
  it("补仓触发价使用已收盘周线，而非周内现价", () => {
    const signal = evaluateCoin(held(bottoming(), [trade(60, 2, 250)], { price: 60 }), ctx());
    expect(signal.action.label).toBe("补仓1");
    expect(signal.action.side).toBe("buy");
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
    const s = evaluateCoin(held(bottoming(), buys), ctx({ fearGreed: 10 }));
    expect(s.tag).toBe("备用金");
    expect(s.action.usdt).toBe(200);
  });
  it("备用金极度恐惧线按策略3.3参数中心阈值10：恐惧贪婪11 -> 暂缓", () => {
    const buys = [110, 100, 100, 100, 100].map((p, i) => trade(p, 1, 200 + i * 10));
    const s = evaluateCoin(held(bottoming(), buys), ctx({ fearGreed: 11 }));
    expect(s.tag).toBe("暂缓");
    expect(s.action.blocked.join()).toContain("极度恐惧");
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

describe("止盈比例按本轮初始周期仓计算", () => {
  it("50% / 30% / 80% 分别以初始周期仓为基数，且不得超过剩余周期仓", () => {
    const initialCycleQty = 100;
    const first = calculateTakeProfitQty(initialCycleQty, 100, 0.5);
    const second = calculateTakeProfitQty(initialCycleQty, 100 - first, 0.3);
    const third = calculateTakeProfitQty(initialCycleQty, 100 - first - second, 0.8);
    expect([first, second, third]).toEqual([50, 30, 20]);
    expect(first + second + third).toBe(100);
  });

  it("剩余周期仓不足本档目标时，只卖出剩余数量", () => {
    expect(calculateTakeProfitQty(100, 12, 0.8)).toBe(12);
  });

  it("无效数量或比例不产生卖出数量", () => {
    expect(calculateTakeProfitQty(100, 50, 0)).toBe(0);
    expect(calculateTakeProfitQty(100, 50, 1.1)).toBe(0);
    expect(calculateTakeProfitQty(Number.NaN, 50, 0.5)).toBe(0);
  });
});

describe("卖出", () => {
  // BTC 止盈倍数：2 / 3 / 5。构造一段上涨走势，持仓均价低
  const rising = () => [...flat(200, 100), ...ramp(100, 250, 20)];
  it("保守型 ETH 在均价 × 1.3 触发第一档，积极型 BTC 不提前触发", () => {
    const closes = [...flat(200, 100), ...ramp(100, 150, 20)];
    const eth = evaluateCoin(held(closes, [trade(100, 10, 200)], { symbol: "ETH", price: 130 }), ctx());
    const btc = evaluateCoin(held(flat(210, 100), [trade(100, 10, 200)], { symbol: "BTC", price: 130 }), ctx());
    expect(eth.action.label).toBe("止盈1");
    expect(eth.action.qty).toBeCloseTo(4, 8);
    expect(btc.action.side).not.toBe("sell");
  });

  it("止盈触发价使用已收盘周线，而非周内现价", () => {
    const signal = evaluateCoin(held(rising(), [trade(100, 1, 200)], { price: 100 }), ctx());
    expect(signal.action.label).toBe("止盈1");
    expect(signal.action.side).toBe("sell");
  });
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
    const closes = [...flat(190, 100), ...flat(10, 180), ...ramp(180, 120, 10)];
    const s = evaluateCoin(held(closes, [trade(100, 1, 180)], { price: 120 }), ctx());
    expect(s.tag).toBe("追踪止损");
    expect(s.action.notes.join()).toContain("追踪线");
  });
  it("追踪止损不使用周内最高价；必须以已收盘周线收盘价维护峰值", () => {
    const base = coin([...flat(200, 100), 120, 100], { price: 100 });
    const weekly = base.weekly.map((candle, index) =>
      index === 200 ? { ...candle, h: 150, c: 120 } : candle
    );
    const input = held([...flat(200, 100), 120, 100], [trade(100, 1, 200)], {
      price: 100,
      weekly,
    });
    const s = evaluateCoin(input, ctx());
    expect(s.tag).not.toBe("追踪止损");
  });

  it("持仓后最高周收盘价达到启动线，随后周收盘跌破追踪线时触发", () => {
    const base = coin([...flat(200, 100), 150, 100], { price: 100 });
    const input = held([...flat(200, 100), 150, 100], [trade(100, 1, 200)], {
      price: 100,
      weekly: base.weekly,
    });
    const s = evaluateCoin(input, ctx({ now: 301 * WEEK }));
    expect(s.tag).toBe("追踪止损");
    expect(s.action.notes.join()).toContain("峰值");
  });

  it("最后一根已收盘周线早于买入时，不得把买入前收盘价当成持仓峰值", () => {
    const closes = [...flat(200, 100), 150];
    const s = evaluateCoin(held(closes, [trade(100, 1, 300)], { price: 100 }), ctx());
    expect(s.tag).not.toBe("追踪止损");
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
    breakdown: { pricePosition: 0, sentiment: 0, trend: 0, rsi: 0, ma: 0 },
    reasons: [], action: { kind: "none", label: "", side: "none", plannedUsdt: null, usdt: null, qty: null, sellPct: null, limits: [], blocked: [], notes: [] },
    metrics: { weeklyRsi: null, ma200: null, fearGreed: null, stableCount: null, stabilized: null, stableItems: [false, false, false], stabilitySignalEnabled: true, btcState: null, returnPct: null },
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
