export type DashboardAccountSource<T> =
  | { available: true; value: T }
  | { available: false; error: string };

/**
 * Market data is required to build a live dashboard; account data is optional.
 * Attach rejection handlers to BOTH promises immediately. Waiting for market
 * first can otherwise leave a fast-rejecting account promise temporarily
 * unhandled while the market request is still pending.
 */
export async function settleDashboardCoreSources<TMarket, TAccount>(
  marketPromise: Promise<TMarket>,
  accountPromise: Promise<TAccount>,
): Promise<{ market: TMarket; account: DashboardAccountSource<TAccount> }> {
  const [market, account] = await Promise.allSettled([marketPromise, accountPromise]);

  if (market.status === "rejected") throw market.reason;

  if (account.status === "fulfilled") {
    return { market: market.value, account: { available: true, value: account.value } };
  }

  return {
    market: market.value,
    account: {
      available: false,
      error: account.reason instanceof Error ? account.reason.message : String(account.reason),
    },
  };
}
