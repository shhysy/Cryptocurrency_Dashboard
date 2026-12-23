/**
 * 策略阈值（按月线 RSI、周线 MACD/企稳等周期分别计算），对应《长期投资策略 V3.3》表格的「参数中心」。
 * 所有数字都在这里改，策略引擎不含硬编码阈值。百分比一律用小数：0.3 = 30%；金额单位 USDT。
 */

/** 一套参数形态：核心资产用积极型，其余币种用保守型。 */
export interface Profile {
  label: string;
  capUsdt: number; // 单币成本上限（头仓 + 补仓 + 备用金）
  headHigh: number; // 头仓金额：高分档
  headNormal: number; // 头仓金额：常规档
  highScore: number; // 高分头仓门槛（且 BTC 非熊市）
  stabilizeMin: number; // 企稳 3 项里至少满足几项
  cooldownWeeks: number; // 两次买入的最小间隔（周）
  cooldownBearWeeks: number; // BTC 熊市时的最小间隔（周）
  transitionFactor: number; // BTC 过渡市金额系数
  bearFactor: number; // BTC 熊市金额系数
  bearBlocks: boolean; // BTC 熊市是否禁止新增
  baseRatio: number; // 长期底仓比例（按累计买入数量锁定）
  adds: { drop: number; usdt: number }[]; // 补仓档位：较头仓价下跌 drop 时补 usdt
  reserve: { usdt: number; drop: number }; // 特殊行情备用金
  takeProfit: { mult: number; ratio: number }[]; // 价格 ≥ 均价 × mult 时卖出周期仓的 ratio
  trailStart: number; // 价格曾达到均价 × 该倍数后启用追踪止损
  trailDrawdown: number; // 追踪止损：自峰值回撤比例
}

