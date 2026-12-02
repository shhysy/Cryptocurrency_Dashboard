/** 服务端运行时配置入口：每次调用重新读取 process.env，不缓存密钥。 */
export function getRuntimeEnv(name: string, fallback = ""): string {
  const value = process.env[name];
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

/** Binance 账户凭证环境只由唯一配置模板中的 BINANCE_SPOT_ENVIRONMENT 决定。 */
export function getBinanceCredentials() {
  const mode = getRuntimeEnv("BINANCE_SPOT_ENVIRONMENT", "testnet");
  if (mode !== "testnet" && mode !== "production") {
    throw new Error("BINANCE_SPOT_ENVIRONMENT 只能是 testnet 或 production");
  }
  const testnet = mode === "testnet";
  const apiKeyName = testnet ? "BINANCE_TESTNET_API_KEY" : "BINANCE_API_KEY";
  const apiSecretName = testnet ? "BINANCE_TESTNET_API_SECRET" : "BINANCE_API_SECRET";
  return {
    mode,
    apiKey: getRuntimeEnv(apiKeyName),
    apiSecret: getRuntimeEnv(apiSecretName),
    apiKeyName,
    apiSecretName,
    accountEnabled: getRuntimeEnv("ENABLE_ACCOUNT", "1") === "1",
  };
}

/** 邮件账号、服务器、收件人及邮件行为参数全部只从系统/进程环境变量读取。 */
export function getMailConfig() {
  const user = getRuntimeEnv("SMTP_USER");
  return {
    host: getRuntimeEnv("SMTP_HOST"),
    port: Number(getRuntimeEnv("SMTP_PORT", "465")),
    user,
    pass: getRuntimeEnv("SMTP_PASS"),
    to: getRuntimeEnv("MAIL_TO", user),
    from: getRuntimeEnv("MAIL_FROM", user),
    auto: getRuntimeEnv("MAIL_AUTO", "1") !== "0",
    minScoreCore: Number(getRuntimeEnv("MAIL_MIN_SCORE_CORE", "55")),
    minScoreAlt: Number(getRuntimeEnv("MAIL_MIN_SCORE_ALT", "75")),
    requireStable: getRuntimeEnv("MAIL_REQUIRE_STABLE") === "1",
    cooldownHours: Number(getRuntimeEnv("MAIL_COOLDOWN_HOURS", "12")),
  };
}
