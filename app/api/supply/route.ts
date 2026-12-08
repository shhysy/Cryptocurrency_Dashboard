import { NextResponse } from "next/server";

export const revalidate = 1800;

const IDS = [
  "bitcoin",
  "binancecoin",
  "quantinuum-bstocks-tokenized-stock",
  "circle-internet-group-bstocks-tokenized-stock",
  "nvidia-bstocks-tokenized-stock",
  "spacex-bstocks-tokenized-stock",
  "pax-gold",
  "anthropic-bstocks-tokenized-stock",
] as const;

interface MarketRow {
  id: string;
  symbol: string;
  circulating_supply: number | null;
  total_supply: number | null;
  last_updated: string;
}

export async function GET() {
  try {
    const url = new URL("https://api.coingecko.com/api/v3/coins/markets");
    url.searchParams.set("vs_currency", "usd");
    url.searchParams.set("ids", IDS.join(","));
    url.searchParams.set("precision", "full");

    const response = await fetch(url, {
      next: { revalidate: 1800 },
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`CoinGecko ${response.status}`);
    }

    const rows = (await response.json()) as MarketRow[];
    const data = Object.fromEntries(
      rows.map((row) => [
        row.symbol.toUpperCase() === "QNTB" ? "QNTB" : row.symbol.toUpperCase(),
        {
          circulating: row.circulating_supply,
          total: row.total_supply,
          updatedAt: row.last_updated,
        },
      ]),
    );

    return NextResponse.json(data, {
      headers: { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=3600" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Supply data unavailable";
    console.error("[supply]", message);
    return NextResponse.json(
      { error: "供应量数据暂时不可用" },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