export const strategyConfig = {
  // 折合不足这个金额（USDT）的余额不计入持仓和总资产
  minAssetUsdt: 0.5,

  // 核心/山寨分组仅决定资金与风控参数，不决定评分门槛。
  coreSymbols: ["BTC", "PAXG"],
  // 评分门槛按资产类型：加密货币 75 分，股票/黄金等其他资产 60 分。
  cryptoSymbols: ["BTC", "BNB", "ETH", "UNI", "LINK", "SOL", "AAVE", "XRP"],
  scoreThresholds: { crypto: 75, other: 60 },

  rsi: {
    period: 14,
    // 月线 RSI 评分：≤30 得 30 分；之后每上升 5 点降 5 分，区间上限不包含。
    tiers: [
      { max: 30, points: 30, exclusive: false },
      { max: 35, points: 25, exclusive: true },
      { max: 40, points: 20, exclusive: true },
      { max: 45, points: 15, exclusive: true },
      { max: 50, points: 10, exclusive: true },
      { max: 55, points: 5, exclusive: true },
    ],
    overheat: 75, // 周线 RSI > 75：过热，进入止盈检查
    stabilizeBelow: 50, // 企稳条件 2：周线 RSI 低于 50 且较上周回升
  },
  macd: {
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    nearGoldenPoints: 20, // DIF≤DEA，连续两周收敛且距离≤价格的0.1%：即将金叉
    approachingPoints: 15, // DIF≤DEA，连续两周收敛：正在靠近金叉
    bullishPoints: 15, // 周线 MACD 本期刚发生金叉
    continuedBullishPoints: 10, // 金叉持续：DIF 仍高于 DEA
    deathCrossPoints: 0, // DIF≤DEA，且未满足连续两周收敛
  },
  ma: {
    weeklyPeriod: 200, // 周线 MA200（约 4 年线）
    directionWeeks: 4, // BTC 判断 MA200 方向：与 4 周前比
    abovePoints: 10, // 价格在 MA200 上方得 10 分，下方得 0 分
  },
  fearGreed: {
    // 仅加密货币计分：指数严格低于 20 得 10 分
    tiers: [
      { max: 19, points: 10 },
    ],
    extremeFear: 25, // 备用金的「极度恐惧」门槛（与打分最严档解耦，保持 V3.2 的触发条件不过松）
    overheat: 80, // ≥ 80：过热，进入止盈检查
  },
  score: {
    trendPerItem: 10, // 企稳每满足一项得 10 分，最高 30 分
  },
  scoreMax: { crypto: 100, other: 90 },

  profiles: {
    core: {
      label: "积极型",
      capUsdt: 1000,
      headHigh: 200,
      headNormal: 150,
      highScore: 80,
      stabilizeMin: 2,
      cooldownWeeks: 2,
      cooldownBearWeeks: 4,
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
        { mult: 2, ratio: 0.15 },
        { mult: 3, ratio: 0.2 },
        { mult: 5, ratio: 0.2 },
      ],
      trailStart: 1.3,
      trailDrawdown: 0.3,
    },
    alt: {
      label: "保守型",
      capUsdt: 500,
      headHigh: 100,
      headNormal: 75,
      highScore: 90,
      stabilizeMin: 3,
      cooldownWeeks: 4,
      cooldownBearWeeks: 4,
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
        { mult: 1.3, ratio: 0.3 },
        { mult: 1.6, ratio: 0.3 },
        { mult: 2, ratio: 0.3 },
      ],
      trailStart: 1.2,
      trailDrawdown: 0.2,
    },
  } satisfies Record<"core" | "alt", Profile>,

  // 组合层面的买入上限（比例以账户净值为基数）
  portfolio: {
    minCashRatio: 0.3, // 买后现金 / 净值不得低于此值
    altNetCap: 0.1, // 山寨币成本合计上限
    coreNetCap: 0.25, // 核心资产成本合计上限
    altMaxCount: 3, // 最多同时持有的山寨币数量（只限制新开）
    weeklyBuyCap: 0.05, // 近 7 天新增买入上限
  },
  reserveStableMin: 2, // 备用金另需企稳项数（V3.3 由 3 项放宽为 2 项）
  minOrderUsdt: 5, // 币安现货最小下单额（约），建议金额低于它就不给买入建议
  // 头仓判定：单笔买入金额 > headMinUsdt 算首笔；或持有余额（按当前价）> headMinUsdt 算首币。
  // 补仓档位和触发价都从头仓算起；达不到的小额持仓不算头仓，系统会继续建议头仓。
  headMinUsdt: 80,
  indicatorProfit: { sellRatio: 0.25, maxRatio: 0.5 }, // 指标止盈：每次卖周期仓的 25%，累计不超过周期仓的 50%
  baseReduce: { mult: 3, rsi: 80, ratio: 0.5 }, // 底仓减仓：价格 ≥ 均价 × 3，且 RSI 与恐惧贪婪同时过热，卖底仓的 50%
  review: { lossLine: 0.5 }, // 浮亏达到 50% 且 BTC 熊市：提示复核基本面

  risk: {
    usdtCny: 7.1, // USDT -> CNY 折算汇率，仅用于总览里的人民币估值
  },
  sell: {
    // 翻倍线：仅用于图表上的目标线和「距翻倍」进度，不触发信号
    levels: [{ ret: 1 }],
  },
};

export type StrategyConfig = typeof strategyConfig;


/**
 * 关注资产。symbol 是看板内部代码；币安品种按 symbol + quote 获取行情。
 * signalOnly=true 表示只计算信号，不计入账户持仓、成本和成交记录。
 */
export interface WatchItem {
  symbol: string;
  name: string;
  color: string;
  // Binance 行情代码与看板内部 symbol 不同时使用，例如 QNT -> QNTB。
  marketSymbol?: string;
  // 非币安品种使用 Yahoo Finance 代码获取行情与周线。
  yahoo?: string;
  // 只取行情并计算信号，不读取余额/成交，不计入组合净值。
  signalOnly?: boolean;
  category: "crypto" | "stock" | "chinaStock" | "metal";
  marketType?: "futures";
}

