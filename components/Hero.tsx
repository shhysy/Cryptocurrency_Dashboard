"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import type { CoinSignal, MarketState, VerdictKind } from "@/strategy/types";
import type { DashboardData } from "@/lib/types";
import { num, pct } from "@/lib/format";
import { watchlist } from "@/watchlist.config";
import { strategyConfig } from "@/strategy.config";


const META: Record<VerdictKind, { icon: string; title: string; sub: string }> = {
  none: { icon: "😴", title: "今日不宜操作", sub: "市场无明显机会，耐心持有" },
  accumulate: { icon: "🟢", title: "适合买入", sub: "出现温和的低位信号" },
  strong: { icon: "🔥", title: "强烈买入区间", sub: "多项长期指标同时处于低位" },
  sell: { icon: "🔴", title: "建议卖出", sub: "触发止盈 / 止损条件" },
};

/** BTC 市场状态：直接影响买入金额与是否允许新增山寨。 */
const BTC_STATE: Record<MarketState, { label: string; tone: string; hint: string }> = {
  bear: {
    label: "熊市",
    tone: "border-down/50 bg-down/10 text-down",
    hint: "收盘 < MA200 且 MA200 下行 · 山寨禁止新增，核心金额 ×0.7",
  },
  transition: {
    label: "过渡",
    tone: "border-warn/40 bg-warn/10 text-warn",
    hint: "MA200 方向与价格位置不一致 · 核心 ×0.85，山寨 ×0.5",
  },
  bull: {
    label: "牛市",
    tone: "border-up/40 bg-up/10 text-up",
    hint: "收盘 ≥ MA200 且 MA200 不下行 · 正常参数",
  },
};

const chipTone: Record<VerdictKind, string> = {
  none: "border-line text-mute",
  accumulate: "border-up/40 text-up",
  strong: "border-gold/50 text-gold",
  sell: "border-down/40 text-down",
};

const chipText = (s: CoinSignal) => (s.tag === "观望" ? "观望" : s.tag);

const DETAIL = "mt-3 text-base text-sub sm:text-lg fit:mt-1! fit:text-sm!";

function Detail({ sig, kind }: { sig: CoinSignal | null; kind: VerdictKind }) {
  if (!sig && kind === "none") {
    return (
      <div className={`${DETAIL} font-semibold text-fg`}>
        <p>投资不必急于一时。</p>
        <p className="mt-1">每个人都有自己的投资时区，不必羡慕别人的行情，也不必打乱自己的节奏。</p>
        <p className="mt-1">保持耐心，静待属于自己的机会。</p>
      </div>
    );
  }
  if (!sig) return <p className={DETAIL}>长期投资，大多数日子都不需要动作</p>;
  const a = sig.action;
  if (a.side === "buy") {
    return (
      <p className={DETAIL}>
        <b className="text-fg">{sig.symbol}</b> · {a.label}
        {a.usdt !== null ? (
          <>
            {" "}· 建议买入 <b className="text-fg">${num(a.usdt)}</b>
            {a.plannedUsdt !== null && a.usdt < a.plannedUsdt ? (
              <span className="text-mute">（计划 ${num(a.plannedUsdt)}）</span>
            ) : null}
          </>
        ) : (
          <span className="text-mute">（仅给方向，不给金额）</span>
        )}
        <span className="text-mute"> · 机会 {sig.score}/{strategyConfig.cryptoSymbols.includes(sig.symbol) ? strategyConfig.scoreMax.crypto : strategyConfig.scoreMax.other}</span>
      </p>
    );
  }
  if (a.side === "sell" && a.qty !== null) {
    return (
      <p className={DETAIL}>
        <b className="text-fg">{sig.symbol}</b> · {a.label} · 建议卖出{" "}
        <b className="text-fg">{a.sellPct !== null ? `${Math.round(a.sellPct * 100)}%` : ""}</b>
        {a.usdt !== null ? <span className="text-mute">（约 ${num(a.usdt)}）</span> : null}
        {sig.metrics.returnPct !== null ? <span className="text-mute"> · 当前收益 {pct(sig.metrics.returnPct, 0)}</span> : null}
      </p>
    );
  }
  return <p className={DETAIL}>长期投资，大多数日子都不需要动作</p>;
}

/** 恐惧贪婪指数等级和色调。越恐惧越接近买点（绿），越贪婪越接近卖点（红），分档同 alternative.me。 */
function fearGreedLevel(v: number): { label: string; tone: string } {
  if (v <= 24) return { label: "极度恐惧", tone: "border-up/50 bg-up/10 text-up" };
  if (v <= 49) return { label: "恐惧", tone: "border-up/30 text-up" };
  if (v === 50) return { label: "中性", tone: "border-line text-sub" };
  if (v <= 74) return { label: "贪婪", tone: "border-warn/40 text-warn" };
  return { label: "极度贪婪", tone: "border-down/50 bg-down/10 text-down" };
}

