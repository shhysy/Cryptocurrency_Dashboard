export interface BinanceCredentialEnvironment {
  NEXT_PUBLIC_BINANCE_SPOT_TESTNET?: string;
  NEXT_PUBLIC_BINANCE_TESTNET_API_KEY?: string;
  NEXT_PUBLIC_BINANCE_TESTNET_API_SECRET?: string;
  NEXT_PUBLIC_BINANCE_API_KEY?: string;
  NEXT_PUBLIC_BINANCE_API_SECRET?: string;
  fallbackApiKey?: string;
  fallbackApiSecret?: string;
}

export interface ResolvedBinanceSpotEnvironment {
  mode: "testnet" | "production";
  apiBase: string;
  apiKey: string;
  apiSecret: string;
}

/**
 * Testnet is an isolated credential domain: it never falls back to production
 * credentials, even when testnet credentials are missing.
 */
export function resolveBinanceSpotEnvironment(
  env: BinanceCredentialEnvironment,
): ResolvedBinanceSpotEnvironment {
  if (env.NEXT_PUBLIC_BINANCE_SPOT_TESTNET === "1") {
    return {
      mode: "testnet",
      apiBase: "https://testnet.binance.vision",
      apiKey: env.NEXT_PUBLIC_BINANCE_TESTNET_API_KEY ?? "",
      apiSecret: env.NEXT_PUBLIC_BINANCE_TESTNET_API_SECRET ?? "",
    };
  }
  return {
    mode: "production",
    apiBase: "https://api.binance.com",
    apiKey: env.NEXT_PUBLIC_BINANCE_API_KEY || env.fallbackApiKey || "",
    apiSecret: env.NEXT_PUBLIC_BINANCE_API_SECRET || env.fallbackApiSecret || "",
  };
}

export function assertSimpleEarnSupported(mode: "testnet" | "production"): void {
  if (mode === "testnet") {
    throw new Error("Binance Spot Testnet 不支持 Simple Earn；已阻止访问生产理财接口");
  }
}

export interface BinanceSpotSubmissionEnvironment {
  NEXT_PUBLIC_BINANCE_SPOT_TESTNET_BUY_ENABLED?: string;
  NEXT_PUBLIC_BINANCE_SPOT_TESTNET_SELL_ENABLED?: string;
}

/** Production submission remains hard-disabled; explicit opt-ins are testnet-only. */
export function resolveBinanceSpotSubmissionSwitches(
  mode: "testnet" | "production",
  env: BinanceSpotSubmissionEnvironment,
): { buyEnabled: boolean; sellEnabled: boolean } {
  if (mode !== "testnet") return { buyEnabled: false, sellEnabled: false };
  return {
    buyEnabled: env.NEXT_PUBLIC_BINANCE_SPOT_TESTNET_BUY_ENABLED === "1",
    sellEnabled: env.NEXT_PUBLIC_BINANCE_SPOT_TESTNET_SELL_ENABLED === "1",
  };
}

export interface ServerBinanceEnvironment {
  BINANCE_SPOT_ENVIRONMENT?: string;
  BINANCE_TESTNET_API_KEY?: string;
  BINANCE_TESTNET_API_SECRET?: string;
  BINANCE_API_KEY?: string;
  BINANCE_API_SECRET?: string;
  BINANCE_BASE_URL?: string;
}

export function resolveServerBinanceEnvironment(env: ServerBinanceEnvironment) {
  if (env.BINANCE_SPOT_ENVIRONMENT !== undefined &&
      env.BINANCE_SPOT_ENVIRONMENT !== "testnet" &&
      env.BINANCE_SPOT_ENVIRONMENT !== "production") {
    throw new Error("BINANCE_SPOT_ENVIRONMENT 只能是 testnet 或 production；已拒绝启动 Binance 服务");
  }
  if (env.BINANCE_SPOT_ENVIRONMENT === "testnet") {
    return {
      mode: "testnet" as const,
      apiBase: "https://testnet.binance.vision",
      apiKey: env.BINANCE_TESTNET_API_KEY ?? "",
      apiSecret: env.BINANCE_TESTNET_API_SECRET ?? "",
    };
  }
  return {
    mode: "production" as const,
    apiBase: "https://api.binance.com",
    apiKey: env.BINANCE_API_KEY ?? "",
    apiSecret: env.BINANCE_API_SECRET ?? "",
  };
}

export function isTestnetOrderSubmissionEnabled(
  mode: "testnet" | "production",
  side: "BUY" | "SELL",
  env: { BINANCE_TESTNET_BUY_ENABLED?: string; BINANCE_TESTNET_SELL_ENABLED?: string },
): boolean {
  if (mode !== "testnet") return false;
  return side === "BUY"
    ? env.BINANCE_TESTNET_BUY_ENABLED === "1"
    : env.BINANCE_TESTNET_SELL_ENABLED === "1";
}

/** Testnet REST supports an alternate host; use it only for idempotent public/read-only GETs. */
export function resolveServerBinanceReadBases(
  mode: "testnet" | "production",
  primaryBase: string,
): readonly string[] {
  const candidates = mode === "testnet"
    ? [primaryBase, "https://api1.testnet.binance.vision"]
    : [primaryBase, "https://api1.binance.com", "https://api2.binance.com", "https://api3.binance.com"];
  return [...new Set(candidates)];
}

/**
 * Server clock endpoints used only to sign Testnet requests.
 * Binance timestamps are epoch milliseconds; the production public time endpoint
 * is a read-only clock fallback and is never used for Testnet account/order data.
 */
export function resolveServerTimeBases(
  mode: "testnet" | "production",
  readBases: readonly string[],
): readonly string[] {
  // 校时是签名账户请求的前置步骤；多域名只做只读GET容灾，不改变账户/订单环境。
  return mode === "testnet"
    ? [...new Set([...readBases, "https://api.binance.com", "https://data-api.binance.vision"])]
    : [...new Set([...readBases, "https://data-api.binance.vision"])];
}

export interface ServerSpotOrderSwitchEnvironment {
  BINANCE_TESTNET_BUY_ENABLED?: string;
  BINANCE_TESTNET_SELL_ENABLED?: string;
  BINANCE_PRODUCTION_BUY_ENABLED?: string;
  BINANCE_PRODUCTION_SELL_ENABLED?: string;
}

/**
 * 服务端订单开关：按环境和方向分别授权，测试网开关不能授权生产下单，
 * 生产开关也不能反向授权测试网下单。
 */
export function isSpotOrderSubmissionEnabled(
  mode: "testnet" | "production",
  side: "BUY" | "SELL",
  env: ServerSpotOrderSwitchEnvironment,
): boolean {
  if (mode === "testnet") {
    return side === "BUY"
      ? env.BINANCE_TESTNET_BUY_ENABLED === "1"
      : env.BINANCE_TESTNET_SELL_ENABLED === "1";
  }
  return side === "BUY"
    ? env.BINANCE_PRODUCTION_BUY_ENABLED === "1"
    : env.BINANCE_PRODUCTION_SELL_ENABLED === "1";
}


/**
 * Dashboard market data always uses Binance production public market endpoints.
 * This is intentionally independent from the account/order environment: Testnet
 * is only for signed account operations and simulated order submission.
 */
export function resolvePublicMarketBases(): readonly string[] {
  return ["https://data-api.binance.vision", "https://api.binance.com"];
}
