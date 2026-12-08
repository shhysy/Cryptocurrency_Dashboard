import { NextResponse } from "next/server";

export const revalidate = 1800;

// CoinGecko IDs verified for assets with a public coin listing.
// Binance bStocks tickers (ANTB/QNTB/CRCLB/NVDAB/SPCXB) are not assumed
// to be the underlying company's share count or token supply.
const COINS: Record<string, string> = {
  bitcoin: "BTC",
  binancecoin: "BNB",
  "pax-gold": "PAXG",
};

interface MarketRow {
  id: string;
  circulating_supply: number | null;
  total_supply: number | null;
  last_updated: string;
}

export async function GET() {
  const data: Record<string, { circulating: number | null; total: number | null; updatedAt: string | null }> =
    Object.fromEntries(
      ["BTC", "BNB", "ANTB", "QNTB", "CRCLB", "NVDAB", "SPCXB", "PAXG"].map((symbol) => [
        symbol,
        { circulating: null, total: null, updatedAt: null },
      ]),
    );

  try {
    const url = new URL("https://api.coingecko.com/api/v3/coins/markets");
    url.searchParams.set("vs_currency", "usd");
    url.searchParams.set("ids", Object.keys(COINS).join(","));
    url.searchParams.set("precision", "full");
    const response = await fetch(url, {
      next: { revalidate: 1800 },
      headers: { accept: "application/json" },
    });
    if (!response.ok) throw new Error(`CoinGecko ${response.status}`);
    const rows = (await response.json()) as MarketRow[];
    for (const row of rows) {
      const symbol = COINS[row.id];
      if (!symbol) continue;
      data[symbol] = {
        circulating: row.circulating_supply,
        total: row.total_supply,
        updatedAt: row.last_updated,
      };
    }
  } catch (error) {
    console.error("[supply] CoinGecko supply unavailable:", error);
  }

  return NextResponse.json(data, {
    headers: { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=3600" },
  });
}
