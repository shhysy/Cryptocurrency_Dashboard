/**
 * 成交通知直发邮件适配器（本地SMTP，不经Cloudflare Worker）。
 * SMTP 配齐默认发送；TRADE_FILL_MAIL_ENABLED=0 可关闭。未启用不会谎报 sent。
 * 挂单受理与成交终态各发一封，标题区分。
 */
import { sendSmtpTextMail } from "@/lib/mail-notify";
import { redactSecrets } from "./safe-log";

export function isTradeFillMailEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.TRADE_FILL_MAIL_ENABLED === "0") return false;
  return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && (env.MAIL_TO || env.SMTP_USER));
}

export type TradeFillMailPayload = {
  id: string;
  type?: string;
  side?: string;
  symbol?: string;
  fillId?: string;
  exchangeOrderId?: string;
  filledQty?: number;
  fillPrice?: number;
  quoteQty?: number;
  commission?: number;
  commissionAsset?: string;
  commissionUsdt?: number;
  filledAt?: number;
  businessSnapshot?: {
    side: "BUY" | "SELL";
    strategyTier?: "head" | "add" | "reserve" | null;
    sellKind?: "take_profit" | "indicator_profit" | "trail_stop" | "base_reduce";
    plannedUsdt?: string;
    cumulativeFilledQty: string;
    cumulativeQuoteQty: string;
    cumulativeCommissionUsdt: string;
    averageFillPrice: string;
    remainingBudgetUsdt?: string;
    realizedPnlUsdt?: number | null;
    remainingPositionQty?: number | null;
    accountingAvailable?: boolean;
  };
};

export function buildTradeFillMailBody(events: TradeFillMailPayload[]): string {
  const lines = events.flatMap((event) => {
    const sideLabel = event.side === "BUY" ? "买入成交" : event.side === "SELL" ? "卖出成交" : "现货成交";
    const time = Number.isSafeInteger(event.filledAt) && event.filledAt! > 0
      ? new Date(event.filledAt!).toISOString()
      : "时间未知";
    return [
      `【${sideLabel}】${event.symbol ?? "未知交易对"}`,
      `成交数量：${event.filledQty ?? "未知"}`,
      `实际成交价格：${event.fillPrice ?? "未知"}`,
      `实际成交金额：${event.quoteQty ?? "未知"} USDT`,
      `手续费：${event.commission ?? "未知"} ${event.commissionAsset ?? ""}（折合USDT：${event.commissionUsdt ?? "未知"}）`,
      `Binance订单ID：${event.exchangeOrderId ?? "未知"}`,
      `Binance成交ID：${event.fillId ?? event.id}`,
      `成交时间：${time}`,
      ...(event.businessSnapshot?.side === "BUY" ? [
        `策略档位：${event.businessSnapshot.strategyTier ?? "旧订单档位未知"}`,
        `计划买入金额：${event.businessSnapshot.plannedUsdt ?? "未知"} USDT`,
        `本订单累计成交数量：${event.businessSnapshot.cumulativeFilledQty}`,
        `本订单累计成交金额：${event.businessSnapshot.cumulativeQuoteQty} USDT`,
        `累计USDT手续费：${event.businessSnapshot.cumulativeCommissionUsdt} USDT`,
        `本订单累计成交均价：${event.businessSnapshot.averageFillPrice}`,
      ] : []),
      "",
    ];
  });
  return [
    "【交易通知】自动交易成交回执（测试网/实盘以实际环境为准）",
    "",
    ...lines,
    "本邮件由本地 Trader 在订单终态对账成功后发送。",
  ].join("\n");
}

