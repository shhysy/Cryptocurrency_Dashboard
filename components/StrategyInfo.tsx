import { strategyConfig as c } from "@/strategy.config";
import { watchlist } from "@/watchlist.config";

const p = (x: number) => `${Math.round(x * 100)}%`;

export default function StrategyInfo({ bare = false }: { bare?: boolean }) {
  const core = c.profiles.core;
  const alt = c.profiles.alt;
  const pf = c.portfolio;
  const rows: { title: string; items: string[]; tone: string }[] = [
    {
      title: "打分（加密货币满分 100，其他资产满分 90）",
      tone: "text-up",
      items: [
        `周线 MACD：即将金叉（DIF≤DEA、连续两周收敛且距离≤价格的0.1%）得 ${c.macd.nearGoldenPoints} 分；正在靠近金叉（连续两周收敛）得 ${c.macd.approachingPoints} 分；刚发生金叉得 ${c.macd.bullishPoints} 分；金叉持续得 ${c.macd.continuedBullishPoints} 分；死叉得 ${c.macd.deathCrossPoints} 分`,
        `月线 RSI：≤30 得 30 分；30<RSI<35 得 25 分；35≤RSI<40 得 20 分；40≤RSI<45 得 15 分；45≤RSI<50 得 10 分；50≤RSI<55 得 5 分；≥55 得 0 分`,
        `周线 MA${c.ma.weeklyPeriod}：价格在 MA200 上方得 ${c.ma.abovePoints} 分，下方得 0 分；MA200 同时保留 BTC 牛熊判断用途`,
        `企稳（最高 30）：每满足 1 项得 ${c.score.trendPerItem} 分；①本周收盘价 > 上周收盘价 ②周线 RSI < ${c.rsi.stabilizeBelow} 且较上周回升 ③近 4 周最低价 ≥ 前 6 周最低价`,
        "恐惧贪婪：仅加密货币计分，指数 < 20 得 10 分；股票与黄金不计此项",
        "流通量、总量和流通率继续展示，但不参与机会指数评分",
      ],
    },
    {
      title: `买入（${c.coreSymbols.join(" / ")} 为积极型，其余为保守型）`,
      tone: "text-gold",
      items: [
        `买入门槛：加密货币（${c.cryptoSymbols.join("、")}，包括 BTC）≥ ${c.scoreThresholds.crypto} 分；其他资产（${watchlist.filter((item) => !c.cryptoSymbols.includes(item.symbol)).map((item) => `${item.name} ${item.symbol}`).join("、")}）≥ ${c.scoreThresholds.other} 分`,
        `企稳要求仍按资金风控分组：积极型 ≥ ${core.stabilizeMin} 项；保守型 ≥ ${alt.stabilizeMin} 项`,
        `头仓：积极型 $${core.headNormal}（≥ ${core.highScore} 分且 BTC 非熊市 $${core.headHigh}）；保守型 $${alt.headNormal}（≥ ${alt.highScore} 分 $${alt.headHigh}）`,
        `头仓认定：单笔买入 > $${c.headMinUsdt}，或持有余额折合 > $${c.headMinUsdt}；之前的小额买入不算。补仓档位 = 头仓之后又买了几笔`,
        `补仓 4 档（较头仓价下跌）：积极型 ${core.adds.map((a) => p(a.drop)).join(" / ")} 各 $${core.adds[0].usdt}；保守型 ${alt.adds.map((a) => p(a.drop)).join(" / ")} 各 $${alt.adds[0].usdt}`,
        `备用金：积极型 $${core.reserve.usdt}（跌 ${p(core.reserve.drop)}）；保守型 $${alt.reserve.usdt}（跌 ${p(alt.reserve.drop)}）。另需恐惧贪婪 ≤ ${c.fearGreed.extremeFear} 且企稳 ≥ ${c.reserveStableMin} 项`,
        `BTC 过渡市金额 × ${core.transitionFactor}（保守型 × ${alt.transitionFactor}），熊市 × ${core.bearFactor}（保守型 × ${alt.bearFactor}，且禁止新增）。冷却：积极型 ${core.cooldownWeeks} 周，保守型 ${alt.cooldownWeeks} 周`,
      ],
    },
    {
      title: "金额上限（需读取账户）",
      tone: "text-sub",
      items: [
        `单币成本上限：积极型 $${core.capUsdt}，保守型 $${alt.capUsdt}`,
        `买后现金 ≥ 净值 ${p(pf.minCashRatio)}；近 7 天新增买入 ≤ 净值 ${p(pf.weeklyBuyCap)}`,
        `山寨币成本合计 ≤ 净值 ${p(pf.altNetCap)}，最多同时持有 ${pf.altMaxCount} 个；核心资产合计 ≤ 净值 ${p(pf.coreNetCap)}`,
        "建议金额 = 表格计划金额 × BTC 状态系数，再被以上上限压低；低于最小下单额则不给买入建议",
      ],
    },
    {
      title: "卖出",
      tone: "text-down",
      items: [
        `止盈：价格 ≥ 均价 × 倍数时卖周期仓一部分。积极型 ${core.takeProfit.map((t) => `${t.mult}x 卖 ${p(t.ratio)}`).join(" / ")}；保守型 ${alt.takeProfit.map((t) => `${t.mult}x 卖 ${p(t.ratio)}`).join(" / ")}`,
        `指标止盈：周线 RSI > ${c.rsi.overheat} 或恐惧贪婪 ≥ ${c.fearGreed.overheat}，且价格高于均价：卖周期仓的 ${p(c.indicatorProfit.sellRatio)}`,
        `追踪止损：价格曾达均价 × ${core.trailStart}（保守型 × ${alt.trailStart}）后，自峰值回撤 ${p(core.trailDrawdown)}（保守型 ${p(alt.trailDrawdown)}）退出周期仓`,
        `底仓：累计买入量的 ${p(core.baseRatio)}（保守型 ${p(alt.baseRatio)}）锁定不卖；价格 ≥ 均价 × ${c.baseReduce.mult} 且 RSI > ${c.baseReduce.rsi}、恐惧贪婪过热时，才减底仓的 ${p(c.baseReduce.ratio)}`,
      ],
    },
  ];

  return (
    <details className={bare ? "group" : "glass fade-in group p-5 sm:p-8"} open={bare}>
      <summary className={bare ? "hidden" : "flex items-center justify-between"}>
        <div>
   <h2 className="text-lg font-semibold">策略说明</h2>
          <p className="mt-1 text-xs text-mute">信号由月线 RSI、周线 MACD、MA200、企稳与恐惧贪婪指数评分</p>
        </div>
        <span className="text-mute transition group-open:rotate-180">⌄</span>
      </summary>

      <div className={bare ? "grid gap-4" : "mt-6 grid gap-6 md:grid-cols-2 xl:grid-cols-4"}>
        {rows.map((r) => (
          <div key={r.title}>
     <h3 className={`mb-2 text-sm font-semibold ${r.tone}`}>{r.title}</h3>
     <ul className="space-y-2 text-xs leading-relaxed text-sub">
       {r.items.map((t) => (
         <li key={t} className="flex gap-2">
           <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-mute" />
    <span>{t}</span>
         </li>
       ))}
            </ul>
   </div>
        ))}
      </div>

      <div className="mt-6 space-y-1.5 border-t border-line pt-4 text-xs leading-relaxed text-mute">
 <p>
   <b className="text-sub">今日结论优先级：</b>减仓 &gt; 强烈买入 &gt; 适合加仓 &gt; 今日不宜操作。没有任何信号时默认「不宜操作」。
        </p>
        <p>
          <b className="text-sub">成本价：</b>加权平均，仅统计买入，手续费计入成本：Σ(价格 × 数量 + 手续费) ÷ Σ 数量。所有阈值在 strategy.config.ts 修改。
 </p>
      </div>
    </details>
  );
}
