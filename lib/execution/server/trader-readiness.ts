export interface TraderDashboardReadiness {
  source: string;
  stale: boolean;
  market: { accountKnown: boolean };
}

/** Trading requires fresh Binance market data and a verified account snapshot. */
export function isTraderDashboardReady(data: TraderDashboardReadiness): boolean {
  return data.source === "binance" && !data.stale && data.market.accountKnown;
}