function FearGreedBadge({ value }: { value: number | null }) {
  if (value === null) {
    return (
      <div className="shrink-0 rounded-xl border border-line bg-soft px-3 py-2 text-center text-mute fit:px-2 fit:py-1.5">
        <p className="text-[10px] tracking-widest">恐慌指数</p>
        <p className="text-sm">暂无</p>
      </div>
    );
  }
  const lvl = fearGreedLevel(value);
  return (
    <div
      className={`shrink-0 rounded-xl border px-5 py-3 text-center ${lvl.tone} fit:px-3 fit:py-2`}
      title="恐惧贪婪指数（alternative.me）：≤25 极度恐惧，≥80 过热"
    >
      <p className="text-xs tracking-widest opacity-80 fit:text-[10px]">今日恐慌指数</p>
      <p className="num my-1 text-5xl font-extrabold leading-none sm:text-7xl fit:my-0.5 fit:text-4xl!">{value}</p>
      <p className="text-sm font-medium fit:text-xs">{lvl.label}</p>
    </div>
  );
}

function BtcStateBadge({ state }: { state: MarketState | null }) {
  if (!state) {
    return (
      <div className="shrink-0 rounded-xl border border-line bg-soft px-3 py-2 text-center text-mute fit:px-2 fit:py-1.5">
        <p className="text-[10px] tracking-widest">BTC 状态</p>
        <p className="text-sm">暂无</p>
      </div>
    );
  }
  const s = BTC_STATE[state];
  return (
    <div
      className={`shrink-0 rounded-xl border px-4 py-3 text-center ${s.tone} fit:px-2.5 fit:py-2`}
      title={s.hint}
    >
      <p className="text-[10px] tracking-widest opacity-80 fit:text-[9px]">BTC 市场</p>
      <p className="mt-1 text-xl font-extrabold leading-none sm:text-2xl fit:text-lg">{s.label}</p>
      <p className="mt-1 text-[10px] opacity-70 fit:text-[9px]">周线 · MA200</p>
    </div>
  );
}

