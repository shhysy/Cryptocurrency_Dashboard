import { mkdir, writeFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hasCredentials, getServerBinanceSpotMode } from "@/lib/binance";
import type { AutoTradeMode } from "./auto-trade-mode";

export interface SelfCheckResult {
  ok: boolean;
  reasons: string[];
}

async function checkWritableDirectory(directory: string, label: string, reasons: string[]): Promise<void> {
  try {
    await mkdir(directory, { recursive: true });
    const probe = join(directory, `.write-probe-${process.pid}-${Date.now()}`);
    await writeFile(probe, "ok", { encoding: "utf8", flag: "wx", mode: 0o600 });
    await unlink(probe);
  } catch {
    reasons.push(`${label}不可写：${directory}`);
  }
}

/**
 * 启动自检（精简）：只检查本地可写目录、是否配置了 Key、环境模式是否一致。
 * 不再调用币安账户接口，不做 canTrade / canWithdraw / 余额权限探测。
 */
export async function runStartupSelfCheck(input: {
  mode: AutoTradeMode;
  dbPath?: string;
  dataDir?: string;
}): Promise<SelfCheckResult> {
  const reasons: string[] = [];
  const dataDir = input.dataDir ?? "data";
  const dbPath = input.dbPath ?? "data/trader.db";

  await checkWritableDirectory(dataDir, "数据目录", reasons);
  await checkWritableDirectory(dirname(dbPath) || ".", "SQLite数据库目录", reasons);

  if (input.mode === "testnet" || input.mode === "production") {
    if (!hasCredentials()) {
      reasons.push("未配置可用的 Binance API Key/Secret");
      return { ok: false, reasons };
    }
    if (getServerBinanceSpotMode() !== input.mode) {
      reasons.push(
        input.mode === "testnet"
          ? "AUTO_TRADE_MODE=testnet 时 BINANCE_SPOT_ENVIRONMENT 必须为 testnet"
          : "AUTO_TRADE_MODE=production 时 BINANCE_SPOT_ENVIRONMENT 必须为 production",
      );
      return { ok: false, reasons };
    }
  }

  return { ok: reasons.length === 0, reasons };
}
