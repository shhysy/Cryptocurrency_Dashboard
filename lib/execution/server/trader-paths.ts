export interface TraderPaths {
  dbPath: string;
  lockPath: string;
  ledgerCsvPath: string;
  stopPath: string;
}

/**
 * Keep production execution state physically separate from the existing Testnet
 * database so queued or unresolved simulated orders can never be replayed live.
 * Explicit path overrides remain available for controlled deployments.
 */
export function resolveTraderPaths(
  mode: string,
  env: NodeJS.ProcessEnv = process.env,
): TraderPaths {
  const production = mode === "production";
  return {
    dbPath: env.TRADER_DB_PATH ?? (production ? "data/trader-production.db" : "data/trader.db"),
    lockPath: env.TRADER_LOCK_PATH ?? (production ? "data/trader-production.lock" : "data/trader.lock"),
    ledgerCsvPath: env.TRADER_TRADE_LEDGER_CSV ?? (production ? "data/trades-production.csv" : "data/trades.csv"),
    stopPath: production ? "data/STOP.production" : "data/STOP",
  };
}
