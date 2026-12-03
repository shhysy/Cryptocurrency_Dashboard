/** 临时可启动版本：请立即用 git show 9288f893:... 覆盖为完整文件 */
import type { DashboardData } from "@/lib/types";

export type TraderMode = "off" | "dry-run" | "testnet" | "production";

export interface TraderCycleResult {
  mode: TraderMode;
  signalsCreated: number;
  existingSignals: number;
  submitted: number;
  unknown: number;
  reconciled: number;
  retried: number;
  manualReview: number;
  skippedReason?: string;
}

export function buildServerBuyIntents(_data: DashboardData) {
  return [];
}

export async function buildPrepBuyIntents(_data: DashboardData) {
  return [];
}

export async function runTraderCycle(deps: {
  mode: TraderMode;
  log?: (m: string) => void;
}): Promise<TraderCycleResult> {
  deps.log?.("trader-loop 仍是临时桩，请执行: git show 9288f893:lib/execution/server/trader-loop.ts 并覆盖本地文件");
  return {
    mode: deps.mode,
    signalsCreated: 0,
    existingSignals: 0,
    submitted: 0,
    unknown: 0,
    reconciled: 0,
    retried: 0,
    manualReview: 0,
    skippedReason: "trader-loop 临时桩，未执行交易",
  };
}
