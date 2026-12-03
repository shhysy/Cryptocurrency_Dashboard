/**
 * 在已恢复的 trader-loop / sell-execution 上接入挂单受理邮件。
 * 用法：node scripts/apply-order-mail-patch.mjs
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

function patch(rel, transform) {
  const path = join(root, rel);
  if (!existsSync(path)) {
    console.error("缺少文件:", rel);
    process.exit(1);
  }
  const before = readFileSync(path, "utf8");
  if (before.trim() === "PLACEHOLDER" || before.includes("RESTORE_FAILED") || before.length < 500) {
    console.error(rel, "内容损坏或过短，请先用 git show 9288f893:... 恢复该文件");
    process.exit(1);
  }
  const after = transform(before);
  if (after === before) {
    console.log("无需修改或已打过补丁:", rel);
    return;
  }
  writeFileSync(path, after);
  console.log("已打补丁:", rel);
}

patch("lib/execution/server/trader-loop.ts", (t) => {
  if (!t.includes("dispatchOrderAcceptedMail")) {
    t = t.replace(
      'import { dispatchTradeFillMail } from "./trade-fill-mail.server";',
      'import { dispatchOrderAcceptedMail, dispatchTradeFillMail } from "./trade-fill-mail.server";',
    );
  }
  if (t.includes("挂单邮件已发送")) return t;
  const marker = "log(`Testnet BUY已返回受理响应：${intent.symbol}，clientOrderId=${clientOrderId}；等待只读查单与成交核对`);";
  if (!t.includes(marker)) {
    console.error("找不到 BUY 受理日志标记，请确认 trader-loop.ts 版本");
    process.exit(1);
  }
  return t.replace(
    marker,
    marker + `
      try {
        const accepted = await dispatchOrderAcceptedMail({
          side: "BUY",
          symbol: intent.symbol,
          clientOrderId,
          amount: intent.amount,
          strategyTier: intent.strategyTier ?? null,
        });
        if (accepted.sent) log(\`挂单邮件已发送：\${intent.symbol} BUY\`);
        else if (accepted.reason) log(\`挂单邮件未发送：\${accepted.reason}\`);
      } catch (mailErr) {
        log(\`挂单邮件异常：\${mailErr instanceof Error ? mailErr.message : "未知"}\`);
      }`,
  );
});

patch("lib/execution/server/sell-execution.ts", (t) => {
  if (!t.includes('from "./trade-fill-mail.server"')) {
    const lines = t.split(/(?<=\n)/);
    let at = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("import ")) at = i + 1;
    }
    lines.splice(at, 0, 'import { dispatchOrderAcceptedMail } from "./trade-fill-mail.server";\n');
    t = lines.join("");
  }
  if (t.includes("挂单邮件已发送")) return t;
  const marker = "log(`SELL已收到交易所响应：${pair} clientOrderId=${clientOrderId}，等待只读成交核验`);";
  if (!t.includes(marker)) {
    console.error("找不到 SELL 受理日志标记，请确认 sell-execution.ts 版本");
    process.exit(1);
  }
  return t.replace(
    marker,
    marker + `
        try {
          const accepted = await dispatchOrderAcceptedMail({
            side: "SELL",
            symbol: pair,
            clientOrderId,
            amount: String(preflight.quantity),
            strategyTier: null,
          });
          if (accepted.sent) log(\`挂单邮件已发送：\${pair} SELL\`);
          else if (accepted.reason) log(\`挂单邮件未发送：\${accepted.reason}\`);
        } catch (mailErr) {
          log(\`挂单邮件异常：\${mailErr instanceof Error ? mailErr.message : "未知"}\`);
        }`,
  );
});

console.log("完成：挂单受理邮件已接入。请 npm.cmd run dev 重启。");
