/**
 * 策略参数（周线级别），对应《长期投资策略 V3.3》表格的「参数中心」。
 * 所有数字都在这里改，策略引擎不含硬编码阈值。百分比一律用小数：0.3 = 30%；金额单位 USDT。
 */

/** 读取唯一配置模板中的数值；缺失或无效时使用策略3.3默认值。 */
function strategyNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

/** 解析形如「0.7:30,0.8:24」的评分档位配置。 */
function strategyTiers(name: string, fallback: { max: number; points: number }[]) {
  const raw = process.env[name];
  if (!raw?.trim()) return fallback;
  const parsed = raw.split(",").map((item) => {
    const [max, points] = item.trim().split(":").map(Number);
    return { max, points };
  });
  if (parsed.length !== fallback.length || parsed.some((item) =>
    !Number.isFinite(item.max) || !Number.isFinite(item.points) || item.points < 0
  )) return fallback;
  return parsed;
}

/** 一套参数形态：核心资产用积极型，其余币种用保守型。 */
export interface Profile {
  label: string;
  capUsdt: number;
  headHigh: number;
  headNormal: number;
  minScore: number;
  highScore: number;
  stabilizeMin: number;
  cooldownWeeks: number;
  cooldownBearWeeks: number;
  transitionFactor: number;
  bearFactor: number;
  bearBlocks: boolean;
  baseRatio: number;
  adds: { drop: number; usdt: number }[];
  reserve: { usdt: number; drop: number };
  takeProfit: { mult: number; ratio: number }[];
  trailStart: number;
  trailDrawdown: number;
}

export function isStabilitySignalEnabled(): boolean {
  const value = process.env.STABILITY_SIGNAL_ENABLED?.trim().toLowerCase();
  return value === "true" || value === "1" || value === "on";
}

export const strategyConfig = {
  minAssetUsdt: 0.5,
  coreSymbols: ["BTC", "PAXG"],
  rsi: {
    period: 14,
    tiers: strategyTiers("STRATEGY_RSI_SCORE_TIERS", [
      { max: 30, points: 30 },
      { max: 35, points: 22 },
      { max: 40, points: 12 },
    ]),
    overheat: 75,
    stabilizeBelow: strategyNumber("STRATEGY_STABILITY_RSI_BELOW", 45),
  },
  ma: {
    weeklyPeriod: 200,
    directionWeeks: 4,
    tiers: strategyTiers("STRATEGY_MA_SCORE_TIERS", [
      { max: 0.7, points: 30 },
      { max: 0.8, points: 24 },
      { max: 0.9, points: 18 },
      { max: 1.0, points: 12 },
      { max: 1.05, points: 6 },
    ]),
  },
  fearGreed: {
    tiers: strategyTiers("STRATEGY_FG_SCORE_TIERS", [
      { max: 10, points: 30 },
      { max: 15, points: 25 },
      { max: 25, points: 20 },
      { max: 35, points: 10 },
      { max: 40, points: 5 },
    ]),
    extremeFear: 10,
    overheat: 80,
  },
  score: {
    pricePositionCap: strategyNumber("STRATEGY_PRICE_POSITION_CAP", 45),
    pricePositionDiscount: strategyNumber("STRATEGY_PRICE_POSITION_DISCOUNT", 0.5),
    trendPerItem: strategyNumber("STRATEGY_STABILITY_POINTS_PER_ITEM", 5),
  },
  scoreMax: strategyNumber("STRATEGY_SCORE_MAX", 100),
  scoreRawMax: strategyNumber("STRATEGY_SCORE_RAW_MAX", 90),
  profiles: {
    core: {
      label: "积极型",
      capUsdt: 1000,
      headHigh: 200,
      headNormal: 150,
      minScore: strategyNumber("STRATEGY_CORE_BUY_MIN_SCORE", strategyNumber("STRATEGY_BUY_MIN_SCORE", 20)),
      highScore: strategyNumber("STRATEGY_CORE_HIGH_SCORE", 89),
      stabilizeMin: strategyNumber("STRATEGY_CORE_STABILITY_MIN", 2),
      cooldownWeeks: 0,
      cooldownBearWeeks: 0,
      transitionFactor: 0.85,
      bearFactor: 0.7,
      bearBlocks: false,
      baseRatio: 0.4,
      adds: [
        { drop: 0.15, usdt: 150 },
        { drop: 0.3, usdt: 150 },
        { drop: 0.45, usdt: 150 },
        { drop: 0.6, usdt: 150 },
      ],
      reserve: { usdt: 200, drop: 0.6 },
      takeProfit: [
        { mult: 2, ratio: 0.5 },
        { mult: 3, ratio: 0.3 },
        { mult: 5, ratio: 0.8 },
      ],
      trailStart: 1.3,
      trailDrawdown: 0.3,
    },
    alt: {
      label: "保守型",
      capUsdt: 500,
      headHigh: 100,
      headNormal: 75,
      minScore: strategyNumber("STRATEGY_ALT_BUY_MIN_SCORE", strategyNumber("STRATEGY_BUY_MIN_SCORE", 20)),
      highScore: strategyNumber("STRATEGY_ALT_HIGH_SCORE", 100),
      stabilizeMin: strategyNumber("STRATEGY_ALT_STABILITY_MIN", 3),
      cooldownWeeks: 0,
      cooldownBearWeeks: 0,
      transitionFactor: 0.5,
      bearFactor: 0.5,
      bearBlocks: true,
      baseRatio: 0.2,
      adds: [
        { drop: 0.3, usdt: 75 },
        { drop: 0.5, usdt: 75 },
        { drop: 0.65, usdt: 75 },
        { drop: 0.8, usdt: 75 },
      ],
      reserve: { usdt: 100, drop: 0.85 },
      takeProfit: [
        { mult: 1.3, ratio: 0.5 },
        { mult: 1.6, ratio: 0.3 },
        { mult: 2, ratio: 0.8 },
      ],
      trailStart: 1.2,
      trailDrawdown: 0.2,
    },
  } satisfies Record<"core" | "alt", Profile>,
  portfolio: {
    altMaxCount: 3,
  },
  execution: {
    enabled: false,
    quoteAsset: "USDT",
    allowPartialBuy: true,
    maxSlippage: 0.005,
  },
  reserveStableMin: strategyNumber("STRATEGY_RESERVE_STABILITY_MIN", 2),
  minOrderUsdt: 5,
  /** 持仓市值低于该值（USDT）视为已清仓，可重新开头仓 */
  dustUsdt: 10,
  headMinUsdt: 80,
  indicatorProfit: { sellRatio: 0.25, maxRatio: 0.5 },
  baseReduce: { mult: 3, rsi: 80, ratio: 0.5 },
  review: { lossLine: 0.5 },
  risk: {
    usdtCny: 7.1,
  },
  sell: {
    levels: [{ ret: 1 }],
  },
};

export type StrategyConfig = typeof strategyConfig;
