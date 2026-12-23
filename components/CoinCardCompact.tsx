"use client";

import { ActionBox, PriceChart, TAG_STYLE, indicatorItems } from "./CoinCard";
import { ScoreBar } from "./ScoreBar";
import AssetLogo from "./AssetLogo";
import { useFlash, useSize } from "./hooks";
import type { CoinCard, SupplyStats } from "@/lib/types";
import { pct, price as fmtPrice, qty as fmtQty, tone, usd } from "@/lib/format";
import { strategyConfig as cfg } from "@/project.config";

const SHORT: [string, string][] = [
  ["周线 ", "周"],
  ["对周线 MA200", "MA200"],
  ["恐惧贪婪", "贪婪"],
];
const shorten = (s: string) => SHORT.reduce((acc, [a, b]) => acc.replace(a, b), s);

/**
 * 紧凑版持仓卡片（一屏模式用）。
 */
const supplyText = (value: number | null | undefined) =>
  value == null ? "—" : new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 2 }).format(value);

function formatCompanyMarketCap(value: number): string {
  const units: [number, string][] = [
    [1_000_000_000_000, "万亿"], [100_000_000, "亿"],
    [10_000_000, "千万"], [1_000_000, "百万"], [10_000, "万"],
  ];
  const [divisor, unit] = units.find(([n]) => value >= n) ?? [1, ""];
  return "$" + (value / divisor).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + unit;
}

