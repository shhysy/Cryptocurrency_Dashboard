/**
 * 关注资产。symbol 是看板内部代码；币安品种按 symbol + quote 获取行情。
 * signalOnly=true 表示只计算信号，不计入账户持仓、成本和成交记录。
 */
export interface WatchItem {
  symbol: string;
  name: string;
  color: string;
  // 非币安品种使用 Yahoo Finance 代码获取行情与周线。
  yahoo?: string;
  // 只取行情并计算信号，不读取余额/成交，不计入组合净值。
  signalOnly?: boolean;
}

export const quote = "USDT";

export const watchlist: WatchItem[] = [
  { symbol: "BTC", name: "Bitcoin", color: "#f7931a" },
  { symbol: "ETH", name: "Ethereum", color: "#8c9eff" },
  { symbol: "BNB", name: "BNB", color: "#e87ba4" },
  { symbol: "QNT", name: "Quant Network", color: "#6477d8" },
  { symbol: "CRCLB", name: "Circle", color: "#2775ca", signalOnly: true },
  { symbol: "NVDAB", name: "NVIDIA", color: "#76b900", signalOnly: true },
  { symbol: "SPCXB", name: "SpaceX", color: "#a1a1aa", signalOnly: true },
  { symbol: "PAXG", name: "黄金 (PAXG)", color: "#e8b84a" },
  { symbol: "CL", name: "原油 (WTI)", color: "#64748b", yahoo: "CL=F", signalOnly: true },
  { symbol: "9992.HK", name: "泡泡玛特", color: "#f472b6", yahoo: "9992.HK", signalOnly: true },
];
