import { describe, expect, it } from "vitest";
import { resolveTraderPaths } from "./trader-paths";

describe("Trader环境数据隔离", () => {
  it("生产环境使用独立数据库、锁、台账和STOP文件", () => {
    expect(resolveTraderPaths("production", {} as NodeJS.ProcessEnv)).toEqual({
      dbPath: "data/trader-production.db",
      lockPath: "data/trader-production.lock",
      ledgerCsvPath: "data/trades-production.csv",
      stopPath: "data/STOP.production",
    });
  });

  it("测试网继续沿用既有路径，避免丢失原测试状态", () => {
    expect(resolveTraderPaths("testnet", {} as NodeJS.ProcessEnv)).toEqual({
      dbPath: "data/trader.db",
      lockPath: "data/trader.lock",
      ledgerCsvPath: "data/trades.csv",
      stopPath: "data/STOP",
    });
  });

  it("显式路径配置优先于环境默认路径", () => {
    expect(resolveTraderPaths("production", {
      NODE_ENV: "test",
      TRADER_DB_PATH: "custom/live.db",
      TRADER_LOCK_PATH: "custom/live.lock",
      TRADER_TRADE_LEDGER_CSV: "custom/live.csv",
    } as NodeJS.ProcessEnv)).toMatchObject({
      dbPath: "custom/live.db",
      lockPath: "custom/live.lock",
      ledgerCsvPath: "custom/live.csv",
      stopPath: "data/STOP.production",
    });
  });
});
