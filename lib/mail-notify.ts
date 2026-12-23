import { connect as tlsConnect } from "node:tls";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DashboardData } from "@/lib/types";
import { strategyConfig } from "@/project.config";

const CN: Record<string, string> = {
  BTC: "比特币",
  ETH: "以太坊",
  BNB: "币安币",
  UNI: "Uniswap（去中心化交易所）",
  LINK: "Chainlink（预言机网络）",
  SOL: "Solana（索拉纳）",
  AAVE: "Aave（借贷协议）",
  XRP: "瑞波币",
  ANTB: "Anthropic（人工智能）",
  QNTB: "Quantinuum（量子计算）",
  CRCLB: "Circle（稳定币与支付）",
  NVDAB: "英伟达",
  SPCXB: "SpaceX（太空探索）",
  MSFTB: "微软",
  ASMLB: "阿斯麦",
  GOOGLB: "谷歌",
  TENCENTB: "腾讯",
  XIAOMIB: "小米集团",
  BYDB: "比亚迪",
  POPMARTB: "泡泡玛特",
  GIGADEVB: "兆易创新",
  ZHONGJIB: "中际旭创",
  MINIMAXB: "MiniMax（稀宇科技）",
  ZHIPUB: "智谱（Z.AI）",
  PAXG: "黄金现货",
  CL: "原油(WTI)",
};

type MailConfig = {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  to: string;
  auto: boolean;
  minScoreCore: number;
  minScoreAlt: number;
  requireStable: boolean;
  cooldownHours: number;
};

export type NotifyHit = {
  symbol: string;
  name: string;
  group: string;
  score: number;
  minScore: number;
  tag: string;
  stabilized: boolean | null | undefined;
  stableCount: number | null | undefined;
  blocked: string[];
  actionLabel: string;
  reasons: string[];
};

export type NotifyResult =
  | { ok: true; sent: false; reason: string; hits: NotifyHit[] }
  | { ok: true; sent: true; hits: NotifyHit[]; to: string }
  | { ok: false; error: string };

function numberEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

const SMTP_CONFIG = {
  host: 'smtp.qq.com',
  port: 465,
  user: '2769914458@qq.com',
  pass: 'kocpatlukeuudfia',
  from: '2769914458@qq.com',
  to: '2157936243@qq.com',
} as const;

function getMailConfig(): MailConfig {
  return {
    ...SMTP_CONFIG,
    auto: process.env.MAIL_AUTO !== "0",
    minScoreCore: numberEnv("MAIL_MIN_SCORE_CORE", 75),
    minScoreAlt: numberEnv("MAIL_MIN_SCORE_ALT", 60),
    requireStable: process.env.MAIL_REQUIRE_STABLE === "1",
    cooldownHours: Math.max(0, numberEnv("MAIL_COOLDOWN_HOURS", 12)),
  };
}

function statePath() {
  return join(process.cwd(), "data", "notify-state.json");
}

type NotifyState = { last: Record<string, { at: number; score: number }> };
// Worker 文件系统只读；内存状态至少能在同一 isolate 生命周期内执行冷却去重。
let workerState: NotifyState = { last: {} };

function readState(): NotifyState {
  try {
    const value = JSON.parse(readFileSync(statePath(), "utf8"));
    if (value && typeof value === "object" && value.last && typeof value.last === "object") {
      workerState = value;
      return value;
    }
  } catch {
    // Worker 无持久文件系统时使用 isolate 内存状态；本地首次运行或文件损坏时从空状态开始。
  }
  return workerState;
}

function writeState(state: NotifyState) {
  workerState = state;
  try {
    const dir = join(process.cwd(), "data");
    mkdirSync(dir, { recursive: true });
    const target = statePath();
    const temp = target + ".tmp";
    writeFileSync(temp, JSON.stringify(state, null, 2), "utf8");
    renameSync(temp, target);
  } catch {
    // Cloudflare Worker 的部署文件系统只读；本地仍使用文件持久化。
  }
}

