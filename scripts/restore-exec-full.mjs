import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

function restore(name, rel) {
  const dir = join(process.cwd(), "scripts/data", name);
  const parts = readdirSync(dir).filter((f) => /^\d+$/.test(f)).sort((a, b) => Number(a) - Number(b));
  const b64 = parts.map((f) => readFileSync(join(dir, f), "utf8").trim()).join("");
  const buf = Buffer.from(b64, "base64");
  const text = buf.toString("utf8");
  if (buf.length < 1000 || text.includes("PLACEHOLDER") || !text.includes("export async function")) {
    console.error("[restore] invalid", rel, buf.length);
    process.exit(1);
  }
  writeFileSync(join(process.cwd(), rel), buf);
  console.log("[restore]", rel, buf.length, "bytes");
}

restore("tl-b64", "lib/execution/server/trader-loop.ts");
restore("se-b64", "lib/execution/server/sell-execution.ts");
console.log("[restore] trader-loop + sell-execution 已从分片恢复（含挂单邮件）");
