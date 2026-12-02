import { describe, expect, it } from "vitest";
import { settleDashboardCoreSources } from "./dashboard-source-settlement";

describe("dashboard core source isolation", () => {
  it("keeps real market data when the optional account source fails", async () => {
    const result = await settleDashboardCoreSources(
      Promise.resolve({ BTCUSDT: { price: 92000, change24h: 0.02 } }),
      Promise.reject(new Error("Binance 502 [testnet.binance.vision/api/v3/time]")),
    );

    expect(result.market.BTCUSDT.price).toBe(92000);
    expect(result.account).toEqual({
      available: false,
      error: "Binance 502 [testnet.binance.vision/api/v3/time]",
    });
  });


  it("handles an account rejection immediately while market data is still pending", async () => {
    let resolveMarket!: (value: { BTCUSDT: { price: number; change24h: number } }) => void;
    const marketPromise = new Promise<{ BTCUSDT: { price: number; change24h: number } }>((resolve) => {
      resolveMarket = resolve;
    });
    const accountPromise = Promise.reject(new Error("server time sync timed out"));

    // Let the account promise reject before the required market source resolves.
    await Promise.resolve();
    resolveMarket({ BTCUSDT: { price: 92000, change24h: 0.02 } });

    const result = await settleDashboardCoreSources(marketPromise, accountPromise);
    expect(result.market.BTCUSDT.price).toBe(92000);
    expect(result.account).toEqual({ available: false, error: "server time sync timed out" });
  });

  it("still rejects the dashboard core when public market data fails", async () => {
    await expect(
      settleDashboardCoreSources(
        Promise.reject(new Error("public market endpoint unavailable")),
        Promise.resolve({ USDT: 100 }),
      ),
    ).rejects.toThrow("public market endpoint unavailable");
  });

  it("returns both sources when market and account data succeed", async () => {
    const result = await settleDashboardCoreSources(
      Promise.resolve({ BTCUSDT: { price: 92000, change24h: 0.02 } }),
      Promise.resolve({ USDT: 100 }),
    );

    expect(result.market.BTCUSDT.price).toBe(92000);
    expect(result.account).toEqual({ available: true, value: { USDT: 100 } });
  });
});
