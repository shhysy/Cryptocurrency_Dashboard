/**
 * 服务端预备订单持久化：头仓成交后写入 data/prep-plans/。
 * Trader 按 pending 补仓/备用金触发价自动生成后续 BUY 意图。
 */
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  buildInitialPrepPlan,
  type PrepPlan,
  type PrepOrderRow,
  validatePrepPlan,
} from "../prep-orders";
import { prepPlanToCsv } from "../prep-orders-csv";

function plansDir(): string {
  return process.env.TRADER_PREP_DIR ?? join(process.cwd(), "data", "prep-plans");
}

function jsonPath(symbol: string): string {
  return join(plansDir(), `${symbol.toUpperCase()}.json`);
}

function csvPath(symbol: string): string {
  return join(plansDir(), `${symbol.toUpperCase()}_prep.csv`);
}

export async function savePrepPlan(plan: PrepPlan): Promise<{ jsonPath: string; csvPath: string }> {
  const errs = validatePrepPlan(plan);
  if (errs.length) throw new Error("预备计划校验失败: " + errs.join("; "));
  await mkdir(plansDir(), { recursive: true, mode: 0o700 });
  const jp = jsonPath(plan.symbol);
  const cp = csvPath(plan.symbol);
  await writeFile(jp, JSON.stringify(plan, null, 2), { encoding: "utf8", mode: 0o600 });
  await writeFile(cp, "\uFEFF" + prepPlanToCsv(plan), { encoding: "utf8", mode: 0o600 });
  return { jsonPath: jp, csvPath: cp };
}

export async function loadPrepPlan(symbol: string): Promise<PrepPlan | null> {
  try {
    const raw = await readFile(jsonPath(symbol), "utf8");
    const plan = JSON.parse(raw) as PrepPlan;
    if (!plan || plan.symbol !== symbol.toUpperCase()) return null;
    return plan;
  } catch {
    return null;
  }
}

export async function listPrepPlans(): Promise<PrepPlan[]> {
  try {
    const dir = plansDir();
    const files = await readdir(dir);
    const plans: PrepPlan[] = [];
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      const symbol = f.replace(/\.json$/i, "");
      const plan = await loadPrepPlan(symbol);
      if (plan) plans.push(plan);
    }
    return plans;
  } catch {
    return [];
  }
}

/** 头仓成交后生成补仓1–4 + 备用金 + 止盈，并落盘 JSON/CSV */
export async function createPrepPlanAfterHeadFill(input: {
  symbol: string;
  headPrice: number;
  avgCost?: number;
  now?: number;
}): Promise<PrepPlan> {
  const plan = buildInitialPrepPlan({
    symbol: input.symbol,
    headPrice: input.headPrice,
    avgCost: input.avgCost,
    now: input.now,
  });
  await savePrepPlan(plan);
  return plan;
}

/** 某档补仓/备用金成交后标记 done */
export async function markPrepOrderDone(input: {
  symbol: string;
  orderId: string;
  now?: number;
}): Promise<PrepPlan | null> {
  const plan = await loadPrepPlan(input.symbol);
  if (!plan) return null;
  const now = input.now ?? Date.now();
  let changed = false;
  const orders: PrepOrderRow[] = plan.orders.map((row) => {
    if (row.id !== input.orderId || row.status !== "pending") return row;
    changed = true;
    return { ...row, status: "done" as const, updatedAt: now };
  });
  if (!changed) return plan;
  const next = { ...plan, orders };
  await savePrepPlan(next);
  return next;
}
