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
  const market = await marketPromise.then(
    (value) => ({ ok: true as const, value }),
    (reason: unknown) => ({ ok: false as const, reason }),
  );
  const account = await accountPromise.then(
    (value) => ({ ok: true as const, value }),
    (reason: unknown) => ({ ok: false as const, reason }),
  );
  if (!market.ok) throw market.reason;

  if (account.ok) {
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
