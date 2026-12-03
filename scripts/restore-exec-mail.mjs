import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

function restore(name, rel) {
  const dir = join(process.cwd(), "scripts/data", name);
  const parts = readdirSync(dir).filter((f) => /^\d+$/.test(f)).sort((a, b) => Number(a) - Number(b));
  const b64 = parts.map((f) => readFileSync(join(dir, f), "utf8").trim()).join("");
  const buf = Buffer.from(b64, "base64");
  if (buf.length < 1000 || !buf.toString("utf8").includes("dispatchOrderAcceptedMail")) {
    console.error("[restore] invalid", rel, buf.length);
    process.exit(1);
  }
  writeFileSync(join(process.cwd(), rel), buf);
  console.log("[restore]", rel, buf.length);
}

restore("se-b64", "lib/execution/server/sell-execution.ts");
restore("tl-b64", "lib/execution/server/trader-loop.ts");
console.log("[restore] 完成：挂单+成交邮件接线已恢复");
