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
import type { DashboardData } from "@/lib/types";
import { dateTime } from "@/lib/format";

const SCENARIOS: [string, string][] = [
  ["none", "😴 不宜操作"],
  ["accumulate", "🟢 适合买入"],
  ["strong", "🔥 强烈买入"],
  ["sell", "🔴 建议卖出"],
];

type Tab = "trades" | "balance" | "strategy";
const TABS: [Tab, string][] = [
  ["trades", "买入记录"],
  ["balance", "账户余额"],
  ["strategy", "策略说明"],
];

type MailSettings = {
  enabled: boolean;
  minScoreCore: number;
  minScoreAlt: number;
  requireStable: boolean;
  cooldownHours: number;
};

const MAIL_STATE_KEY = "signal-dashboard-mail-state-v1";
const MAIL_LOCK_KEY = "signal-dashboard-mail-lock-v1";

function readMailState(): Record<string, number> {
  try {
    const value = JSON.parse(localStorage.getItem(MAIL_STATE_KEY) || "{}");
    if (value && typeof value === "object" && value.last && typeof value.last === "object") {
      return value.last as Record<string, number>;
    }
  } catch {
    // 浏览器存储不可用时退化为不启用本地冷却。
  }
  return {};
}

function writeMailState(last: Record<string, number>) {
  try {
    localStorage.setItem(MAIL_STATE_KEY, JSON.stringify({ last }));
  } catch {
    // 浏览器存储不可用时不影响邮件投递。
  }
}

function acquireMailLock(owner: string): boolean {
  try {
    const now = Date.now();
    const current = JSON.parse(localStorage.getItem(MAIL_LOCK_KEY) || "null") as
      | { owner?: string; at?: number }
      | null;
    if (current?.owner && typeof current.at === "number" && now - current.at < 30_000) {
      return current.owner === owner;
    }
    localStorage.setItem(MAIL_LOCK_KEY, JSON.stringify({ owner, at: now }));
    const confirmed = JSON.parse(localStorage.getItem(MAIL_LOCK_KEY) || "null") as { owner?: string } | null;
    return confirmed?.owner === owner;
  } catch {
    return true;
  }
}

function releaseMailLock(owner: string) {
  try {
    const current = JSON.parse(localStorage.getItem(MAIL_LOCK_KEY) || "null") as { owner?: string } | null;
    if (current?.owner === owner) localStorage.removeItem(MAIL_LOCK_KEY);
  } catch {
    // 忽略浏览器存储错误。
  }
}

