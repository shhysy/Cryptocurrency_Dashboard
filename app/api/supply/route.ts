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

type SecFact = {
  end?: string;
  filed?: string;
  accn?: string;
  val?: number;
};

type SecCompanyFacts = {
  // companyconcept endpoint returns units at the top level.
  units?: Record<string, SecFact[]>;
  // Keep nested facts support for compatibility with companyfacts-shaped data.
  facts?: {
    dei?: Record<string, { units?: Record<string, SecFact[]> }>;
    "us-gaap"?: Record<string, { units?: Record<string, SecFact[]> }>;
  };
};

// Binance Spot market endpoints do not expose token supply fields.
// Crypto supply is fetched by the browser directly from CoinGecko.
// SEC EDGAR companyfacts is used for listed companies' shares outstanding.
const CRYPTO_IDS: Record<string, string> = {
  BTC: "bitcoin",
  BNB: "binancecoin",
  PAXG: "pax-gold",
};

// SEC CIKs: Circle Internet Group and NVIDIA Corporation.
const SEC_COMPANIES: Record<string, { cik: string; name: string }> = {
  CRCLB: { cik: "0001876042", name: "Circle Internet Group" },
  NVDAB: { cik: "0001045810", name: "NVIDIA Corporation" },
};

const SYMBOLS = ["BTC", "BNB", "PAXG", "ANTB", "QNTB", "CRCLB", "NVDAB", "SPCXB"];

const emptyStats = (symbol: string): SupplyStats => ({
  circulating: null,
  total: null,
  updatedAt: null,
  kind: CRYPTO_IDS[symbol] ? "crypto" : "company",
  unit: CRYPTO_IDS[symbol] ? symbol : "股",
  source: CRYPTO_IDS[symbol] ? "CoinGecko" : "SEC EDGAR",
});

/**
 * Return the latest cover-page shares-outstanding value(s) from SEC companyfacts.
 * For multi-class issuers such as Circle, distinct class values in the same filing
 * are added together. Public float shares are not inferred from public-float market
 * value; SEC filings do not consistently provide a directly comparable share count.
 */
function latestSharesOutstanding(payload: SecCompanyFacts): { shares: number | null; filed: string | null } {
  const concepts = [
    payload.facts?.dei?.EntityCommonStockSharesOutstanding,
    payload.facts?.["us-gaap"]?.EntityCommonStockSharesOutstanding,
  ].filter(Boolean);

  const facts = [
    ...Object.values(payload.units ?? {}).flat(),
    ...concepts.flatMap((concept) => Object.values(concept?.units ?? {}).flat()),
  ].filter((fact) => typeof fact.val === "number" && fact.val > 0 && fact.end);

  if (!facts.length) return { shares: null, filed: null };

  facts.sort((a, b) => (b.filed ?? "").localeCompare(a.filed ?? ""));
  const latest = facts[0];
  return {
    // This SEC concept represents the entity-wide cover-page share count;
    // do not sum repeated comparative facts from the same filing.
    shares: latest.val!,
    filed: latest.filed ?? latest.end ?? null,
  };
}

async function fetchSecShares(company: { cik: string; name: string }) {
  // Query only the shares-outstanding concept instead of downloading the
  // multi-megabyte companyfacts file. This also avoids Next.js' 2 MB data-cache
  // item limit.
  const url = `https://data.sec.gov/api/xbrl/companyconcept/CIK${company.cik}/dei/EntityCommonStockSharesOutstanding.json`;
  const response = await fetch(url, {
    cache: "no-store",
    headers: {
      accept: "application/json",
      "User-Agent": "Cryptocurrency_Dashboard/1.0 (SEC EDGAR data access)",
    },
  });
  if (!response.ok) throw new Error(`SEC ${company.name} HTTP ${response.status}`);

  const facts = (await response.json()) as SecCompanyFacts;
  return latestSharesOutstanding(facts);
}

export async function GET() {
  const data: Record<string, SupplyStats> = Object.fromEntries(
    SYMBOLS.map((symbol) => [symbol, emptyStats(symbol)]),
  );

  await Promise.all(
    Object.entries(SEC_COMPANIES).map(async ([assetSymbol, company]) => {
      try {
        const result = await fetchSecShares(company);
        if (result.shares === null) {
          console.warn(`[supply] SEC ${company.name}: shares outstanding not found in companyfacts`);
          return;
        }
        data[assetSymbol] = {
          // SEC reports public-float market value, not a consistently available
          // public-float share count. Keep this null rather than inventing a number.
          circulating: null,
          total: result.shares,
          updatedAt: result.filed,
          kind: "company",
          unit: "股",
          source: "SEC EDGAR",
        };
      } catch (error) {
        console.error(`[supply] SEC ${company.name} unavailable:`, error);
      }
    }),
  );

  return NextResponse.json(data, {
    headers: { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=3600" },
  });
}
