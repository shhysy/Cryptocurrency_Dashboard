export type DashboardAccountSource<T> =
  | { available: true; value: T }
  | { available: false; error: string };

/**
 * Market data is required to build a live dashboard; account data is optional.
 * A failed account request must never discard successfully loaded public prices.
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

  const reason = account.reason;
  return {
    market: market.value,
    account: {
      available: false,
      error: reason instanceof Error ? reason.message : String(reason),
    },
  };
}
