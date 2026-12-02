import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getServerBinanceSpotMode, hasCredentials, submitTraderSpotLimitOrder } from "@/lib/binance";
import { getDashboard } from "@/lib/service";
import { binanceReconcileAdapter } from "@/lib/execution/binance-reconcile.server";
import { openLocalExecutionStore } from "@/lib/execution/server/sqlite-store";
import { acquireTraderLock } from "@/lib/execution/server/trader-lock";
import { runTraderCycle, type TraderMode } from "@/lib/execution/server/trader-loop";
import { enqueueServerSellSignals } from "@/lib/execution/server/sell-enqueue";
import { runServerSellCycle } from "@/lib/execution/server/sell-execution";
import { runNotificationOutboxCycle } from "@/lib/execution/server/notification-outbox-dispatcher";
import { parseAutoTradeMode, assertProductionAuthorized } from "@/lib/execution/server/auto-trade-mode";
import { runStartupSelfCheck } from "@/lib/execution/server/startup-self-check";
import { ConsecutiveFailureBreaker } from "@/lib/execution/server/circuit-breaker";
import { redactSecrets, safeError, safeLog } from "@/lib/execution/server/safe-log";
import { buildSystemAlertNotificationEvent } from "@/lib/execution/notification-outbox";
import { isStopFilePresent } from "@/lib/execution/server/stop-file";
import { tradeLedgerToCsv } from "@/lib/execution/csv";
import { runScoreMailNotify } from "@/lib/mail-notify";

function readPollInterval(): number {
  const value = Number(process.env.TRADER_POLL_INTERVAL_MS ?? "15000");
  if (!Number.isSafeInteger(value) || value < 5_000 || value > 300_000) {
    throw new Error("TRADER_POLL_INTERVAL_MS必须在5000至300000毫秒之间");
  }
  return value;
}

async function stopFileExists(): Promise<boolean> {
  return isStopFilePresent(join(process.cwd(), "data", "STOP"));
}

async function writeStopFile(reason: string): Promise<void> {
  await mkdir(join(process.cwd(), "data"), { recursive: true });
  await writeFile(join(process.cwd(), "data", "STOP"), `${new Date().toISOString()} ${reason}\n`, "utf8");
}

async function syncRealTradeLedgerCsv(store: Awaited<ReturnType<typeof openLocalExecutionStore>>): Promise<void> {
  const path = process.env.TRADER_TRADE_LEDGER_CSV ?? "data/trades.csv";
  await mkdir("data", { recursive: true, mode: 0o700 });
  const rows = store.listLedgerEntries();
  const tmp = `${path}.tmp`;
  await writeFile(tmp, tradeLedgerToCsv(rows), { encoding: "utf8", mode: 0o600 });
  await rename(tmp, path);
  try { await chmod(path, 0o600); } catch { /* windows may ignore */ }
}

async function main(): Promise<void> {
  const mode = parseAutoTradeMode(process.env.AUTO_TRADE_MODE) as TraderMode;
  if (mode === "off") {
    safeLog("AUTO_TRADE_MODE=off，Trader 退出");
    return;
  }
  assertProductionAuthorized(mode);
  if (process.env.ENABLE_ACCOUNT === "0" || !hasCredentials()) {
    throw new Error("需要 ENABLE_ACCOUNT=1 且配置对应环境的 Binance API Key/Secret");
  }
  const pollMs = readPollInterval();
  const failThreshold = Number(process.env.TRADER_CIRCUIT_FAILURES ?? "5");
  const breaker = new ConsecutiveFailureBreaker(failThreshold);
  const lock = await acquireTraderLock({
    path: process.env.TRADER_LOCK_PATH ?? "data/trader.lock",
  });
  const store = openLocalExecutionStore({
    dbPath: process.env.TRADER_DB_PATH ?? "data/trader.db",
  });
  safeLog(`Trader 启动 mode=${mode} spot=${getServerBinanceSpotMode()} poll=${pollMs}ms`);
  await runStartupSelfCheck({ mode, store });

  while (!(await stopFileExists())) {
    try {
      const dashboard = await getDashboard();
      await runTraderCycle({
        mode,
        dashboard,
        store,
        submitOrder: submitTraderSpotLimitOrder,
        reconcile: binanceReconcileAdapter,
      });
      await enqueueServerSellSignals({ dashboard, store });
      await runServerSellCycle({
        mode,
        store,
        submitOrder: submitTraderSpotLimitOrder,
        reconcile: binanceReconcileAdapter,
      });
      await runNotificationOutboxCycle({ store });
      try {
        await runScoreMailNotify(dashboard);
      } catch (mailErr) {
        safeError("分数邮件", mailErr);
      }
      await syncRealTradeLedgerCsv(store);
      breaker.recordSuccess();
    } catch (err) {
      safeError("周期失败", err);
      const opened = breaker.recordFailure();
      if (opened) {
        await writeStopFile(redactSecrets(String(err)));
        try {
          store.enqueueNotification(
            buildSystemAlertNotificationEvent({
              title: "Trader 熔断",
              body: redactSecrets(String(err)),
            }),
          );
          await runNotificationOutboxCycle({ store });
        } catch { /* ignore */ }
        break;
      }
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  safeLog("Trader 停止");
  lock.release();
  store.close();
}

main().catch((err) => {
  safeError("Trader 致命错误", err);
  process.exitCode = 1;
});
