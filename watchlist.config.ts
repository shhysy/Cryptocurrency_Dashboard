/**
 * 关注资产。symbol 是看板内部代码；币安品种按 symbol + quote 获取行情。
 * signalOnly=true 表示只计算信号，不计入账户持仓、成本和成交记录。
 */
export interface WatchItem {
  symbol: string;
  name: string;
  color: string;
  // Binance 行情代码与看板内部 symbol 不同时使用，例如 QNT -> QNTB。
  marketSymbol?: string;
  // 非币安品种使用 Yahoo Finance 代码获取行情与周线。
  yahoo?: string;
  // 只取行情并计算信号，不读取余额/成交，不计入组合净值。
  signalOnly?: boolean;
  category: "crypto" | "stock" | "metal";
  marketType?: "futures";
}

export const quote = "USDT";

export const watchlist: WatchItem[] = [
  { symbol: "BTC", name: "Bitcoin", color: "#f7931a", category: "crypto" },
  { symbol: "BNB", name: "BNB", color: "#e87ba4", category: "crypto" },
  { symbol: "ETH", name: "Ethereum", color: "#627eea", category: "crypto" },
  { symbol: "UNI", name: "Uniswap", color: "#ff007a", category: "crypto" },
  { symbol: "LINK", name: "Chainlink", color: "#2a5ada", category: "crypto" },
  { symbol: "SOL", name: "Solana", color: "#9945ff", category: "crypto" },
  { symbol: "AAVE", name: "Aave", color: "#b6509e", category: "crypto" },
  { symbol: "XRP", name: "XRP", color: "#23292f", category: "crypto" },
  { symbol: "ANTB", name: "Anthropic", color: "#d97757", category: "stock" },
  { symbol: "QNTB", name: "Quantinuum", color: "#6477d8", category: "stock" },
  { symbol: "CRCLB", name: "Circle", color: "#2775ca", category: "stock" },
  { symbol: "NVDAB", name: "NVIDIA", color: "#76b900", category: "stock" },
  { symbol: "SPCXB", name: "SpaceX", color: "#a1a1aa", category: "stock" },
  { symbol: "MSFTB", name: "微软 (bStocks)", marketSymbol: "MSFTB", color: "#00a4ef", category: "stock" },
  { symbol: "ASMLB", name: "阿斯麦 (bStocks)", marketSymbol: "ASMLB", color: "#2f5597", category: "stock" },
  { symbol: "ISRG", name: "直觉外科", yahoo: "ISRG", color: "#00a88f", category: "stock" },
  { symbol: "PAXG", name: "黄金 (PAXG)", color: "#e8b84a", category: "metal" },
  { symbol: "XAU", name: "黄金 (币安合约)", marketSymbol: "XAUUSDT", marketType: "futures", signalOnly: true, color: "#d4af37", category: "metal" },
  { symbol: "XAG", name: "白银", marketSymbol: "XAGUSDT", marketType: "futures", signalOnly: true, color: "#a8b0bb", category: "metal" },
  { symbol: "XPT", name: "铂金", marketSymbol: "XPTUSDT", marketType: "futures", signalOnly: true, color: "#b8c4d4", category: "metal" },
  { symbol: "XPD", name: "钯金", marketSymbol: "XPDUSDT", marketType: "futures", signalOnly: true, color: "#8b929c", category: "metal" },
];