/** 只按分数门槛触发；企稳要求可选，不把交易风控拦截误当成分数不达标。 */
function pickHits(data: DashboardData, config: MailConfig): NotifyHit[] {
  const hits: NotifyHit[] = [];
  for (const coin of data.coins) {
    const signal = coin.signal;
    const group = signal?.group || "alt";
    const minScore = group === "core" ? config.minScoreCore : config.minScoreAlt;
    const score = signal?.score ?? 0;
    if (score < minScore) continue;
    if (config.requireStable && !signal?.metrics?.stabilized) continue;

    const action = signal?.action;
    hits.push({
      symbol: coin.symbol,
      name: CN[coin.symbol] || coin.name || coin.symbol,
      group,
      score,
      minScore,
      tag: signal?.tag || "",
      stabilized: signal?.metrics?.stabilized,
      stableCount: signal?.metrics?.stableCount,
      blocked: action?.blocked || [],
      actionLabel: action?.label || "",
      reasons: (signal?.reasons || []).map((reason) => reason.text).slice(0, 6),
    });
  }
  return hits;
}

function filterCooldown(hits: NotifyHit[], config: MailConfig) {
  const state = readState();
  const now = Date.now();
  const cooldownMs = config.cooldownHours * 3_600_000;
  return hits.filter((hit) => {
    const previous = state.last[hit.symbol];
    return !previous || now - previous.at >= cooldownMs;
  });
}

function buildMail(hits: NotifyHit[], config: MailConfig) {
  const subject = `【信号看板】分数达标：${hits.map((hit) => `${hit.symbol} ${hit.score}分`).join("、")}`;
  const blocks = hits.map((hit, index) => {
    const stable = hit.stabilized === true
      ? `已企稳（满足 ${hit.stableCount ?? "未知"} 项）`
      : hit.stabilized === false
        ? `尚未达到企稳要求（目前 ${hit.stableCount ?? "未知"} 项）`
        : "企稳数据不足";
    const action = hit.actionLabel ? `当前动作：${hit.actionLabel}` : "当前动作：无";
    const blocked = hit.blocked.length ? `暂缓原因：${hit.blocked.join("；")}` : "";
    const reasons = hit.reasons.length
      ? hit.reasons.map((reason) => `  - ${reason}`).join("\n")
      : "  - 暂无评分明细";
    return [
      `【${index + 1}】${hit.name}（${hit.symbol}）`,
      `当前机会指数：${hit.score}/${strategyConfig.cryptoSymbols.includes(hit.symbol) ? strategyConfig.scoreMax.crypto : strategyConfig.scoreMax.other}`,
      `邮件触发门槛：${hit.minScore} 分（${hit.group === "core" ? "核心资产" : "其他资产"}）`,
      `信号标签：${hit.tag || "无"}；${stable}`,
      action,
      blocked,
      "评分依据：",
      reasons,
    ].filter(Boolean).join("\n");
  });

  const text = [
    "长期投资信号看板 — 分数达标通知",
    "",
    "以下币种的机会指数已达到配置文件中的邮件门槛：",
    "",
    ...blocks.flatMap((block) => [block, "----------------------------------------"]),
    "",
    `发送时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`,
    `当前邮件门槛：核心 ${config.minScoreCore} 分；其他资产 ${config.minScoreAlt} 分。`,
    config.requireStable ? "额外条件：必须达到企稳要求。" : "额外条件：不要求企稳，只按分数触发。",
    config.cooldownHours > 0
      ? `同一币种 ${config.cooldownHours} 小时内不会重复发送。`
      : "未设置冷却，检查时每次达标都会发送。",
    "",
    "注意：这是一封评分提醒，不代表已经下单或成交，请打开看板确认。",
  ].join("\n");

  return { subject, text };
}

