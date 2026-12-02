/**
 * 从已知完好的历史提交恢复 lib/binance.ts
 * 用法（在项目根目录）: node scripts/restore-binance.mjs
 */
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(root, "lib", "binance.ts");
const url =
  "https://raw.githubusercontent.com/shhysy/Cryptocurrency_Dashboard/1f75c67861d1cf68b61eab2d84cf126e27db0e74/lib/binance.ts";

const res = await fetch(url);
if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
const text = await res.text();
if (!text.includes("export const accountEnabled") || !text.includes("submitTraderSpotLimitOrder")) {
  throw new Error("下载内容不完整，已中止写入");
}
if (text.includes("RESTORE_FROM_BLOB")) {
  throw new Error("下载到的仍是损坏占位内容");
}
writeFileSync(out, text, "utf8");
console.log(`已恢复 ${out}（${text.split(/\r?\n/).length} 行）`);
