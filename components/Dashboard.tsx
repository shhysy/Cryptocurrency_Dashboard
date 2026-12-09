"use client";

import { useCallback, useEffect, useState } from "react";
import Balances from "./Balances";
import CoinCardView from "./CoinCard";
import CoinCardCompact from "./CoinCardCompact";
import Hero from "./Hero";
import { useFit } from "./hooks";
import Overview, { Donut, EquityChart, SummaryStrip } from "./Overview";
import StrategyInfo from "./StrategyInfo";
import ThemeToggle from "./ThemeToggle";
import Timeline from "./Timeline";
import ParticleBackground from "./ParticleBackground";
import type { DashboardData } from "@/lib/types";
import { dateTime } from "@/lib/format";

const SCENARIOS: [string, string][] = [
  ["none", "😴 不宜操作"],
  ["accumulate", "🟢 适合买入"],
  ["strong", "🔥 强烈买入"],
  ["sell", "🔴 建议卖出"],
];

type Tab = "trades" | "balance";
type AssetCategory = "crypto" | "stock" | "metal";
const ASSET_CATEGORIES: { id: AssetCategory; label: string; description: string }[] = [
  { id: "crypto", label: "加密", description: "加密货币" },
  { id: "stock", label: "美股", description: "美股及股票代币" },
  { id: "metal", label: "金属", description: "黄金及贵金属" },
];
const TABS: [Tab, string][] = [
  ["balance", "账户余额"],
  ["trades", "买入记录"],
];

