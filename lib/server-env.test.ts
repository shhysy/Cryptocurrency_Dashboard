import { afterEach, describe, expect, it } from "vitest";
import { getBinanceCredentials, getMailConfig } from "./server-env";

const original = new Map<string, string | undefined>();
const names = [
  "BINANCE_SPOT_ENVIRONMENT",
  "BINANCE_TESTNET_API_KEY",
  "BINANCE_TESTNET_API_SECRET",
  "BINANCE_API_KEY",
  "BINANCE_API_SECRET",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASS",
  "MAIL_FROM",
  "MAIL_TO",
  "MAIL_AUTO",
  "MAIL_REQUIRE_STABLE",
  "MAIL_COOLDOWN_HOURS",
  "MAIL_MIN_SCORE_CORE",
  "MAIL_MIN_SCORE_ALT",
];

afterEach(() => {
  for (const name of names) {
    const value = original.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  original.clear();
});

function setEnv(values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) {
    if (!original.has(name)) original.set(name, process.env[name]);
    process.env[name] = value;
  }
}

describe("统一服务端环境变量来源", () => {
  it("测试网模式只读取测试网Key，不读取主网Key", () => {
    setEnv({
      BINANCE_SPOT_ENVIRONMENT: "testnet",
      BINANCE_TESTNET_API_KEY: "test-key",
      BINANCE_TESTNET_API_SECRET: "test-secret",
      BINANCE_API_KEY: "production-key",
      BINANCE_API_SECRET: "production-secret",
    });
    expect(getBinanceCredentials()).toMatchObject({
      mode: "testnet",
      apiKey: "test-key",
      apiSecret: "test-secret",
      apiKeyName: "BINANCE_TESTNET_API_KEY",
      apiSecretName: "BINANCE_TESTNET_API_SECRET",
    });
  });

  it("测试网Key缺失时不回退读取主网Key", () => {
    setEnv({
      BINANCE_SPOT_ENVIRONMENT: "testnet",
      BINANCE_TESTNET_API_KEY: "",
      BINANCE_TESTNET_API_SECRET: "",
      BINANCE_API_KEY: "production-key",
      BINANCE_API_SECRET: "production-secret",
    });
    expect(getBinanceCredentials()).toMatchObject({
      mode: "testnet",
      apiKey: "",
      apiSecret: "",
    });
  });

  it("主网模式只读取主网Key", () => {
    setEnv({
      BINANCE_SPOT_ENVIRONMENT: "production",
      BINANCE_TESTNET_API_KEY: "test-key",
      BINANCE_TESTNET_API_SECRET: "test-secret",
      BINANCE_API_KEY: "production-key",
      BINANCE_API_SECRET: "production-secret",
    });
    expect(getBinanceCredentials()).toMatchObject({
      mode: "production",
      apiKey: "production-key",
      apiSecret: "production-secret",
    });
  });

  it("邮件服务器、账号、授权码、收发件人和通知参数均来自进程环境", () => {
    setEnv({
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_USER: "sender@example.com",
      SMTP_PASS: "mail-secret",
      MAIL_FROM: "from@example.com",
      MAIL_TO: "to@example.com",
      MAIL_AUTO: "0",
      MAIL_REQUIRE_STABLE: "1",
      MAIL_COOLDOWN_HOURS: "12",
      MAIL_MIN_SCORE_CORE: "56",
      MAIL_MIN_SCORE_ALT: "76",
    });
    expect(getMailConfig()).toEqual({
      host: "smtp.example.com",
      port: 587,
      user: "sender@example.com",
      pass: "mail-secret",
      from: "from@example.com",
      to: "to@example.com",
      auto: false,
      minScoreCore: 56,
      minScoreAlt: 76,
      requireStable: true,
      cooldownHours: 12,
    });
  });
});
