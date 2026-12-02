import type { Candle, Trade } from "@/strategy/types";
import { isSpotOrderSubmissionEnabled, resolveServerBinanceEnvironment } from "./binance-environment";
import { isTraderOrderSubmissionAuthorized } from "./execution/server/auto-trade-mode";
import { calculateLimitNotional, calculateLimitOrderPrice, floorQuantityToStep, quoteBudgetToBaseQuantity } from "./execution/server/limit-order";

/**
 * 服务端/脚本侧的币安现货模式：由 AUTO_TRADE_MODE 决定，与浏览器环境变量解耦。
 * testnet → 测试网；production → 主网；其余按 BINANCE_SPOT_ENVIRONMENT。
 */
export function getServerBinanceSpotMode(): "testnet" | "production" {
  const auto = (process.env.AUTO_TRADE_MODE ?? "").trim().toLowerCase();
  if (auto === "testnet") return "testnet";
  if (auto === "production") return "production";
  const env = (process.env.BINANCE_SPOT_ENVIRONMENT ?? "").trim().toLowerCase();
  return env === "production" ? "production" : "testnet";
}