function sendSmtp(subject: string, text: string, config: MailConfig): Promise<void> {
  if (!config.host || !config.user || !config.pass || !config.from || !config.to) {
    return Promise.reject(new Error("邮件配置不完整：请检查 SMTP_HOST、SMTP_USER、SMTP_PASS、MAIL_FROM、MAIL_TO"));
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    return Promise.reject(new Error("SMTP_PORT 无效"));
  }
  for (const value of [config.user, config.from, config.to, subject]) {
    if (/[\r\n]/.test(value)) return Promise.reject(new Error("邮件配置包含非法换行符"));
  }

  return new Promise((resolvePromise, rejectPromise) => {
    const socket = tlsConnect({ host: config.host, port: config.port, servername: config.host });
    let buffer = "";
    let step = 0;
    let settled = false;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      if (error) {
        socket.destroy();
        rejectPromise(error);
      } else {
        socket.end();
        resolvePromise();
      }
    };
    const send = (command: string) => socket.write(command + "\r\n");
    const b64 = (value: string) => Buffer.from(value, "utf8").toString("base64");
    const encodedBody = b64(text).match(/.{1,76}/g)?.join("\r\n") ?? "";

    socket.setTimeout(15_000, () => finish(new Error("SMTP 响应超时")));
    socket.on("error", (error) => finish(error));
    socket.on("close", () => {
      if (step < 10) finish(new Error("SMTP 连接意外关闭"));
    });
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line || (line.length >= 4 && line[3] === "-")) continue;
        const code = line.slice(0, 3);
        try {
          if (step === 0 && code === "220") {
            send("EHLO localhost"); step = 1;
          } else if (step === 1 && code === "250") {
            send("AUTH LOGIN"); step = 2;
          } else if (step === 2 && code === "334") {
            send(b64(config.user)); step = 3;
          } else if (step === 3 && code === "334") {
            send(b64(config.pass)); step = 4;
          } else if (step === 4 && code === "235") {
            send(`MAIL FROM:<${config.from}>`); step = 5;
          } else if (step === 5 && code === "250") {
            send(`RCPT TO:<${config.to}>`); step = 6;
          } else if (step === 6 && code === "250") {
            send("DATA"); step = 7;
          } else if (step === 7 && code === "354") {
            send(
              `From: ${config.from}\r\n` +
              `To: ${config.to}\r\n` +
              `Subject: =?UTF-8?B?${b64(subject)}?=\r\n` +
              "MIME-Version: 1.0\r\n" +
              "Content-Type: text/plain; charset=UTF-8\r\n" +
              "Content-Transfer-Encoding: base64\r\n\r\n" +
              encodedBody + "\r\n.",
            );
            step = 8;
          } else if (step === 8 && code === "250") {
            send("QUIT"); step = 9;
          } else if (step === 9 && code === "221") {
            step = 10; finish();
          } else if (code.startsWith("4") || code.startsWith("5")) {
            finish(new Error(`SMTP ${line.slice(0, 180)}`));
          }
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
  });
}

let inflight: Promise<NotifyResult> | null = null;

/** 页面定时调用；进程内合并并发请求，成功发送后才写入冷却状态。 */
export function runScoreMailNotify(data: DashboardData): Promise<NotifyResult> {
  if (inflight) return inflight;
  inflight = (async () => {
    // 先让出当前调用栈，确保 inflight 已赋值，避免无命中时遗留已完成 Promise。
    await Promise.resolve();
    try {
      const config = getMailConfig();
      if (!config.auto) return { ok: true, sent: false, reason: "MAIL_AUTO=0，自动邮件已关闭", hits: [] };
      if (data.source !== "binance") return { ok: true, sent: false, reason: "当前不是实时市场数据，跳过邮件", hits: [] };
      if (data.stale) return { ok: true, sent: false, reason: "行情数据已过期，跳过邮件", hits: [] };

      const hits = pickHits(data, config);
      if (!hits.length) return { ok: true, sent: false, reason: "没有币种达到邮件分数门槛", hits: [] };

      const toSend = filterCooldown(hits, config);
      if (!toSend.length) return { ok: true, sent: false, reason: "达标币种仍在邮件冷却期内", hits };

      const { subject, text } = buildMail(toSend, config);
      await sendSmtp(subject, text, config);

      const state = readState();
      const now = Date.now();
      for (const hit of toSend) state.last[hit.symbol] = { at: now, score: hit.score };
      writeState(state);

      return { ok: true, sent: true, hits: toSend, to: config.to };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