function ScoreStrategyButton() {
  const [open, setOpen] = useState(false);
  const rows = [
    { name: "月线 RSI（14）", period: "月K", rule: "RSI ≤30：30分；30<RSI<35：25分；35≤RSI<40：20分；40≤RSI<45：15分；45≤RSI<50：10分；50≤RSI<55：5分；≥55：0分", max: 30 },
    { name: "周线 MACD（12,26,9）", period: "周K", rule: "即将金叉：DIF ≤ DEA、连续两周收敛且两线距离不超过价格的0.1%：20分；正在靠近金叉：连续两周收敛但距离仍较远：15分；本周刚发生金叉：15分；金叉持续（DIF > DEA）：10分；死叉或持续死叉：0分", max: 20 },
    { name: "MA200", period: "当前代码为周K MA200", rule: "价格高于 MA200：10分；价格低于或等于 MA200：0分", max: 10 },
    { name: "企稳条件", period: "周K", rule: "每满足一项得10分，最高30分：①本周收盘价 > 上周收盘价；②周线 RSI < 50 且较上周回升；③近4周最低价 ≥ 前6周最低价", max: 30 },
    { name: "恐惧贪婪指数", period: "加密资产", rule: "指数 < 20：额外10分；≥ 20：0分。股票和黄金不计此项", max: 10 },
  ];
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="mt-3 inline-flex items-center gap-2 rounded-lg border border-gold/40 bg-gold/10 px-3 py-1.5 text-xs font-medium text-gold transition hover:border-gold/70 hover:bg-gold/15">
        <span aria-hidden>ⓘ</span>查看评分策略
      </button>
      {open && createPortal(
        <div className="fixed inset-0 z-[10000] flex items-center justify-center overflow-y-auto bg-slate-950/80 p-3 backdrop-blur-md sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="score-strategy-title" className="glass my-auto max-h-[92dvh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-line p-5 shadow-2xl sm:p-7 lg:p-8">
            <div className="flex items-start justify-between gap-4 border-b border-line pb-4">
              <div><p className="text-[10px] tracking-[0.25em] text-gold">SCORING RULES</p><h2 id="score-strategy-title" className="mt-1 text-xl font-bold text-fg sm:text-2xl">机会指数评分策略</h2><p className="mt-1 text-xs text-mute">每项指标按对应周期独立计算，再累加为总分</p></div>
              <button type="button" onClick={() => setOpen(false)} aria-label="关闭评分策略" className="rounded-lg border border-line px-3 py-1.5 text-sm text-sub hover:bg-soft">关闭 ✕</button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-xl border border-line bg-soft p-3"><p className="text-[10px] text-mute">加密货币满分</p><p className="num mt-1 text-2xl font-bold text-fg">100<span className="ml-1 text-xs text-mute">分</span></p></div>
              <div className="rounded-xl border border-line bg-soft p-3"><p className="text-[10px] text-mute">股票 / 黄金满分</p><p className="num mt-1 text-2xl font-bold text-fg">90<span className="ml-1 text-xs text-mute">分</span></p></div>
              <div className="rounded-xl border border-line bg-soft p-3"><p className="text-[10px] text-mute">加密买入门槛</p><p className="num mt-1 text-2xl font-bold text-fg">{strategyConfig.scoreThresholds.crypto}<span className="ml-1 text-xs text-mute">分</span></p></div>
              <div className="rounded-xl border border-line bg-soft p-3"><p className="text-[10px] text-mute">其他资产门槛</p><p className="num mt-1 text-2xl font-bold text-fg">60<span className="ml-1 text-xs text-mute">分</span></p></div>
            </div>
            <div className="mt-4 space-y-2">
              {rows.map((row, index) => (
                <div key={row.name} className="rounded-xl border border-line bg-soft/70 p-3 sm:p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-gold/10 text-[11px] text-gold">{index + 1}</span><h3 className="text-sm font-semibold text-fg">{row.name}</h3><span className="rounded-full border border-line px-2 py-0.5 text-[10px] text-mute">{row.period}</span></div>
                    <span className="num text-sm font-semibold text-up">最高 {row.max} 分</span>
                  </div>
                  <p className="mt-2 pl-8 text-xs leading-relaxed text-sub">{row.rule}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 rounded-xl border border-gold/25 bg-gold/5 p-3 text-xs leading-relaxed text-sub">
              <p><b className="text-gold">计分说明：</b>加密资产 = MACD 20 + RSI 30 + MA200 10 + 企稳 30 + 恐惧贪婪 10；股票 / 黄金不计恐惧贪婪，满分90。</p>
              <p className="mt-1">企稳评分开关关闭时，企稳不计分，买入也不再要求满足企稳项。流通量、总量和流通率仅展示，不参与评分。</p>
              <p className="mt-1 text-mute">注意：这里按当前代码展示，MA200 当前使用周线200根K线计算；并非日线200日均线。</p>
            </div>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
}

export default function Hero({ data, fitAside }: { data: DashboardData; fitAside?: import("react").ReactNode }) {
  const { verdict } = data;
  const m = META[verdict.kind];
  const sig = verdict.primary;
  const names = Object.fromEntries(watchlist.map((w) => [w.symbol, w.name]));

  return (
    <section
      className={`hero glass-hover hero-${verdict.kind} fade-in px-6 py-10 sm:px-12 sm:py-16 fit:grid fit:h-[200px] fit:min-h-[200px] fit:max-h-[200px] fit:shrink-0 fit:grid-cols-[1.15fr_1fr] fit:items-center fit:gap-6 fit:overflow-hidden fit:px-7! fit:py-4!`}
      aria-live="polite"
    >
      <div className="flex flex-col items-start gap-6 sm:flex-row sm:items-center sm:gap-10 fit:gap-5!">
        <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-stretch fit:flex-col fit:gap-1.5">
          <FearGreedBadge value={data.market.fearGreed} />
          <BtcStateBadge state={data.market.btcState} />
        </div>
        <div className="hero-icon select-none text-[72px] leading-none sm:text-[112px] fit:text-[56px]!" aria-hidden>
          {m.icon}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs tracking-[0.3em] text-mute fit:text-[10px]">今日结论 · 周线</p>
          {verdict.kind !== "none" && (
            <h1
              className={`hero-title-${verdict.kind} mt-2 text-[44px] font-extrabold leading-[1.08] sm:text-7xl lg:text-[84px] fit:mt-0.5! fit:text-[clamp(32px,3.3vw,60px)]!`}
            >
              {m.title}
            </h1>
          )}
          <Detail sig={sig} kind={verdict.kind} />
          {!sig && verdict.kind !== "none" && <p className="mt-1 text-sm text-mute fit:text-xs">{m.sub}</p>}
          <ScoreStrategyButton />
        </div>
      </div>

      {fitAside ? (
        <div className="min-h-0 min-w-0 overflow-hidden fit:h-full">{fitAside}</div>
      ) : (
      <div className="mt-8 border-t border-line pt-5 fit:mt-0 fit:border-l fit:border-t-0 fit:pl-6 fit:pt-0">
        {verdict.reasons.length > 0 ? (
          <ul className="space-y-1.5 text-sm text-sub fit:space-y-0.5 fit:text-[13px]">
            {verdict.reasons.map((r) => (
              <li key={r.key} className="flex gap-2">
                <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-gold" />
                <span>{r.text}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-mute fit:text-[13px]">依据：周线 MACD、RSI、MA200、企稳与恐惧贪婪指数综合评分；加密货币满分 100，其他资产满分 90。</p>
        )}

        <div className="mt-5 flex flex-wrap gap-2 fit:mt-2.5 fit:gap-1.5">
          {[...(sig ? [sig] : []), ...verdict.others].map((s) => (
            <a
              key={s.symbol}
              href={`#coin-${s.symbol}`}
              title={`${names[s.symbol] ?? s.symbol} · 机会指数 ${s.score} / ${strategyConfig.cryptoSymbols.includes(s.symbol) ? strategyConfig.scoreMax.crypto : strategyConfig.scoreMax.other}`}
              className={`rounded-full border bg-soft px-3 py-1 text-xs transition hover:bg-soft-2 fit:px-2 fit:py-0.5 fit:text-[11px] ${chipTone[s.kind]}`}
            >
              {s.symbol} · {chipText(s)}
            </a>
          ))}
        </div>
      </div>
      )}
    </section>
  );
}