export async function dispatchTradeFillMail(events: TradeFillMailPayload[]): Promise<{
  ok: boolean;
  sent: boolean;
  reason?: string;
}> {
  if (!isTradeFillMailEnabled()) {
    return { ok: true, sent: false, reason: "成交邮件未启用或SMTP尚未完整配置" };
  }
  if (!events.length) return { ok: true, sent: false, reason: "无事件" };
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS ||
      !(process.env.MAIL_TO || process.env.SMTP_USER)) {
    return { ok: false, sent: false, reason: "SMTP_HOST/SMTP_USER/SMTP_PASS/MAIL_TO未完整配置" };
  }

  const sides = [...new Set(events.map((e) => e.side).filter(Boolean))];
  const symbols = [...new Set(events.map((e) => e.symbol).filter(Boolean))];
  const sideHint = sides.length === 1 && sides[0] === "BUY" ? "买入成交"
    : sides.length === 1 && sides[0] === "SELL" ? "卖出成交" : "成交";
  const symbolHint = symbols.length === 1 ? ` ${symbols[0]}` : symbols.length > 1 ? ` ${symbols.length}个币` : "";
  const subject = `【交易通知】${sideHint}确认${symbolHint}`
    + (events.length > 1 ? `（${events.length}笔）` : "");
  const body = redactSecrets(buildTradeFillMailBody(events));
  try {
    await sendSmtpTextMail(subject, body);
    return { ok: true, sent: true };
  } catch (error) {
    const reason = redactSecrets(error instanceof Error ? error.message : "SMTP发送失败");
    return { ok: false, sent: false, reason };
  }
}

/** 挂单被交易所受理后立即发送（尚未成交）。 */
export async function dispatchOrderAcceptedMail(input: {
  side: "BUY" | "SELL";
  symbol: string;
  clientOrderId: string;
  amount?: string;
  strategyTier?: string | null;
}): Promise<{ ok: boolean; sent: boolean; reason?: string }> {
  if (!isTradeFillMailEnabled()) {
    return { ok: true, sent: false, reason: "成交邮件未启用或SMTP尚未完整配置" };
  }
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS ||
      !(process.env.MAIL_TO || process.env.SMTP_USER)) {
    return { ok: false, sent: false, reason: "SMTP_HOST/SMTP_USER/SMTP_PASS/MAIL_TO未完整配置" };
  }
  const sideLabel = input.side === "BUY" ? "买入挂单" : "卖出挂单";
  const subject = `【交易通知】${sideLabel}已受理 ${input.symbol}`;
  const body = [
    "【交易通知】限价单已提交并被交易所受理（尚未成交）",
    "",
    `方向：${sideLabel}`,
    `交易对：${input.symbol}`,
    `clientOrderId：${input.clientOrderId}`,
    `计划金额/数量：${input.amount ?? "未知"}`,
    `策略档位：${input.strategyTier ?? "未知"}`,
    `时间：${new Date().toISOString()}`,
    "",
    "说明：本邮件表示挂单成功。成交后会再发一封「成交确认」邮件。",
  ].join("\n");
  try {
    await sendSmtpTextMail(subject, redactSecrets(body));
    return { ok: true, sent: true };
  } catch (error) {
    return {
      ok: false,
      sent: false,
      reason: redactSecrets(error instanceof Error ? error.message : "SMTP发送失败"),
    };
  }
}

export function isTraderAlertMailEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.TRADER_ALERT_MAIL_ENABLED === "1";
}

export async function dispatchTraderAlertMail(event: {
  id: string;
  severity: "critical";
  title: string;
  message: string;
  occurredAt: number;
}): Promise<{ ok: boolean; sent: boolean; reason?: string }> {
  if (!isTraderAlertMailEnabled()) {
    return { ok: true, sent: false, reason: "TRADER_ALERT_MAIL_ENABLED未启用" };
  }
  if (!event.id.startsWith("trader-alert:") || !event.title.trim() ||
      !event.message.trim() || !Number.isSafeInteger(event.occurredAt)) {
    return { ok: false, sent: false, reason: "Trader告警邮件载荷无效" };
  }
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS ||
      !(process.env.MAIL_TO || process.env.SMTP_USER)) {
    return { ok: false, sent: false, reason: "SMTP_HOST/SMTP_USER/SMTP_PASS/MAIL_TO未完整配置" };
  }
  try {
    const body = [
      "自动交易Trader关键故障告警",
      "",
      `事件：${event.title}`,
      `级别：${event.severity}`,
      `时间：${new Date(event.occurredAt).toISOString()}`,
      `事件ID：${event.id}`,
      "",
      event.message,
    ].join("\n");
    await sendSmtpTextMail(`【交易通知】紧急告警 ${event.title}`, redactSecrets(body));
    return { ok: true, sent: true };
  } catch (error) {
    return {
      ok: false,
      sent: false,
      reason: redactSecrets(error instanceof Error ? error.message : "Trader告警邮件发送失败"),
    };
  }
}