export default function CoinCardCompact({ coin, supply, isTopRank = false }: { coin: CoinCard; supply?: SupplyStats; isTopRank?: boolean }) {
  const [ref, , h] = useSize<HTMLElement>();
  const dense = h > 0 && h < 250;
  const flash = useFlash(coin.price);
  const sig = coin.signal;
  const ret = coin.returnPct;
  const hasPos = coin.qty > 0 && coin.avgCost !== null;
  const items = indicatorItems(sig, coin.price);
  const doubleText = coin.toDoublePct === 0 ? "已达翻倍线" : `还差 ${coin.toDoublePct?.toFixed(1)}%`;

  return (
    <article ref={ref} id={`coin-${coin.symbol}`} className={`glass glass-hover fade-in flex min-h-0 flex-col p-3 ${isTopRank ? "top-rank-card" : ""}`}>
      <header className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <AssetLogo symbol={coin.symbol} name={coin.name} color={coin.color} size={28} />
          <div className="min-w-0 leading-tight">
            <h3 className="truncate text-sm font-semibold">{coin.symbol} / {coin.name}</h3>
          </div>
        </div>
        <div className="text-right leading-tight">
          <p className={`num rounded px-1 text-sm font-semibold ${flash}`}>{fmtPrice(coin.price)}</p>
          <p className={`num text-[10px] ${tone(coin.change24h)}`}>24h {pct(coin.change24h, 2)}</p>
        </div>
      </header>

      <div className="mt-1 flex items-center justify-between gap-2">
        {hasPos && ret !== null ? (
          <p className={`num font-extrabold leading-none ${dense ? "text-xl" : "text-2xl"} ${tone(ret)}`}>
            {pct(ret, 1)}
            <span className="ml-1 text-[10px] font-normal text-mute">相对成本</span>
          </p>
        ) : (
          <p className="text-base font-semibold text-mute">未持仓</p>
        )}
        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${TAG_STYLE[sig.tag]}`}>{sig.tag}</span>
      </div>

      <div className="mt-1 min-h-[48px] flex-1">
        <PriceChart coin={coin} fill />
      </div>

      {dense ? (
        <p className="num mt-1 flex justify-between gap-1 text-[10px] text-sub">
          <span><span className="text-mute">持仓</span> {fmtQty(coin.qty)}</span>
          <span><span className="text-mute">市值</span> {usd(coin.marketValue, 0)}</span>
          <span><span className="text-mute">成本</span> {coin.avgCost ? fmtPrice(coin.avgCost) : "—"}</span>
        </p>
      ) : (
        <div className="mt-1 grid grid-cols-3 gap-2 text-[10px]">
          <div>
            <p className="text-mute">持仓</p>
            <p className="num text-fg">{fmtQty(coin.qty)}</p>
          </div>
          <div>
            <p className="text-mute">市值</p>
            <p className="num text-fg">{usd(coin.marketValue, 0)}</p>
          </div>
          <div>
            <p className="text-mute">平均成本</p>
            <p className="num text-fg">{coin.avgCost ? fmtPrice(coin.avgCost) : "—"}</p>
          </div>
        </div>
      )}

      {hasPos && (
        <div className={dense ? "mt-1 flex items-center gap-2 text-[10px] text-mute" : "mt-1.5"}>
          {dense ? (
            <span className="shrink-0">距翻倍</span>
          ) : (
            <div className="mb-0.5 flex justify-between text-[10px] text-mute">
              <span>距翻倍</span>
              <span className={coin.toDoublePct === 0 ? "text-gold" : ""}>{doubleText}</span>
            </div>
          )}
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-track">
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.max(2, coin.doubleProgress * 100)}%`,
                background: "linear-gradient(90deg,var(--c-up),var(--c-gold))",
              }}
            />
          </div>
          {dense && <span className={`shrink-0 ${coin.toDoublePct === 0 ? "text-gold" : ""}`}>{doubleText}</span>}
        </div>
      )}

      {supply?.kind === "crypto" && (
        <p className="mt-1 text-[10px] text-mute" title="按当前价格乘以代币流通量估算，不是完全稀释市值">
          估算流通市值 <b className="num text-fg">{coin.price > 0 && supply.circulating != null && supply.circulating > 0 ? formatCompanyMarketCap(coin.price * supply.circulating) : "—"}</b>
        </p>
      )}
      {supply?.kind === "company" && (
        <p className="mt-1 text-[10px] text-mute" title="按代币价格乘正股已发行股数估算，假设一枚代币对应一股；非实时官方市值">
          公司估算市值（1:1） <b className="num text-fg">{coin.price > 0 && supply.total ? formatCompanyMarketCap(coin.price * supply.total) : "—"}</b>
        </p>
      )}
      <div className="mt-1 grid grid-cols-3 gap-1 border-t border-line pt-1 text-[9px]">
        <span className="truncate text-mute">{supply?.kind === "company" ? "公众流通" : "代币流通"} {supplyText(supply?.circulating)}</span>
        <span className="truncate text-center text-mute">{supply?.kind === "company" ? "已发行" : "代币总量"} {supplyText(supply?.total)}</span>
        <span className="truncate text-right text-mute">
          流通率 <b className="num text-fg">
            {supply?.circulating != null && supply.total != null && supply.total > 0
              ? `${((supply.circulating / supply.total) * 100).toFixed(2)}%`
              : "—"}
          </b>
        </span>
      </div>
      <ActionBox sig={sig} compact />
      <div className="mt-1 border-t border-line pt-1">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="shrink-0 text-mute">
            机会 <b className="num text-xs text-fg">{sig.score}</b>/{cfg.cryptoSymbols.includes(sig.symbol) ? cfg.scoreMax.crypto : cfg.scoreMax.other}
          </span>
          <span className="flex items-center gap-1 text-mute">{isTopRank && <b className="top-rank-label">✦ TOP 1</b>}{sig.group === "core" ? "积极" : "保守"}</span>
        </div>
        <ScoreBar score={sig.score} symbol={sig.symbol} max={cfg.cryptoSymbols.includes(sig.symbol) ? cfg.scoreMax.crypto : cfg.scoreMax.other} />
        <div className="mt-1 flex min-w-0 flex-wrap justify-end gap-x-2 gap-y-0 text-[10px]">
          {items.map((it) => (
            <span
              key={it.label}
              title={`${it.label} ${it.hint}`}
              className={`num whitespace-nowrap ${it.hit ? "font-semibold text-up" : "text-sub"}`}
            >
              <span className="text-mute">{shorten(it.label)}</span>{" "}
              {it.label === "周线 MACD" && (it.value.startsWith("即将金叉") || it.value.startsWith("正在靠近") || it.value.startsWith("刚刚金叉") || it.value.startsWith("持续金叉") || it.value.startsWith("死叉")) ? (
                <strong className={it.value.startsWith("正在靠近") ? "font-bold text-warn" : "font-extrabold text-up"}>
                  {it.value}
                </strong>
              ) : (
                <span className={it.hit ? "font-semibold text-up" : "text-sub"}>{it.value}</span>
              )}
              {it.hit && "✓"}
            </span>
          ))}
        </div>
      </div>
    </article>
  );
}
