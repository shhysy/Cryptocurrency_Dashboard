/**
 * 应用「同轮多币连续买入」补丁到 sqlite-store（若尚未包含）。
 * 用法: node scripts/ensure-multi-buy-lock.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const path = join(process.cwd(), "lib/execution/server/sqlite-store.ts");
let t = readFileSync(path, "utf8");

if (t.includes("async releaseAccountLockAfterSubmit")) {
  console.log("[multi-buy] sqlite-store 已包含放锁逻辑");
  process.exit(0);
}

const oldClaim = `      if (this.get("SELECT intent_id FROM account_lock WHERE singleton = 1")) return null;
      // 账户锁或预留表若出现不一致，不能因为锁缺失就继续下一笔交易。
      const unresolved = this.get(
        \`SELECT intent_id FROM order_intents
         WHERE state IN ('reserved', 'submitting', 'unknown', 'reconciling', 'partial_open', 'manual_review')
         LIMIT 1\`,
      );
      const orphanReservation = this.get(
        "SELECT reservation_id FROM reservations WHERE state IN ('reserved', 'manual_review') LIMIT 1",
      );
      if (unresolved || orphanReservation) return null;
`;

const newClaim = `      // 仅挡住「已领未提交」与人工复核；已向交易所提交的订单不占用下单名额，便于同轮多币连续买入。
      const blocking = this.get(
        \`SELECT intent_id FROM order_intents
         WHERE state IN ('reserved', 'manual_review')
         LIMIT 1\`,
      );
      if (blocking) return null;
      const lockRow = this.get("SELECT intent_id, attempt FROM account_lock WHERE singleton = 1");
      if (lockRow) {
        const lockedIntent = this.get("SELECT state FROM order_intents WHERE intent_id = ?", String(lockRow.intent_id));
        const st = lockedIntent ? String(lockedIntent.state) : "";
        if (st === "reserved" || st === "") return null;
        this.run("DELETE FROM account_lock WHERE singleton = 1 AND intent_id = ?", String(lockRow.intent_id));
      }
`;

if (!t.includes("SELECT intent_id FROM account_lock WHERE singleton = 1\")) return null")) {
  // fallback match without exact whitespace
}

if (!t.includes(oldClaim)) {
  console.error("[multi-buy] 无法匹配 claimIntent 旧代码，请确认分支为 gpt 最新");
  process.exit(1);
}
t = t.replace(oldClaim, newClaim);

const method = `
  /** 交易所已受理后释放账户总锁，使下一笔可立刻领取；本笔仍靠 clientOrderId 只读对账。 */
  async releaseAccountLockAfterSubmit(input: {
    intentId: string;
    attempt: number;
    leaseToken: string;
    now: number;
  }): Promise<void> {
    const { intentId, attempt, leaseToken, now } = input;
    if (!validTime(now) || !Number.isSafeInteger(attempt) || attempt <= 0) {
      throw new Error("释放账户锁参数无效");
    }
    this.transaction(() => {
      const lock = this.get(
        "SELECT * FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        intentId, attempt, leaseToken,
      );
      if (!lock) return;
      this.run(
        "DELETE FROM account_lock WHERE singleton = 1 AND intent_id = ? AND attempt = ? AND lease_token = ?",
        intentId, attempt, leaseToken,
      );
      this.run(
        "INSERT INTO audit_events(intent_id, event_type, created_at) VALUES (?, 'account_lock_released_after_submit', ?)",
        intentId, now,
      );
    });
  }

`;

const finAnchor = "  async finalizeReconciledOrder(input: FinalizeReconciledOrderInput): Promise<ServerExecutionIntent> {";
if (!t.includes(finAnchor)) {
  console.error("[multi-buy] 找不到 finalizeReconciledOrder");
  process.exit(1);
}
t = t.replace(finAnchor, method + finAnchor);

const oldLock = `      if (!lock || Number(lock.lease_until) <= now) throw new Error("账户锁或租约不匹配/已过期，拒绝终态结算");
`;
const newLock = `      const attemptLease = this.get(
        "SELECT * FROM order_attempts WHERE intent_id = ? AND attempt = ? AND lease_token = ?",
        input.intentId, input.attempt, input.leaseToken,
      );
      if (!lock && !attemptLease) throw new Error("账户锁与attempt租约均不匹配，拒绝终态结算");
      if (lock && Number(lock.lease_until) <= now) throw new Error("账户锁或租约不匹配/已过期，拒绝终态结算");
`;
if (!t.includes(oldLock)) {
  console.error("[multi-buy] 无法匹配 finalize 锁检查");
  process.exit(1);
}
t = t.replace(oldLock, newLock);

const oldRes = `      if (!reservation || reservation.state !== "reserved" ||
          reservation.asset !== expectedAsset || lock.asset !== expectedAsset ||
          compareDecimal(String(lock.reserved_amount), String(reservation.amount)) !== 0 ||
          compareDecimal(String(reservation.amount), intent.amount) !== 0) {
        throw new Error("资金预留与订单方向/金额不一致");
      }
`;
const newRes = `      if (!reservation || reservation.state !== "reserved" ||
          reservation.asset !== expectedAsset ||
          compareDecimal(String(reservation.amount), intent.amount) !== 0) {
        throw new Error("资金预留与订单方向/金额不一致");
      }
      if (lock && (lock.asset !== expectedAsset ||
          compareDecimal(String(lock.reserved_amount), String(reservation.amount)) !== 0)) {
        throw new Error("账户锁预留与订单金额不一致");
      }
`;
if (t.includes(oldRes)) t = t.replace(oldRes, newRes);

writeFileSync(path, t);
console.log("[multi-buy] sqlite-store 已写入同轮连续买入放锁逻辑");
