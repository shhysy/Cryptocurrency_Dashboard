import { connect as tlsConnect } from "node:tls";

const CN: Record<string, string> = {
  BTC: "比特币",
  ETH: "以太坊",
  BNB: "币安币",
  UNI: "Uniswap",
  PAXG: "黄金(PAXG)",
  CL: "原油(WTI)",
};
const ALLOWED_SYMBOLS = new Set(Object.keys(CN));
const CORE_SYMBOLS = new Set(["BTC", "PAXG"]);
const MAX_DATA_AGE_MS = 45 * 60_000;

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
  stabilized: boolean | null;
  stableCount: number | null;
  blocked: string[];
  actionLabel: string;
  reasons: string[];
};

export type NotifyResult =
  | { ok: true; sent: false; reason: string; hits: NotifyHit[] }
  | { ok: true; sent: true; hits: NotifyHit[]; to: string }
  | { ok: false; error: string };

type NotifyCoinInput = {
  symbol: string;
  score: number;
  tag: string;
  stabilized: boolean | null;
  stableCount: number | null;
  blocked: string[];
  actionLabel: string;
  reasons: string[];
};

type NotifyPayload = {
  source: "binance";
  stale: false;
  updatedAt: number;
  coins: NotifyCoinInput[];
};

function numberEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function getMailConfig(): MailConfig {
  const user = process.env.SMTP_USER?.trim() ?? "";
  const from = process.env.MAIL_FROM?.trim() || user;
  const to = process.env.MAIL_TO?.trim() || user;
  return {
    host: process.env.SMTP_HOST?.trim() || "smtp.qq.com",
    port: numberEnv("SMTP_PORT", 465),
    user,
    pass: process.env.SMTP_PASS?.trim() ?? "",
    from,
    to,
    auto: process.env.MAIL_AUTO !== "0",
    minScoreCore: numberEnv("MAIL_MIN_SCORE_CORE", 20),
    minScoreAlt: numberEnv("MAIL_MIN_SCORE_ALT", 20),
    requireStable: process.env.MAIL_REQUIRE_STABLE === "1",
    cooldownHours: Math.max(0, numberEnv("MAIL_COOLDOWN_HOURS", 12)),
  };
}

/** 仅返回浏览器需要的非敏感配置；SMTP 凭证绝不会发送到客户端。 */
export function getMailNotifySettings() {
  const config = getMailConfig();
  return {
    enabled: config.auto,
    minScoreCore: config.minScoreCore,
    minScoreAlt: config.minScoreAlt,
    requireStable: config.requireStable,
    cooldownHours: config.cooldownHours,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("邮件通知请求格式无效");
  }
  return value as Record<string, unknown>;
}

function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\r\n\u0000-\u001f\u007f]/g, " ").trim().slice(0, maxLength);
}

function cleanStringArray(value: unknown, maxItems: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxItems).map((item) => cleanText(item, 120)).filter(Boolean);
}

/** 只接受浏览器看板传来的有限评分字段，不接受收件人、主题或邮件正文。 */
function validatePayload(raw: unknown): NotifyPayload {
  const value = asRecord(raw);
  if (value.source !== "binance" || value.stale !== false) {
    throw new Error("仅允许使用未过期的币安实时数据发送评分邮件");
  }
  const updatedAt = Number(value.updatedAt);
  const now = Date.now();
  if (!Number.isFinite(updatedAt) || updatedAt > now + 60_000 || now - updatedAt > MAX_DATA_AGE_MS) {
    throw new Error("看板数据时间无效或已过期，请先刷新看板");
  }
  if (!Array.isArray(value.coins) || value.coins.length < 1 || value.coins.length > ALLOWED_SYMBOLS.size) {
    throw new Error("邮件通知币种列表无效");
  }

  const seen = new Set<string>();
  const coins: NotifyCoinInput[] = [];
  for (const rawCoin of value.coins) {
    const coin = asRecord(rawCoin);
    const symbol = typeof coin.symbol === "string" ? coin.symbol.trim().toUpperCase() : "";
    if (!ALLOWED_SYMBOLS.has(symbol) || seen.has(symbol)) {
      throw new Error("邮件通知包含不支持或重复的币种");
    }
    seen.add(symbol);

    const score = Number(coin.score);
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw new Error(`${symbol} 评分无效`);
    }
    const stableValue = coin.stabilized;
    if (stableValue !== undefined && stableValue !== null && typeof stableValue !== "boolean") {
      throw new Error(`${symbol} 企稳状态无效`);
    }
    const stableCountValue = coin.stableCount;
    const stableCount = stableCountValue === null || stableCountValue === undefined
      ? null
      : Number(stableCountValue);
    if (stableCount !== null && (!Number.isInteger(stableCount) || stableCount < 0 || stableCount > 3)) {
      throw new Error(`${symbol} 企稳项目数无效`);
    }

    coins.push({
      symbol,
      score,
      tag: cleanText(coin.tag, 40),
      stabilized: typeof stableValue === "boolean" ? stableValue : null,
      stableCount,
      blocked: cleanStringArray(coin.blocked, 6),
      actionLabel: cleanText(coin.actionLabel, 80),
      reasons: cleanStringArray(coin.reasons, 6),
    });
  }

  return { source: "binance", stale: false, updatedAt, coins };
}

function pickHits(data: NotifyPayload, config: MailConfig): NotifyHit[] {
  const hits: NotifyHit[] = [];
  for (const coin of data.coins) {
    const group = CORE_SYMBOLS.has(coin.symbol) ? "core" : "alt";
    const minScore = group === "core" ? config.minScoreCore : config.minScoreAlt;
    if (coin.score < minScore) continue;
    if (config.requireStable && coin.stabilized !== true) continue;

    hits.push({
      symbol: coin.symbol,
      name: CN[coin.symbol],
      group,
      score: coin.score,
      minScore,
      tag: coin.tag,
      stabilized: coin.stabilized,
      stableCount: coin.stableCount,
      blocked: coin.blocked,
      actionLabel: coin.actionLabel,
      reasons: coin.reasons,
    });
  }
  return hits;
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
      `当前机会指数：${hit.score}/100`,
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
      ? `同一币种 ${config.cooldownHours} 小时内不会重复发送（由浏览器本地状态控制）。`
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

/** 只使用浏览器刚刚取得的看板评分；Worker 不再重新请求币安或重算行情。 */
export function runScoreMailNotify(raw: unknown): Promise<NotifyResult> {
  if (inflight) return inflight;
  inflight = (async () => {
    await Promise.resolve();
    try {
      const config = getMailConfig();
      if (!config.auto) return { ok: true, sent: false, reason: "MAIL_AUTO=0，自动邮件已关闭", hits: [] };
      const data = validatePayload(raw);
      const hits = pickHits(data, config);
      if (!hits.length) return { ok: true, sent: false, reason: "没有币种达到邮件分数门槛", hits: [] };

      const { subject, text } = buildMail(hits, config);
      await sendSmtp(subject, text, config);
      return { ok: true, sent: true, hits, to: config.to };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