export default function Dashboard({ initial }: { initial: DashboardData }) {
  const [data, setData] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("balance");
  const [assetCategory, setAssetCategory] = useState<AssetCategory>("crypto");
  const fit = useFit();
  const scenario = data.source === "mock" ? data.scenario : undefined;

  const refresh = useCallback(async (sc?: string) => {
    try {
      // Cloudflare 部署下 Workers 被币安拉黑，改走浏览器直连。
      // 本地 dev / 其他部署保留 /api/dashboard。切换由 NEXT_PUBLIC_DIRECT_BINANCE=1 控制。
      const direct = process.env.NEXT_PUBLIC_DIRECT_BINANCE === "1" && typeof window !== "undefined";
      if (direct && !sc) {
        const { getBrowserDashboard } = await import("@/lib/service.browser");
        setData(await getBrowserDashboard());
        setErr(null);
        return;
      }
      const res = await fetch(`/api/dashboard${sc ? `?scenario=${sc}` : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setData(await res.json());
      setErr(null);
    } catch (e) {
      setErr(`刷新失败：${e instanceof Error ? e.message.slice(0, 100) : "未知错误"}`);
    }
  }, []);

  // 浏览器直连模式下，首次加载 initial 可能是空壳 mock，挂载后立即取一次真实数据
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_DIRECT_BINANCE === "1" && data.source === "mock") {
      refresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 真实数据每分钟刷新一次（服务端另有缓存，不会打爆币安限流）
  useEffect(() => {
    if (data.source !== "binance") return;
    const id = setInterval(() => refresh(), 60_000);
    return () => clearInterval(id);
  }, [data.source, refresh]);

  // 分数邮件通知：页面启动后立即检查，之后每分钟检查一次；服务端按币种冷却去重。
  useEffect(() => {
    let busy = false;
    const check = async () => {
      if (busy) return;
      busy = true;
      try {
        const response = await fetch("/api/notify", { method: "POST", cache: "no-store" });
        const result = await response.json();
        if (result?.sent) {
          console.info(
            "[mail-notify] 已发送",
            result.hits?.map((hit: { symbol: string; score: number }) => `${hit.symbol}=${hit.score}`).join(", "),
          );
        } else if (result?.reason) {
          console.info("[mail-notify]", result.reason);
        } else if (result?.error) {
          console.warn("[mail-notify]", result.error);
        }
      } catch (error) {
        console.warn("[mail-notify] 检查失败", error);
      } finally {
        busy = false;
      }
    };
    const first = window.setTimeout(() => void check(), 1_500);
    const interval = window.setInterval(() => void check(), 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, []);

  const stale = data.stale || err;
  const visibleCoins = data.coins
    .filter((coin) => coin.category === assetCategory)
    .sort((a, b) => b.signal.score - a.signal.score);
  const categoryTabs = (
    <div className="glass flex shrink-0 flex-wrap items-center gap-2 p-2" role="tablist" aria-label="资产分类">
      {ASSET_CATEGORIES.map((category) => {
        const count = data.coins.filter((coin) => coin.category === category.id).length;
        const active = assetCategory === category.id;
        return (
          <button
            key={category.id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls="asset-category-panel"
            onClick={() => setAssetCategory(category.id)}
            className={`flex min-w-24 items-center justify-center gap-2 rounded-xl border px-4 py-2 text-sm transition ${
              active ? "border-gold/60 bg-gold/10 font-semibold text-gold shadow-[0_0_18px_var(--c-glow)]" : "border-line text-sub hover:border-gold/40 hover:text-fg"
            }`}
          >
            <span>{category.label}</span>
            <span className={`num rounded-full px-1.5 py-0.5 text-[10px] ${active ? "bg-gold/15" : "bg-soft"}`}>{count}</span>
          </button>
        );
      })}
      <span className="ml-auto hidden text-[11px] text-mute sm:block">
        {ASSET_CATEGORIES.find((item) => item.id === assetCategory)?.description} · 当前显示 {visibleCoins.length} 项
      </span>
    </div>
  );

  const header = (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs text-mute">
      <span className="tracking-[0.25em]">
        <b className="text-gold">◆</b> 长期持有 · 信号看板 <em className="ml-1 not-italic opacity-60">只读</em>
      </span>
      <span className="num flex flex-wrap items-center gap-2">
        {data.source === "mock" && (
          <span className="flex flex-wrap items-center gap-1">
            {SCENARIOS.map(([k, label]) => (
              <button
                key={k}
                onClick={() => refresh(k)}
                className={`rounded-full border px-2 py-0.5 text-[11px] transition ${
                  scenario === k ? "border-gold/60 bg-gold/10 text-gold" : "border-line hover:text-fg"
                }`}
              >
                {label}
              </button>
            ))}
          </span>
        )}
        <i className={`inline-block h-1.5 w-1.5 rounded-full ${stale ? "bg-warn" : "bg-up"}`} />
        数据更新时间 {dateTime(data.updatedAt)}
        {data.source === "mock" && <span className="rounded border border-gold/40 px-1.5 text-gold">示例数据</span>}
        <ThemeToggle />
      </span>
    </header>
  );

  const banner = stale && (
    <div className="shrink-0 rounded-xl border border-warn/30 bg-warn/10 px-4 py-1.5 text-xs text-warn" role="status">
      {err ?? "接口暂时不可用，显示的是上次缓存数据"}（更新于 {dateTime(data.updatedAt)}）
    </div>
  );

  const notes = data.notes.length > 0 && (
    <div className="space-y-0.5 rounded-xl border border-line px-3 py-1.5 text-[11px] leading-snug text-mute">
      {data.notes.map((n) => (
        <p key={n}>⚠ {n}</p>
      ))}
    </div>
  );

  const footer = (
    <footer className="shrink-0 px-2 text-center text-[11px] leading-relaxed text-mute">
      信号仅供参考，不构成投资建议。加密货币波动剧烈，请控制仓位，只投入可以长期放着的资金。
    </footer>
  );

  const fitAside = (
    <div className="grid h-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)] grid-cols-[1.15fr_0.8fr_1.2fr] gap-2 overflow-hidden">
      <div className="flex min-w-0 flex-col justify-center rounded-xl border border-line bg-soft/40 p-2">
        <p className="mb-1 text-[10px] text-sub">资产增长曲线</p>
        <EquityChart data={data.equityCurve} height={82} />
      </div>
      <div className="flex min-w-0 flex-col justify-center rounded-xl border border-line bg-soft/40 p-2">
        <p className="mb-1 text-[10px] text-sub">持仓占比</p>
        <Donut items={data.allocation} compact />
      </div>
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-soft/40 p-2">
        <div className="mb-1 flex shrink-0 flex-wrap gap-1" role="tablist">
          {TABS.map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={`rounded-full border px-2 py-0.5 text-[10px] transition ${
                tab === k ? "border-gold/60 bg-gold/10 text-gold" : "border-line text-mute hover:text-fg"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="h-0 min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pr-1 text-[11px]">
          {tab === "trades" && <Timeline trades={data.trades} bare />}
          {tab === "balance" && <Balances data={data} bare />}
        </div>
      </div>
    </div>
  );

  /* ================= 一屏模式（桌面，高度够用） ================= */
  if (fit) {
    return (
      <>
      <ParticleBackground />
      <main className="relative z-10 mx-auto flex h-dvh w-full max-w-[1800px] flex-col gap-2 overflow-hidden px-4 py-2.5 lg:px-6">
        {header}
        {banner}
        <Hero data={data} fitAside={fitAside} />
        <SummaryStrip data={data} />
        {categoryTabs}

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-2">
          {/* 左：持仓卡片，自动按币种数量排列 */}
          <section
            id="asset-category-panel"
            role="tabpanel"
            aria-label={`${ASSET_CATEGORIES.find((item) => item.id === assetCategory)?.label}资产卡片`}
            className="grid min-h-0 gap-2"
            style={{
              gridTemplateColumns: `repeat(${visibleCoins.length > 6 ? 4 : visibleCoins.length > 3 ? 3 : Math.max(1, visibleCoins.length)}, minmax(0, 1fr))`,
              gridAutoRows: "minmax(0, 1fr)",
            }}
          >
            {visibleCoins.map((c) => (
              <CoinCardCompact key={c.symbol} coin={c} supply={data.supply?.[c.symbol]} />
            ))}
            {visibleCoins.length === 0 && <div className="glass flex items-center justify-center p-8 text-sm text-mute">当前分类暂无资产</div>}
          </section>

        </div>

        {notes}
        {footer}
      </main>
      </>
    );
  }

  /* ================= 普通模式（手机 / 小窗口）：向下滚动 ================= */
  return (
    <>
      <ParticleBackground />
      <main className="relative z-10 mx-auto w-full max-w-[1480px] space-y-5 px-4 pb-16 pt-5 sm:px-6 sm:pt-8 lg:px-10">
      {header}
      {banner}
      <Hero data={data} />
      <Overview data={data} />
      <Balances data={data} />

      <section aria-label="资产分类与卡片">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="px-1 text-sm font-medium tracking-wide text-sub">资产分类</h2>
          <span className="text-xs text-mute">切换分类查看对应资产</span>
        </div>
        {categoryTabs}
        <div id="asset-category-panel" role="tabpanel" className="mt-4 grid gap-4 md:grid-cols-2 min-[1280px]:grid-cols-3">
          {visibleCoins.map((c) => (
            <CoinCardView key={c.symbol} coin={c} supply={data.supply?.[c.symbol]} />
          ))}
          {visibleCoins.length === 0 && <div className="glass p-8 text-center text-sm text-mute">当前分类暂无资产</div>}
        </div>
      </section>

      <Timeline trades={data.trades} />
      <StrategyInfo />
      {notes}
      <div className="pt-6">{footer}</div>
      </main>
    </>
  );
}