export default function Dashboard({ initial }: { initial: DashboardData }) {
  const [data, setData] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("trades");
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

  // 邮件触发使用当前浏览器已取得的真实评分；Worker 不再重新请求币安。
  // 冷却状态保存在浏览器本地，多标签页通过短租约锁避免同时重复投递。
  useEffect(() => {
    let busy = false;
    const owner = typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`;

    const check = async () => {
      if (busy || data.source !== "binance" || data.stale) return;
      busy = true;
      let locked = false;
      try {
        const settingsResponse = await fetch("/api/notify", { cache: "no-store" });
        if (!settingsResponse.ok) throw new Error(`邮件配置读取失败：${settingsResponse.status}`);
        const settings = (await settingsResponse.json()) as MailSettings;
        if (!settings.enabled) return;

        const candidates = data.coins.filter((coin) => {
          const signal = coin.signal;
          const minScore = signal.group === "core" ? settings.minScoreCore : settings.minScoreAlt;
          return signal.score >= minScore && (!settings.requireStable || signal.metrics.stabilized === true);
        });
        if (!candidates.length) return;

        const last = readMailState();
        const now = Date.now();
        const cooldownMs = Math.max(0, settings.cooldownHours) * 3_600_000;
        const eligible = candidates.filter((coin) => {
          const sentAt = last[coin.symbol];
          return cooldownMs === 0 || !Number.isFinite(sentAt) || now - sentAt >= cooldownMs;
        });
        if (!eligible.length) return;

        locked = acquireMailLock(owner);
        if (!locked) return;

        const payload = {
          source: data.source,
          stale: data.stale,
          updatedAt: data.updatedAt,
          coins: eligible.map((coin) => ({
            symbol: coin.symbol,
            score: coin.signal.score,
            tag: coin.signal.tag,
            stabilized: coin.signal.metrics.stabilized,
            stableCount: coin.signal.metrics.stableCount,
            actionLabel: coin.signal.action.label,
            blocked: coin.signal.action.blocked,
            reasons: coin.signal.reasons.map((reason) => reason.text).slice(0, 6),
          })),
        };

        const response = await fetch("/api/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          cache: "no-store",
        });
        const result = await response.json();
        if (!response.ok || result?.ok === false) {
          throw new Error(result?.error || `邮件发送接口错误：${response.status}`);
        }

        if (result?.sent) {
          const next = readMailState();
          const sentAt = Date.now();
          for (const hit of result.hits as { symbol: string }[]) next[hit.symbol] = sentAt;
          writeMailState(next);
          console.info(
            "[mail-notify] 已发送",
            (result.hits as { symbol: string; score: number }[])
              .map((hit) => `${hit.symbol}=${hit.score}`)
              .join(", "),
          );
        } else if (result?.reason) {
          console.info("[mail-notify]", result.reason);
        }
      } catch (error) {
        console.warn("[mail-notify] 检查失败", error);
      } finally {
        if (locked) releaseMailLock(owner);
        busy = false;
      }
    };

    const first = window.setTimeout(() => void check(), 1_500);
    const interval = window.setInterval(() => void check(), 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [data]);

  const stale = data.stale || err;
  const symbols = data.coins.map((c) => c.symbol);

  const header = (
    <header className="flex shrink-0 flex-col items-start justify-between gap-2 text-xs text-mute sm:flex-row sm:items-center">
      <span className="tracking-[0.25em]">
        <b className="text-gold">◆</b> 长期持有 · 信号看板 <em className="ml-1 not-italic opacity-60">只读</em>
      </span>
      <span className="num flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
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

  /* ================= 一屏模式（桌面，高度够用） ================= */
  if (fit) {
    return (
      <main className="mx-auto flex h-dvh w-full max-w-[1800px] flex-col gap-2 overflow-hidden px-4 py-2.5 lg:px-6">
        {header}
        {banner}
        <Hero data={data} />
        <SummaryStrip data={data} />

        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(320px,26%)] gap-2">
          {/* 左：持仓卡片，自动按币种数量排列 */}
          <section
            aria-label="持仓卡片"
            className="grid min-h-0 gap-2"
            style={{
              gridTemplateColumns: `repeat(${data.coins.length > 6 ? 4 : data.coins.length > 4 ? 3 : 2}, minmax(0, 1fr))`,
              gridAutoRows: "minmax(0, 1fr)",
            }}
          >
            {data.coins.map((c) => (
              <CoinCardCompact key={c.symbol} coin={c} />
            ))}
          </section>

          {/* 右：曲线、占比、以及可切换的面板 */}
          <aside className="flex min-h-0 flex-col gap-2">
            <div className="glass shrink-0 p-3">
              <p className="mb-1 text-[11px] text-sub">资产增长曲线 · 按周</p>
              <EquityChart data={data.equityCurve} height={110} />
            </div>
            <div className="glass shrink-0 p-3">
              <p className="mb-1.5 text-[11px] text-sub">持仓占比</p>
              <Donut items={data.allocation} compact />
            </div>
            <div className="glass flex min-h-0 flex-1 flex-col p-3">
              <div className="mb-2 flex shrink-0 gap-1" role="tablist">
                {TABS.map(([k, label]) => (
                  <button
                    key={k}
                    role="tab"
                    aria-selected={tab === k}
                    onClick={() => setTab(k)}
                    className={`rounded-full border px-3 py-0.5 text-xs transition ${
                      tab === k ? "border-gold/60 bg-gold/10 text-gold" : "border-line text-mute hover:text-fg"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {/* 内容放不下时，这里出现滚动条 */}
              <div className="min-h-0 flex-1 overflow-y-auto pr-1">
                {tab === "trades" && <Timeline trades={data.trades} symbols={symbols} bare />}
                {tab === "balance" && <Balances data={data} bare />}
                {tab === "strategy" && <StrategyInfo bare />}
              </div>
            </div>
          </aside>
        </div>

        {notes}
        {footer}
      </main>
    );
  }

  /* ================= 普通模式（手机 / 小窗口）：向下滚动 ================= */
  return (
    <main className="mx-auto w-full max-w-[1480px] space-y-4 px-3 pb-12 pt-4 sm:space-y-5 sm:px-6 sm:pb-16 sm:pt-8 lg:px-10">
      {header}
      {banner}
      <Hero data={data} />
      <Overview data={data} />
      <Balances data={data} />

      <section aria-label="持仓卡片">
        <h2 className="mb-3 px-1 text-sm font-medium tracking-wide text-sub">我的持仓</h2>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 min-[1280px]:grid-cols-3">
          {data.coins.map((c) => (
            <CoinCardView key={c.symbol} coin={c} />
          ))}
        </div>
      </section>

      <Timeline trades={data.trades} symbols={symbols} />
      <StrategyInfo />
      {notes}
      <div className="pt-6">{footer}</div>
    </main>
  );
}
