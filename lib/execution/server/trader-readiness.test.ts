import { describe, expect, it } from "vitest";
import { isTraderDashboardReady } from "./trader-readiness";

describe("Trader dashboard readiness gate", () => {
  it("allows only fresh Binance market data with a known account", () => {
    expect(isTraderDashboardReady({
      source: "binance", stale: false, market: { accountKnown: true },
    })).toBe(true);
  });

  it("blocks mock data, stale market data, and unavailable account snapshots", () => {
    expect(isTraderDashboardReady({
      source: "mock", stale: false, market: { accountKnown: true },
    })).toBe(false);
    expect(isTraderDashboardReady({
      source: "binance", stale: true, market: { accountKnown: true },
    })).toBe(false);
    expect(isTraderDashboardReady({
      source: "binance", stale: false, market: { accountKnown: false },
    })).toBe(false);
  });
});
