import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getServerBinanceSpotMode, hasCredentials, submitTraderSpotLimitOrder } from "@/lib/binance";
import { getDashboard } from "@/lib/service";
import { binanceReconcileAdapter } from "@/lib/execution/binance-reconcile.server";
import { openLocalExecutionStore } from "@/lib/execution/server/sqlite-store";
import { acquireTraderLock } from "@/lib/execution/server/trader-lock";
import { runTraderCycle } from "@/lib/execution/server/trader-loop";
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
import { isTraderDashboardReady } from "@/lib/execution/server/trader-readiness";
import type { LocalExecutionStore } from "@/lib/execution/server/store";
import { resolveTraderPaths } from "@/lib/execution/server/trader-paths";

function readPollInterval(): number {
  const value = Number(process.env.TRADER_POLL_INTERVAL_MS ?? "15000");
  if (!Number.isSafeInteger(value) || value < 5_000 || value > 300_000) {
    throw new Error("TRADER_POLL_INTERVAL_MS必须在5000至300000毫秒之间");
  }
  return value;
}

async function stopFileExists(path: string): Promise<boolean> {
  return isStopFilePresent(join(process.cwd(), path));
}

async function writeStopFile(reason: string, path: string): Promise<void> {
  await mkdir(join(process.cwd(), "data"), { recursive: true, mode: 0o700 });
  await writeFile(join(process.cwd(), path), `${new Date().toISOString()} ${reason}\n`, { encoding: "utf8", mode: 0o600 });
}

async function syncRealTradeLedgerCsv(store: LocalExecutionStore, path: string): Promise<void> {
  // 默认不写 data/trades.csv；仅当 TRADER_WRITE_LEDGER_CSV=1 时导出
  if (process.env.TRADER_WRITE_LEDGER_CSV !== "1") return;
  await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
  const rows = await store.tradeLedger.listTradeLedger();
  const tmp = `${path}.tmp`;
  await writeFile(tmp, tradeLedgerToCsv(rows), { encoding: "utf8", mode: 0o600 });
  await rename(tmp, path);
  try { await chmod(path, 0o600); } catch { /* Windows may ignore POSIX permissions */ }
}

async function main(): Promise<void> {
  const mode = parseAutoTradeMode(process.env.AUTO_TRADE_MODE);
  if (mode === "off") {
    safeLog("AUTO_TRADE_MODE=off，Trader退出");
    return;
  }

  // 生产环境允许在用户显式确认后启动；保留轻量启动自检、真实账户快照门禁、
  // 单实例锁、STOP停机文件和连续失败熔断，不再要求额外的M3-01验收标记。
  assertProductionAuthorized();
  if (process.env.ENABLE_ACCOUNT !== "1" || !hasCredentials()) {
    throw new Error("需要ENABLE_ACCOUNT=1且配置当前Binance环境的API Key/Secret");
  }

  const paths = resolveTraderPaths(mode);
  const pollMs = readPollInterval();
  const failThreshold = Number(process.env.TRADER_CIRCUIT_FAILURES ?? "5");
  const breaker = new ConsecutiveFailureBreaker(failThreshold);
  const lock = await acquireTraderLock({
    path: paths.lockPath,
  });
  let store: Awaited<ReturnType<typeof openLocalExecutionStore>> | undefined;

  try {
    store = await openLocalExecutionStore({
      path: paths.dbPath,
    });
    safeLog(`Trader启动 mode=${mode} spot=${getServerBinanceSpotMode()} poll=${pollMs}ms`);

    const selfCheck = await runStartupSelfCheck({
      mode,
      dbPath: paths.dbPath,
      dataDir: process.env.TRADER_DATA_DIR ?? "data",
    });
    if (!selfCheck.ok) {
      throw new Error(`Trader启动自检未通过：${selfCheck.reasons.join("；")}`);
    }

    while (!(await stopFileExists(paths.stopPath))) {
      await lock.heartbeat();
      try {
        const dashboard = await getDashboard();
        const tradingDataReady = isTraderDashboardReady(dashboard);

        if (!tradingDataReady) {
          // 网络/账户读取不可用时只保留本地状态和已排队通知。
          // 不运行 BUY/SELL/对账提交链，避免缺少真实账户快照时误操作；
          // 未确认订单与资金预留保持原状，待下一轮恢复连接后再只读对账。
          safeLog(
            dashboard.source !== "binance"
              ? "Trader本轮安全跳过：真实行情不可用或当前为示例数据"
              : dashboard.stale
                ? "Trader本轮安全跳过：行情数据过期"
                : "Trader本轮安全跳过：Binance账户数据不可用",
          );
          await runNotificationOutboxCycle(store);
          if (dashboard.source === "binance" && !dashboard.stale) {
            try {
              await runScoreMailNotify(dashboard);
            } catch (mailErr) {
              safeError("分数邮件", mailErr);
            }
          }
          await syncRealTradeLedgerCsv(store, paths.ledgerCsvPath);
          breaker.recordSuccess();
        } else {
          await runTraderCycle({
            mode,
            store,
            log: safeLog,
            getDashboard: async () => dashboard,
            adapter: binanceReconcileAdapter,
            submitOrder: submitTraderSpotLimitOrder,
          });
          await enqueueServerSellSignals(dashboard, store);
          await runServerSellCycle({
            mode,
            store,
            dashboard,
            adapter: binanceReconcileAdapter,
            submitOrder: submitTraderSpotLimitOrder,
          });
          await runNotificationOutboxCycle(store);
          try {
            await runScoreMailNotify(dashboard);
          } catch (mailErr) {
            safeError("分数邮件", mailErr);
          }
          await syncRealTradeLedgerCsv(store, paths.ledgerCsvPath);
          breaker.recordSuccess();
        }
      } catch (err) {
        safeError("周期失败", err);
        if (breaker.recordFailure()) {
          const reason = redactSecrets(String(err));
          await writeStopFile(reason, paths.stopPath);
          try {
            await store.notificationOutbox.enqueueSystemAlert(
              buildSystemAlertNotificationEvent({
                id: `trader-alert:${Date.now()}`,
                title: "Trader熔断",
                message: reason,
              }),
            );
            await runNotificationOutboxCycle(store);
          } catch { /* Keep the stop file as the primary safety signal. */ }
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    safeLog("Trader停止");
  } finally {
    try { store?.close(); } finally { await lock.release(); }
  }
}

main().catch((err) => {
  safeError("Trader致命错误", err);
  process.exitCode = 1;
});
