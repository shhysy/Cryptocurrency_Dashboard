import companySnapshot from "@/data/company-shares.snapshot.json";
import type { SupplyStats } from "./types";

const CSV_URL = "https://raw.githubusercontent.com/shhysy/Cryptocurrency_Dashboard/main/data/company-shares.csv";
const COINGECKO_URL = "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=bitcoin%2Cbinancecoin%2Cethereum%2Cuniswap%2Cchainlink%2Csolana%2Caave%2Cripple%2Cpax-gold&precision=full";

type CoinGeckoRow = {
  id: string;
  circulating_supply: number | null;
  total_supply: number | null;
  last_updated?: string;
};

const SYMBOL_BY_ID: Record<string, string> = {
  bitcoin: "BTC",
  binancecoin: "BNB",
  ethereum: "ETH",
  uniswap: "UNI",
  chainlink: "LINK",
  solana: "SOL",
  aave: "AAVE",
  ripple: "XRP",
  "pax-gold": "PAXG",
};

const positiveNumber = (value: string | undefined): number | null => {
  if (!value?.trim()) return null;
  const n = Number(value.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** CSV supplies the company values and fallback snapshots; CoinGecko live data takes priority for crypto. */
export async function fetchSupplyData(): Promise<Record<string, SupplyStats>> {
  const [csvResult, cryptoResult] = await Promise.allSettled([
    fetch(CSV_URL, { cache: "no-store", headers: { accept: "text/csv" } }).then(async (r) => {
      if (!r.ok) throw new Error(`GitHub supply CSV HTTP ${r.status}`);
      return r.text();
    }),
    fetch(COINGECKO_URL, { cache: "no-store", headers: { accept: "application/json" } }).then(async (r) => {
      if (!r.ok) throw new Error(`CoinGecko HTTP ${r.status}`);
      return r.json() as Promise<CoinGeckoRow[]>;
    }),
  ]);

  // 内置股本快照兜底，GitHub 跨域或网络失败时仍可显示公司数据。
  const result: Record<string, SupplyStats> = { ...companySnapshot } as Record<string, SupplyStats>;
  if (csvResult.status === "fulfilled") {
    const lines = csvResult.value.trim().split(/\r?\n/);
    const headers = lines.shift()?.split(",") ?? [];
    const col = (name: string) => headers.indexOf(name);
    for (const line of lines) {
      if (!line.trim()) continue;
      // CSV 中可能带逗号的 note 位于最后一列；所需字段均在其前面。
      const fields = line.split(",");
      const symbol = fields[col("symbol")]?.trim();
      if (!symbol) continue;
      const kind = fields[col("asset_type")]?.trim();
      const circulating = positiveNumber(fields[col("public_float_shares")]);
      const total = positiveNumber(fields[col("shares_outstanding")]);
      result[symbol] = {
        circulating,
        total,
        updatedAt: fields[col("as_of")]?.trim() || null,
        kind: kind === "company" ? "company" : "crypto",
        unit: kind === "company" ? "股" : symbol,
        source: fields[col("float_source")]?.trim() || fields[col("shares_source")]?.trim() || "GitHub CSV",
      };
    }
  } else {
    console.warn("[supply] GitHub CSV load failed:", csvResult.reason);
  }

  if (cryptoResult.status === "fulfilled") {
    for (const row of cryptoResult.value) {
      const symbol = SYMBOL_BY_ID[row.id];
      if (!symbol) continue;
      result[symbol] = {
        circulating: row.circulating_supply,
        total: row.total_supply,
        updatedAt: row.last_updated ?? null,
        kind: "crypto",
        unit: symbol,
        source: "CoinGecko 实时数据",
      };
    }
  } else {
    console.warn("[supply] CoinGecko load failed; using CSV snapshots:", cryptoResult.reason);
  }
  return result;
}