export const quote = "USDT";

export const watchlist: WatchItem[] = [
  // 加密资产
  { symbol: "BTC", name: "比特币", color: "#f7931a", category: "crypto" },
  { symbol: "BNB", name: "币安币", color: "#e87ba4", category: "crypto" },
  { symbol: "ETH", name: "以太坊", color: "#627eea", category: "crypto" },
  { symbol: "UNI", name: "Uniswap（去中心化交易所）", color: "#ff007a", category: "crypto" },
  { symbol: "LINK", name: "Chainlink（预言机网络）", color: "#2a5ada", category: "crypto" },
  { symbol: "SOL", name: "Solana（索拉纳）", color: "#9945ff", category: "crypto" },
  { symbol: "AAVE", name: "Aave（借贷协议）", color: "#b6509e", category: "crypto" },
  { symbol: "XRP", name: "瑞波币", color: "#23292f", category: "crypto" },

  // 美股及相关股票代币
  { symbol: "ANTB", name: "Anthropic（人工智能）", color: "#d97757", category: "stock" },
  { symbol: "QNTB", name: "Quantinuum（量子计算）", color: "#6477d8", category: "stock" },
  { symbol: "CRCLB", name: "Circle（稳定币与支付）", color: "#2775ca", category: "stock" },
  { symbol: "NVDAB", name: "英伟达", color: "#76b900", category: "stock" },
  { symbol: "SPCXB", name: "SpaceX（太空探索）", color: "#a1a1aa", category: "stock" },
  { symbol: "MSFTB", name: "微软", marketSymbol: "MSFTB", color: "#00a4ef", category: "stock" },
  { symbol: "ASMLB", name: "阿斯麦", marketSymbol: "ASMLB", color: "#2f5597", category: "stock" },
  { symbol: "GOOGLB", name: "谷歌", marketSymbol: "GOOGLB", color: "#4285f4", category: "stock" },

  // 港股 bStocks 代币化证券（沿用 chinaStock 分类，参与非加密资产评分，门槛 60 分）
  { symbol: "TENCENTB", name: "腾讯", color: "#2f6bdb", category: "chinaStock" },
  { symbol: "XIAOMIB", name: "小米集团", color: "#ff6900", category: "chinaStock" },
  { symbol: "BYDB", name: "比亚迪", color: "#c8102e", category: "chinaStock" },
  { symbol: "POPMARTB", name: "泡泡玛特", color: "#f05a9d", category: "chinaStock" },
  { symbol: "GIGADEVB", name: "兆易创新", color: "#1769aa", category: "chinaStock" },
  { symbol: "ZHONGJIB", name: "中际旭创", color: "#00a6a6", category: "chinaStock" },
  { symbol: "MINIMAXB", name: "MiniMax（稀宇科技）", color: "#8b5cf6", category: "chinaStock" },
  { symbol: "ZHIPUB", name: "智谱（Z.AI）", color: "#13a89e", category: "chinaStock" },

  // 金属
  { symbol: "PAXG", name: "黄金现货", color: "#e8b84a", category: "metal" },
];


/**
 * 收益起算设置。
 *
 * 币安的成交记录里包含「以前买了又卖掉」的交易，如果把历史买入全部累加当作持仓成本，
 * 总投入会虚高、浮亏会失真。所以看板只统计 trackingStart 之后的成交，
 * 起算日之前已经持有的币，以起算日当天的价格作为期初成本（除非你在 data/manual-trades.json 里手动写了真实成本）。
 *
 * 想统计更早的历史：把 trackingStart 改成更早的日期（格式 YYYY-MM-DD）。
 * 注意：日期越早，越容易把「已卖出」的买入算进成本，数字会偏。
 */
export const trackingStart = "2026-11-12";

