import { NextResponse } from "next/server";

export const revalidate = 1800;

type SupplyStats = {
  circulating: number | null;
  total: number | null;
  updatedAt: string | null;
  kind: "crypto" | "company";
  unit: string;
  source: string;
};

type CoinGeckoRow = {
  id: string;
  circulating_supply: number | null;
  total_supply: number | null;
  last_updated: string;
};

type FmpFloatRow = {
  symbol: string;
  date?: string;
  floatShares?: number | null;
  outstandingShares?: number | null;
  freeFloat?: number | null;
  source?: string;
};

// Binance Spot market endpoints do not expose token supply fields.
// Use CoinGecko for crypto token supply, and FMP for listed companies' share counts.
const CRYPTO_IDS: Record<string, string> = {
  BTC: "bitcoin",
  BNB: "binancecoin",
  PAXG: "pax-gold",
};

// Only map assets to verified, publicly listed underlying-company tickers.
// Anthropic, Quantinuum and SpaceX are private companies; their company share
// counts are not available from the ordinary listed-equity Shares Float API.
const COMPANY_TICKERS: Record<string, string> = {
  CRCLB: "CRCL",
  NVDAB: "NVDA",
};

const SYMBOLS = ["BTC", "BNB", "PAXG", "ANTB", "QNTB", "CRCLB", "NVDAB", "SPCXB"];

const emptyStats = (symbol: string): SupplyStats => ({
  circulating: null,
  total: null,
  updatedAt: null,
  kind: CRYPTO_IDS[symbol] ? "crypto" : "company",
  unit: CRYPTO_IDS[symbol] ? symbol : "股",
  source: CRYPTO_IDS[symbol] ? "CoinGecko" : "FMP",
});

export async function GET() {
  const data: Record<string, SupplyStats> = Object.fromEntries(
    SYMBOLS.map((symbol) => [symbol, emptyStats(symbol)]),
  );

  // Crypto token supply.
  try {
    const ids = Object.values(CRYPTO_IDS).join(",");
    const url = new URL("https://api.coingecko.com/api/v3/coins/markets");
    url.searchParams.set("vs_currency", "usd");
    url.searchParams.set("ids", ids);
    url.searchParams.set("precision", "full");
    const response = await fetch(url, {
      next: { revalidate: 1800 },
      headers: { accept: "application/json" },
    });
    if (!response.ok) throw new Error(`CoinGecko ${response.status}`);
    const rows = (await response.json()) as CoinGeckoRow[];
    for (const row of rows) {
      const symbol = Object.entries(CRYPTO_IDS).find(([, id]) => id === row.id)?.[0];
      if (!symbol) continue;
      data[symbol] = {
        circulating: row.circulating_supply,
        total: row.total_supply,
        updatedAt: row.last_updated,
        kind: "crypto",
        unit: symbol,
        source: "CoinGecko",
      };
    }
  } catch (error) {
    console.error("[supply] crypto supply unavailable:", error);
  }

  // Listed US companies' shares outstanding and public float.
  const fmpKey = process.env.FMP_API_KEY;
  if (fmpKey) {
    await Promise.all(
      Object.entries(COMPANY_TICKERS).map(async ([assetSymbol, companySymbol]) => {
        try {
          const url = new URL("https://financialmodelingprep.com/stable/shares-float");
          url.searchParams.set("symbol", companySymbol);
          url.searchParams.set("apikey", fmpKey);
          const response = await fetch(url, {
            next: { revalidate: 86400 },
            headers: { accept: "application/json" },
          });
          if (!response.ok) throw new Error(`FMP ${companySymbol} ${response.status}`);
          const rows = (await response.json()) as FmpFloatRow[];
          const row = rows.find((item) => item.symbol?.toUpperCase() === companySymbol);
          if (!row) return;
          data[assetSymbol] = {
            circulating: typeof row.floatShares === "number" ? row.floatShares : null,
            total: typeof row.outstandingShares === "number" ? row.outstandingShares : null,
            updatedAt: row.date ?? null,
            kind: "company",
            unit: "股",
            source: "FMP",
          };
        } catch (error) {
          console.error(`[supply] FMP ${companySymbol} unavailable:`, error);
        }
      }),
    );
  } else {
    console.warn("[supply] FMP_API_KEY is not configured; company share counts are unavailable.");
  }

  return NextResponse.json(data, {
    headers: { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=3600" },
  });
}
