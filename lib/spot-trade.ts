/**
 * 现货市价买卖封装（TypeScript）。
 * 行为对齐已在 Testnet 验证的 Python 版本：
 * - 买入：花多少 USDT（quoteOrderQty）
 * - 卖出：卖多少币数量（quantity，含 LOT_SIZE 预检）
 *
 * 真正签名下单在 lib/binance.ts；本文件只做项目内统一入口与注释说明。
 * 自动交易请走 scripts/trader.ts → submitTraderSpotMarketOrder。
 */
import {
  submitTraderSpotMarketOrder,
  type SpotMarketOrderResponse,
} from "@/lib/binance";

export type SpotTradeSide = "BUY" | "SELL";

export interface BuyMarketQuoteInput {
  /** 如 BTCUSDT */
  symbol: string;
  /** 花费的报价金额（USDT） */
  quoteAmount: string | number;
  /** 幂等客户端订单号，1–36 位 */
  clientOrderId: string;
}

export interface SellMarketBaseInput {
  /** 如 BTCUSDT */
  symbol: string;
  /** 卖出的基础资产数量 */
  quantity: string | number;
  clientOrderId: string;
}

function amountText(value: string | number): string {
  const text = typeof value === "number" ? String(value) : value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(text) || Number(text) <= 0) {
    throw new Error("数量或金额无效");
  }
  return text;
}

/**
 * 市价买入：花费 quoteAmount 个 USDT 买入 symbol。
 * 对应 Python: client.order_market_buy(..., quoteOrderQty=...)
 */
export async function buyMarketQuote(
  input: BuyMarketQuoteInput,
): Promise<SpotMarketOrderResponse> {
  return submitTraderSpotMarketOrder({
    side: "BUY",
    symbol: input.symbol,
    amount: amountText(input.quoteAmount),
    clientOrderId: input.clientOrderId,
  });
}

/**
 * 市价卖出：卖出 quantity 数量的基础资产。
 * 对应 Python: client.order_market_sell(..., quantity=...)
 */
export async function sellMarketBase(
  input: SellMarketBaseInput,
): Promise<SpotMarketOrderResponse> {
  return submitTraderSpotMarketOrder({
    side: "SELL",
    symbol: input.symbol,
    amount: amountText(input.quantity),
    clientOrderId: input.clientOrderId,
  });
}
