/** 临时占位：请立即执行 node scripts/restore-engine-full.mjs 恢复完整策略引擎 */
export const isCore = (symbol: string) => ["BTC", "PAXG"].includes(symbol);
export function calculateTakeProfitQty(a: number, b: number, r: number): number {
  if (![a, b, r].every(Number.isFinite) || a <= 0 || b <= 0 || r <= 0 || r > 1) return 0;
  return Math.min(a * r, b);
}
export function btcMarketState(): null { return null; }
export function stableItems(): null { return null; }
export function findHead(): null { return null; }
export function evaluateCoin(input: any, ctx: any): any {
  return {
    symbol: input?.symbol ?? "?",
    group: "alt",
    score: 0,
    tag: "观望",
    reasons: [{ key: "engine", text: "策略引擎文件损坏，请运行 node scripts/restore-engine-full.mjs" }],
    metrics: {},
    action: { kind: "none", label: "", side: "none", plannedUsdt: null, usdt: null, qty: null, sellPct: null, limits: [], blocked: ["引擎待恢复"], notes: [] },
  };
}
export function buildVerdict(signals: any[]): any {
  return { kind: "none", primary: null, others: signals ?? [], reasons: [] };
}
